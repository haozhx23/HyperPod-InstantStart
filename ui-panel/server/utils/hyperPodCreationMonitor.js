/**
 * 跟踪创建中和删除中的 HyperPod 集群。index.js 每 20 秒调用一次 checkCreatingHyperPodClusters()。
 *
 * 创建记录存在 creating-hyperpod-clusters.json 里，面板重启后仍在。CREATING_STACK（提交 stack
 * 之前装组件）和 CONFIGURING_DEPENDENCIES（集群建好后配置依赖）两个阶段由面板进程自己执行，
 * 进程退出后没有人继续做。以前轮询一律跳过这两个阶段，重启后记录就永远停在那里，页面上的
 * “创建 HyperPod”和“添加实例组”也一直不可用。现在按阶段的开始时间判断：早于本进程启动的，
 * 执行它的进程已经不在了，改为按 CloudFormation 的实际状态接着处理。
 */
const CloudFormationManager = require('./cloudFormationManager');

const PROCESS_STARTED_AT = Date.now() - process.uptime() * 1000;

/** 由面板进程执行的阶段 → 记录里的开始时间字段 */
const PHASE_STARTED_AT = {
  CREATING_STACK: 'createdAt',
  CONFIGURING_DEPENDENCIES: 'dependencyConfigStartedAt',
};

/**
 * @param {object} deps
 * @param {object} deps.manager hyperpodApiManager：读写创建记录、登记建好的集群
 * @param {function} deps.broadcast
 * @param {number} [deps.processStartedAt] 测试用
 */
async function checkCreatingHyperPodClusters({ manager, broadcast, processStartedAt = PROCESS_STARTED_AT }) {
  for (const [clusterTag, record] of Object.entries(manager.getCreatingHyperPodClusters())) {
    try {
      await checkRecord(clusterTag, record, { manager, broadcast, processStartedAt });
    } catch (error) {
      console.error(`[Auto-Check] Error checking HyperPod ${clusterTag}:`, error);
    }
  }
}

async function checkRecord(clusterTag, record, { manager, broadcast, processStartedAt }) {
  // 失败记录保留到用户重试或关闭提示
  if (record.status === 'FAILED' || !record.stackName || !record.region) return;

  const startedAt = Date.parse(record[PHASE_STARTED_AT[record.phase]]);
  if (startedAt >= processStartedAt) {
    console.log(`[Auto-Check] ${clusterTag} is in phase ${record.phase}, skipping...`);
    return;
  }

  const { stackStatus } = await CloudFormationManager.getStackStatus(record.stackName, record.region);

  // 查询期间，另一次轮询或用户操作可能已经处理了这条记录
  const current = manager.getCreatingHyperPodClusters()[clusterTag];
  if (current?.lastUpdated !== record.lastUpdated) return;

  if (record.phase === 'DELETING_STACK') {
    if (stackStatus === 'DELETE_COMPLETE' || stackStatus === 'NOT_FOUND') {
      console.log(`[Auto-Check] HyperPod stack ${record.stackName} deletion completed`);
      broadcast({ type: 'hyperpod_deletion_completed', clusterTag, stackName: record.stackName });
      manager.updateCreatingHyperPodStatus(clusterTag, 'COMPLETED');
    } else {
      console.log(`[Auto-Check] ${clusterTag} is deleting (${stackStatus}), skipping...`);
    }
    return;
  }

  if (stackStatus === 'CREATE_COMPLETE') {
    await registerCreatedCluster(clusterTag, record, { manager, broadcast });
  } else if (stackStatus === 'NOT_FOUND' && record.phase === 'CREATING_STACK') {
    manager.markHyperPodCreationFailed(clusterTag,
      'The panel restarted before the CloudFormation stack was submitted, so no cluster was created.');
  } else if (stackStatus === 'NOT_FOUND') {
    // 可能被手动删除
    console.log(`[Auto-Check] HyperPod stack ${record.stackName} does not exist, cleaning up record`);
    broadcast({
      type: 'hyperpod_creation_failed',
      status: 'error',
      message: `HyperPod stack no longer exists: ${record.stackName}`,
      clusterTag,
      stackName: record.stackName
    });
    manager.updateCreatingHyperPodStatus(clusterTag, 'COMPLETED');
  } else if (stackStatus.includes('FAILED') || stackStatus.includes('ROLLBACK')) {
    console.log(`[Auto-Check] HyperPod cluster ${clusterTag} creation failed: ${stackStatus}`);
    manager.removeHyperPodConfig(clusterTag);
    broadcast({
      type: 'hyperpod_creation_failed',
      status: 'error',
      message: `HyperPod creation failed: ${stackStatus}`,
      clusterTag,
      stackName: record.stackName
    });
    manager.updateCreatingHyperPodStatus(clusterTag, 'COMPLETED');
  } else if (record.phase === 'CREATING_STACK') {
    // stack 已提交，但进程在更新记录之前退出了
    manager.updateCreatingHyperPodStatus(clusterTag, { phase: 'WAITING_FOR_STACK' });
  }
}

async function registerCreatedCluster(clusterTag, record, { manager, broadcast }) {
  console.log(`[Auto-Check] HyperPod cluster ${clusterTag} creation completed, starting dependency configuration...`);

  // 立即更新状态，下一次轮询据此跳过
  manager.updateCreatingHyperPodStatus(clusterTag, {
    phase: 'CONFIGURING_DEPENDENCIES',
    dependencyConfigStartedAt: new Date().toISOString()
  });

  try {
    await manager.registerCompletedHyperPod(clusterTag, record.stackName);
    broadcast({
      type: 'hyperpod_creation_completed',
      status: 'success',
      message: `HyperPod cluster created successfully: ${record.stackName}`,
      clusterTag
    });
  } catch (error) {
    console.error(`[Auto-Check] Failed to configure dependencies for ${clusterTag}:`, error);
    broadcast({
      type: 'hyperpod_creation_completed',
      status: 'warning',
      message: `HyperPod cluster created, but dependency config failed: ${error.message}`,
      clusterTag
    });
  }

  // 无论成功失败都删除记录（集群已创建成功）
  manager.updateCreatingHyperPodStatus(clusterTag, 'COMPLETED');
}

module.exports = { checkCreatingHyperPodClusters };
