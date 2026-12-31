/**
 * 所有已登记集群的实时资源总览，供 MCP 的 cluster_list_all 使用。
 *
 * agent 提交任务前要回答的问题都在这里：哪个集群有空闲卡、没有的话哪些实例组可以扩容（最近容易不容易
 * 拿到机器）、任务要用的存储在哪个集群上。每个集群并发查询，不切换活跃集群。
 *
 * 任何一项查询失败都写进该集群的 errors，不当成“没有资源”：Kubernetes 查不到时，有节点的组状态是 unknown。
 */
const path = require('path');
const ClusterManager = require('../clusterManager');
const { clusterStatusV2 } = require('../clusterStatusV2');
const { listNodeGroups } = require('../nodeGroupApiManager');
const { describeHyperPodCluster, getInstanceTypeInfo } = require('./awsHelpers');
const { neuronFamilyFor } = require('./accelerators');
const { runAws } = require('./awsCli');
const { listResources } = require('./kubeResources');
const kubectlContext = require('./kubectlContext');
const { PANEL_KUBECONFIG } = require('./kubeconfigPaths');

const DAY_MS = 24 * 60 * 60 * 1000;
const HISTORY_DAYS = 7;
const MAX_EVENTS = 1000;

const HYPERPOD_GROUP_LABEL = 'sagemaker.amazonaws.com/instance-group-name';

const messageOf = error => error?.error || error?.message || String(error);

/**
 * 实例组的加速器，没有时是 null。优先用机型规格：节点数为 0 的组也能知道扩容后得到什么。
 * 查不到规格时用节点上报的数量。
 */
function acceleratorOf(instanceType, info, members) {
  if (info.gpuCount > 0) {
    return {
      name: info.acceleratorName,
      memoryGiB: info.acceleratorMemoryMiB ? Math.round(info.acceleratorMemoryMiB / 1024) : null,
      unit: 'gpu',
      perNode: info.gpuCount
    };
  }
  if (info.neuronDeviceCount > 0) {
    const family = neuronFamilyFor(instanceType);
    return {
      name: info.acceleratorName,
      memoryGiB: null,
      unit: family ? 'neuroncore' : 'neurondevice',
      perNode: info.neuronDeviceCount * (family ? family.coresPerDevice / family.lnc : 1)
    };
  }
  const reporting = (members || []).find(node => node.totalGPU > 0);
  return reporting ? { name: null, memoryGiB: null, unit: reporting.acceleratorUnit, perNode: reporting.totalGPU } : null;
}

/**
 * 实例组的状态。0 有好几种含义，这里直接区分开，调用方不用从数字里猜。
 * @param {object} group
 * @param {{ current: number, target: number|null }} group.nodes
 * @param {object[]|null} members clusterStatusV2 里属于该组的节点；null 表示 Kubernetes 查询失败
 */
function stateOf({ nodes, accelerator }, members) {
  const expectsNodes = nodes.current > 0 || nodes.target > 0;
  if (members === null) return { state: expectsNodes ? 'unknown' : 'scaled_to_zero' };
  if (members.length === 0) return { state: expectsNodes ? 'provisioning' : 'scaled_to_zero' };

  const usable = members.filter(node => node.nodeReady && !node.unschedulable);
  if (usable.length === 0) return { state: 'unavailable', problem: 'No node is both Ready and schedulable' };
  if (!accelerator) return { state: 'available' };
  if (usable.every(node => node.totalGPU === 0)) {
    return { state: 'unavailable', problem: 'The nodes are Ready but report no accelerators; check the device plugin' };
  }
  return { state: accelerator.free > 0 ? 'available' : 'full' };
}

const sum = (items, field) => items.reduce((total, item) => total + item[field], 0);

function buildGroup({ name, kind, instanceType, availabilityZone, capacityType, target, current }, members, info) {
  const base = acceleratorOf(instanceType, info, members);
  const nodes = { current: current ?? (members || []).length, target: target ?? null };
  const accelerator = base && {
    ...base,
    free: members && sum(members, 'availableGPU'),
    total: members && sum(members, 'totalGPU'),
    maxFreePerNode: members && Math.max(0, ...members.map(node => node.availableGPU)),
    // 同一个等待中的 Pod 会算进每个合适的节点，所以取最大值，不求和
    pending: members && Math.max(0, ...members.map(node => node.pendingGPU))
  };
  const usedBy = (members || []).flatMap(node => node.acceleratorPods)
    .map(pod => ({ pod: `${pod.namespace}/${pod.name}`, count: pod.count, since: pod.createdAt }));
  return {
    name, kind, instanceType, availabilityZone, capacityType,
    ...stateOf({ nodes, accelerator }, members),
    nodes,
    ...(accelerator && { accelerator }),
    ...(usedBy.length > 0 && { usedBy })
  };
}

