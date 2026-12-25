const { runKubectl } = require('./kubectl');
const { listResources } = require('./kubeResources');
const kubectlContext = require('./kubectlContext');
const { isSafeToken } = require('./validateInput');
const YAML = require('yaml');

// “高级功能”里节点回收设置的默认值。NodePool 不写 disruption 时用的是 Karpenter 的默认值，
// 和界面上显示的不同（例如同时最多回收 10% 的节点）。
const DEFAULT_DISRUPTION = {
  consolidationPolicy: 'WhenEmptyOrUnderutilized',
  consolidateAfter: '0s',
  budgetNodes: '90%',
};

/** 界面上的回收设置 → NodePool 的 spec.disruption */
function toDisruptionSpec({ consolidationPolicy, consolidateAfter, budgetNodes }) {
  return { consolidationPolicy, consolidateAfter, budgets: [{ nodes: budgetNodes }] };
}

/**
 * HyperPod Karpenter 资源管理器
 * 管理 HyperpodNodeClass 和关联的 NodePool
 *
 * 删除都带 `--wait=false`：NodePool、NodeClass、NodeClaim 有 finalizer，要等节点排空才真正消失，
 * 可能是几分钟，也可能因为 PDB 一直等下去。请求只负责提交删除，进度看资源列表里的 deleting。
 */
class HyperPodKarpenterManager {
  
  /**
   * 获取所有 HyperPod Karpenter 资源
   */
  static async getHyperPodKarpenterResources() {
    const [allNodeClasses, allNodePools] = await Promise.all([
      listResources(['hyperpodnodeclass']),
      listResources(['nodepool'])
    ]);

    // 过滤出使用 HyperpodNodeClass 的 NodePool
    const hyperpodNodePools = allNodePools.filter(np => 
      np.spec?.template?.spec?.nodeClassRef?.kind === 'HyperpodNodeClass'
    );

    // 解析 NodePool 数据
    const nodePools = hyperpodNodePools.map(np => {
      const nodeClassRef = np.spec.template.spec.nodeClassRef?.name;
      
      return {
        name: np.metadata.name,
        nodeClassRef: nodeClassRef,
        weight: np.spec.weight,
        status: np.status?.conditions?.find(c => c.type === 'Ready')?.status === 'True' ? 'Ready' : 'NotReady',
        creationTimestamp: np.metadata.creationTimestamp,
        deleting: !!np.metadata.deletionTimestamp
      };
    });

    // 解析 HyperpodNodeClass 数据
    const nodeClasses = allNodeClasses.map(nc => {
      const instanceGroups = nc.spec?.instanceGroups || [];
      const statusInstanceGroups = nc.status?.instanceGroups || [];
      
      // 获取第一个 instance group 的详细信息
      const firstIG = statusInstanceGroups[0] || {};
      const instanceTypes = firstIG.instanceTypes || [];
      const capacity = firstIG.capacity || {};
      const capacityType = capacity.spot ? 'spot' : 'on-demand';
      const subnets = firstIG.subnets || [];

      return {
        name: nc.metadata.name,
        instanceGroups: instanceGroups,
        instanceTypes: instanceTypes,
        capacityType: capacityType,
        subnets: subnets.map(s => s.id),
        status: nc.status?.conditions?.find(c => c.type === 'Ready')?.status === 'True' ? 'Ready' : 'NotReady'
      };
    });

    // 收集所有被 Karpenter 管理的 Instance Groups
    const managedInstanceGroups = [...new Set(
      nodeClasses.flatMap(nc => nc.instanceGroups)
    )];

    return {
      nodePools: nodePools,
      nodeClasses: nodeClasses,
      managedInstanceGroups: managedInstanceGroups
    };
  }

