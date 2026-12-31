const { runKubectl } = require('./utils/kubectl');
const kubectlContext = require('./utils/kubectlContext');

// 加速器计数（GPU 卡数 / logical NeuronCore 数），与 HyperPod 推理部署页共用
const { nodeAccelerator, podAcceleratorRequests } = require('./utils/accelerators');

// nodeAffinity 的运算符，语义同 Kubernetes：节点没有这个标签时，只有 NotIn 和 DoesNotExist 成立
const NODE_OPERATORS = {
  In: (value, values) => values.includes(value),
  NotIn: (value, values) => !values.includes(value),
  Exists: value => value !== undefined,
  DoesNotExist: value => value === undefined,
  Gt: (value, values) => Number(value) > Number(values[0]),
  Lt: (value, values) => Number(value) < Number(values[0])
};

const matchesRequirements = (requirements, fields) => (requirements || []).every(
  ({ key, operator, values }) => NODE_OPERATORS[operator](fields[key], values)
);

/** Pod 能否调度到这个节点：nodeSelector 全部满足，且必须满足的 nodeAffinity 至少命中一个 term */
const matchesNode = (pod, node) => {
  const labels = node.metadata.labels || {};
  if (!Object.entries(pod.nodeSelector || {}).every(([k, v]) => labels[k] === v)) return false;
  return !pod.nodeSelectorTerms || pod.nodeSelectorTerms.some(term =>
    matchesRequirements(term.matchExpressions, labels) &&
    matchesRequirements(term.matchFields, { 'metadata.name': node.metadata.name })
  );
};

/**
 * 集群状态服务 V2 - 优化版本
 * 主要改进：
 * 1. 批量查询：只调用 2 次 kubectl（nodes + pods），而非每节点多次
 * 2. 内存计算：在内存中计算每个节点的 GPU 使用情况
 * 3. 添加超时机制
 * 4. 实现缓存策略
 * 5. 更好的错误处理
 */

class ClusterStatusV2 {
  constructor() {
    // 集群 context → { data, timestamp }。每个集群一份：agent 查询其他集群时不会挤掉页面正在用的
    this.cache = new Map();
    this.ttl = 30000; // 30秒缓存
    this.defaultTimeout = 30000; // 30秒默认超时
  }

  /**
   * 带超时的kubectl执行函数
   *
   * 2026-09-20：实现搬到 `utils/kubectl.js`，这里只是保留方法名的薄壳。
   * 这一改同时修掉两件事（D3）：maxBuffer 从 10 MiB 提到与其它路径一致的 64 MiB
   * （同一份 `get pods -A -o json` 原先只在这条路径上 ENOBUFS），以及补上在飞去重
   * ——缓存过期瞬间多个标签页并发进来，原先每个都独立跑一次 kubectl。
   * 另外 reject 的不再是普通对象而是 Error，上层 `error.message` 不再是 undefined（D5）。
   */
  executeKubectlWithTimeout(command, timeout = this.defaultTimeout, context) {
    return runKubectl(command, { timeout, trim: true, dedup: true, context });
  }

  /**
   * 精简 Pod 数据，只保留计算 GPU 使用所需的字段
   * 可将数据量从 ~1MB 减少到 ~12KB
   */
  minimizePodData(pods) {
    return pods.map(pod => ({
      name: pod.metadata?.name,
      namespace: pod.metadata?.namespace,
      createdAt: pod.metadata?.creationTimestamp,
      nodeName: pod.spec?.nodeName,
      phase: pod.status?.phase,
      nodeSelector: pod.spec?.nodeSelector,
      nodeSelectorTerms: pod.spec?.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms,
      ...podAcceleratorRequests(pod.spec)
    }));
  }

  /**
   * 从 pod.spec 计算 GPU 请求数
   */
  getPodGPURequestFromSpec(spec) {
    if (!spec?.containers) return 0;
    return spec.containers.reduce((sum, container) => {
      const gpuRequest = container.resources?.requests?.['nvidia.com/gpu'];
      return sum + (parseInt(gpuRequest) || 0);
    }, 0);
  }

