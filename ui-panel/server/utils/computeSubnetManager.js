const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { runAws } = require('./awsCli');

/**
 * Compute Subnet Manager
 * 管理 EKS Node Group 使用的 compute subnet
 * 命名规则:
 * - 共享(默认): hp-compute-{az} (如 hp-compute-us-east-2a)，按 AZ 复用
 * - 新建(newSubnet): hp-compute-{yymmdd}-{az}-{hash}，每次都新建，独立于实例组生命周期
 */
class ComputeSubnetManager {

  static SUBNET_PREFIX = 'hp-compute';

  /**
   * 共享 compute subnet 的 Name tag: hp-compute-{az}（按 AZ 复用，保持原行为）
   */
  static computeSubnetName(availabilityZone) {
    return `${this.SUBNET_PREFIX}-${availabilityZone}`;
  }

  /**
   * 新建 compute subnet 的 Name tag: hp-compute-{yymmdd}-{az}-{hash}
   * 每次调用生成唯一名字（带随机 hash），不与实例组绑定。
   */
  static newSubnetName(availabilityZone) {
    const d = new Date();
    const yymmdd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    const hash = crypto.randomBytes(2).toString('hex');
    return `${this.SUBNET_PREFIX}-${yymmdd}-${availabilityZone}-${hash}`;
  }

  /**
   * 确保 compute subnet 存在
   * @param {string} vpcId - VPC ID
   * @param {string} availabilityZone - 可用区名称 (如 us-east-2a)
   * @param {string} region - AWS 区域
   * @param {string} clusterName - EKS 集群名称 (用于 karpenter discovery tag)
   * @param {boolean} newSubnet - true 则强制新建独立 subnet（不复用），false 则按 AZ 查找/创建共享 subnet
   * @returns {Promise<{subnetId: string, created: boolean}>}
   */
  static async ensureComputeSubnet(vpcId, availabilityZone, region, clusterName, newSubnet = false) {
    // 新建模式：名字唯一，直接创建，不做查找复用
    if (newSubnet) {
      console.log(`[ComputeSubnetManager] Creating a new dedicated compute subnet in AZ: ${availabilityZone}`);
      const created = await this.createComputeSubnet(vpcId, availabilityZone, region, clusterName, true);
      return { subnetId: created.subnetId, created: true };
    }

    // 共享模式：先查找，不存在再创建
    const subnetName = this.computeSubnetName(availabilityZone);
    console.log(`[ComputeSubnetManager] Ensuring shared compute subnet "${subnetName}" in AZ: ${availabilityZone}`);

    const existingSubnet = await this.findComputeSubnet(vpcId, availabilityZone, region);
    if (existingSubnet) {
      console.log(`[ComputeSubnetManager] Found existing compute subnet: ${existingSubnet.subnetId}`);
      await this.completeRouting(existingSubnet.subnetId, subnetName, vpcId, region);
      return { subnetId: existingSubnet.subnetId, created: false };
    }

    console.log(`[ComputeSubnetManager] No compute subnet found, creating new one...`);
    const created = await this.createComputeSubnet(vpcId, availabilityZone, region, clusterName, false);
    return { subnetId: created.subnetId, created: true };
  }

  /**
   * 查找指定 AZ 的共享 compute subnet (hp-compute-{az})
   */
  static async findComputeSubnet(vpcId, availabilityZone, region) {
    const subnetName = this.computeSubnetName(availabilityZone);
    // 查询失败直接抛出：当成“没有”的话，调用方会再建一个同名子网
    const result = JSON.parse(await runAws([
      'ec2', 'describe-subnets',
      '--region', region,
      '--filters', `Name=vpc-id,Values=${vpcId}`, `Name=tag:Name,Values=${subnetName}`,
      '--query', 'Subnets[0].{SubnetId:SubnetId,CidrBlock:CidrBlock}',
      '--output', 'json',
    ]));
    if (result && result.SubnetId) {
      return { subnetId: result.SubnetId, cidrBlock: result.CidrBlock };
    }
    return null;
  }

