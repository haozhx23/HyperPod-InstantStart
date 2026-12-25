/**
 * EKS Creation Manager
 * 处理 EKS 集群创建、状态检查、依赖配置相关的 API
 */

const express = require('express');
const { collectInvalid, rejectInvalid } = require('./utils/validateInput');
const router = express.Router();
const fs = require('fs-extra');
const path = require('path');
const { runAws } = require('./utils/awsCli');
const {
  getCreatingEksClusters,
  updateCreatingEksClusters,
} = require('./utils/clusterStateStore');

// 依赖注入
let broadcast = null;
let clusterManager = null;
let CloudFormationManager = null;
let ClusterDependencyManager = null;
let NetworkManager = null;

/**
 * 初始化模块依赖
 * @param {Object} deps - 依赖对象
 */
function initialize(deps) {
  broadcast = deps.broadcast;
  clusterManager = deps.clusterManager;
  CloudFormationManager = deps.CloudFormationManager;
  ClusterDependencyManager = deps.ClusterDependencyManager;
  NetworkManager = deps.NetworkManager;
}

const PROCESS_STARTED_AT = Date.now() - process.uptime() * 1000;

// 用户自带 CIDR 配置时必须给全的网段，每个都会成为 CloudFormation 参数
const CIDR_FIELDS = [
  'vpcCidr', 'publicSubnet1Cidr', 'publicSubnet2Cidr', 'eksPrivateSubnet1Cidr', 'eksPrivateSubnet2Cidr',
];

// ==================== 辅助函数 ====================

/**
 * 更新 creating-clusters 状态
 */
function updateCreatingClustersStatus(clusterTag, status, additionalData = {}) {
  console.log(`🔄 Updating creating status for ${clusterTag}: ${status}`);

  return updateCreatingEksClusters(current => {
    const creatingClusters = { ...(current || {}) };

    if (status === 'COMPLETED') {
      // 完成时删除记录
      delete creatingClusters[clusterTag];
      console.log(`✅ Removed ${clusterTag} from creating-clusters (completed)`);
    } else if (creatingClusters[clusterTag]) {
      // 更新状态和附加数据；不存在的记录不创建（保持原行为）
      creatingClusters[clusterTag] = {
        ...creatingClusters[clusterTag],
        registrationError: undefined,
        status: status,
        lastUpdated: new Date().toISOString(),
        ...additionalData
      };
    }

    return creatingClusters;
  });
}

/**
 * 更新已存在集群的状态
 */
async function updateClusterStatus(clusterTag, status) {
  try {
    const metadataDir = clusterManager.getClusterMetadataDir(clusterTag);
    const clusterInfoPath = path.join(metadataDir, 'cluster_info.json');

    if (fs.existsSync(clusterInfoPath)) {
      const clusterInfo = JSON.parse(fs.readFileSync(clusterInfoPath, 'utf8'));
      clusterInfo.status = status;
      clusterInfo.lastModified = new Date().toISOString();
      fs.writeFileSync(clusterInfoPath, JSON.stringify(clusterInfo, null, 2));
      console.log(`Updated cluster ${clusterTag} status to: ${status}`);
    }
  } catch (error) {
    console.error(`Failed to update cluster status for ${clusterTag}:`, error);
  }
}

/** 把创建记录标成失败。记录保留到用户清理（cancel-creation），页面据此显示原因 */
function markCreationFailed(clusterTag, error) {
  updateCreatingClustersStatus(clusterTag, 'FAILED', { error, failedAt: new Date().toISOString() });
  if (broadcast) {
    broadcast({ type: 'cluster_creation_failed', status: 'error', clusterTag, message: `EKS cluster ${clusterTag} creation failed: ${error}` });
  }
}

/**
 * 注册完成的集群到可选列表。任何一步失败都抛错，调用方保留创建记录，下次查询再试；
 * 不能写入缺少集群名或 ARN 的元数据，那样的集群后续什么都操作不了。
 */