/** 登记的组和实际节点对上；不属于任何一组的节点按机型合并。 */
function groupNodes(groups, nodes) {
  const rest = new Set(nodes || []);
  const take = (belongs) => {
    if (nodes === null) return null;
    const members = nodes.filter(belongs);
    members.forEach(node => rest.delete(node));
    return members;
  };
  const known = (groups?.hyperPodInstanceGroups || []).map(group => ({
    group: { ...group, kind: 'hyperpod', current: group.currentCount, target: group.targetCount },
    members: take(node => node.labels[HYPERPOD_GROUP_LABEL] === group.name)
  }));
  const byType = Map.groupBy(rest, node => node.instanceType);
  return [...known, ...[...byType].map(([instanceType, members]) => ({
    group: {
      name: null,
      kind: 'other',
      instanceType,
      availabilityZone: [...new Set(members.map(node => node.labels['topology.kubernetes.io/zone']).filter(Boolean))].join(','),
      capacityType: null
    },
    members
  }))];
}

/**
 * 每个实例组最近几天要机器的结果：成功几次、失败几次（附最近一次的原因）、Spot 被回收几次。
 * 用来判断扩容能不能拿到机器，以及现有的 Spot 节点稳不稳。
 * @returns {Promise<Map<string, object>>} 实例组名 → 记录；没有事件的组不在里面
 */
async function launchHistory(clusterName, region, now = Date.now()) {
  // 只有 Continuous 模式的集群有事件记录
  if ((await describeHyperPodCluster(clusterName, region)).NodeProvisioningMode !== 'Continuous') return new Map();

  const since = new Date(now - HISTORY_DAYS * DAY_MS).toISOString();
  const { Events: events = [], NextToken: more } = JSON.parse(await runAws([
    'sagemaker', 'list-cluster-events', '--cluster-name', clusterName, '--region', region,
    '--resource-type', 'Instance', '--event-time-after', since,
    '--sort-by', 'EventTime', '--sort-order', 'Descending', '--max-items', String(MAX_EVENTS), '--output', 'json'
  ], { timeout: 30000 }));

  // 事件从新到旧；没有取完时，次数只覆盖取到的这一段
  const from = more ? events.at(-1).EventTime : since;
  const result = new Map();
  for (const [group, list] of Map.groupBy(events, event => event.InstanceGroupName)) {
    const matching = pattern => list.filter(event => pattern.test(event.Description || ''));
    const launched = matching(/ successfully provisioned /);
    const failed = matching(/^Failed to provision EC2 Instance/);
    const reclaimed = matching(/spot capacity reclamation/i);
    if (launched.length + failed.length + reclaimed.length === 0) continue;
    result.set(group, {
      since: from,
      launched: launched.length,
      launchFailed: failed.length,
      spotReclaimed: reclaimed.length,
      ...(launched[0] && { lastLaunchedAt: launched[0].EventTime }),
      ...(reclaimed[0] && { lastReclaimedAt: reclaimed[0].EventTime }),
      ...(failed[0] && { lastFailure: { at: failed[0].EventTime, eventId: failed[0].EventId } })
    });
  }

  // 列表里没有失败原因，要逐个查详情
  await Promise.all([...result.values()].filter(entry => entry.lastFailure).map(async ({ lastFailure }) => {
    const detail = JSON.parse(await runAws([
      'sagemaker', 'describe-cluster-event', '--cluster-name', clusterName, '--region', region,
      '--event-id', lastFailure.eventId, '--output', 'json'
    ], { timeout: 30000 }));
    delete lastFailure.eventId;
    lastFailure.reason = detail.EventDetails?.EventDetails?.EventMetadata?.Instance?.FailureMessage || null;
  }));
  return result;
}

/** Mountpoint 的挂载选项：`region us-west-2`、`region=us-west-2`、`--region us-west-2` 是同一个意思 */
const mountOption = (options, name) => {
  const pattern = new RegExp(`^(?:--)?${name}[ =](.+)$`);
  return options.map(option => pattern.exec(option)?.[1].trim()).find(Boolean) || null;
};