  /**
   * 计算 Pod 的 GPU 请求数（兼容精简后的数据）
   */
  getPodGPURequest(pod) {
    // 支持精简后的数据格式
    if (pod.gpuRequest !== undefined) return pod.gpuRequest;
    return this.getPodGPURequestFromSpec(pod.spec);
  }

  /**
   * 批量获取所有节点的 GPU 信息（优化版本）
   * 只需要传入已获取的 nodes 和 pods 数据，在内存中计算
   */
  getAllNodesGPUInfoBatch(nodes, allPods, hyperPodCapacityTypeMap = {}) {
    console.log(`Processing GPU info for ${nodes.length} nodes (batch mode)...`);
    
    // 按节点名分组 Pod（使用精简后的 pod.nodeName）
    const podsByNode = {};
    const pendingPods = [];
    
    for (const pod of allPods) {
      const nodeName = pod.nodeName;
      if (nodeName) {
        if (!podsByNode[nodeName]) podsByNode[nodeName] = [];
        podsByNode[nodeName].push(pod);
      } else if (pod.phase === 'Pending') {
        pendingPods.push(pod);
      }
    }

    // 处理每个节点
    return nodes.map(node => {
      const nodeName = node.metadata.name;
      const labels = node.metadata?.labels || {};
      const nodeReady = node.status?.conditions?.find(c => c.type === 'Ready')?.status === 'True';
      const unschedulable = node.spec?.unschedulable === true;
      
      const instanceType = labels['node.kubernetes.io/instance-type'] || 
                          labels['beta.kubernetes.io/instance-type'] || 'Unknown';
      
      // HyperPod capacity type
      let capacityType = null;
      if (labels['sagemaker.amazonaws.com/compute-type'] === 'hyperpod') {
        const igName = labels['sagemaker.amazonaws.com/instance-group-name'];
        if (igName && hyperPodCapacityTypeMap[igName]) {
          capacityType = hyperPodCapacityTypeMap[igName];
        }
      }

      // 加速器容量（从 node 对象直接获取）。字段名沿用 *GPU，Neuron 节点里存的是 logical NeuronCore 数
      const accelerator = nodeAccelerator(node, instanceType);
      const totalGPU = accelerator.total;
      const allocatableGPU = accelerator.allocatable;

      // 计算已使用量（排除 Succeeded/Failed，使用精简后的 pod.phase）
      const acceleratorPods = (podsByNode[nodeName] || [])
        .filter(pod => !['Succeeded', 'Failed'].includes(pod.phase))
        .map(pod => ({ namespace: pod.namespace, name: pod.name, count: accelerator.podRequest(pod), createdAt: pod.createdAt }))
        .filter(pod => pod.count > 0);
      const usedGPU = acceleratorPods.reduce((sum, pod) => sum + pod.count, 0);

      // 计算 Pending 请求量：只算可能调度到本节点的 Pod。没有请求量这个条件，CPU 节点也会显示待调度的 GPU
      const pendingGPU = pendingPods
        .filter(pod => matchesNode(pod, node) && accelerator.podRequest(pod) <= allocatableGPU)
        .reduce((sum, pod) => sum + accelerator.podRequest(pod), 0);

      return {
        nodeName,
        instanceType,
        labels,
        capacityType,
        acceleratorUnit: accelerator.unit,
        lnc: accelerator.lnc,
        totalGPU,
        usedGPU,
        // 未就绪和已封锁的节点接不了新 Pod，空着的卡不算可用
        availableGPU: nodeReady && !unschedulable ? Math.max(0, allocatableGPU - usedGPU) : 0,
        allocatableGPU,
        pendingGPU,
        acceleratorPods, // 正在占用加速器的 Pod，count 的单位同上
        nodeReady,
        unschedulable,
        fetchTime: Date.now()
      };
    });
  }