  /**
   * 删除 HyperPod Karpenter NodePool
   */
  static async deleteNodePool(nodePoolName) {
    try {
      // 1. 获取 NodePool 信息，找到关联的 HyperpodNodeClass
      const context = kubectlContext.resolveActiveContext();
      const nodePoolData = JSON.parse(await runKubectl(['get', 'nodepool', nodePoolName, '-o', 'json'], { context }));
      
      let nodeClassRef = nodePoolData.spec?.template?.spec?.nodeClassRef?.name;
      // 引用字段的内容不受 Kubernetes 校验，可能带 shell 字符，或者是 `--all` 这样的选项
      if (nodeClassRef && !isSafeToken(nodeClassRef)) {
        console.warn(`NodePool ${nodePoolName} has an invalid nodeClassRef.name, HyperpodNodeClass not deleted: ${JSON.stringify(nodeClassRef)}`);
        nodeClassRef = null;
      }
      
      // 2. 删除 NodePool
      await runKubectl(['delete', 'nodepool', nodePoolName, '--wait=false'], { context });
      console.log(`NodePool ${nodePoolName} deletion requested`);
      
      // 3. 如果有关联的 HyperpodNodeClass，也删除它
      if (nodeClassRef) {
        try {
          await runKubectl(['delete', 'hyperpodnodeclass', nodeClassRef, '--wait=false'], { context });
          console.log(`Associated HyperpodNodeClass ${nodeClassRef} deletion requested`);
          return { 
            success: true, 
            message: `NodePool ${nodePoolName} and HyperpodNodeClass ${nodeClassRef} are being deleted; their nodes are drained first` 
          };
        } catch (ncError) {
          console.warn(`Failed to delete HyperpodNodeClass ${nodeClassRef}:`, ncError.message);
          return { 
            success: true, 
            message: `NodePool ${nodePoolName} is being deleted, but deleting HyperpodNodeClass ${nodeClassRef} failed: ${ncError.message}` 
          };
        }
      }
      
      return { success: true, message: `NodePool ${nodePoolName} is being deleted; its nodes are drained first` };
    } catch (error) {
      console.error('Failed to delete NodePool:', error.message);
      throw new Error(`Failed to delete NodePool: ${error.message}`);
    }
  }

  /**
   * 删除 HyperpodNodeClass
   */
  static async deleteNodeClass(nodeClassName) {
    try {
      await runKubectl(['delete', 'hyperpodnodeclass', nodeClassName, '--wait=false']);
      return { success: true, message: `HyperpodNodeClass ${nodeClassName} is being deleted` };
    } catch (error) {
      console.error('Failed to delete HyperpodNodeClass:', error.message);
      throw new Error(`Failed to delete HyperpodNodeClass: ${error.message}`);
    }
  }

  /**
   * 创建 HyperPod Karpenter 资源（NodeClass + NodePool）
   * @param {string[]} instanceGroups
   * @param {object} [disruption] - “高级功能”里保存的节点回收设置
   */
  static async createHyperPodKarpenterResource(instanceGroups, disruption = DEFAULT_DISRUPTION) {
    try {
      // 使用第一个 instance group 作为基础名称
      const baseName = instanceGroups[0];
      const nodeClassName = `${baseName}-nodeclass`;
      const nodePoolName = `${baseName}-nodepool`;
      // 两次 apply 之间有等待，切换集群不能让它们落到不同的集群上
      const context = kubectlContext.resolveActiveContext();

      // 1. 创建 HyperpodNodeClass
      //
      // S5：这里原本有**两层**问题叠在一起。YAML 是字符串拼的（instanceGroups 里
      // 一个带换行的元素就能改写结构），而且这段 YAML 是塞进 shell heredoc 的——
      // 载荷里只要出现单独一行 `EOF`，heredoc 就提前结束，后面的内容变成 shell 命令。
      // 现在改成：对象 + 序列化，再用 stdin 交给 `kubectl apply -f -`，
      // heredoc 整个去掉，YAML 内容根本不经过 shell 解析。
      const nodeClassYaml = YAML.stringify({
        apiVersion: 'karpenter.sagemaker.amazonaws.com/v1',
        kind: 'HyperpodNodeClass',
        metadata: { name: nodeClassName },
        spec: { instanceGroups },
      });

      await runKubectl(['apply', '-f', '-'], { input: nodeClassYaml, context });
      console.log(`HyperpodNodeClass ${nodeClassName} created`);

      // 2. 等待 NodeClass 就绪
      await new Promise(resolve => setTimeout(resolve, 5000));

      // 3. 创建 NodePool（同上：序列化 + stdin，不用 heredoc）
      const nodePoolYaml = YAML.stringify({
        apiVersion: 'karpenter.sh/v1',
        kind: 'NodePool',
        metadata: { name: nodePoolName },
        spec: {
          disruption: toDisruptionSpec(disruption),
          template: {
            spec: {
              nodeClassRef: {
                group: 'karpenter.sagemaker.amazonaws.com',
                kind: 'HyperpodNodeClass',
                name: nodeClassName,
              },
              // 'Never' 必须是字符串；不加引号时 YAML 里它仍是字符串，
              // 但显式写出来避免以后有人改成布尔语义的值
              expireAfter: 'Never',
              requirements: [
                { key: 'node.kubernetes.io/instance-type', operator: 'Exists' },
              ],
            },
          },
        },
      });

      await runKubectl(['apply', '-f', '-'], { input: nodePoolYaml, context });
      console.log(`NodePool ${nodePoolName} created`);

      return {
        success: true,
        message: 'HyperPod Karpenter resource created successfully',
        nodeClassName: nodeClassName,
        nodePoolName: nodePoolName
      };

    } catch (error) {
      console.error('Failed to create HyperPod Karpenter resource:', error.message);
      throw new Error(`Failed to create resource: ${error.message}`);
    }
  }

