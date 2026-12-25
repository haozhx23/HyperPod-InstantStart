/**
 * HyperPod Inference — serving rules（PLAN.md §5.1 的唯一真源）.
 *
 * Deploy 页所有「这个选项能不能选 / 为什么不能选 / 能不能真正部署」的判断都在这里：
 * - `optionStates(form, facts)`：每个能力选项的可用性（null = 可选，字符串 = 禁用原因），
 *   前端按它把不兼容的选项显示为禁用并写明原因，不隐藏、不在前端重复写规则。
 * - `evaluate(form, facts)`：对整份表单给出 errors（阻止 Deploy，Validate 仍可用）和
 *   warnings（不阻止）。
 * - 实例表、KV 传输路径、Dynamo / DPD 镜像也在这里。
 *
 * 依据（2026-12-07 读取）：
 * - Dynamo：https://docs.aws.amazon.com/sagemaker/latest/dg/sagemaker-hyperpod-model-deployment-dynamo.html
 *   （「KV transfer path by instance type」表、「Compatibility and limitations」、多节点规则）
 * - DPD：https://docs.aws.amazon.com/sagemaker/latest/dg/sagemaker-hyperpod-model-deployment-dpd.html
 * - KV cache / intelligent routing：sagemaker-hyperpod-model-deployment-caching-routing.html
 *   （kvaware 只支持 vLLM，且 invocationEndpoint 必须是 /completions）
 * - Gateway：sagemaker-hyperpod-model-deployment-inference-gateway.html（与 intelligentRoutingSpec 互斥）
 * - CRD：集群上 `kubectl explain inferenceendpointconfig.spec`（Operator v3.8.3）
 * - Neuron（Trainium / Inferentia）：只开放 Colocated + vLLM（vLLM Neuron 镜像）。加速器按 logical
 *   NeuronCore 计（utils/accelerators.js），资源按整颗 Neuron 设备申请；DPD 文档只列了 GPU 机型，
 *   Dynamo 是 NVIDIA 栈，SGLang、托管 KV cache、kvaware 路由在 Neuron 上未验证，都不开放。
 */
const { GPU_KEY, NEURON_DEVICE_KEYS, neuronFamilyFor } = require('../accelerators');

// ---------------------------------------------------------------------------
// 实例表（Dynamo 文档 KV transfer path by instance type）
// kvSingle / kvMulti：单节点角色 / 多节点角色的 KV 传输路径；kvMulti=null 表示不支持多节点。
// ---------------------------------------------------------------------------
const GPUDIRECT = 'efa-gpudirect';
const EFA_HOST = 'efa-host';
const TCP = 'tcp';

const TABLE_ROWS = [
  [['ml.p5.48xlarge', 'ml.p5e.48xlarge'], 8, 32, true, GPUDIRECT, GPUDIRECT],
  [['ml.p5en.48xlarge', 'ml.p6-b300.48xlarge'], 8, 16, true, GPUDIRECT, GPUDIRECT],
  [['ml.p6-b200.48xlarge'], 8, 8, true, GPUDIRECT, GPUDIRECT],
  [['ml.p6e-gb200.36xlarge'], 4, 32, true, GPUDIRECT, GPUDIRECT],
  [['ml.g7e.12xlarge'], 2, 1, true, TCP, GPUDIRECT],
  [['ml.g7e.24xlarge'], 4, 2, true, TCP, GPUDIRECT],
  [['ml.g7e.48xlarge'], 8, 4, true, TCP, GPUDIRECT],
  [['ml.p4d.24xlarge', 'ml.p4de.24xlarge'], 8, 4, false, TCP, EFA_HOST],
  [['ml.g6e.48xlarge'], 8, 4, false, TCP, EFA_HOST],
  [['ml.g6e.24xlarge'], 4, 2, false, TCP, EFA_HOST],
  [['ml.g6.12xlarge', 'ml.g6.24xlarge', 'ml.g6e.12xlarge'], 4, 1, false, TCP, EFA_HOST],
  [['ml.g6.48xlarge'], 8, 1, false, TCP, EFA_HOST],
  [['ml.g6.8xlarge', 'ml.g6.16xlarge', 'ml.g6e.8xlarge', 'ml.g6e.16xlarge', 'ml.g7e.8xlarge'], 1, 1, false, TCP, EFA_HOST],
  [['ml.g5.xlarge', 'ml.g5.2xlarge', 'ml.g5.4xlarge', 'ml.g5.8xlarge', 'ml.g5.16xlarge', 'ml.g6.xlarge', 'ml.g6.2xlarge',
    'ml.g6.4xlarge', 'ml.g6e.xlarge', 'ml.g6e.2xlarge', 'ml.g6e.4xlarge', 'ml.g7e.2xlarge', 'ml.g7e.4xlarge', 'ml.p5.4xlarge'], 1, 0, false, TCP, null],
  [['ml.g5.12xlarge', 'ml.g5.24xlarge'], 4, 0, false, TCP, null],
  [['ml.g5.48xlarge'], 8, 0, false, TCP, null],
];

const INSTANCE_TABLE = Object.freeze(Object.fromEntries(TABLE_ROWS.flatMap(([types, gpus, efa, gpuDirectRdma, kvSingle, kvMulti]) =>
  types.map((t) => [t, Object.freeze({ gpus, efa, gpuDirectRdma, kvSingle, kvMulti })]))));

// DPD 文档 Important：只支持这五种（EFA + GPUDirect RDMA）
const DPD_INSTANCE_TYPES = Object.freeze(['ml.p5.48xlarge', 'ml.p5e.48xlarge', 'ml.p5en.48xlarge', 'ml.p6-b200.48xlarge', 'ml.p6-b300.48xlarge']);

// 表里没有的类型：Operator 按「没有 EFA」处理（文档原话），加速器数用集群节点的 allocatable。
// unit / lnc / resourceName / perDevice 见 utils/accelerators.js：gpus 的单位，以及部署时申请的资源名和
// 一个该资源对应几个 gpus 单位。Neuron 机型没有节点时也按 config/neuron-instance-types.json 识别。
const GPU_ACCEL = Object.freeze({ unit: 'gpu', lnc: null, resourceName: GPU_KEY, perDevice: 1 });
function instanceSpec(type, facts) {
  const row = INSTANCE_TABLE[type];
  const live = facts && Array.isArray(facts.instances) ? facts.instances.find((i) => i.type === type) : null;
  if (row) return { type, ...row, ...GPU_ACCEL, inTable: true };
  const family = type ? neuronFamilyFor(type) : null;
  let accel = GPU_ACCEL;
  if (family) accel = { unit: 'neuroncore', lnc: family.lnc, resourceName: NEURON_DEVICE_KEYS[0], perDevice: family.coresPerDevice / family.lnc };
  else if (live && live.acceleratorUnit === 'neurondevice') accel = { unit: 'neurondevice', lnc: null, resourceName: NEURON_DEVICE_KEYS[0], perDevice: 1 };
  return { type, gpus: live ? live.gpus : 0, efa: 0, gpuDirectRdma: false, kvSingle: TCP, kvMulti: null, inTable: false, ...accel };
}