async function registerCompletedCluster(clusterTag, status = 'active') {
  try {
    console.log(`Registering completed cluster: ${clusterTag}`);

    // 读取创建时的 metadata
    const metadataDir = clusterManager.getClusterMetadataDir(clusterTag);
    const creationMetadataPath = path.join(metadataDir, 'creation_metadata.json');

    console.log(`Looking for creation metadata at: ${creationMetadataPath}`);

    if (!fs.existsSync(creationMetadataPath)) {
      console.error(`Creation metadata not found for cluster: ${clusterTag}`);
      console.log(`Metadata directory contents:`, fs.existsSync(metadataDir) ? fs.readdirSync(metadataDir) : 'Directory does not exist');
      throw new Error(`Creation metadata not found for cluster: ${clusterTag}`);
    }

    const creationMetadata = JSON.parse(fs.readFileSync(creationMetadataPath, 'utf8'));

    // 获取 CloudFormation Stack 输出
    const { outputs } = await CloudFormationManager.getStackStatus(
      creationMetadata.cloudFormation.stackName,
      creationMetadata.userConfig.awsRegion
    );
    const stackOutputs = Object.fromEntries((outputs || []).map(o => [o.OutputKey, o.OutputValue]));
    if (!stackOutputs.OutputEKSClusterName || !stackOutputs.OutputEKSClusterArn) {
      throw new Error('The CloudFormation stack has no EKS cluster name or ARN in its outputs');
    }
    console.log(`Retrieved CloudFormation outputs for ${clusterTag}:`, Object.keys(stackOutputs));

    // 生成 cluster_info.json
    const clusterInfo = {
      clusterTag: clusterTag,
      region: creationMetadata.userConfig.awsRegion,
      status: status,
      type: 'created',
      createdAt: creationMetadata.createdAt,
      lastModified: new Date().toISOString(),
      source: 'ui-panel-creation',
      cloudFormation: {
        stackName: creationMetadata.cloudFormation.stackName,
        stackId: creationMetadata.cloudFormation.stackId,
        outputs: stackOutputs
      },
      eksCluster: {
        name: stackOutputs.OutputEKSClusterName || null,
        arn: stackOutputs.OutputEKSClusterArn || null,
        vpcId: stackOutputs.OutputVpcId || null,
        securityGroupId: stackOutputs.OutputSecurityGroupId || null,
        privateSubnetIds: stackOutputs.OutputPrivateSubnetIds || null,
        s3BucketName: stackOutputs.OutputS3BucketName || null,
        sageMakerRoleArn: stackOutputs.OutputSageMakerIAMRoleArn || null
      }
    };

    // 保存 cluster_info.json
    const clusterInfoPath = path.join(metadataDir, 'cluster_info.json');
    fs.writeFileSync(clusterInfoPath, JSON.stringify(clusterInfo, null, 2));

    // ✅ 生成 cluster_envs 文件
    const EnvInjector = require('./utils/envInjector');
    try {
      EnvInjector.updateClusterEnvFile(clusterTag);
      console.log(`✅ Generated cluster_envs for ${clusterTag}`);
    } catch (error) {
      console.error(`Failed to generate cluster_envs for ${clusterTag}:`, error);
    }

    // 更新 creation_metadata.json，添加 CloudFormation 输出
    creationMetadata.cloudFormation.outputs = stackOutputs;
    creationMetadata.cloudFormation.outputsRetrievedAt = new Date().toISOString();
    fs.writeFileSync(creationMetadataPath, JSON.stringify(creationMetadata, null, 2));

    console.log(`Successfully registered cluster: ${clusterTag}`);

    // 不自动切换 active cluster，让用户在 Cluster Information 页面手动选择
    // 用户可以通过刷新集群列表后手动切换到新创建的集群

  } catch (error) {
    console.error(`Failed to register completed cluster ${clusterTag}:`, error);
    throw error;
  }
}

/**
 * 获取集群信息
 */
async function getClusterInfo(clusterTag) {
  try {
    const metadataDir = clusterManager.getClusterMetadataDir(clusterTag);
    const clusterInfoPath = path.join(metadataDir, 'cluster_info.json');

    if (fs.existsSync(clusterInfoPath)) {
      return JSON.parse(fs.readFileSync(clusterInfoPath, 'utf8'));
    }
    return null;
  } catch (error) {
    console.error(`Error getting cluster info for ${clusterTag}:`, error);
    return null;
  }
}

/**
 * 新建 EKS 集群就绪后，在后台安装基础组件（见 ClusterDependencyManager.configureNewClusterDependencies）。
 * 失败只广播、不重试：Create HyperPod 会再执行一次基础组件安装（已存在的自动跳过）。
 */
