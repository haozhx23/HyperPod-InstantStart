/**
 * HyperPod Inference — 集群能力采集（GET /api/hpi/capabilities，PLAN.md §5.1）.
 *
 * `gatherFacts()` 只读采集：活跃集群名 / region、inference add-on 版本与组件、节点与空闲加速器、
 * 集群模型存储（S3 CSI 存储）的 bucket、保留实例配置（模型目录由 /hpi/s3/folders 按层浏览）。`toCapabilities(facts)` 生成对外的响应。
 * 最近一次 facts 缓存在内存里，供纯计算的 render 使用（render 本身不碰集群）。
 *
 * 命令边界：kubectl 走 utils/kubectl.js 的 runKubectl()；aws 用 argv 形式的 execFile
 * （程序名字面量 'aws'，每条都带 --region，见 awsRegionFlag.test.js）。
 * 各项采集互不依赖，单项失败记进 `notices`（带来源），不吞、不伪装成空集群。
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { runKubectl } = require('../kubectl');
const kubectlContext = require('../kubectlContext');
const { getEffectiveRegion } = require('../regionResolver');
const MetadataUtils = require('../metadataUtils');
const rules = require('./servingRules');
const { nodeAccelerator, podAcceleratorRequests } = require('../accelerators');

const ADDON_NAME = 'amazon-sagemaker-hyperpod-inference';
// 宿主机直接运行面板（3299 开发实例）时没有容器挂载点，读工作机上的同一个文件

function awsJson(args, { timeout = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile('aws', [...args, '--output', 'json'], { timeout, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const e = new Error(`aws ${args.slice(0, 2).join(' ')} failed: ${(stderr || error.message).trim()}`);
        e.stderr = stderr;
        reject(e);
        return;
      }
      try {
        resolve(stdout.trim() ? JSON.parse(stdout) : {});
      } catch (parseErr) {
        reject(new Error(`aws ${args.slice(0, 2).join(' ')} returned invalid JSON: ${parseErr.message}`));
      }
    });
  });
}

const parseQuantity = (v) => {
  const n = parseInt(String(v || '0'), 10);
  return Number.isFinite(n) ? n : 0;
};

/** 读取 managed_clusters_info/<tag>/hpi/settings.json 的 reservedInstanceTypes（文件不存在 = 没有保留实例）。 */
function readReserved(clusterDir) {
  const file = path.join(clusterDir, 'hpi', 'settings.json');
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error(`Cannot read ${file}: ${error.message}`);
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${error.message}`);
  }
  const r = data && data.reservedInstanceTypes;
  if (r === undefined) return {};
  if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error(`${file}: reservedInstanceTypes must be an object { "<type>": "<reason>" }`);
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, String(v || 'reserved')]));
}

/**
 * 节点 + 各节点已被 pod 申请的加速器 → 每节点空闲量。计数单位见 utils/accelerators.js：
 * GPU 节点按卡数，Neuron 节点按 logical NeuronCore 数（= tensor parallel size 的单位）。
 * 字段名沿用 gpus / freeGpus，acceleratorUnit / lnc / perDevice 标明单位。
 */
async function readNodes(groupCapacity, context) {
  const [nodesRaw, podsRaw] = await Promise.all([
    runKubectl(['get', 'nodes', '-o', 'json'], { timeout: 30000, dedup: true, context }),
    runKubectl(['get', 'pods', '-A', '-o', 'json', '--field-selector=status.phase!=Succeeded,status.phase!=Failed'], { timeout: 45000, dedup: true, context }),
  ]);
  // 每个 pod 的请求量按所在节点的单位折算后才能相加，这里先存原始请求；init 容器取最大的一个
  const podsByNode = {};
  for (const pod of JSON.parse(podsRaw).items || []) {
    const node = pod.spec && pod.spec.nodeName;
    if (!node) continue;
    (podsByNode[node] = podsByNode[node] || []).push({
      main: podAcceleratorRequests(pod.spec),
      init: (pod.spec.initContainers || []).map((c) => podAcceleratorRequests({ containers: [c] })),
    });
  }
  return (JSON.parse(nodesRaw).items || []).map((n) => {
    const labels = n.metadata.labels || {};
    const alloc = (n.status && n.status.allocatable) || {};
    const type = labels['node.kubernetes.io/instance-type'] || labels['beta.kubernetes.io/instance-type'] || 'unknown';
    const accel = nodeAccelerator(n, type);
    const gpus = accel.allocatable;
    const used = (podsByNode[n.metadata.name] || [])
      .reduce((s, p) => s + Math.max(accel.podRequest(p.main), ...p.init.map(accel.podRequest)), 0);
    const group = labels['sagemaker.amazonaws.com/instance-group-name'] || null;
    const capLabel = (labels['karpenter.sh/capacity-type'] || labels['eks.amazonaws.com/capacityType'] || '').toLowerCase();
    const capacityType = (group && groupCapacity[group]) || (capLabel === 'spot' ? 'spot' : 'on-demand');
    const ready = ((n.status && n.status.conditions) || []).some((c) => c.type === 'Ready' && c.status === 'True');
    const schedulable = !n.spec.unschedulable && ready;
    return {
      name: n.metadata.name,
      type,
      group,
      gpus,
      freeGpus: schedulable ? Math.max(0, gpus - used) : 0,
      acceleratorUnit: accel.unit,
      lnc: accel.lnc,
      perDevice: accel.perDevice,
      efa: parseQuantity(alloc['vpc.amazonaws.com/efa']),
      az: labels['topology.kubernetes.io/zone'] || null,
      capacityType,
      schedulable,
    };
  });
}

/** HyperPod 实例组的容量类型（Spot / Training plan / On-demand），按实例组名。 */
async function readGroupCapacity(hpClusterName, region) {
  if (!hpClusterName) return {};
  const data = await awsJson(['sagemaker', 'describe-cluster', '--cluster-name', hpClusterName, '--region', region]);
  const out = {};
  for (const g of data.InstanceGroups || []) {
    out[g.InstanceGroupName] = g.CapacityRequirements && g.CapacityRequirements.Spot ? 'spot' : g.TrainingPlanArn ? 'training-plan' : 'on-demand';
  }
  return out;
}

async function readAddon(eksName, region) {
  const data = await awsJson(['eks', 'describe-addon', '--cluster-name', eksName, '--addon-name', ADDON_NAME, '--region', region]);
  const a = data.addon || {};
  let config = {};
  if (a.configurationValues) {
    try {
      config = JSON.parse(a.configurationValues);
    } catch {
      config = {};
    }
  }
  return {
    name: ADDON_NAME,
    version: a.addonVersion || null,
    status: a.status || null,
    health: (a.health && a.health.issues) || [],
    config,
  };
}

async function readOperatorVersion(context) {
  const raw = await runKubectl(['get', 'deploy', '-n', 'hyperpod-inference-system', '-o', 'json'], { timeout: 20000, dedup: true, context });
  for (const d of JSON.parse(raw).items || []) {
    for (const c of (d.spec.template.spec.containers || [])) {
      const m = /\/hyperpod-inference-operator:(v[\w.-]+)$/.exec(c.image || '');
      if (m) return m[1];
    }
  }
  return null;
}

async function readGateways(context) {
  try {
    const raw = await runKubectl(['get', 'inferencegatewayconfigs.inference.sagemaker.aws.amazon.com', '-A', '-o', 'json'], { timeout: 20000, dedup: true, context });
    return (JSON.parse(raw).items || []).map((g) => ({
      namespace: g.metadata.namespace,
      name: g.metadata.name,
      globalRouting: !!(g.spec && g.spec.globalRouting && g.spec.globalRouting.enabled),
      models: ((g.spec && g.spec.schedulers) || []).map((s) => s.modelName).filter(Boolean),
    }));
  } catch (error) {
    if (error.isResourceTypeNotFound) return [];
    throw error;
  }
}

/**
 * HyperPod Karpenter 能按需拉起的 ml.* 机型：{ <instanceType>: [<NodePool>, ...] }。
 * NodePool 的 nodeClassRef 指向 HyperpodNodeClass，机型取自 HyperpodNodeClass 的 status.instanceGroups[].instanceTypes
 * （与 routes/availableInstance.js 的 karpenterHyperPod 同一口径）。没装 Karpenter（CRD 不存在）返回 {}。
 */
async function readKarpenterTypes(context) {
  let pools;
  let classes;
  try {
    [pools, classes] = await Promise.all([
      runKubectl(['get', 'nodepool', '-o', 'json'], { timeout: 20000, dedup: true, context }),
      runKubectl(['get', 'hyperpodnodeclass', '-o', 'json'], { timeout: 20000, dedup: true, context }),
    ]);
  } catch (error) {
    if (error.isResourceTypeNotFound) return {};
    throw error;
  }
  const typesByClass = {};
  for (const nc of JSON.parse(classes).items || []) {
    typesByClass[nc.metadata.name] = ((nc.status && nc.status.instanceGroups) || []).flatMap((ig) => ig.instanceTypes || []);
  }
  const out = {};
  for (const np of JSON.parse(pools).items || []) {
    const ref = np.spec && np.spec.template && np.spec.template.spec && np.spec.template.spec.nodeClassRef;
    if (!ref || ref.kind !== 'HyperpodNodeClass') continue;
    for (const t of typesByClass[ref.name] || []) {
      if (!String(t).startsWith('ml.')) continue;
      out[t] = out[t] || [];
      if (!out[t].includes(np.metadata.name)) out[t].push(np.metadata.name);
    }
  }
  return out;
}

/**
 * bucket 某个前缀下的一层子目录（S3 CommonPrefixes）。prefix 为 '' 或以 / 结尾。
 * 模型可以放在 bucket 的任意位置，UI 按层浏览，这里不假设固定的模型前缀。
 */
async function listFolders(bucket, prefix = '') {
  const data = await awsJson(['s3api', 'list-objects-v2', '--bucket', bucket.name, '--prefix', prefix, '--delimiter', '/', '--region', bucket.region]);
  return (data.CommonPrefixes || []).map((p) => {
    const key = p.Prefix.replace(/\/+$/, '');
    return { name: key.slice(prefix.length), prefix: key, s3Uri: `s3://${bucket.name}/${key}` };
  });
}