const isNeuron = (spec) => spec.unit === 'neuroncore' || spec.unit === 'neurondevice';
// 后端报错里的单位名（英文原样显示）
const UNIT_TEXT = { gpu: 'GPUs', neuroncore: 'NeuronCores', neurondevice: 'Neuron devices' };
const unitText = (spec) => UNIT_TEXT[spec.unit] || 'accelerators';

// ---------------------------------------------------------------------------
// 镜像
// ---------------------------------------------------------------------------
const DYNAMO_VERSION = '1.6.2';
const dynamoImage = (engine, efa) =>
  `public.ecr.aws/deep-learning-containers/dynamo:${DYNAMO_VERSION}-${efa ? 'efa-' : ''}${engine}-runtime-v1`;

const IMAGES = Object.freeze({
  standard: { vllm: 'vllm/vllm-openai:v0.34.0', sglang: 'lmsysorg/sglang:latest' },
  // DPD 文档 Prerequisites：两种镜像都带 vLLM 0.19.0 + LMCache 0.4.3 + NIXL 1.0.0 + EFA libfabric
  dpd: { vllm: 'public.ecr.aws/deep-learning-containers/vllm:server-hyperpod-cuda-v1.1', alternatives: ['lmcache/vllm-openai:v0.4.3'] },
  dynamo: Object.fromEntries(['vllm', 'sglang'].map((e) => [e, { standard: dynamoImage(e, false), efa: dynamoImage(e, true) }])),
  // vLLM Neuron DLC；2026-12-11 集群上 ml.trn2.48xlarge 的 gpt-oss-120b 在用这个 tag
  neuron: { vllm: 'public.ecr.aws/neuron/pytorch-inference-vllm-neuronx:0.32.0.1.3.0-neuronx-py314-sdk2.34.0-ubuntu26.04' },
});

// Gateway 对引擎版本的要求（PLAN.md §5.1）
const GATEWAY_MIN_VERSION = { vllm: [0, 9, 2], sglang: [0, 3, 5] };
// InferenceGatewayConfig CEL：globalRouting.enabled 时 schedulers 最多 10 个
const GIG_MAX_MODELS = 10;

// ---------------------------------------------------------------------------
// 规则清单：经 /api/hpi/capabilities 下发，供页面展示「为什么」
// ---------------------------------------------------------------------------
const RULES = Object.freeze([
  { id: 'dynamo-exclusive', text: 'dynamoSpec cannot be combined with pdSpec, intelligentRoutingSpec or kvCacheSpec (the operator marks it DynamoSpecInvalid). Use frontend.routingMode for routing.' },
  { id: 'dynamo-no-gateway', text: 'inferenceGateway is ignored for dynamoSpec endpoints (DynamoFieldIgnored); they are served through the Dynamo frontend.' },
  { id: 'gateway-vs-routing', text: 'inferenceGateway and intelligentRoutingSpec are mutually exclusive.' },
  { id: 'gateway-engine-version', text: 'Inference Gateway needs vLLM >= 0.9.2 or SGLang >= 0.3.5.post1 with metrics (--enable-metrics is added for SGLang).' },
  { id: 'gateway-attach', text: `A deployment joins a gateway in its own namespace through spec.inferenceGateway; the operator then writes its scheduler entry. Model names are unique within a gateway, and a gateway with global routing serves at most ${GIG_MAX_MODELS} models.` },
  { id: 'gateway-switch', text: 'Switch keeps the model name clients send: the panel detaches the current deployment, waits until the operator removes its scheduler entry, then attaches the new one. Requests for that model return 404 in between.' },
  { id: 'dpd-vllm-only', text: 'DPD (pdSpec) supports vLLM only.' },
  { id: 'dpd-efa-rdma', text: `DPD needs EFA GPUDirect RDMA instances (${DPD_INSTANCE_TYPES.join(', ')}) with prefill and decode in one AZ.` },
  { id: 'cache-routing-vllm', text: 'Managed KV cache and intelligent routing support vLLM images only; kvaware routing also needs the /completions invocation endpoint.' },
  { id: 'dynamo-multinode-efa', text: 'Multi-node Dynamo workers (nodesPerReplica > 1) need an instance type with EFA devices and the EFA runtime image.' },
  { id: 'dynamo-gpu-split', text: 'tensorParallelism x pipeline-parallel size must divide evenly across nodesPerReplica and fit the GPUs of one node.' },
  { id: 'dynamo-disagg-autoscaling', text: 'Disaggregated Dynamo endpoints autoscale per role (prefill / decode); endpoint-level autoScalingSpec is not allowed. minReplicaCount must be >= 1.' },
  { id: 'kv-path', text: 'KV transfer path follows the instance-type table in the Dynamo docs; SGLang always uses TCP; if either role cannot use EFA, both use TCP.' },
  { id: 'dynamo-image', text: `Dynamo runtime image: dynamo:${DYNAMO_VERSION}-efa-<engine>-runtime-v1 when a role uses EFA, otherwise dynamo:${DYNAMO_VERSION}-<engine>-runtime-v1.` },
  { id: 'reserved-instance', text: 'Reserved instance types are shown but only server-side dry-run (Validate) is allowed.' },
  { id: 'facts-required', text: 'If the reserved instance list or the cluster nodes cannot be read, Deploy is blocked (Validate still works) instead of assuming nothing is reserved.' },
  { id: 'gpu-capacity', text: 'Not enough free accelerators on the chosen instance type only warns: Deploy still works and new pods stay Pending until they free up. With no node of that type in the cluster, Deploy is blocked unless a HyperPod Karpenter NodePool can add one.' },
  { id: 'neuron-scope', text: 'Neuron (Trainium / Inferentia) instances: Colocated with vLLM only, using the vLLM Neuron image. Accelerators per replica is counted in logical NeuronCores (= tensor parallel size) and must be a multiple of the logical NeuronCores per Neuron device; pods request whole Neuron devices. SGLang, DPD, Dynamo, managed KV cache and kvaware routing are not offered.' },
]);

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------
const MODES = ['standard', 'dpd', 'dynamo'];
const POD_METRICS_NEED_A_POD = 'min replicas must be at least 1 with the Prometheus trigger. Its query reads metrics of the pods, so a deployment at 0 replicas is never scaled up again';
const ENGINES = ['vllm', 'sglang'];
const ENTRIES = ['direct', 'intelligentRouting', 'gateway'];
const ROUTING_STRATEGIES = ['prefixaware', 'kvaware', 'session', 'roundrobin'];
const DYNAMO_ROUTING = ['kv-aware', 'round-robin', 'random'];