/** 所有命名空间里可以跨节点共享的存储（S3、FSx）。EBS 卷只能在单个可用区使用，不列出。 */
function sharedStorage(volumes, clusterRegion) {
  return volumes.filter(volume => volume.status?.phase === 'Bound' && volume.spec.csi).flatMap(({ spec }) => {
    const { driver, volumeHandle, volumeAttributes = {} } = spec.csi;
    const options = spec.mountOptions || [];
    let storage;
    if (driver === 's3.csi.aws.com') {
      const prefix = mountOption(options, 'prefix');
      storage = { type: 's3', source: `s3://${volumeAttributes.bucketName}/${prefix || ''}`, region: mountOption(options, 'region') };
    } else if (driver === 'fsx.csi.aws.com') {
      storage = { type: 'fsx', source: volumeHandle, region: /\.fsx\.([a-z0-9-]+)\./.exec(volumeAttributes.dnsname)?.[1] || null };
    } else {
      return [];
    }
    return [{
      claim: `${spec.claimRef.namespace}/${spec.claimRef.name}`,
      ...storage,
      crossRegion: storage.region && storage.region !== clusterRegion,
      readOnly: (spec.accessModes || []).every(mode => mode === 'ReadOnlyMany') || options.some(option => /^(--)?read-only$/.test(option))
    }];
  });
}

async function overviewOf(clusterManager, clusterInfo) {
  const { clusterTag, region } = clusterInfo;
  const errors = {};
  const attempt = (name, promise) => promise.catch(error => { errors[name] = messageOf(error); return null; });

  const hyperPodName = clusterInfo.hyperPodCluster?.ClusterName || null;
  const [status, groups, volumes, history] = await Promise.all([
    attempt('kubernetes', clusterStatusV2.getClusterStatus(true)),
    attempt('nodeGroups', listNodeGroups(clusterManager, clusterTag, clusterInfo)),
    attempt('storage', listResources(['pv'], { timeout: 15000 })),
    hyperPodName && attempt('launchHistory', launchHistory(hyperPodName, region))
  ]);

  const grouped = groupNodes(groups, status && status.nodes);
  const instanceTypes = [...new Set(grouped.map(({ group }) => group.instanceType))];
  // EKS 节点组可以列出多个机型，规格以第一个为准
  const infos = Object.fromEntries(await Promise.all(instanceTypes.map(async type =>
    [type, await getInstanceTypeInfo(type.split(',')[0], region)])));
  const unknownTypes = instanceTypes.filter(type => infos[type].vCPUs === 0);
  if (unknownTypes.length > 0) errors.instanceTypes = `Cannot look up the accelerators of ${unknownTypes.join(', ')}`;

  const nodeGroup = new Map(grouped.flatMap(({ group, members }) =>
    (members || []).map(node => [node.nodeName, group.name || group.instanceType])));
  const { context } = kubectlContext.resolveClusterTarget(clusterTag);
  return {
    clusterTag,
    region,
    hyperPodCluster: hyperPodName,
    kubectl: `kubectl --kubeconfig ~/.kube/${path.basename(PANEL_KUBECONFIG)} --context ${context}`,
    groups: grouped.map(({ group, members }) => {
      const launches = group.kind === 'hyperpod' && history?.get(group.name);
      return { ...buildGroup(group, members, infos[group.instanceType]), ...(launches && { launchHistory: launches }) };
    }),
    pendingPods: status && status.pendingAcceleratorPods.map(({ namespace, name, createdAt, fitsNodes, ...requests }) => ({
      pod: `${namespace}/${name}`,
      since: createdAt,
      ...Object.fromEntries(Object.entries(requests).filter(([, count]) => count > 0)),
      fitsGroups: [...new Set(fitsNodes.map(node => nodeGroup.get(node)))]
    })),
    storage: volumes && sharedStorage(volumes, region),
    ...(Object.keys(errors).length > 0 && { errors })
  };
}

async function getClusterOverview() {
  const clusterManager = new ClusterManager();
  const clusters = await Promise.all(clusterManager.getAllClusters().map(info =>
    kubectlContext.runWithCluster(info.clusterTag, () => overviewOf(clusterManager, info)
      .catch(error => ({ clusterTag: info.clusterTag, region: info.region, errors: { cluster: messageOf(error) } })))));
  return { success: true, activeCluster: clusterManager.getActiveCluster(), clusters };
}

module.exports = { getClusterOverview, launchHistory, sharedStorage };