async function configureNewClusterDependencies(clusterTag) {
  try {
    console.log(`Configuring dependencies for new cluster: ${clusterTag}`);

    if (broadcast) {
      broadcast({
        type: 'cluster_dependencies_started',
        status: 'info',
        message: `Configuring base add-ons for cluster: ${clusterTag}`,
        clusterTag: clusterTag
      });
    }

    await ClusterDependencyManager.configureNewClusterDependencies(clusterTag, clusterManager);

    console.log(`Successfully configured dependencies for cluster: ${clusterTag}`);

    if (broadcast) {
      broadcast({
        type: 'cluster_dependencies_completed',
        status: 'success',
        message: `Base add-ons configured for cluster: ${clusterTag}`,
        clusterTag: clusterTag
      });
    }

  } catch (error) {
    console.error(`Error configuring dependencies for cluster ${clusterTag}:`, error);

    if (broadcast) {
      broadcast({
        type: 'cluster_dependencies_failed',
        status: 'error',
        message: `Base add-on configuration failed for cluster ${clusterTag}: ${error.message}. ` +
                 'Create HyperPod will retry it; details in tmp/cluster-dependency.log.',
        clusterTag: clusterTag,
        error: error.message
      });
    }
  }
}

/**
 * 清理创建中的 metadata
 * @param {string} clusterTag
 * @param {object} [options]
 * @param {boolean} [options.removeDir=true] 目录在这次创建之前就存在时传 false，只删跟踪记录
 */
function cleanupCreatingMetadata(clusterTag, { removeDir = true } = {}) {
  try {
    console.log(`Cleaning up creating metadata for: ${clusterTag}`);

    // 从 creating-clusters.json 中移除。与其它写路径共用同一把文件锁。
    updateCreatingEksClusters(current => {
      const creatingClusters = { ...(current || {}) };
      delete creatingClusters[clusterTag];
      return creatingClusters;
    });

    // 删除集群目录（恢复到空白状态）
    const clusterDir = clusterManager.getClusterDir(clusterTag);
    if (removeDir && fs.existsSync(clusterDir)) {
      fs.rmSync(clusterDir, { recursive: true, force: true });
      console.log(`Removed cluster directory: ${clusterDir}`);
    }

    console.log(`Successfully cleaned up metadata for cluster: ${clusterTag}`);

  } catch (error) {
    console.error(`Error cleaning up metadata for cluster ${clusterTag}:`, error);
  }
}

// clusterTag → 正在执行的检查。页面和 MCP 会同时查询，同一个集群只能登记一次、装一次基础组件
const checksInFlight = new Map();

function checkOnce(clusterTag, record) {
  if (!checksInFlight.has(clusterTag)) {
    checksInFlight.set(clusterTag, checkCreatingCluster(clusterTag, record)
      .finally(() => checksInFlight.delete(clusterTag)));
  }
  return checksInFlight.get(clusterTag);
}

/**
 * 按 stack 的实际状态处理一条创建记录：建好就登记，失败就记下原因。
 * 只有登记成功才删除记录，前端把“记录不在了”当作创建完成。
 * @returns {Promise<string>} stack 状态
 */
async function checkCreatingCluster(clusterTag, { stackName, stackId, region, createdAt }) {
  const { stackStatus } = await CloudFormationManager.getStackStatus(stackName, region);
  // 等待期间，另一个请求可能已经处理完这条记录
  if (!getCreatingEksClusters()[clusterTag]) return stackStatus;

  if (stackStatus === 'CREATE_COMPLETE') {
    console.log(`EKS cluster ${clusterTag} creation completed, registering basic cluster...`);
    try {
      await registerCompletedCluster(clusterTag, 'active');
    } catch (error) {
      updateCreatingClustersStatus(clusterTag, 'IN_PROGRESS', { registrationError: error.message });
      return stackStatus;
    }

    // 清理 creating 状态（之后的轮询不会再进这个分支，基础组件只触发一次）
    updateCreatingClustersStatus(clusterTag, 'COMPLETED');
    process.nextTick(() => configureNewClusterDependencies(clusterTag));

    if (broadcast) {
      broadcast({
        type: 'cluster_creation_completed',
        status: 'success',
        message: `EKS cluster ${clusterTag} created successfully. Base add-ons are being installed in the background.`,
        clusterTag: clusterTag
      });
    }
  } else if (stackStatus === 'NOT_FOUND') {
    // 没有 stackId 说明还没提交成功：本进程正在提交时不处理，面板重启前遗留的才算失败
    if (stackId) {
      markCreationFailed(clusterTag, `CloudFormation stack ${stackName} no longer exists. It may have been deleted outside the panel.`);
    } else if (Date.parse(createdAt) < PROCESS_STARTED_AT) {
      markCreationFailed(clusterTag, 'The panel restarted before the CloudFormation stack was submitted, so no cluster was created.');
    }
  } else if (stackStatus.includes('FAILED') || stackStatus.includes('ROLLBACK')) {
    const reason = await CloudFormationManager.getFailureReason(stackName, region);
    markCreationFailed(clusterTag, `${stackStatus}${reason ? `. ${reason}` : ''}`);
  }
  return stackStatus;
}