const DNS_LABEL = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
const MODEL_NAME = /^[a-zA-Z0-9](-*[a-zA-Z0-9]){0,62}$/; // CRD pattern（CLUSTER_SETUP.md C1）

const int = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : d;
};
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const asArgs = (v) => (Array.isArray(v) ? v.map((x) => String(x)) : []);

/** 从引擎参数里读 pipeline-parallel 大小（`--pipeline-parallel-size N` / `--pipeline-parallel-size=N` / `-pp N`）。 */
function pipelineParallel(...argLists) {
  let pp = 1;
  for (const args of argLists) {
    const a = asArgs(args);
    for (let i = 0; i < a.length; i += 1) {
      const m = /^--pipeline-parallel-size=(\d+)$/.exec(a[i]);
      if (m) pp = int(m[1], 1);
      else if ((a[i] === '--pipeline-parallel-size' || a[i] === '-pp' || a[i] === '--pp-size') && a[i + 1]) pp = int(a[i + 1], 1);
    }
  }
  return Math.max(1, pp);
}

function imageVersion(image) {
  const tag = String(image || '').split('@')[0].split(':').slice(1).pop() || '';
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(tag);
  return m ? [int(m[1]), int(m[2]), int(m[3])] : null;
}
const versionLess = (a, b) => {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
};

/** 模式下 Dynamo 角色列表：[{ role, replicas, tp, pp, nodesPerReplica, instanceType, args }] */
function dynamoRoles(form) {
  const d = isObj(form.dynamo) ? form.dynamo : {};
  const base = { instanceType: form.instanceType };
  const role = (name, r, sharedArgs) => {
    const x = isObj(r) ? r : {};
    const args = asArgs(x.args);
    return {
      role: name,
      replicas: Math.max(0, int(x.replicas, 1)),
      tp: Math.max(1, int(x.tp, 1)),
      pp: pipelineParallel(form.engineArgs, sharedArgs, args),
      nodesPerReplica: Math.max(1, int(x.nodesPerReplica, 1)),
      instanceType: (typeof x.instanceType === 'string' && x.instanceType) || base.instanceType,
      args,
    };
  };
  if (d.serving === 'disaggregated') return [role('prefill', d.prefill), role('decode', d.decode)];
  return [role('worker', d.worker)];
}

/** 表单里的 GPU 需求，按角色列出：[{ role, instanceType, replicas, gpusPerReplica, nodesPerReplica }] */
function gpuDemand(form) {
  if (form.mode === 'dynamo') {
    return dynamoRoles(form).map((r) => ({
      role: r.role, instanceType: r.instanceType, replicas: r.replicas,
      gpusPerReplica: r.tp * r.pp, nodesPerReplica: r.nodesPerReplica,
    }));
  }
  const g = Math.max(1, int(form.gpusPerReplica, 1));
  if (form.mode === 'dpd') {
    const p = isObj(form.dpd) ? form.dpd : {};
    return [
      { role: 'prefill', instanceType: form.instanceType, replicas: Math.max(0, int(p.prefill && p.prefill.replicas, 1)), gpusPerReplica: g, nodesPerReplica: 1 },
      { role: 'decode', instanceType: form.instanceType, replicas: Math.max(0, int(p.decode && p.decode.replicas, 1)), gpusPerReplica: g, nodesPerReplica: 1 },
    ];
  }
  return [{ role: 'worker', instanceType: form.instanceType, replicas: Math.max(0, int(form.replicas, 1)), gpusPerReplica: g, nodesPerReplica: 1 }];
}

/** 某角色是否使用 EFA（决定 Dynamo 镜像与 KV 路径）。 */
function roleKvPath(engine, r, facts) {
  const spec = instanceSpec(r.instanceType, facts);
  const multi = r.nodesPerReplica > 1;
  if (engine === 'sglang') return TCP;
  const p = multi ? spec.kvMulti : spec.kvSingle;
  return p || TCP;
}

/**
 * KV 传输路径（只有分离式才有 prefill → decode 的 KV 传输）。
 * Dynamo 分离：两个角色都能走 EFA 才走 EFA，否则都走 TCP；EFA 里取较弱的一档。
 * DPD：只允许 GPUDirect RDMA 实例，所以要么 efa-gpudirect，要么不合法（返回 tcp 并由 evaluate 报错）。
 */
function kvPath(form, facts) {
  const engine = form.engine || 'vllm';
  if (form.mode === 'dpd') {
    return DPD_INSTANCE_TYPES.includes(form.instanceType) ? GPUDIRECT : TCP;
  }
  if (form.mode !== 'dynamo' || !(form.dynamo && form.dynamo.serving === 'disaggregated')) return null;
  const paths = dynamoRoles(form).map((r) => roleKvPath(engine, r, facts));
  if (paths.includes(TCP)) return TCP;
  return paths.includes(EFA_HOST) ? EFA_HOST : GPUDIRECT;
}

/** Dynamo 是否需要 EFA 镜像：任一角色是多节点（必须 EFA），或分离式 KV 走 EFA。 */
function dynamoUsesEfa(form, facts) {
  const roles = dynamoRoles(form);
  if (roles.some((r) => r.nodesPerReplica > 1 && instanceSpec(r.instanceType, facts).efa > 0)) return true;
  const p = kvPath(form, facts);
  return p === GPUDIRECT || p === EFA_HOST;
}

function defaultImage(form, facts) {
  const engine = form.engine || 'vllm';
  if (form.mode === 'dynamo') return dynamoImage(engine, dynamoUsesEfa(form, facts));
  if (form.mode === 'dpd') return IMAGES.dpd.vllm;
  if (isNeuron(instanceSpec(form.instanceType, facts))) return IMAGES.neuron.vllm;
  return IMAGES.standard[engine] || IMAGES.standard.vllm;
}