  /**
   * 等待调度、且请求了加速器的 Pod。fitsNodes 是满足它的 nodeSelector / nodeAffinity、整机也放得下它的节点；
   * 为空说明现有节点都不合适，等别的 Pod 结束也排不上。
   */
  getPendingAcceleratorPods(nodes, allPods) {
    const targets = nodes.map(node => {
      const labels = node.metadata?.labels || {};
      return { node, accelerator: nodeAccelerator(node, labels['node.kubernetes.io/instance-type'] || 'Unknown') };
    });
    return allPods
      .filter(pod => !pod.nodeName && pod.phase === 'Pending' &&
        pod.gpuRequest + pod.neuronDeviceRequest + pod.neuronCoreRequest > 0)
      .map(pod => ({
        namespace: pod.namespace,
        name: pod.name,
        createdAt: pod.createdAt,
        gpus: pod.gpuRequest,
        neuronDevices: pod.neuronDeviceRequest,
        neuronCores: pod.neuronCoreRequest,
        fitsNodes: targets
          .filter(({ node, accelerator }) => matchesNode(pod, node) &&
            accelerator.podRequest(pod) > 0 && accelerator.podRequest(pod) <= accelerator.allocatable)
          .map(({ node }) => node.metadata.name)
      }));
  }

  /**
   * 集群级的 Neuron 待调度量，按 (unit, lnc) 分组。GPU 的集群级待调度量仍由 /api/pending-gpus 提供。
   * 待调度 Pod 还没有节点，按 nodeSelector 和 nodeAffinity 匹配到的第一个 Neuron 节点的计数方式折算；
   * 匹配不到 Neuron 节点的 Pod 不计入。
   */
  getNeuronPendingBatch(nodes, allPods) {
    const neuronNodes = nodes
      .map(node => {
        const labels = node.metadata?.labels || {};
        const instanceType = labels['node.kubernetes.io/instance-type'] ||
                            labels['beta.kubernetes.io/instance-type'] || 'Unknown';
        return { node, accelerator: nodeAccelerator(node, instanceType) };
      })
      .filter(({ accelerator }) => accelerator.unit === 'neuroncore' || accelerator.unit === 'neurondevice');

    const groups = [];
    for (const pod of allPods) {
      if (pod.nodeName || pod.phase !== 'Pending') continue;
      if (pod.neuronDeviceRequest === 0 && pod.neuronCoreRequest === 0) continue;
      const target = neuronNodes.find(({ node }) => matchesNode(pod, node));
      if (!target) continue;
      const { unit, lnc } = target.accelerator;
      let group = groups.find(g => g.unit === unit && g.lnc === lnc);
      if (!group) {
        group = { unit, lnc, pending: 0 };
        groups.push(group);
      }
      group.pending += target.accelerator.podRequest(pod);
    }
    return groups;
  }

  /**
   * 集群级的待调度 GPU 数，覆盖全部命名空间。已经分到节点、正在拉镜像的 Pod 也处于 Pending，
   * 它占的卡已计入该节点的已用量，这里不再算
   */
  async getPendingGPUs() {
    const output = await this.executeKubectlWithTimeout('get pods -A --field-selector status.phase=Pending -o json');
    return this.minimizePodData(JSON.parse(output).items)
      .filter(pod => !pod.nodeName)
      .reduce((sum, pod) => sum + pod.gpuRequest, 0);
  }


  /**
   * 检查缓存是否有效
   */
  isCacheValid(context = kubectlContext.resolveActiveContext()) {
    const entry = this.cache.get(context);
    return Boolean(entry && (Date.now() - entry.timestamp) < this.ttl);
  }

  /**
   * 更新缓存
   */
  updateCache(data, context, generation, previous) {
    // 查询期间缓存被清除，或另一个请求已写入更新的结果：不写回旧结果
    if (this.cache !== generation || generation.get(context) !== previous) return;
    generation.set(context, { data: { ...data, cached: false }, timestamp: Date.now() });
  }

  /**
   * 获取缓存数据
   */
  getCachedData(context) {
    return { ...this.cache.get(context).data, cached: true };
  }

  /**
   * 清除缓存
   */
  clearCache() {
    this.cache = new Map();
    console.log('Cluster status cache cleared');
  }