  /**
   * 创建 compute subnet
   * @param {boolean} newSubnet - true 则用唯一命名 hp-compute-{yymmdd}-{az}-{hash}（独立 subnet），
   *                              false 则用共享命名 hp-compute-{az}
   */
  static async createComputeSubnet(vpcId, availabilityZone, region, clusterName, newSubnet = false) {
    // 1. 获取可用的 CIDR
    const cidr = await this.getAvailableCidr(vpcId, region);
    console.log(`[ComputeSubnetManager] Using CIDR: ${cidr}`);

    // 2. 获取 AZ ID
    const azId = await this.getAzId(availabilityZone, region);

    // 3. 获取 NAT Gateway
    const natGwId = await this.getNatGateway(vpcId, region);

    // 4. 创建子网
    const subnetName = newSubnet
      ? this.newSubnetName(availabilityZone)
      : this.computeSubnetName(availabilityZone);
    const createSubnetCmd = [
      'ec2', 'create-subnet',
      '--region', region,
      '--vpc-id', vpcId,
      '--cidr-block', cidr,
      '--availability-zone-id', azId,
      '--tag-specifications', `ResourceType=subnet,Tags=[{Key=Name,Value=${subnetName}},{Key=karpenter.sh/discovery,Value=${clusterName}}]`,
      '--query', 'Subnet.SubnetId',
      '--output', 'text',
    ];

    const subnetId = (await runAws(createSubnetCmd)).trim();
    console.log(`[ComputeSubnetManager] Created subnet: ${subnetId}`);

    // 5. 路由表、默认路由、S3 endpoint
    const routeTableId = await this.createRouting(subnetId, subnetName, vpcId, region, natGwId);

    return { subnetId, cidrBlock: cidr, routeTableId };
  }

  /**
   * 复用已有子网前，确认它有出网路由。没有的话，里面的节点拉不到镜像，也加入不了集群。
   * 上次创建在中途失败时，子网已经存在但路由没配完：从缺少的那一步继续。
   */
  static async completeRouting(subnetId, subnetName, vpcId, region) {
    const routeTable = JSON.parse(await runAws([
      'ec2', 'describe-route-tables',
      '--region', region,
      '--filters', `Name=association.subnet-id,Values=${subnetId}`,
      '--query', "RouteTables[0].{id:RouteTableId,name:Tags[?Key=='Name']|[0].Value,routes:Routes}",
      '--output', 'json',
    ]));
    if (routeTable?.routes.some(r => r.DestinationCidrBlock === '0.0.0.0/0' && r.State === 'active')) return;

    // 关联的不是面板建的路由表：不带默认路由可能是有意隔离，不替用户打开出网
    if (routeTable && routeTable.name !== `${subnetName}-rt`) {
      throw new Error(
        `Subnet ${subnetId} (${subnetName}) uses route table ${routeTable.id}, which has no active default route. ` +
        `Nodes in it cannot pull images or join the cluster. Add a route for 0.0.0.0/0 to that table and try again.`
      );
    }

    console.log(`[ComputeSubnetManager] ${subnetId} has no default route, completing its setup`);
    const natGwId = await this.getNatGateway(vpcId, region);
    await this.createRouting(subnetId, subnetName, vpcId, region, natGwId, routeTable?.id);
  }

  /**
   * 给子网配置路由表、到 NAT Gateway 的默认路由和 S3 endpoint。
   * @param {string} [routeTableId] - 已经建好并关联的路由表；不传则新建并关联
   */
  static async createRouting(subnetId, subnetName, vpcId, region, natGwId, routeTableId) {
    if (!routeTableId) {
      const rtName = `${subnetName}-rt`;
      const createRtCmd = [
        'ec2', 'create-route-table',
        '--region', region,
        '--vpc-id', vpcId,
        '--tag-specifications', `ResourceType=route-table,Tags=[{Key=Name,Value=${rtName}}]`,
        '--query', 'RouteTable.RouteTableId',
        '--output', 'text',
      ];

      routeTableId = (await runAws(createRtCmd)).trim();
      console.log(`[ComputeSubnetManager] Created route table: ${routeTableId}`);

      await runAws(['ec2', 'associate-route-table', '--region', region, '--route-table-id', routeTableId, '--subnet-id', subnetId]);
    }

    await runAws([
      'ec2', 'create-route',
      '--region', region,
      '--route-table-id', routeTableId,
      '--destination-cidr-block', '0.0.0.0/0',
      '--nat-gateway-id', natGwId,
    ]);
    console.log(`[ComputeSubnetManager] Added NAT Gateway route`);

    await this.configureS3Endpoint(vpcId, routeTableId, region);
    return routeTableId;
  }