// 能由 HyperPod Karpenter 按需拉起该机型的 NodePool（capabilities.aggregateInstances 写入）
const karpenterPools = (type, facts) => {
  const inst = facts && Array.isArray(facts.instances) ? facts.instances.find((i) => i.type === type) : null;
  return (inst && inst.karpenterNodePools) || [];
};

const reservedReason = (type, facts) => {
  const r = facts && isObj(facts.reserved) ? facts.reserved[type] : undefined;
  return r === undefined ? null : (r || 'reserved');
};

// ---------------------------------------------------------------------------
// 选项可用性（null = 可选，字符串 = 禁用原因）
// ---------------------------------------------------------------------------
function optionStates(form, facts) {
  const mode = form.mode;
  const engine = form.engine || 'vllm';
  const entryType = (form.entry && form.entry.type) || 'direct';
  const neuron = isNeuron(instanceSpec(form.instanceType, facts));

  const engineOpt = {
    vllm: null,
    sglang: mode === 'dpd' ? 'DPD supports vLLM only' : neuron ? 'Neuron instances support vLLM only' : null,
  };

  const gatewayVersionReason = (() => {
    const min = GATEWAY_MIN_VERSION[engine];
    const v = imageVersion(form.image);
    if (min && v && versionLess(v, min)) {
      return `Gateway needs ${engine === 'vllm' ? 'vLLM >= 0.9.2' : 'SGLang >= 0.3.5.post1'} (image tag is ${v.join('.')})`;
    }
    return null;
  })();

  let entry;
  if (mode === 'dynamo') {
    entry = {
      direct: null,
      intelligentRouting: 'Dynamo routes in its frontend — use Router (frontend.routingMode) instead',
      gateway: 'Not supported with dynamoSpec yet: the operator ignores inferenceGateway (DynamoFieldIgnored)',
    };
  } else if (mode === 'dpd') {
    entry = {
      direct: null,
      intelligentRouting: 'With DPD the router is always created; pick its prefiller strategy below',
      gateway: 'Gateway attachment is not documented for pdSpec endpoints; DPD is served by its own router',
    };
  } else {
    entry = {
      direct: null,
      intelligentRouting: engine !== 'vllm' ? 'Intelligent routing supports vLLM images only'
        : entryType === 'gateway' ? 'Mutually exclusive with Inference Gateway' : null,
      gateway: gatewayVersionReason,
    };
  }

  const routingStrategy = Object.fromEntries(ROUTING_STRATEGIES.map((s) => [s, null]));
  if (engine !== 'vllm') routingStrategy.kvaware = 'kvaware supports vLLM images only';
  else if (neuron) routingStrategy.kvaware = 'kvaware routing is not offered on Neuron instances';

  const standardOnly = mode === 'standard' ? null : (mode === 'dynamo'
    ? 'Not with dynamoSpec — offload KV with LMCache via engine args instead'
    : 'Available for Colocated deployments only');
  const kvCacheReason = standardOnly || (engine !== 'vllm' ? 'Managed KV cache supports vLLM images only'
    : neuron ? 'Managed KV cache is not offered on Neuron instances' : null);
  const kvCache = { l1: kvCacheReason, l2: kvCacheReason };
  const modelCache = {
    weights: mode === 'standard' ? null : 'Available for Colocated deployments only',
    image: mode === 'standard' ? null : 'Available for Colocated deployments only',
  };

  const dynamoServing = { aggregated: null, disaggregated: null };
  const dynamoRouting = Object.fromEntries(DYNAMO_ROUTING.map((s) => [s, null]));

  // 实例卡片：select = 能否选中（不满足硬条件时禁用），deploy = 选中后能否真正部署
  const instances = {};
  for (const inst of (facts && facts.instances) || []) {
    let select = null;
    if (!inst.gpus) select = 'No accelerators on this instance type';
    else if (mode !== 'standard' && isNeuron(instanceSpec(inst.type, facts))) select = 'Neuron instances support Colocated only';
    else if (mode === 'dpd' && !DPD_INSTANCE_TYPES.includes(inst.type)) select = 'DPD needs EFA GPUDirect RDMA (p5 / p5e / p5en / p6-b200 / p6-b300)';
    instances[inst.type] = { select, deploy: reservedReason(inst.type, facts) ? `Reserved — dry-run only: ${reservedReason(inst.type, facts)}` : null };
  }

  const autoscalingTrigger = { prometheus: null, cloudwatch: null };

  return { engine: engineOpt, entry, routingStrategy, kvCache, modelCache, dynamoServing, dynamoRouting, instances, autoscalingTrigger };
}

/**
 * 对外模型名（spec.modelName = vLLM / SGLang 的 --served-model-name = 网关按请求 model 字段匹配的值）。
 * 只有 Colocated 能单独填：两个部署用同一个名字，才能在网关上互相替换（gatewaySwitchState）；其余模式等于部署名。
 */
function servedModelName(form) {
  if (form && form.mode === 'standard' && form.servedModelName) return String(form.servedModelName);
  return String((form && form.name) || '');
}

// ---------------------------------------------------------------------------
// 网关挂载 / 切换（Gateways 页；接口在 routes/hpiTraffic.js）
// d：endpointInspector.gatewayTarget(IEC 或 DGD)；g：gatewayInspector 的网关形状（schedulers 带 managedBy / deployment）
// ---------------------------------------------------------------------------
const gatewayVersionText = (engine) => (engine === 'sglang' ? 'SGLang >= 0.3.5.post1' : 'vLLM >= 0.9.2');

/**
 * 部署 d 能否挂到网关 g：{ reason, code, params, warnings }。
 * reason 是英文原因（API 调用方、日志直接可读），null 表示可以挂；code + params 给前端按代码显示中英文说明。
 * warnings：[{ code, message, params }]，不阻止挂载。
 * replacing：切换时先摘掉的部署，它的模型名和名额不算占用。
 */