/** 前缀下是否至少有一个对象（Validate / Deploy 前确认模型路径存在）。 */
async function hasObjects(bucket, prefix) {
  const data = await awsJson(['s3api', 'list-objects-v2', '--bucket', bucket.name, '--prefix', prefix, '--max-keys', '1', '--region', bucket.region]);
  return (data.KeyCount || 0) > 0;
}

/**
 * 采集集群事实。clusterManager / s3StorageManager 由 server/index.js 注入（与 hpiDeploy.initialize 同一个）。
 */
async function gatherFacts({ clusterManager, s3StorageManager }) {
  const notices = [];
  const note = (source, error) => notices.push({ source, message: error.message || String(error) });

  const tag = clusterManager && clusterManager.getActiveCluster();
  if (!tag) {
    const e = new Error('No active cluster; select a cluster first');
    e.status = 409;
    throw e;
  }
  // 这次采集与随后的 kubectl create 都打到 tag 对应的集群，中途切了活跃集群也不会串
  // （kubectlContext.js 头注释的「边界」一节）。metadata 里没有 EKS ARN 时为 undefined，
  // runKubectl / spawn 照旧在 exec 时刻解析活跃集群（与改动前相同）。
  let context;
  try {
    ({ context } = kubectlContext.resolveClusterTarget(tag));
  } catch {
    context = undefined;
  }
  const info = MetadataUtils.getClusterInfo(tag) || {};
  const region = getEffectiveRegion(tag);
  const eksName = (info.eksCluster && info.eksCluster.name) || tag;
  const hpName = (info.hyperPodCluster && info.hyperPodCluster.ClusterName) || null;

  let reserved = {};
  try {
    reserved = readReserved(clusterManager.getClusterDir(tag));
  } catch (error) {
    note('settings', error);
  }

  // 模型存储：与 /api/cluster/s3-buckets 相同（集群里的 S3 CSI 存储，优先 s3-claim）
  let bucket = null;
  try {
    bucket = await s3StorageManager.getModelStorage(region);
    if (!bucket) note('model-storage', new Error('No S3 storage in this cluster; create one under Storage, or type an s3:// URI'));
  } catch (error) {
    note('model-storage', error);
  }

  const [addonR, groupR, operatorR, gatewaysR, karpenterR] = await Promise.allSettled([
    readAddon(eksName, region),
    readGroupCapacity(hpName, region),
    readOperatorVersion(context),
    readGateways(context),
    readKarpenterTypes(context),
  ]);
  const val = (r, source, fallback) => {
    if (r.status === 'fulfilled') return r.value;
    note(source, r.reason);
    return fallback;
  };
  const addon = val(addonR, 'addon', null);
  const groupCapacity = val(groupR, 'instance-groups', {});
  const operatorVersion = val(operatorR, 'operator', null);
  const gateways = val(gatewaysR, 'gateways', []);
  const karpenter = val(karpenterR, 'karpenter', {});

  let nodes = null;
  try {
    nodes = await readNodes(groupCapacity, context);
  } catch (error) {
    note('nodes', error);
  }

  return {
    collectedAt: new Date().toISOString(),
    cluster: { tag, name: hpName || eksName, eksName, region },
    context,
    addon,
    operatorVersion,
    gateways,
    bucket,
    nodes,
    instances: nodes ? aggregateInstances(nodes, reserved, karpenter) : null,
    reserved,
    notices,
  };
}