  /**
   * 获取可用的 CIDR (/20)
   */
  static async getAvailableCidr(vpcId, region) {
    // 读取配置文件
    const config = this.loadCidrConfig();
    const TARGET_PREFIX = config.prefixLength;
    const cidrRange = config.cidrRange;

    // 获取 VPC CIDR
    const vpcCmd = [
      'ec2', 'describe-vpcs',
      '--region', region,
      '--vpc-ids', vpcId,
      '--query', "Vpcs[0].CidrBlockAssociationSet[?CidrBlockState.State=='associated'].CidrBlock",
      '--output', 'text',
    ];
    const vpcCidrs = (await runAws(vpcCmd)).trim().split(/\s+/);

    // 获取已存在的子网 CIDR
    const subnetCmd = [
      'ec2', 'describe-subnets',
      '--region', region,
      '--filters', `Name=vpc-id,Values=${vpcId}`,
      '--query', 'Subnets[*].CidrBlock',
      '--output', 'text',
    ];
    const existingCidrs = (await runAws(subnetCmd)).trim().split(/\s+/).filter(c => c);

    const subnetSize = Math.pow(2, 32 - TARGET_PREFIX);

    // 如果指定了 cidrRange，只在该范围内搜索
    if (cidrRange) {
      const [rangeIp, rangePrefix] = cidrRange.split('/');
      const rangeStart = this.ipToInt(rangeIp);
      const rangeSize = Math.pow(2, 32 - parseInt(rangePrefix));
      const totalSlots = rangeSize / subnetSize;

      for (let i = 0; i < totalSlots; i++) {
        const candidateStart = rangeStart + i * subnetSize;
        const candidateCidr = `${this.intToIp(candidateStart)}/${TARGET_PREFIX}`;
        if (!this.cidrOverlaps(candidateCidr, existingCidrs)) {
          console.log(`[ComputeSubnetManager] Found CIDR ${candidateCidr} within configured range ${cidrRange}`);
          return candidateCidr;
        }
      }
      throw new Error(`No available /${TARGET_PREFIX} CIDR block found within configured range ${cidrRange}`);
    }

    // 无 cidrRange 约束，使用原逻辑：在 VPC CIDR 内搜索
    const sorted = vpcCidrs
      .map(c => { const [ip, p] = c.split('/'); return { cidr: c, base: this.ipToInt(ip), prefix: parseInt(p) }; })
      .filter(v => v.prefix <= TARGET_PREFIX)
      .sort((a, b) => a.prefix - b.prefix);

    if (sorted.length === 0) {
      throw new Error(`No VPC CIDR large enough to fit a /${TARGET_PREFIX} subnet (available: ${vpcCidrs.join(', ')})`);
    }

    for (const vpc of sorted) {
      const vpcSize = Math.pow(2, 32 - vpc.prefix);
      const totalSlots = vpcSize / subnetSize;
      for (let i = 1; i < totalSlots; i++) {
        const subnetStart = vpc.base + i * subnetSize;
        const subnetCidr = `${this.intToIp(subnetStart)}/${TARGET_PREFIX}`;
        if (!this.cidrOverlaps(subnetCidr, existingCidrs)) {
          return subnetCidr;
        }
      }
    }

    throw new Error(`No available /${TARGET_PREFIX} CIDR block found in VPC`);
  }