function gatewayAttachState(d, g, { replacing = null } = {}) {
  const warnings = [];
  const block = (code, reason, params = {}) => ({ reason, code, params, warnings });
  const warn = (code, message, params = {}) => warnings.push({ code, message, params });
  if (d.mode === 'dgd' || d.mode.startsWith('dynamo')) return block('dynamo', 'Dynamo deployments are served by their own frontend; the operator ignores inferenceGateway (DynamoFieldIgnored)');
  if (d.mode === 'dpd') return block('dpd', 'Gateway attachment is not documented for pdSpec deployments; DPD is served by its own router');
  if (d.namespace !== g.namespace) {
    return block('namespace', `spec.inferenceGateway.name refers to a gateway in the deployment's own namespace (${d.namespace}); this gateway is in ${g.namespace}`, { namespace: d.namespace, gatewayNamespace: g.namespace });
  }
  if (d.intelligentRouting) return block('intelligentRouting', 'Uses intelligent routing, which is set at creation and mutually exclusive with the gateway');
  if (d.gateway === g.name) return block('alreadyHere', 'Already attached to this gateway');
  if (d.gateway) return block('otherGateway', `Attached to gateway ${d.gateway}; detach it there first`, { gateway: d.gateway });
  if (!ENGINES.includes(d.engine)) return block('engine', `Inference Gateway supports vLLM and SGLang (detected engine: ${d.engine})`, { engine: d.engine });
  const v = imageVersion(d.image);
  const need = gatewayVersionText(d.engine);
  if (v && versionLess(v, GATEWAY_MIN_VERSION[d.engine])) return block('engineVersion', `Gateway needs ${need} (image tag is ${v.join('.')})`, { need, version: v.join('.') });
  if (!v) warn('versionUnknown', `Cannot read the engine version from image "${d.image || ''}"; Gateway needs ${need}`, { image: d.image || '', need });
  // 刚移出的部署可以马上接回来，它自己还没删掉的条目不算占用
  const others = g.schedulers.filter((s) => !(replacing && s.managedBy === 'operator' && s.deployment === replacing.name)
    && !(s.managedBy === 'detaching' && s.deployment === d.name));
  const clash = others.find((s) => s.modelName === d.modelName);
  if (clash && clash.managedBy === 'operator') {
    return block('modelTaken', `Model name ${d.modelName} is already served by deployment ${clash.deployment} on this gateway; use Switch on that model to replace it`, { model: d.modelName, deployment: clash.deployment });
  }
  if (clash && clash.managedBy === 'detaching') {
    return block('modelDetaching', `Deployment ${clash.deployment} was just detached from this gateway; model name ${d.modelName} is free when the operator has removed its entry`, { model: d.modelName, deployment: clash.deployment });
  }
  if (clash) {
    return block('modelTakenDirect', `Model name ${d.modelName} is already served by scheduler ${clash.name}, written directly in the InferenceGatewayConfig`, { model: d.modelName, scheduler: clash.name });
  }
  if (g.globalRouting.enabled && others.length >= GIG_MAX_MODELS) return block('globalCap', `A gateway with global routing serves at most ${GIG_MAX_MODELS} models`, { max: GIG_MAX_MODELS });
  if (d.engine === 'sglang' && !d.args.includes('--enable-metrics')) warn('sglangMetrics', 'The gateway scores pods by engine metrics, but this SGLang deployment does not pass --enable-metrics');
  return { reason: null, code: null, params: {}, warnings };
}

/** 切换：摘掉 from、再挂上 to，对外模型名不变。from / to 都是 gatewayTarget。返回形状同 gatewayAttachState。 */
function gatewaySwitchState(from, to, g) {
  const block = (code, reason, params) => ({ reason, code, params, warnings: [] });
  const route = g.schedulers.find((s) => s.managedBy === 'operator' && s.deployment === from.name);
  if (!route) return block('switchNotAttached', `${from.name} is not attached to this gateway through the operator`, { from: from.name });
  if (to.name === from.name) return block('switchSame', `${to.name} is already the deployment behind ${route.modelName}`, { to: to.name, model: route.modelName });
  if (to.modelName !== route.modelName) {
    return block('switchModelName', `Switch keeps the model name clients send (${route.modelName}), but ${to.name} serves ${to.modelName}; attach it under its own name instead`, { model: route.modelName, to: to.name, toModel: to.modelName });
  }
  if (to.health !== 'ok') return block('switchNotReady', `${to.name} is not ready (${to.state}); switch once it is DeploymentComplete`, { to: to.name, state: to.state });
  return gatewayAttachState(to, g, { replacing: from });
}

// ---------------------------------------------------------------------------
// 整表校验
// ---------------------------------------------------------------------------
/**
 * 请求是否经过 HyperPod 的路由器（intelligentRoutingSpec）：Standard 选了 Intelligent routing，
 * 或 DPD（DPD 路由器用同一个 routingStrategy 选 prefiller）。iecBuilder 据此决定 kvaware 时的 invocationEndpoint。
 */
function usesIntelligentRouter(mode, entryType) {
  return (mode === 'standard' && entryType === 'intelligentRouting') || mode === 'dpd';
}