  /**
   * 获取 HyperPod 实例组的 Capacity Type 映射
   */
  async getHyperPodCapacityTypeMap(clusterTag) {
    try {
      const ClusterManager = require('./clusterManager');
      const AWSHelpers = require('./utils/awsHelpers');
      const fs = require('fs');
      const path = require('path');
      
      const clusterManager = new ClusterManager();
      const activeClusterName = clusterTag;
      
      if (!activeClusterName) {
        return {};
      }

      // 从 metadata 获取 HyperPod 集群信息
      const metadataDir = clusterManager.getClusterMetadataDir(activeClusterName);
      const clusterInfoPath = path.join(metadataDir, 'cluster_info.json');
      
      if (!fs.existsSync(clusterInfoPath)) {
        return {};
      }

      const clusterInfo = JSON.parse(fs.readFileSync(clusterInfoPath, 'utf8'));
      
      if (!clusterInfo.hyperPodCluster) {
        return {};
      }

      const hpClusterName = clusterInfo.hyperPodCluster.ClusterName;
      // 运维路径:优先使用该(活跃)集群自身的 region,主机 region 仅作兜底
      const { getEffectiveRegion } = require('./utils/regionResolver');
      const region = clusterInfo.region || getEffectiveRegion(activeClusterName);
      
      // 获取最新的 HyperPod 集群状态
      const hpData = await AWSHelpers.describeHyperPodCluster(hpClusterName, region);
      
      // 构建 instance group name -> capacity type 的映射
      const capacityTypeMap = {};
      for (const ig of hpData.InstanceGroups || []) {
        const capacityType = ig.CapacityRequirements?.Spot ? 'spot' : 'on-demand';
        capacityTypeMap[ig.InstanceGroupName] = capacityType;
      }
      
      console.log('HyperPod capacity type map:', capacityTypeMap);
      return capacityTypeMap;
    } catch (error) {
      console.warn('Failed to get HyperPod capacity type map:', error.message);
      return {};
    }
  }

  /**
   * 主要的集群状态获取方法（优化版：只调用 2 次 kubectl）
   */
  async getClusterStatus(forceRefresh = false) {
    const startTime = Date.now();

    try {
      const target = kubectlContext.resolveClusterTarget();
      if (!forceRefresh && this.isCacheValid(target.context)) {
        console.log('Returning cached cluster status');
        return this.getCachedData(target.context);
      }
      const generation = this.cache;
      const previous = generation.get(target.context);
      console.log('Fetching fresh cluster status (batch mode)...');
      
      // 并行获取所有节点和所有 Pod（只调用 2 次 kubectl）
      const [nodesOutput, podsOutput] = await Promise.all([
        this.executeKubectlWithTimeout('get nodes -o json', 15000, target.context),
        this.executeKubectlWithTimeout('get pods -A -o json', 15000, target.context)
      ]);
      
      const nodesData = JSON.parse(nodesOutput);
      const podsData = JSON.parse(podsOutput);
      
      // 立即精简 Pod 数据，释放内存（~1MB → ~12KB）
      const minimizedPods = this.minimizePodData(podsData.items || []);
      
      if (!nodesData.items || nodesData.items.length === 0) {
        // kubectl 成功返回、集群里确实没有节点（不可达会在上面抛错）。和非空结果一样入缓存，
        // 否则刚建好的空集群上每个请求都要重新打两次 kubectl。
        console.log('No nodes found in cluster, returning empty result');
        const emptyResult = { nodes: [], pendingAcceleratorPods: this.getPendingAcceleratorPods([], minimizedPods), fetchTime: Date.now() - startTime, timestamp: Date.now(), nodeCount: 0, version: 'v2-batch' };
        this.updateCache(emptyResult, target.context, generation, previous);
        return emptyResult;
      }

      // 获取 HyperPod capacity type 映射
      const hyperPodCapacityTypeMap = await this.getHyperPodCapacityTypeMap(target.clusterTag);

      // 在内存中计算所有节点的 GPU 信息（无额外 kubectl 调用）
      const gpuUsage = this.getAllNodesGPUInfoBatch(
        nodesData.items, 
        minimizedPods, 
        hyperPodCapacityTypeMap
      );
      
      const fetchTime = Date.now() - startTime;
      const result = {
        nodes: gpuUsage,
        neuronPending: this.getNeuronPendingBatch(nodesData.items, minimizedPods),
        pendingAcceleratorPods: this.getPendingAcceleratorPods(nodesData.items, minimizedPods),
        fetchTime,
        timestamp: Date.now(),
        nodeCount: gpuUsage.length,
        version: 'v2-batch'
      };
      
      // 更新缓存
      this.updateCache(result, target.context, generation, previous);
      
      console.log(`Cluster status V2 (batch) fetched in ${fetchTime}ms: ${gpuUsage.length} nodes`);
      return result;
      
    } catch (error) {
      console.error('Cluster status V2 error:', error);
      throw {
        error: error.message || 'Failed to fetch cluster status',
        timestamp: Date.now(),
        fetchTime: Date.now() - startTime,
        version: 'v2-batch'
      };
    }
  }