  /**
   * 读取 compute-subnet-cidr-config.json
   */
  static loadCidrConfig() {
    try {
      const configPath = path.join(__dirname, '../../config/compute-subnet-cidr-config.json');
      const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      return {
        cidrRange: raw.computeSubnet?.cidrRange || null,
        prefixLength: raw.computeSubnet?.prefixLength || 20
      };
    } catch {
      return { cidrRange: null, prefixLength: 20 };
    }
  }

  /**
   * 获取 AZ ID
   */
  static async getAzId(availabilityZone, region) {
    const cmd = [
      'ec2', 'describe-availability-zones',
      '--region', region,
      '--query', `AvailabilityZones[?ZoneName=='${availabilityZone}'].ZoneId`,
      '--output', 'text',
    ];
    const azId = (await runAws(cmd)).trim();
    if (!azId) {
      throw new Error(`Invalid availability zone: ${availabilityZone}`);
    }
    return azId;
  }

  /**
   * 获取 NAT Gateway
   */
  static async getNatGateway(vpcId, region) {
    const cmd = [
      'ec2', 'describe-nat-gateways',
      '--region', region,
      '--filter', `Name=vpc-id,Values=${vpcId}`, 'Name=state,Values=available',
      '--query', 'NatGateways[0].NatGatewayId',
      '--output', 'text',
    ];
    const natGwId = (await runAws(cmd)).trim();
    if (!natGwId || natGwId === 'None') {
      throw new Error(`No available NAT Gateway found in VPC: ${vpcId}`);
    }
    return natGwId;
  }

  /**
   * 配置 S3 VPC Endpoint
   */
  static async configureS3Endpoint(vpcId, routeTableId, region) {
    try {
      // 检查是否已存在
      const checkCmd = [
        'ec2', 'describe-vpc-endpoints',
        '--region', region,
        '--filters', `Name=vpc-id,Values=${vpcId}`, `Name=service-name,Values=com.amazonaws.${region}.s3`,
        '--query', 'VpcEndpoints[0].VpcEndpointId',
        '--output', 'text',
      ];
      const existingEndpoint = (await runAws(checkCmd)).trim();

      if (existingEndpoint && existingEndpoint !== 'None') {
        // 添加路由表到现有 endpoint
        await runAws(['ec2', 'modify-vpc-endpoint', '--region', region, '--vpc-endpoint-id', existingEndpoint, '--add-route-table-ids', routeTableId]);
        console.log(`[ComputeSubnetManager] Added route table to existing S3 endpoint`);
      } else {
        // 创建新的 endpoint
        await runAws([
          'ec2', 'create-vpc-endpoint',
          '--region', region,
          '--vpc-id', vpcId,
          '--service-name', `com.amazonaws.${region}.s3`,
          '--route-table-ids', routeTableId,
        ]);
        console.log(`[ComputeSubnetManager] Created new S3 VPC endpoint`);
      }
    } catch (error) {
      console.log(`[ComputeSubnetManager] S3 endpoint config warning: ${error.message}`);
    }
  }

  // Helper: IP to integer (unsigned)
  static ipToInt(ip) {
    const parts = ip.split('.').map(Number);
    return ((parts[0] * 16777216) + (parts[1] * 65536) + (parts[2] * 256) + parts[3]) >>> 0;
  }

  // Helper: Integer to IP
  static intToIp(int) {
    return `${(int >>> 24) & 255}.${(int >>> 16) & 255}.${(int >>> 8) & 255}.${int & 255}`;
  }

  // Helper: Check CIDR overlap
  static cidrOverlaps(newCidr, existingCidrs) {
    const [newIp, newPrefix] = newCidr.split('/');
    const newStart = this.ipToInt(newIp);
    const newSize = Math.pow(2, 32 - parseInt(newPrefix));
    const newEnd = newStart + newSize - 1;

    for (const existing of existingCidrs) {
      const [existIp, existPrefix] = existing.split('/');
      const existStart = this.ipToInt(existIp);
      const existSize = Math.pow(2, 32 - parseInt(existPrefix));
      const existEnd = existStart + existSize - 1;

      if (newStart <= existEnd && newEnd >= existStart) {
        return true;
      }
    }
    return false;
  }
}

module.exports = ComputeSubnetManager;