function evaluate(form, facts) {
  const errors = [];
  const warnings = [];
  const err = (code, message, field) => errors.push({ code, message, field });
  const warn = (code, message) => warnings.push({ code, message });

  if (!isObj(form)) {
    err('form', 'Request body must be a deploy form object');
    return { errors, warnings };
  }
  const mode = form.mode;
  if (!MODES.includes(mode)) {
    err('mode', `mode must be one of ${MODES.join(' / ')}`, 'mode');
    return { errors, warnings };
  }

  // 保留实例表或节点列表没读到时，下面的保留机型、"集群里没有该机型节点"、Dynamo frontend 落点检查
  // 都无从判断。这时阻止 Deploy（Validate 照常），不按"没有保留实例 / 不查节点"放行。
  for (const n of (facts && facts.notices) || []) {
    if (n.source === 'settings') err('facts-reserved', `Reserved instance types could not be read (${n.message}); Deploy stays blocked until they can be. Validate still works.`);
    if (n.source === 'nodes') err('facts-nodes', `Cluster nodes could not be read (${n.message}); Deploy stays blocked because reserved nodes and capacity cannot be checked. Refresh cluster facts to retry; Validate still works.`);
  }
  const engine = form.engine || 'vllm';
  if (!ENGINES.includes(engine)) err('engine', `engine must be one of ${ENGINES.join(' / ')}`, 'engine');

  const opts = optionStates(form, facts);

  // 名字
  const name = form.name;
  if (typeof name !== 'string' || !name) err('name', 'Name is required', 'name');
  else if (name.length > 63 || !DNS_LABEL.test(name)) err('name', 'Name must be a lowercase DNS label: a-z, 0-9 and "-", at most 63 characters', 'name');
  else if (!MODEL_NAME.test(name)) err('name', 'Name is also used as spec.modelName and must match ^[a-zA-Z0-9](-*[a-zA-Z0-9]){0,62}', 'name');
  if (mode === 'standard' && form.servedModelName !== undefined && form.servedModelName !== '') {
    if (typeof form.servedModelName !== 'string' || !MODEL_NAME.test(form.servedModelName)) {
      err('servedModelName', 'Served model name becomes spec.modelName and must match ^[a-zA-Z0-9](-*[a-zA-Z0-9]){0,62}', 'servedModelName');
    }
  }
  const ns = form.namespace === undefined || form.namespace === '' ? 'default' : form.namespace;
  if (typeof ns !== 'string' || ns.length > 63 || !DNS_LABEL.test(ns)) err('namespace', 'Namespace must be a lowercase DNS label', 'namespace');

  if (engine in opts.engine && opts.engine[engine]) err('engine', opts.engine[engine], 'engine');

  // 实例
  if (typeof form.instanceType !== 'string' || !/^ml\.[a-z0-9-]+\.[a-z0-9]+$/.test(form.instanceType)) {
    err('instanceType', 'Pick an instance type (ml.*)', 'instanceType');
  }

  // 模型来源
  const model = isObj(form.model) ? form.model : {};
  const source = model.source || 's3';
  if (source === 's3') {
    const m = /^s3:\/\/([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])\/(.+)$/.exec(String(model.s3Uri || ''));
    // 路径是否存在由 Validate / Deploy 实际查 S3（routes/hpiDeploy.js checkModelPath），render 不碰集群
    if (!m) err('model', 'S3 model path must look like s3://bucket/prefix', 'model.s3Uri');
  } else if (source === 'fsx') {
    if (!/^fs-[0-9a-f]{8,17}$/.test(String(model.fsxFileSystemId || ''))) err('model', 'FSx file system ID must look like fs-0123456789abcdef0', 'model.fsxFileSystemId');
    if (!model.fsxLocation) err('model', 'FSx model path is required', 'model.fsxLocation');
  } else if (source === 'huggingface') {
    if (!model.hfModelId || typeof model.hfModelId !== 'string') err('model', 'Hugging Face model ID is required', 'model.hfModelId');
    if (!model.hfTokenSecret) warn('hf-token', 'No token Secret set: gated Hugging Face models will fail to download');
  } else {
    err('model', 'Model source must be s3, fsx or huggingface', 'model.source');
  }

  // 入口
  const entry = isObj(form.entry) ? form.entry : {};
  const entryType = entry.type || 'direct';
  if (!ENTRIES.includes(entryType)) err('entry', `entry.type must be one of ${ENTRIES.join(' / ')}`, 'entry.type');
  else if (opts.entry[entryType]) err('entry', opts.entry[entryType], 'entry.type');
  if (entryType === 'gateway' && mode === 'standard') {
    if (!entry.gatewayName) err('entry', 'Gateway name is required', 'entry.gatewayName');
    else if (!DNS_LABEL.test(String(entry.gatewayName))) err('entry', 'Gateway name must be a lowercase DNS label', 'entry.gatewayName');
    else {
      // 同一网关里 modelName 唯一（IGC CEL）：operator 写不进去，部署会停在网关 Failed
      const g = ((facts && facts.gateways) || []).find((x) => x.namespace === ns && x.name === entry.gatewayName);
      const modelName = servedModelName(form);
      if (g && g.models.includes(modelName)) {
        err('entry', `Gateway ${entry.gatewayName} already serves model name ${modelName}; deploy with Direct and use Switch on the Gateways tab to replace it`, 'entry.gatewayName');
      }
    }
    // 与 iecBuilder 一致：表单没填镜像时按默认镜像判断
    const effectiveImage = form.image || defaultImage(form, facts);
    if (!imageVersion(effectiveImage)) warn('gateway-version', `Cannot read the engine version from image "${effectiveImage || ''}"; Gateway needs ${engine === 'sglang' ? 'SGLang >= 0.3.5.post1' : 'vLLM >= 0.9.2'}`);
  }
  const strategy = entry.routingStrategy || 'prefixaware';
  if (usesIntelligentRouter(mode, entryType)) {
    if (!ROUTING_STRATEGIES.includes(strategy)) err('entry', `routingStrategy must be one of ${ROUTING_STRATEGIES.join(' / ')}`, 'entry.routingStrategy');
    else if (opts.routingStrategy[strategy]) err('entry', opts.routingStrategy[strategy], 'entry.routingStrategy');
    else if (strategy === 'kvaware') warn('kvaware-completions', 'kvaware routing requires invocationEndpoint /completions, so the endpoint is registered on v1/completions');
  }

  // 互斥：Dynamo 与 pdSpec / intelligentRoutingSpec / kvCacheSpec；Gateway 与 intelligentRoutingSpec
  const kv = isObj(form.kvCache) ? form.kvCache : {};
  const kvOn = !!(kv.l1 || kv.l2);
  if (mode === 'dynamo') {
    if (kvOn) err('dynamo-exclusive', 'dynamoSpec cannot be combined with kvCacheSpec; add an LMCache --kv-transfer-config to engine args instead', 'kvCache');
    if (isObj(form.dpd) && form.dpd.enabled) err('dynamo-exclusive', 'dynamoSpec cannot be combined with pdSpec; use Dynamo disaggregated serving', 'dpd');
  } else if (kvOn && mode === 'standard') {
    if (kv.l1 && opts.kvCache.l1) err('kv-cache', opts.kvCache.l1, 'kvCache.l1');
    if (kv.l2 && opts.kvCache.l2) err('kv-cache', opts.kvCache.l2, 'kvCache.l2');
    if (kv.l2 && kv.l2Backend === 'redis' && !kv.l2RedisUrl) err('kv-cache', 'Redis L2 cache needs a Redis URL', 'kvCache.l2RedisUrl');
  }

  // GPU 需求与容量
  const demand = gpuDemand(form);
  const checkedTypes = new Set();
  for (const d of demand) {
    const spec = instanceSpec(d.instanceType, facts);
    const nodesOfType = ((facts && facts.nodes) || []).filter((n) => n.type === d.instanceType);
    if (d.replicas < 1 && !(mode === 'standard' && form.autoscaling && form.autoscaling.enabled)) {
      err('replicas', `${d.role}: replicas must be at least 1`, `${d.role}.replicas`);
    }
    const perNode = d.gpusPerReplica / d.nodesPerReplica;
    if (mode === 'dynamo') {
      if (d.nodesPerReplica > 1 && !spec.efa) {
        err('dynamo-multinode-efa', `${d.role}: multi-node workers need EFA devices; ${d.instanceType} has none`, `dynamo.${d.role}.nodesPerReplica`);
      }
      if (d.gpusPerReplica % d.nodesPerReplica !== 0) {
        err('dynamo-gpu-split', `${d.role}: TP x PP = ${d.gpusPerReplica} GPUs does not divide evenly across ${d.nodesPerReplica} nodes`, `dynamo.${d.role}.tp`);
      } else if (spec.gpus && perNode > spec.gpus) {
        const need = Math.ceil(d.gpusPerReplica / spec.gpus);
        err('dynamo-gpu-split', `${d.role}: ${d.gpusPerReplica} GPUs per worker need ${need} nodes of ${d.instanceType} (${spec.gpus} GPUs each) — set nodes/replica to ${need}`, `dynamo.${d.role}.nodesPerReplica`);
      }
    } else if (spec.gpus && d.gpusPerReplica > spec.gpus) {
      err('gpu-fit', `${d.role}: ${d.gpusPerReplica} ${unitText(spec)} per replica exceed the ${spec.gpus} ${unitText(spec)} of one ${d.instanceType}`, 'gpusPerReplica');
    }
    if (mode !== 'dynamo' && spec.perDevice > 1 && d.gpusPerReplica % spec.perDevice !== 0) {
      err('neuron-device-split', `${d.role}: ${d.gpusPerReplica} NeuronCores per replica must be a multiple of ${spec.perDevice} — each Neuron device on ${d.instanceType} has ${spec.perDevice} logical NeuronCores (LNC=${spec.lnc})`, 'gpusPerReplica');
    }

    if (!checkedTypes.has(d.instanceType)) {
      checkedTypes.add(d.instanceType);
      const reason = reservedReason(d.instanceType, facts);
      if (reason) err('reserved', `${d.instanceType} is reserved: ${reason}`, 'instanceType');
      // DPD 的机型限制由下面「DPD 专项」报错
      if (mode === 'dynamo' && isNeuron(spec)) err('neuron-scope', `${d.instanceType}: Neuron instances support Colocated only; Dynamo runs on NVIDIA GPUs`, 'instanceType');
      if (facts && Array.isArray(facts.nodes) && !nodesOfType.length) {
        const pools = karpenterPools(d.instanceType, facts);
        if (pools.length) warn('karpenter', `No ${d.instanceType} nodes yet; Karpenter NodePool ${pools.join(', ')} adds them once the pods are pending (a few minutes)`);
        else err('capacity', `No ${d.instanceType} nodes in this cluster — Validate only`, 'instanceType');
      }
      if (nodesOfType.some((n) => n.capacityType === 'spot')) warn('spot', `${d.instanceType} runs on Spot capacity and can be interrupted`);
    }
  }

  // 按实例类型汇总空闲加速器（多节点副本按节点算）
  if (facts && Array.isArray(facts.nodes)) {
    const byType = {};
    for (const d of demand) {
      byType[d.instanceType] = byType[d.instanceType] || [];
      byType[d.instanceType].push(d);
    }
    for (const [type, list] of Object.entries(byType)) {
      const nodes = facts.nodes.filter((n) => n.type === type);
      if (!nodes.length) continue;
      const fit = placeOnNodes(list, nodes, instanceSpec(type, facts).gpus);
      if (!fit.fits) {
        const need = list.reduce((s, d) => s + d.replicas * d.gpusPerReplica, 0);
        const free = nodes.reduce((s, n) => s + n.freeGpus, 0);
        // 与旧表单一致：容量不够也允许部署，pod 排队等资源；只提示，不阻止
        const pools = karpenterPools(type, facts);
        const unit = unitText(instanceSpec(type, facts));
        if (pools.length) warn('karpenter', `${type}: needs ${need} ${unit}, ${free} free now; Karpenter NodePool ${pools.join(', ')} adds nodes for the pending pods`);
        else warn('capacity', `Not enough free ${unit} on ${type} right now: needs ${need}, ${free} free across ${nodes.length} node(s) — new pods stay Pending until they free up`);
      }
    }
  } else {
    warn('facts', 'Cluster capacity not loaded yet; free accelerators were not checked');
  }

  // DPD 专项
  if (mode === 'dpd') {
    if (form.instanceType && !DPD_INSTANCE_TYPES.includes(form.instanceType)) {
      err('dpd-efa-rdma', `DPD needs EFA GPUDirect RDMA; ${form.instanceType} is not one of ${DPD_INSTANCE_TYPES.join(', ')}`, 'instanceType');
    }
    const nodes = ((facts && facts.nodes) || []).filter((n) => n.type === form.instanceType);
    const azs = new Set(nodes.map((n) => n.az).filter(Boolean));
    if (azs.size > 1) warn('dpd-same-az', `${form.instanceType} nodes span ${[...azs].join(', ')}; prefill and decode are pinned to one AZ (topologySpec.sameAZ)`);
    const thr = form.dpd && form.dpd.routingThreshold;
    if (thr !== undefined && (!Number.isInteger(Number(thr)) || Number(thr) < 0)) err('dpd', 'routingThreshold must be a non-negative integer', 'dpd.routingThreshold');
  }

  // Dynamo 专项
  if (mode === 'dynamo') {
    const d = isObj(form.dynamo) ? form.dynamo : {};
    if (d.routingMode && !DYNAMO_ROUTING.includes(d.routingMode)) err('dynamo', `Router must be one of ${DYNAMO_ROUTING.join(' / ')}`, 'dynamo.routingMode');
    if (int(d.frontendReplicas, 1) < 1) err('dynamo', 'Frontend replicas must be at least 1', 'dynamo.frontendReplicas');
    const roles = dynamoRoles(form);
    const p = kvPath(form, facts);
    if (d.serving === 'disaggregated') {
      if (p === TCP) {
        const why = engine === 'sglang' ? 'SGLang always transfers KV over TCP'
          : `${roles.map((r) => r.instanceType).filter((v, i, a) => a.indexOf(v) === i).join(' / ')} cannot move KV over EFA for this layout`;
        warn('kv-tcp', `KV transfer falls back to TCP (${why}); it deploys, but disaggregation gains are limited`);
      }
      if (int(form.replicas, 1) !== 1 && form.replicas !== undefined) warn('dynamo-replicas', 'spec.replicas is ignored for disaggregated endpoints; set prefill / decode replicas');
    }
    for (const r of roles) {
      if (r.instanceType !== form.instanceType && reservedReason(r.instanceType, facts) === null && facts && Array.isArray(facts.instances) && !facts.instances.some((i) => i.type === r.instanceType)) {
        warn('role-instance', `${r.role} instance type ${r.instanceType} is not in this cluster`);
      }
    }
    // dynamoSpec 不能约束 frontend 的节点（operator / Grove 会回写 DGD、PodClique 上加的 affinity，
    // KAI 按 CPU binpack 会优先放到最满的节点）。有保留实例时阻止部署、保留 Validate，
    // 引导改走 Import DGD（raw DGD 不归 operator 管，可以给每个组件写 nodeAffinity）。
    // 实测记录见 developer-docs/261207-hyperpod-inference-ui/CLUSTER_SETUP.md C4。
    if (((facts && facts.instances) || []).some((i) => i.reserved)) {
      err('frontend-placement', 'The Dynamo frontend cannot be pinned with dynamoSpec yet, and this cluster has reserved nodes it could land on. Validate still works; to run Dynamo here, use Import DGD and set nodeAffinity on every component.');
    }
  }

  // 自动扩缩容
  const as = isObj(form.autoscaling) ? form.autoscaling : {};
  if (as.enabled) {
    const trigger = as.trigger || 'cloudwatch';
    if (!['prometheus', 'cloudwatch'].includes(trigger)) err('autoscaling', 'Autoscaling trigger must be prometheus or cloudwatch', 'autoscaling.trigger');
    const ranges = perRoleAutoscaling(form)
      ? ['prefill', 'decode'].map((role) => [role, (as.roles && as.roles[role]) || as])
      : [['endpoint', as]];
    for (const [role, r] of ranges) {
      const min = int(r.min, 1);
      const max = int(r.max, 2);
      if (min < 0 || max < 1 || min > max) err('autoscaling', `${role}: autoscaling needs 0 <= min <= max and max >= 1`, 'autoscaling');
      if (mode === 'dynamo' && min < 1) err('autoscaling', `${role}: Dynamo endpoints need minReplicaCount >= 1 (no scale-to-zero)`, 'autoscaling');
      // 自己写的查询可以用不依赖 Pod 的指标，只检查默认查询
      else if (trigger === 'prometheus' && min === 0 && !as.prometheusQuery) err('autoscaling', `${role}: ${POD_METRICS_NEED_A_POD}`, 'autoscaling');
    }
    if (trigger === 'prometheus' && !/^https:\/\/aps-workspaces\.[a-z0-9-]+\.amazonaws\.com\/workspaces\/ws-[a-z0-9-]+\/?$/.test(String(as.prometheusServerAddress || ''))) {
      err('autoscaling', 'Prometheus trigger needs the AMP workspace URL (https://aps-workspaces.<region>.amazonaws.com/workspaces/ws-...)', 'autoscaling.prometheusServerAddress');
    }
    if (trigger === 'cloudwatch') warn('cloudwatch-endpoint', 'CloudWatch Invocations scaling registers a SageMaker endpoint (spec.endpointName) for the metric');
  }

  const adv = isObj(form.advanced) ? form.advanced : {};
  if (adv.maxDeployTimeInSeconds !== undefined && adv.maxDeployTimeInSeconds !== '' && (!Number.isInteger(Number(adv.maxDeployTimeInSeconds)) || Number(adv.maxDeployTimeInSeconds) < 60)) {
    err('advanced', 'maxDeployTimeInSeconds must be an integer >= 60', 'advanced.maxDeployTimeInSeconds');
  }
  const port = int(form.port, 8000);
  if (port < 1024 || port > 65535) err('port', 'Port must be between 1024 and 65535', 'port');

  return { errors, warnings };
}