// ==================== API 路由 ====================

/**
 * POST /api/cluster/create-eks
 * 创建 EKS 集群
 */
router.post('/create-eks', async (req, res) => {
  try {
    const { clusterTag, awsRegion, customVpcCidr, cidrConfig: userCidrConfig } = req.body;

    // clusterTag 会成为目录名（createClusterDirs → mkdirSync(path.join(...))）、
    // CloudFormation stack 名、以及后续所有命令的插值来源。customVpcCidr 走
    // CidrGenerator，那里只在 validateCidr 路径上校验格式，create 路径不校验。
    const problems = collectInvalid([
      ['clusterTag', clusterTag, 'token', { maxLength: 100 }],
      ['awsRegion', awsRegion, 'region'],
    ]);
    if (customVpcCidr !== undefined && customVpcCidr !== null && customVpcCidr !== '') {
      problems.push(...collectInvalid([['customVpcCidr', customVpcCidr, 'cidr']]));
    }
    if (userCidrConfig?.vpcCidr) {
      problems.push(...collectInvalid(CIDR_FIELDS.map(field => [`cidrConfig.${field}`, userCidrConfig[field], 'cidr'])));
    }
    if (problems.length > 0) return rejectInvalid(res, problems, 'POST /create-eks');

    // 验证必填字段
    if (!clusterTag || !awsRegion) {
      return res.status(400).json({ error: 'Missing required fields: clusterTag and awsRegion' });
    }

    // 使用用户提供的 CIDR 配置，或自动生成
    let cidrConfig;
    if (userCidrConfig && userCidrConfig.vpcCidr) {
      // 用户提供了完整的 CIDR 配置，直接使用
      console.log('Using user-provided CIDR configuration:', userCidrConfig);
      cidrConfig = userCidrConfig;
    } else {
      // 自动生成 CIDR 配置（向后兼容）
      console.log('Auto-generating CIDR configuration for region:', awsRegion);
      const cidrResult = await NetworkManager.generateCidrConfig(awsRegion, customVpcCidr);
      if (!cidrResult.success) {
        return res.status(500).json({ error: `Failed to generate CIDR config: ${cidrResult.error}` });
      }
      cidrConfig = cidrResult;
    }

    // 立即创建集群目录和状态记录（在 CloudFormation 调用前）
    const stackName = `full-cfn-${clusterTag}`;

    const clusterConfig = {
      clusterTag,
      awsRegion,
      customVpcCidr: customVpcCidr || 'auto-generated'
    };

    // tag 是集群目录名和 stack 名。已登记或正在创建的 tag 不能再用：继续下去 create-stack 会报
    // AlreadyExists，随后的失败清理会把那个集群的目录整个删掉。从这里到写入跟踪记录之间没有
    // await，两个并发请求不会都通过检查。
    const clusterDir = clusterManager.getClusterDir(clusterTag);
    const previous = getCreatingEksClusters()[clusterTag];
    if (previous || fs.existsSync(path.join(clusterManager.getClusterMetadataDir(clusterTag), 'cluster_info.json'))) {
      return res.status(409).json({
        success: false,
        error: previous?.status === 'FAILED'
          ? `An earlier creation of "${clusterTag}" failed. Delete the failed stack first, or choose a different tag.`
          : `Cluster tag "${clusterTag}" is already in use. Choose a different tag.`
      });
    }
    const dirExisted = fs.existsSync(clusterDir);

    // 创建集群目录结构
    clusterManager.createClusterDirs(clusterTag);

    // 立即保存用户输入和 CIDR 配置
    const metadataDir = clusterManager.getClusterMetadataDir(clusterTag);

    // 添加到 creating-clusters 跟踪文件
    updateCreatingEksClusters(current => ({
      ...(current || {}),
      [clusterTag]: {
        type: 'eks',
        status: 'IN_PROGRESS',
        createdAt: new Date().toISOString(),
        stackName: stackName,
        region: awsRegion
      }
    }));

    // 保存用户输入信息
    fs.writeFileSync(
      path.join(metadataDir, 'user_input.json'),
      JSON.stringify({
        clusterTag,
        awsRegion,
        customVpcCidr: customVpcCidr || null,
        inputAt: new Date().toISOString()
      }, null, 2)
    );

    // 保存 CIDR 配置
    fs.writeFileSync(
      path.join(metadataDir, 'cidr_configuration.json'),
      JSON.stringify(cidrConfig, null, 2)
    );

    // 保存创建状态
    fs.writeFileSync(
      path.join(metadataDir, 'creation_status.json'),
      JSON.stringify({
        status: 'IN_PROGRESS',
        createdAt: new Date().toISOString(),
        lastUpdated: new Date().toISOString(),
        stackName: stackName,
        region: awsRegion,
        phase: 'CLOUDFORMATION_CREATING'
      }, null, 2)
    );

    // 创建 CloudFormation Stack
    let stackResult;
    try {
      stackResult = await CloudFormationManager.createEKSStack({
        clusterTag,
        awsRegion,
        stackName
      }, cidrConfig);
    } catch (stackError) {
      // CloudFormation 创建失败，清理 metadata
      console.error(`CloudFormation stack creation failed for ${clusterTag}:`, stackError);
      cleanupCreatingMetadata(clusterTag, { removeDir: !dirExisted });
      throw stackError; // 重新抛出异常到外层 catch
    }

    // 更新创建状态，添加 Stack ID
    fs.writeFileSync(
      path.join(metadataDir, 'creation_status.json'),
      JSON.stringify({
        status: 'IN_PROGRESS',
        createdAt: new Date().toISOString(),
        lastUpdated: new Date().toISOString(),
        stackName: stackName,
        stackId: stackResult.stackId,
        region: awsRegion,
        phase: 'CLOUDFORMATION_IN_PROGRESS'
      }, null, 2)
    );

    // 更新 creating-clusters 跟踪文件。基于锁内最新状态合并，避免覆盖并发写入。
    updateCreatingEksClusters(current => {
      const creatingClusters = { ...(current || {}) };
      if (creatingClusters[clusterTag]) {
        creatingClusters[clusterTag] = {
          ...creatingClusters[clusterTag],
          stackId: stackResult.stackId,
          phase: 'CLOUDFORMATION_IN_PROGRESS',
          lastUpdated: new Date().toISOString()
        };
      }
      return creatingClusters;
    });

    await clusterManager.saveCreationConfig(clusterTag, clusterConfig, cidrConfig, stackResult);

    // 发送 WebSocket 通知
    if (broadcast) {
      broadcast({
        type: 'cluster_creation_started',
        status: 'success',
        message: `EKS cluster creation started: ${clusterTag}`,
        clusterTag,
        stackName: stackResult.stackName
      });
    }

    res.json({
      success: true,
      clusterTag,
      stackName: stackResult.stackName,
      stackId: stackResult.stackId,
      cidrConfig,
      message: 'EKS cluster creation started successfully'
    });
  } catch (error) {
    console.error('Error creating EKS cluster:', error);

    if (broadcast) {
      broadcast({
        type: 'cluster_creation_started',
        status: 'error',
        message: `Failed to create EKS cluster: ${error.message}`,
        clusterTag: req.body.clusterTag
      });
    }

    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/cluster/creating-clusters
 * 获取正在创建的集群列表
 */
router.get('/creating-clusters', async (req, res) => {
  try {
    // 读到锁内一致版本；文件不存在时按空对象处理。
    const creatingClusters = getCreatingEksClusters();

    // 检查状态并处理完成的集群
    for (const [clusterTag, clusterInfo] of Object.entries(creatingClusters)) {
      if (clusterInfo.type === 'eks' && clusterInfo.stackName && clusterInfo.status !== 'FAILED') {
        try {
          clusterInfo.currentStackStatus = await checkOnce(clusterTag, clusterInfo);
        } catch (error) {
          console.error(`Error checking status for cluster ${clusterTag}:`, error);
          clusterInfo.currentStackStatus = 'UNKNOWN';
        }
      }
    }

    // 重读磁盘拿权威状态（本次循环的 delete 和其它触发源的写入都已落盘）
    const finalState = getCreatingEksClusters();

    // currentStackStatus 只在本次循环的内存里采集，不持久化——合并回响应
    for (const [tag, info] of Object.entries(finalState)) {
      if (creatingClusters[tag]?.currentStackStatus) {
        info.currentStackStatus = creatingClusters[tag].currentStackStatus;
      }
    }

    res.json({ success: true, clusters: finalState });
  } catch (error) {
    console.error('Error getting creating clusters:', error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * POST /api/cluster/cancel-creation/:clusterTag
 * 取消集群创建
 */
router.post('/cancel-creation/:clusterTag', async (req, res) => {
  try {
    const { clusterTag } = req.params;

    const problems = collectInvalid([['clusterTag', clusterTag, 'token', { maxLength: 100 }]]);
    if (problems.length > 0) return rejectInvalid(res, problems, req.path);

    // 1. 获取创建状态信息
    const creatingClusters = getCreatingEksClusters();
    const clusterInfo = creatingClusters[clusterTag];

    if (!clusterInfo) {
      return res.status(404).json({ error: 'Cluster creation not found' });
    }

    console.log(`Canceling creation for cluster: ${clusterTag}`);

    // 2. 删除 CloudFormation Stack（异步触发）
    if (clusterInfo.stackName && clusterInfo.region) {
      // 不等结果，响应先返回；成败用广播通知
      runAws(['cloudformation', 'delete-stack', '--stack-name', clusterInfo.stackName, '--region', clusterInfo.region]).then(() => {
        console.log(`CloudFormation stack deletion triggered: ${clusterInfo.stackName}`);
        if (broadcast) {
          broadcast({
            type: 'cluster_creation_cancelled',
            status: 'info',
            message: `CloudFormation stack deletion started: ${clusterInfo.stackName}`,
            clusterTag: clusterTag
          });
        }
      }, (error) => {
        console.error(`Failed to delete CloudFormation stack: ${error.message}`);
        if (broadcast) {
          broadcast({
            type: 'cluster_creation_cancel_failed',
            status: 'error',
            message: `Failed to delete CloudFormation stack: ${error.message}`,
            clusterTag: clusterTag
          });
        }
      });
    }

    // 3. 清理 metadata
    cleanupCreatingMetadata(clusterTag);

    res.json({
      success: true,
      message: `Cluster creation cancelled: ${clusterTag}`,
      clusterTag: clusterTag
    });

  } catch (error) {
    console.error('Error canceling cluster creation:', error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/cluster/creation-status/:clusterTag
 * 获取集群创建状态
 */
router.get('/creation-status/:clusterTag', async (req, res) => {
  try {
    const { clusterTag } = req.params;

    const problems = collectInvalid([['clusterTag', clusterTag, 'token', { maxLength: 100 }]]);
    if (problems.length > 0) return rejectInvalid(res, problems, req.path);

    // 读取创建 metadata 获取 region 和 stack 信息
    const metadataDir = clusterManager.getClusterMetadataDir(clusterTag);
    const creationStatusPath = path.join(metadataDir, 'creation_status.json');

    if (!fs.existsSync(creationStatusPath)) {
      return res.status(404).json({ error: 'Creation status not found' });
    }

    const creationStatus = JSON.parse(fs.readFileSync(creationStatusPath, 'utf8'));
    const stackName = creationStatus.stackName;
    const region = creationStatus.region;

    if (!stackName || !region) {
      return res.status(400).json({ error: 'Missing stack name or region in metadata' });
    }

    const stackStatus = await CloudFormationManager.getStackStatus(stackName, region);

    res.json({
      success: true,
      clusterTag,
      stackName,
      region,
      ...stackStatus
    });
  } catch (error) {
    console.error('Error getting cluster creation status:', error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/cluster/creation-logs/:clusterTag
 * 获取集群创建日志
 */
router.get('/creation-logs/:clusterTag', async (req, res) => {
  try {
    const { clusterTag } = req.params;

    const problems = collectInvalid([['clusterTag', clusterTag, 'token', { maxLength: 100 }]]);
    if (problems.length > 0) return rejectInvalid(res, problems, req.path);

    // 读取集群配置
    const clusterInfo = await clusterManager.getClusterInfo(clusterTag);
    if (!clusterInfo) {
      return res.status(404).json({ error: 'Cluster not found' });
    }

    const stackName = clusterInfo?.cloudFormation?.stackName;
    if (!stackName) {
      return res.status(400).json({ error: 'CloudFormation stack name not found in cluster metadata' });
    }
    const events = await CloudFormationManager.getStackEvents(stackName, clusterInfo.region);

    res.json({
      success: true,
      clusterTag,
      stackName,
      events
    });
  } catch (error) {
    console.error('Error getting cluster creation logs:', error);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 导出 ====================

module.exports = {
  router,
  initialize,
  // 导出辅助函数供其他模块使用
  updateCreatingClustersStatus,
  registerCompletedCluster,
  getClusterInfo
};