  /**
   * 获取集群统计信息（使用已有数据，无额外 kubectl 调用）
   * 注意：allPods 应该是精简后的数据格式
   */
  getClusterStats(nodes, allPods = []) {
    // 计算节点相关的统计
    const nodeStats = nodes.reduce((stats, node) => ({
      totalNodes: stats.totalNodes + 1,
      readyNodes: stats.readyNodes + (node.nodeReady ? 1 : 0),
      totalGPUs: stats.totalGPUs + node.totalGPU,
      usedGPUs: stats.usedGPUs + node.usedGPU,
      availableGPUs: stats.availableGPUs + node.availableGPU,
      allocatableGPUs: stats.allocatableGPUs + node.allocatableGPU,
      errorNodes: stats.errorNodes + (node.error ? 1 : 0)
    }), {
      totalNodes: 0,
      readyNodes: 0,
      totalGPUs: 0,
      usedGPUs: 0,
      availableGPUs: 0,
      allocatableGPUs: 0,
      errorNodes: 0
    });

    // 计算全局 Pending GPU（使用精简后的 pod.phase）
    const pendingGPUs = allPods
      .filter(pod => pod.phase === 'Pending')
      .reduce((sum, pod) => sum + this.getPodGPURequest(pod), 0);

    return {
      ...nodeStats,
      pendingGPUs
    };
  }
}

// 创建单例实例
const clusterStatusV2 = new ClusterStatusV2();

// Express路由处理函数
const handleClusterStatusV2 = async (req, res) => {
  try {
    const forceRefresh = req.query.force === 'true';
    const result = await clusterStatusV2.getClusterStatus(forceRefresh);
    res.json(result);
  } catch (error) {
    console.error('Cluster status API error:', error);
    res.status(500).json(error);
  }
};

// 集群级待调度 GPU 数的路由处理函数
const handlePendingGPUs = async (req, res) => {
  try {
    res.json({ pendingGPUs: await clusterStatusV2.getPendingGPUs() });
  } catch (error) {
    console.error('Error fetching pending GPUs:', error);
    res.status(500).json({ error: error.message, pendingGPUs: 0 });
  }
};

// 清除缓存的路由处理函数
const handleClearCache = (req, res) => {
  clusterStatusV2.clearCache();
  res.json({ 
    success: true, 
    message: 'Cluster status cache cleared',
    timestamp: Date.now()
  });
};


// 获取缓存状态的路由处理函数
const handleCacheStatus = (req, res) => {
  const { timestamp = 0 } = clusterStatusV2.cache.get(kubectlContext.resolveActiveContext()) || {};
  res.json({
    cached: clusterStatusV2.isCacheValid(),
    timestamp,
    ttl: clusterStatusV2.ttl,
    age: Date.now() - timestamp
  });
};

module.exports = {
  ClusterStatusV2,
  clusterStatusV2,
  handleClusterStatusV2,
  handlePendingGPUs,
  handleClearCache,
  handleCacheStatus,
};