/** 分离式（DPD / Dynamo disaggregated）按角色扩缩容。 */
function perRoleAutoscaling(form) {
  return form.mode === 'dpd' || (form.mode === 'dynamo' && form.dynamo && form.dynamo.serving === 'disaggregated');
}

/**
 * 把各角色副本 first-fit 放到节点上（只算 GPU）。现有节点放不下的部分放到虚拟的「还需要的节点」上
 * （每个 capacity 个 GPU），所以 fits = 没有用到虚拟节点。
 * 多节点副本：每个节点放 gpusPerReplica / nodesPerReplica 个，需要 nodesPerReplica 个不同节点。
 */
function placeOnNodes(demandList, nodes, capacity) {
  const state = (nodes || []).map((n) => ({ node: n, free: Math.max(0, n.freeGpus || 0), slots: [], virtual: false }));
  for (const d of demandList) {
    const perNode = Math.max(1, Math.ceil(d.gpusPerReplica / d.nodesPerReplica));
    for (let rep = 0; rep < d.replicas; rep += 1) {
      let candidates = state.filter((s) => s.free >= perNode).slice(0, d.nodesPerReplica);
      while (candidates.length < d.nodesPerReplica) {
        const cap = Math.max(capacity || 0, perNode);
        state.push({ node: { type: d.instanceType, gpus: cap, freeGpus: cap }, free: cap, slots: [], virtual: true });
        candidates = state.filter((s) => s.free >= perNode).slice(0, d.nodesPerReplica);
      }
      for (const c of candidates) {
        c.free -= perNode;
        for (let g = 0; g < perNode; g += 1) c.slots.push({ role: d.role, replica: rep });
      }
    }
  }
  return { fits: !state.some((s) => s.virtual), state };
}

module.exports = {
  POD_METRICS_NEED_A_POD,
  INSTANCE_TABLE,
  DPD_INSTANCE_TYPES,
  IMAGES,
  RULES,
  DYNAMO_VERSION,
  MODES,
  ENGINES,
  ROUTING_STRATEGIES,
  DYNAMO_ROUTING,
  instanceSpec,
  isNeuron,
  unitText,
  usesIntelligentRouter,
  servedModelName,
  gatewayAttachState,
  gatewaySwitchState,
  GIG_MAX_MODELS,
  dynamoImage,
  dynamoRoles,
  gpuDemand,
  kvPath,
  dynamoUsesEfa,
  defaultImage,
  optionStates,
  evaluate,
  perRoleAutoscaling,
  placeOnNodes,
  pipelineParallel,
  imageVersion,
};