/**
 * 按机型汇总节点。karpenter 里的机型即使当前没有节点也列出（count 0），并带上能拉起它的 NodePool；
 * 没有节点时 GPU / EFA 取实例表里的规格（实例表只有 GPU 机型，没有节点的 Neuron 机型加速器数为 0）。
 * 排序：GPU 机型在前、Neuron 机型在后（单位不同，数量不能直接比），同类按数量从多到少。
 */
const UNIT_ORDER = ['gpu', 'neuroncore', 'neurondevice'];
const unitRank = (i) => (UNIT_ORDER.includes(i.acceleratorUnit) ? UNIT_ORDER.indexOf(i.acceleratorUnit) : UNIT_ORDER.length);

function aggregateInstances(nodes, reserved, karpenter = {}) {
  const byType = new Map();
  for (const n of nodes) {
    const cur = byType.get(n.type) || { type: n.type, count: 0, gpus: n.gpus, freeGpus: 0, efa: n.efa, acceleratorUnit: n.acceleratorUnit, lnc: n.lnc, perDevice: n.perDevice, azs: new Set(), capacityTypes: new Set(), groups: new Set() };
    cur.count += 1;
    cur.gpus = Math.max(cur.gpus, n.gpus);
    cur.freeGpus += n.freeGpus;
    cur.efa = Math.max(cur.efa, n.efa);
    if (n.az) cur.azs.add(n.az);
    cur.capacityTypes.add(n.capacityType);
    if (n.group) cur.groups.add(n.group);
    byType.set(n.type, cur);
  }
  for (const type of Object.keys(karpenter)) {
    if (byType.has(type)) continue;
    const spec = rules.INSTANCE_TABLE[type] || {};
    byType.set(type, { type, count: 0, gpus: spec.gpus || 0, freeGpus: 0, efa: spec.efa || 0, acceleratorUnit: spec.gpus ? 'gpu' : null, lnc: null, perDevice: 1, azs: new Set(), capacityTypes: new Set(), groups: new Set() });
  }
  return [...byType.values()].map((c) => {
    const spec = rules.INSTANCE_TABLE[c.type];
    const azs = [...c.azs].sort();
    return {
      type: c.type,
      count: c.count,
      gpus: c.gpus,
      freeGpus: c.freeGpus,
      efa: c.efa,
      acceleratorUnit: c.acceleratorUnit,
      lnc: c.lnc,
      perDevice: c.perDevice,
      gpuDirectRdma: !!(spec && spec.gpuDirectRdma),
      dpdCapable: rules.DPD_INSTANCE_TYPES.includes(c.type),
      az: azs.length === 1 ? azs[0] : azs.join(', '),
      azs,
      capacityType: c.capacityTypes.has('spot') ? 'spot' : [...c.capacityTypes][0] || 'on-demand',
      instanceGroups: [...c.groups],
      reserved: reserved[c.type] !== undefined,
      reservedReason: reserved[c.type] !== undefined ? reserved[c.type] : null,
      karpenterNodePools: karpenter[c.type] || [],
    };
  }).sort((a, b) => (unitRank(a) - unitRank(b)) || (b.gpus - a.gpus) || a.type.localeCompare(b.type));
}

