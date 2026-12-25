/**
 * Cluster available instance-types aggregation route.
 *
 * Extracted from index.js (Phase 3 wave N). Public route (ships); it contains an
 * inner release-sentinel-wrapped branch (one withheld instance-type source) that is
 * stripped in builds where that feature is withheld — leaving a valid if-without-else.
 * Zero injection: reads the cluster with listResources only. A failed query is an error, not an empty list.
 */

const express = require('express');
const router = express.Router();

router.get('/cluster/cluster-available-instance', async (req, res) => {
  try {
    const { listResources } = require('../utils/kubeResources');

    console.log('Fetching cluster available instance types...');

    // 初始化结果数据结构
    const result = {
      success: true,
      data: {
        hyperpod: [],
        eksNodeGroup: [],
        karpenter: [],
        karpenterHyperPod: []  // 新增：Karpenter HyperPod 实例类型
      }
    };

    // Karpenter 未安装时 nodepool 这类资源不存在，listResources 返回空数组
    const [nodes, nodePools] = await Promise.all([listResources(['nodes']), listResources(['nodepool'])]);

    // 1. 获取 HyperPod 实例类型
    // 过滤HyperPod节点并统计实例类型
    const hyperPodNodes = nodes.filter(node =>
      node.metadata.labels['sagemaker.amazonaws.com/compute-type'] === 'hyperpod'
    );

    const hyperPodTypeMap = new Map();
    hyperPodNodes.forEach(node => {
      const instanceType = node.metadata.labels['node.kubernetes.io/instance-type'];
      const instanceGroup = node.metadata.labels['sagemaker.amazonaws.com/instance-group-name'];

      if (instanceType && instanceType.startsWith('ml.')) {
        const key = `${instanceType}-${instanceGroup}`;
        if (!hyperPodTypeMap.has(key)) {
          hyperPodTypeMap.set(key, {
            type: instanceType,
            group: instanceGroup,
            count: 0
          });
        }
        hyperPodTypeMap.get(key).count++;
      }
    });

    result.data.hyperpod = Array.from(hyperPodTypeMap.values());
    console.log(`Found ${result.data.hyperpod.length} HyperPod instance types`);

    // 2. 获取 EKS NodeGroup 实例类型
    // 过滤EKS NodeGroup节点
    const eksNodes = nodes.filter(node =>
      node.metadata.labels['alpha.eksctl.io/nodegroup-name'] &&
      !node.metadata.labels['sagemaker.amazonaws.com/compute-type']
    );

    const eksTypeMap = new Map();
    eksNodes.forEach(node => {
      const instanceType = node.metadata.labels['node.kubernetes.io/instance-type'];
      const nodeGroup = node.metadata.labels['alpha.eksctl.io/nodegroup-name'];

      if (instanceType && !instanceType.startsWith('ml.')) {
        const key = `${instanceType}-${nodeGroup}`;
        if (!eksTypeMap.has(key)) {
          eksTypeMap.set(key, {
            type: instanceType,
            nodeGroup: nodeGroup,
            count: 0
          });
        }
        eksTypeMap.get(key).count++;
      }
    });

    result.data.eksNodeGroup = Array.from(eksTypeMap.values());
    console.log(`Found ${result.data.eksNodeGroup.length} EKS NodeGroup instance types`);

    // 3. 获取 Karpenter NodePool 实例类型（分离 EC2 和 HyperPod）
    // HyperpodNodeClass 整体取回再按名字匹配，不把 NodePool 里的 nodeClassRef.name 拼进命令：
    // 引用字段的内容不受 Kubernetes 校验
    const nodeClassByName = new Map();
    if (nodePools.some(np => np.spec?.template?.spec?.nodeClassRef?.kind === 'HyperpodNodeClass')) {
      (await listResources(['hyperpodnodeclass'])).forEach(nc => nodeClassByName.set(nc.metadata.name, nc));
    }

    nodePools.forEach(nodePool => {
      const nodePoolName = nodePool.metadata.name;
      const nodeClassRef = nodePool.spec?.template?.spec?.nodeClassRef;
      
      // 检查是否是 HyperpodNodeClass
      if (nodeClassRef?.kind === 'HyperpodNodeClass') {
        // 从 HyperpodNodeClass 的 status.instanceGroups 获取实例类型
        const statusInstanceGroups = nodeClassByName.get(nodeClassRef.name)?.status?.instanceGroups || [];
        statusInstanceGroups.forEach(ig => {
          const instanceTypes = ig.instanceTypes || [];
          instanceTypes.forEach(instanceType => {
            result.data.karpenterHyperPod.push({
              type: instanceType,
              nodePool: nodePoolName,
              available: true
            });
          });
        });
      }
    });

    console.log(`Found ${result.data.karpenter.length} Karpenter EC2 instance types`);
    console.log(`Found ${result.data.karpenterHyperPod.length} Karpenter HyperPod instance types`);

    // 只打印摘要，不打印完整 JSON
    console.log('Cluster available instance types fetched:', {
      hyperpod: result.data?.hyperpod?.length || 0,
      eksNodeGroup: result.data?.eksNodeGroup?.length || 0,
      karpenter: result.data?.karpenter?.length || 0,
      karpenterHyperPod: result.data?.karpenterHyperPod?.length || 0
    });
    res.json(result);

  } catch (error) {
    console.error('Error fetching cluster available instance types:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

module.exports = { router };