  /**
   * 把节点回收设置应用到已有的 HyperPod NodePool
   * @returns {Promise<string[]>} 更新了的 NodePool
   */
  static async applyDisruption(disruption) {
    const { nodePools } = await this.getHyperPodKarpenterResources();
    const patch = JSON.stringify({ spec: { disruption: toDisruptionSpec(disruption) } });
    for (const { name } of nodePools) {
      await runKubectl(['patch', 'nodepool', name, '--type', 'merge', '-p', patch]);
    }
    return nodePools.map(np => np.name);
  }

  /**
   * 获取指定 instance group 的 NodeClaim 列表
   */
  static async getNodeClaimsByInstanceGroup(instanceGroupName) {
    // 先找到包含该 instance group 的 NodeClass
    const resources = await this.getHyperPodKarpenterResources();
    const nodeClass = resources.nodeClasses.find(nc => nc.instanceGroups.includes(instanceGroupName));
    if (!nodeClass) return [];

    return (await listResources(['nodeclaim']))
      .filter(nc => nc.metadata?.labels?.['karpenter.sagemaker.amazonaws.com/hyperpodnodeclass'] === nodeClass.name)
      .map(nc => ({
        name: nc.metadata.name,
        nodeName: nc.status?.nodeName || '-',
        instanceType: nc.metadata?.labels?.['node.kubernetes.io/instance-type'] || '-',
        zone: nc.metadata?.labels?.['topology.kubernetes.io/zone'] || '-',
        ready: nc.status?.conditions?.find(c => c.type === 'Ready')?.status === 'True',
        drifted: nc.status?.conditions?.find(c => c.type === 'Drifted')?.status === 'True',
        age: nc.metadata.creationTimestamp,
        deleting: !!nc.metadata.deletionTimestamp,
        nodePool: nc.metadata?.labels?.['karpenter.sh/nodepool'] || '-'
      }));
  }

  /**
   * 删除 NodeClaim（触发 drain + 节点回收）
   */
  static async deleteNodeClaim(nodeClaimName) {
    try {
      await runKubectl(['delete', 'nodeclaim', nodeClaimName, '--wait=false']);
      return { success: true, message: `NodeClaim ${nodeClaimName} is being deleted. The node is drained and removed in the background.` };
    } catch (error) {
      throw new Error(`Failed to delete NodeClaim: ${error.message}`);
    }
  }
}

module.exports = Object.assign(HyperPodKarpenterManager, { DEFAULT_DISRUPTION });