function toCapabilities(facts) {
  const cfg = (facts.addon && facts.addon.config) || {};
  const addonActive = !!(facts.addon && facts.addon.status === 'ACTIVE');
  const enabled = (k) => !!(cfg[k] && cfg[k].enabled === true);
  return {
    cluster: { name: facts.cluster.name, eksName: facts.cluster.eksName, region: facts.cluster.region },
    addon: facts.addon ? {
      name: facts.addon.name,
      version: facts.addon.version,
      status: facts.addon.status,
      healthIssues: facts.addon.health,
      operatorVersion: facts.operatorVersion,
      components: {
        // inferenceOperator 缺省即启用（add-on 默认）
        operator: addonActive && !(cfg.inferenceOperator && cfg.inferenceOperator.enabled === false),
        gateway: addonActive && enabled('inferenceGateway'),
        dynamo: addonActive && enabled('dynamo'),
        globalRouting: facts.gateways.some((g) => g.globalRouting),
      },
    } : null,
    gateways: facts.gateways,
    instances: facts.instances || [],
    reserved: facts.reserved,
    bucket: facts.bucket,
    images: rules.IMAGES,
    rules: rules.RULES,
    instanceTable: rules.INSTANCE_TABLE,
    collectedAt: facts.collectedAt,
    notices: facts.notices,
  };
}

// 最近一次采集的事实（render 用）。按活跃集群区分，切集群后不复用。
let cached = null;
function remember(facts) {
  cached = facts;
  return facts;
}
function cachedFacts(clusterManager) {
  const tag = clusterManager && clusterManager.getActiveCluster();
  return cached && cached.cluster.tag === tag ? cached : null;
}

module.exports = {
  gatherFacts,
  toCapabilities,
  aggregateInstances,
  readNodes,
  readKarpenterTypes,
  listFolders,
  hasObjects,
  readReserved,
  remember,
  cachedFacts,
  ADDON_NAME,
  _resetCache: () => { cached = null; },
};
