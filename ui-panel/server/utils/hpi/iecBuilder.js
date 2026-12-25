/**
 * HyperPod Inference — 部署表单 → InferenceEndpointConfig（PLAN.md §5.1）.
 *
 * 纯计算，不碰集群：`render(form, facts)` 返回
 * `{ object, yaml, lines, topology, managedResources, warnings, errors, options }`。
 * facts 是 capabilities.js 采集到的集群事实（节点、模型、保留实例），可以为 null。
 *
 * YAML 一律由 JS 对象经 `YAML.stringify()` 生成（DEVELOPER_GUIDE「不要用字符串拼 YAML」），
 * 数值字段显式 Number()，字符串字段显式 String()。字段名以集群 CRD 为准
 * （`kubectl explain inferenceendpointconfig.spec`，Operator v3.8.3）。
 */
const YAML = require('yaml');
const rules = require('./servingRules');
const { ENGINE_METRICS } = require('./gatewayInspector');

const API_VERSION = 'inference.sagemaker.aws.amazon.com/v1';
const MODEL_MOUNT = '/opt/ml/model';

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const int = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : d;
};
const strList = (v) => (Array.isArray(v) ? v.filter((x) => x !== null && x !== undefined && x !== '').map((x) => String(x)) : []);

function parseS3Uri(uri) {
  const m = /^s3:\/\/([^/]+)\/(.+?)\/*$/.exec(String(uri || ''));
  return m ? { bucket: m[1], key: m[2] } : null;
}

function modelSourceConfig(form, facts, { prefetch }) {
  const model = isObj(form.model) ? form.model : {};
  const source = model.source || 's3';
  if (source === 'huggingface') {
    const hf = { modelId: String(model.hfModelId || '') };
    if (model.hfTokenSecret) hf.tokenSecretRef = { name: String(model.hfTokenSecret), key: 'token' };
    return { modelSourceType: 'huggingface', huggingFaceModel: hf };
  }
  if (source === 'fsx') {
    return {
      modelSourceType: 'fsx',
      fsxStorage: { fileSystemId: String(model.fsxFileSystemId || '') },
      modelLocation: String(model.fsxLocation || ''),
    };
  }
  const s3 = parseS3Uri(model.s3Uri) || { bucket: '', key: '' };
  // bucket 的 region 不一定等于集群 region（DEVELOPER_GUIDE「AWS 调用显式带集群 region」）
  const region = String(model.s3Region || (facts && facts.bucket && facts.bucket.name === s3.bucket && facts.bucket.region)
    || (facts && facts.cluster && facts.cluster.region) || '');
  const cfg = {
    modelSourceType: 's3',
    s3Storage: { bucketName: s3.bucket, region },
    modelLocation: s3.key,
  };
  if (prefetch) cfg.prefetchEnabled = true;
  return cfg;
}

function envList(form, extra) {
  const out = [];
  const seen = new Set();
  const push = (name, value) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    out.push({ name: String(name), value: String(value) });
  };
  const adv = isObj(form.advanced) ? form.advanced : {};
  // 用户填的优先（同名时覆盖内置默认）
  for (const e of Array.isArray(adv.env) ? adv.env : []) {
    if (isObj(e) && e.name) push(e.name, e.value === undefined || e.value === null ? '' : e.value);
  }
  for (const [k, v] of extra) push(k, v);
  return out;
}

/**
 * 每个 Pod 的加速器资源。count 是 tensor parallel size（GPU 卡数 / logical NeuronCore 数），
 * 按机型换成要申请的资源：GPU 写 nvidia.com/gpu；Neuron 按整颗设备写 aws.amazon.com/neuron
 * （count ÷ 每设备 logical NeuronCore 数；不能整除时 servingRules.evaluate 报 neuron-device-split）。
 */
function acceleratorResources(count, adv, accel) {
  const n = String(Math.max(1, Math.ceil(Math.max(1, int(count, 1)) / accel.perDevice)));
  const requests = { [accel.resourceName]: n };
  const limits = { [accel.resourceName]: n };
  if (adv.cpu) requests.cpu = String(adv.cpu);
  if (adv.memory) requests.memory = String(adv.memory);
  return { requests, limits };
}

function readinessProbe(form, port) {
  const adv = isObj(form.advanced) ? form.advanced : {};
  const p = isObj(adv.readinessProbe) ? adv.readinessProbe : null;
  if (!p || !p.enabled) return undefined;
  return {
    readinessProbe: {
      httpGet: { path: String(p.path || '/health'), port: Number(port) },
      initialDelaySeconds: Math.max(0, int(p.initialDelaySeconds, 30)),
      periodSeconds: Math.max(1, int(p.periodSeconds, 10)),
    },
  };
}

/** 标准 / DPD 的引擎启动参数。 */
function engineCommand(form, { modelName, port, tp }) {
  const engine = form.engine || 'vllm';
  const userArgs = strList(form.engineArgs);
  if (engine === 'sglang') {
    const args = ['--model-path', MODEL_MOUNT, '--served-model-name', modelName, '--host', '0.0.0.0', '--port', String(port), '--tp', String(tp)];
    // 指标：metrics.enabled 依赖 /metrics；Gateway 也需要（PLAN.md §5.1）
    if (!userArgs.includes('--enable-metrics')) args.push('--enable-metrics');
    return { command: ['python3', '-m', 'sglang.launch_server'], args: [...args, ...userArgs] };
  }
  const args = ['--model', MODEL_MOUNT, '--served-model-name', modelName, '--host', '0.0.0.0', '--port', String(port), '--tensor-parallel-size', String(tp)];
  return { command: ['vllm', 'serve'], args: [...args, ...userArgs] };
}

function autoScalingSpec(as, { name, modelName, engine, min, max }) {
  const spec = {
    minReplicaCount: Number(min),
    maxReplicaCount: Number(max),
    pollingInterval: 30,
    cooldownPeriod: 300,
    scaleDownStabilizationTime: 300,
    scaleUpStabilizationTime: 0,
  };
  if ((as.trigger || 'cloudwatch') === 'prometheus') {
    spec.prometheusTrigger = {
      name: 'concurrency',
      serverAddress: String(as.prometheusServerAddress || ''),
      // 默认按引擎取「正在处理的请求数」指标（与 Gateways 计分板同一份指标名）；SGLang 没有 vllm:* 指标
      // model_name 标签是引擎的 --served-model-name
      query: String(as.prometheusQuery || `sum(${(ENGINE_METRICS[engine] || ENGINE_METRICS.vllm).running[0]}{model_name="${modelName}"})`),
      targetValue: Number(as.targetValue || 4),
      metricType: 'Average',
    };
  } else {
    spec.cloudWatchTrigger = {
      name: 'invocations',
      namespace: 'AWS/SageMaker',
      metricName: 'Invocations',
      // CloudWatch 按完整的维度组合匹配。SageMaker 只发布带 VariantName 的指标，只写 EndpointName 读不到数据，
      // KEDA 按 0 处理，永远不扩容（2026-12-25 在线上端点确认）。operator 注册的端点 variant 固定叫 AllTraffic
      dimensions: [{ name: 'EndpointName', value: String(name) }, { name: 'VariantName', value: 'AllTraffic' }],
      metricStat: 'Sum',
      targetValue: Number(as.targetValue || 100),
    };
  }
  return spec;
}

/** 表单 → IEC 对象（不做规则判断；规则在 servingRules.evaluate）。 */
function buildObject(form, facts) {
  const mode = form.mode;
  const engine = form.engine || 'vllm';
  const name = String(form.name || '');
  const modelName = rules.servedModelName(form);
  const namespace = String(form.namespace || 'default');
  const port = int(form.port, 8000);
  const adv = isObj(form.advanced) ? form.advanced : {};
  const entry = isObj(form.entry) ? form.entry : {};
  const entryType = entry.type || 'direct';
  const as = isObj(form.autoscaling) ? form.autoscaling : {};
  const image = String(form.image || rules.defaultImage(form, facts));
  const accel = rules.instanceSpec(form.instanceType, facts);
  const hfLike = (form.model && form.model.source) === 'huggingface';

  const spec = {
    modelName,
    instanceType: String(form.instanceType || ''),
    invocationEndpoint: 'v1/chat/completions',
  };
  // kvaware 只支持 /completions（文档 KV-aware routing compatibility）；Standard 的 Intelligent routing 与 DPD 路由器都适用
  if (rules.usesIntelligentRouter(mode, entryType) && entry.routingStrategy === 'kvaware') {
    spec.invocationEndpoint = 'v1/completions';
  }
  if (adv.maxDeployTimeInSeconds !== undefined && adv.maxDeployTimeInSeconds !== '') {
    spec.maxDeployTimeInSeconds = Number(adv.maxDeployTimeInSeconds);
  }
  if (as.enabled && (as.trigger || 'cloudwatch') === 'cloudwatch') spec.endpointName = name;

  spec.modelSourceConfig = modelSourceConfig(form, facts, { prefetch: mode !== 'dynamo' });

  const extraEnv = [];
  if (!hfLike) extraEnv.push(['HF_HUB_OFFLINE', '1']);
  if (engine === 'sglang') extraEnv.push(['SGLANG_DISABLE_USAGE_STATS', '1']);

  if (mode === 'dynamo') {
    const d = isObj(form.dynamo) ? form.dynamo : {};
    const roles = rules.dynamoRoles(form);
    const roleSpec = (r, withReplicas) => {
      const o = {};
      if (withReplicas) o.replicas = Number(r.replicas);
      o.tensorParallelism = Number(r.tp);
      o.nodesPerReplica = Number(r.nodesPerReplica);
      if (r.instanceType && r.instanceType !== spec.instanceType) o.instanceType = String(r.instanceType);
      if (r.args.length) o.args = r.args;
      return o;
    };
    const dyn = {
      modelServer: engine,
      frontend: { replicas: Math.max(1, int(d.frontendReplicas, 1)), routingMode: String(d.routingMode || 'kv-aware') },
    };
    if (d.serving === 'disaggregated') {
      const [prefill, decode] = roles;
      dyn.disaggregation = { prefill: roleSpec(prefill, true), decode: roleSpec(decode, true) };
      if (as.enabled) {
        for (const r of [prefill, decode]) {
          const rr = (as.roles && as.roles[r.role]) || as;
          dyn.disaggregation[r.role].autoScalingSpec = autoScalingSpec(as, { name, modelName, engine, min: int(rr.min, 1), max: int(rr.max, 2) });
        }
      }
      const shared = strList(form.engineArgs);
      if (shared.length) dyn.disaggregation.args = shared;
    } else {
      const [worker] = roles;
      spec.replicas = Number(worker.replicas);
      dyn.aggregation = roleSpec(worker, false);
      const shared = strList(form.engineArgs);
      if (shared.length) dyn.aggregation.args = [...shared, ...(dyn.aggregation.args || [])];
      if (as.enabled) spec.autoScalingSpec = autoScalingSpec(as, { name, modelName, engine, min: int(as.min, 1), max: int(as.max, 2) });
    }
    spec.dynamoSpec = dyn;
    const resources = {};
    if (adv.cpu || adv.memory) {
      resources.requests = {};
      if (adv.cpu) resources.requests.cpu = String(adv.cpu);
      if (adv.memory) resources.requests.memory = String(adv.memory);
    }
    spec.worker = {
      image,
      modelInvocationPort: { containerPort: port },
      modelVolumeMount: { name: 'model-weights' },
      // Dynamo：GPU 数由 tensorParallelism 决定，不写 nvidia.com/gpu（文档 Step 4）
      resources,
    };
    const env = envList(form, extraEnv);
    if (env.length) spec.worker.environmentVariables = env;
  } else {
    const tp = Math.max(1, int(form.gpusPerReplica, 1));
    const { command, args } = engineCommand(form, { modelName, port, tp });
    spec.metrics = { enabled: true, modelMetrics: { port } };
    spec.worker = {
      image,
      modelInvocationPort: { containerPort: port },
      modelVolumeMount: { name: 'model-weights' },
      resources: acceleratorResources(tp, adv, accel),
    };
    const dpdEnv = mode === 'dpd'
      ? [['PD_BUFFER_SIZE', '8589934592'], ['LMCACHE_SAVE_DECODE_CACHE', 'False'], ['PYTHONHASHSEED', '0']]
      : [];
    spec.worker.environmentVariables = envList(form, [...extraEnv, ...dpdEnv]);
    // DPD 文档示例不写 command（由镜像入口启动 vLLM，各角色 args 合并进 worker.args）
    if (mode !== 'dpd') spec.worker.command = command;
    spec.worker.args = args;
    const probes = readinessProbe(form, port);
    if (probes) spec.worker.probes = probes;

    if (mode === 'standard') {
      spec.replicas = Math.max(0, int(form.replicas, 1));
      if (as.enabled) spec.autoScalingSpec = autoScalingSpec(as, { name, modelName, engine, min: int(as.min, 1), max: int(as.max, 2) });
      const kv = isObj(form.kvCache) ? form.kvCache : {};
      if (kv.l1 || kv.l2) {
        const k = {};
        if (kv.l1) k.enableL1Cache = true;
        if (kv.l2) {
          k.enableL2Cache = true;
          const backend = kv.l2Backend === 'redis' ? 'redis' : 'tieredstorage';
          k.l2CacheSpec = { l2CacheBackend: backend };
          if (backend === 'redis' && kv.l2RedisUrl) k.l2CacheSpec.l2CacheLocalUrl = String(kv.l2RedisUrl);
        }
        spec.kvCacheSpec = k;
      }
      const mc = isObj(form.modelCache) ? form.modelCache : {};
      if (mc.weights || mc.image) {
        spec.modelCacheConfig = {};
        if (mc.weights) spec.modelCacheConfig.weightsCache = { enabled: true };
        if (mc.image) spec.modelCacheConfig.imageCache = { enabled: true };
      }
      if (entryType === 'intelligentRouting') {
        spec.intelligentRoutingSpec = { enabled: true, routingStrategy: String(entry.routingStrategy || 'prefixaware') };
      } else if (entryType === 'gateway') {
        // 没填名字时不代填：servingRules.evaluate 报 'Gateway name is required'，Deploy 被拦住
        spec.inferenceGateway = { enabled: true, name: String(entry.gatewayName || '') };
      }
    } else {
      // DPD
      const p = isObj(form.dpd) ? form.dpd : {};
      const role = (r) => {
        const x = isObj(r) ? r : {};
        const o = { replicas: Math.max(0, int(x.replicas, 1)), resources: acceleratorResources(tp, adv, accel) };
        const a = strList(x.args);
        if (a.length) o.args = a;
        return o;
      };
      spec.pdSpec = {
        prefillSpec: role(p.prefill),
        decodingSpec: role(p.decode),
        routingThreshold: Math.max(0, int(p.routingThreshold, 4096)),
        topologySpec: { sameAZ: true },
      };
      if (as.enabled) {
        const rr = (r) => (as.roles && as.roles[r]) || as;
        spec.pdSpec.autoScalingSpec = {
          prefillAutoScaling: autoScalingSpec(as, { name, modelName, engine, min: int(rr('prefill').min, 1), max: int(rr('prefill').max, 2) }),
          decodingAutoScaling: autoScalingSpec(as, { name, modelName, engine, min: int(rr('decode').min, 1), max: int(rr('decode').max, 2) }),
        };
      }
      // DPD 路由器选择 prefiller 的策略（文档 Configure the routing strategy）
      spec.intelligentRoutingSpec = { enabled: true, routingStrategy: String(entry.routingStrategy || 'prefixaware') };
      spec.loadBalancer = { healthCheckPath: '/health' };
    }
  }

  return {
    apiVersion: API_VERSION,
    kind: 'InferenceEndpointConfig',
    metadata: { name, namespace },
    spec,
  };
}

// ---------------------------------------------------------------------------
// Topology（PLAN.md §5.4）
// ---------------------------------------------------------------------------
function topologyFor(form, facts, kvPath) {
  const mode = form.mode;
  const entry = isObj(form.entry) ? form.entry : {};
  const entryType = entry.type || 'direct';
  let topoEntry;
  if (mode === 'dynamo') {
    const d = isObj(form.dynamo) ? form.dynamo : {};
    topoEntry = { kind: 'dynamo-frontend', label: `ALB → Dynamo frontend (${d.routingMode || 'kv-aware'})`, replicas: Math.max(1, int(d.frontendReplicas, 1)), placement: 'any node (no GPU)' };
  } else if (mode === 'dpd') {
    const thr = Math.max(0, int(form.dpd && form.dpd.routingThreshold, 4096));
    topoEntry = { kind: 'dpd-router', label: `ALB → DPD router (prefill when prompt ≥ ${thr} tokens, ${entry.routingStrategy || 'prefixaware'})`, replicas: 1, placement: 'hyperpod-inference-system' };
  } else if (entryType === 'gateway') {
    topoEntry = { kind: 'gateway', label: `Inference Gateway ${entry.gatewayName || '…'} (model = ${rules.servedModelName(form) || '…'})`, replicas: 0 };
  } else if (entryType === 'intelligentRouting') {
    topoEntry = { kind: 'intelligent-router', label: `ALB → Intelligent router (${entry.routingStrategy || 'prefixaware'})`, replicas: 1 };
  } else {
    topoEntry = { kind: 'alb', label: 'ALB (direct, least outstanding requests)', replicas: 0 };
  }

  const demand = rules.gpuDemand(form);
  const required = demand.reduce((s, d) => s + d.replicas * d.gpusPerReplica, 0);
  const warnings = [];
  const nodes = [];
  let available = 0;
  let fits = true;

  const byType = {};
  for (const d of demand) (byType[d.instanceType] = byType[d.instanceType] || []).push(d);
  for (const [type, list] of Object.entries(byType)) {
    const spec = rules.instanceSpec(type, facts);
    const live = facts && Array.isArray(facts.nodes) ? facts.nodes.filter((n) => n.type === type) : null;
    const reserved = !!(facts && facts.reserved && facts.reserved[type] !== undefined);
    // 没有集群事实时按实例表画理想摆放（全部是虚拟节点）
    const placed = rules.placeOnNodes(list, live || [], spec.gpus);
    if (live) {
      available += live.reduce((s, n) => s + Math.max(0, n.freeGpus || 0), 0);
      if (!placed.fits) fits = false;
    }
    placed.state.forEach((s, i) => {
      const used = s.virtual ? 0 : Math.max(0, (s.node.gpus || 0) - Math.max(0, s.node.freeGpus || 0));
      let label = '';
      if (s.virtual && live) label = live.length ? 'needs another node' : 'not in this cluster';
      else if (used) label = `${used} ${rules.unitText(spec)} in use by other workloads`;
      nodes.push({
        id: `${type}-${i}`,
        instanceType: type,
        gpus: s.node.gpus,
        unit: spec.unit,
        lnc: spec.lnc,
        efa: s.virtual ? spec.efa : s.node.efa,
        az: s.virtual ? undefined : s.node.az,
        spot: !s.virtual && s.node.capacityType === 'spot',
        reserved,
        label,
        slots: [
          ...Array.from({ length: used }, () => ({ role: 'in-use' })),
          ...s.slots,
          ...Array.from({ length: Math.max(0, s.free) }, () => ({ role: 'free' })),
        ],
      });
    });
  }

  const spot = nodes.some((n) => n.spot);
  if (spot) warnings.push('Spot capacity — pods can be interrupted');
  return {
    entry: topoEntry,
    nodes,
    kvPath: kvPath || null,
    // unit：表单所选机型的计数单位（Dynamo 多机型角色也都是 GPU）
    gpuFit: { required, available: facts && Array.isArray(facts.nodes) ? available : required, fits, unit: rules.instanceSpec(form.instanceType, facts).unit },
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Managed resources（PLAN.md §5.4；Deploy 预览里一律 planned）
// ---------------------------------------------------------------------------
function managedResourcesFor(form, object) {
  const spec = object.spec;
  const name = object.metadata.name || '<name>';
  const ns = object.metadata.namespace;
  const planned = (kind, n, note) => ({ kind, name: n, status: 'planned', ...(note ? { note } : {}) });
  const op = [];
  const groups = [];
  const s3 = spec.modelSourceConfig && spec.modelSourceConfig.modelSourceType === 's3';
  if (s3 || (spec.modelSourceConfig && spec.modelSourceConfig.modelSourceType === 'fsx')) {
    op.push(planned('PersistentVolume + Claim', `${name}`, `${spec.modelSourceConfig.modelSourceType.toUpperCase()} model volume (CSI)`));
  }
  if (spec.dynamoSpec) {
    op.push(planned('DynamoGraphDeployment', name, 'generated from dynamoSpec'));
    op.push(planned('NetworkPolicy', `${name}-*`, 'limits traffic to the endpoint pods'));
  } else if (spec.pdSpec) {
    op.push(planned('Deployment', `prefill-${name}`, `${spec.pdSpec.prefillSpec.replicas} replica(s)`));
    op.push(planned('Deployment', `decode-${name}`, `${spec.pdSpec.decodingSpec.replicas} replica(s)`));
    op.push(planned('Router Deployment', `${name}-${ns}-router`, 'conditional routing by prompt length'));
  } else {
    op.push(planned('Deployment', name, `${spec.replicas} replica(s)`));
    if (spec.intelligentRoutingSpec) op.push(planned('Router Deployment', `${name}-${ns}-router`, spec.intelligentRoutingSpec.routingStrategy));
    if (spec.kvCacheSpec) op.push(planned('KV cache (LMCache)', '', [spec.kvCacheSpec.enableL1Cache && 'L1 CPU', spec.kvCacheSpec.enableL2Cache && `L2 ${spec.kvCacheSpec.l2CacheSpec.l2CacheBackend}`].filter(Boolean).join(' + ')));
  }
  const entry = spec.pdSpec || spec.intelligentRoutingSpec ? `${name}-${ns}` : name; // the router's objects carry the namespace
  op.push(planned('Service', `${entry}-routing-service`));
  op.push(planned('Ingress', `alb-${entry}`, 'drives the ALB'));
  op.push(planned('Certificate', name, 'TLS via cert-manager'));
  if (spec.metrics && spec.metrics.enabled) op.push(planned('Metrics config', name, 'scraped by HyperPod observability'));
  if (spec.modelCacheConfig) {
    if (spec.modelCacheConfig.weightsCache) op.push(planned('DaemonSet', `${name}-weights-cache`, 'pre-caches weights on node NVMe'));
    if (spec.modelCacheConfig.imageCache) op.push(planned('DaemonSet', `${name}-image-cache`, 'pre-pulls the image'));
  }
  groups.push({ manager: 'Inference Operator', items: op });

  if (spec.dynamoSpec) {
    const d = spec.dynamoSpec;
    const items = [planned('Frontend', `${name}-frontend`, `×${d.frontend.replicas} · ${d.frontend.routingMode}`)];
    if (d.disaggregation) {
      for (const r of ['prefill', 'decode']) {
        const x = d.disaggregation[r];
        items.push(planned(`${r[0].toUpperCase()}${r.slice(1)} workers`, '', `×${x.replicas} · TP ${x.tensorParallelism}${x.nodesPerReplica > 1 ? ` · ${x.nodesPerReplica} nodes each` : ''}`));
      }
    } else {
      const x = d.aggregation;
      items.push(planned('Workers', '', `×${spec.replicas} · TP ${x.tensorParallelism}${x.nodesPerReplica > 1 ? ` · ${x.nodesPerReplica} nodes each` : ''}`));
    }
    items.push(planned('PodCliqueSet (Grove)', name, 'gang scheduling'));
    items.push(planned('PodGroup (KAI scheduler)', name, 'all-or-nothing placement'));
    groups.push({ manager: 'Dynamo platform (operator · Grove · KAI)', items });
  }

  if (spec.inferenceGateway && spec.inferenceGateway.enabled) {
    groups.push({
      manager: 'Inference Gateway controller',
      items: [
        planned('InferenceGatewayConfig scheduler', spec.inferenceGateway.name, `modelName ${spec.modelName}`),
        planned('InferencePool', name),
        planned('Endpoint Picker (EPP)', name, 'KV / queue-aware pod scoring'),
        planned('HTTPRoute', name, 'routed by the "model" field'),
      ],
    });
  }

  const autoscaled = spec.autoScalingSpec || (spec.pdSpec && spec.pdSpec.autoScalingSpec)
    || (spec.dynamoSpec && spec.dynamoSpec.disaggregation && spec.dynamoSpec.disaggregation.prefill.autoScalingSpec);
  if (autoscaled) {
    const perRole = !spec.autoScalingSpec;
    groups.push({ manager: 'KEDA', items: perRole ? [planned('ScaledObject', `${name}-prefill`), planned('ScaledObject', `${name}-decode`)] : [planned('ScaledObject', name)] });
  }

  const aws = [planned('Application Load Balancer', '', 'internal, TLS'), planned('TLS certificate in S3', '', 'add-on tlsCertificateS3Bucket')];
  if (spec.endpointName) aws.push(planned('SageMaker endpoint', spec.endpointName, 'registered for invocation + CloudWatch metrics'));
  groups.push({ manager: 'AWS', items: aws });

  groups.push({ manager: 'HyperPod', items: [planned('Node health monitoring', ''), planned('Automatic node replacement', '', 'faulty nodes are replaced')] });
  return groups;
}

function countResources(groups) {
  let k8s = 0;
  let aws = 0;
  for (const g of groups) {
    if (g.manager === 'AWS') aws += g.items.length;
    else if (g.manager !== 'HyperPod') k8s += g.items.length;
  }
  return { k8s, aws };
}

/**
 * render：表单 → 预览。errors 非空时不允许 Deploy（Validate 仍可用）。
 */
function render(form, facts) {
  const f = isObj(form) ? form : {};
  const { errors, warnings } = rules.evaluate(f, facts);
  const options = rules.MODES.includes(f.mode) ? rules.optionStates(f, facts) : null;
  if (errors.some((e) => e.code === 'form' || e.code === 'mode')) {
    return { object: null, yaml: '', lines: 0, topology: null, managedResources: [], counts: { k8s: 0, aws: 0 }, warnings, errors, options };
  }
  const object = buildObject(f, facts);
  const yaml = YAML.stringify(object, { lineWidth: 0 });
  const kvPath = rules.kvPath(f, facts);
  const topology = topologyFor(f, facts, kvPath);
  const managedResources = managedResourcesFor(f, object);
  return {
    object,
    yaml,
    lines: yaml.split('\n').filter((l, i, a) => i < a.length - 1 || l !== '').length,
    topology,
    managedResources,
    counts: countResources(managedResources),
    image: object.spec.worker.image,
    warnings,
    errors,
    options,
  };
}

module.exports = { render, buildObject, topologyFor, managedResourcesFor, parseS3Uri, API_VERSION };
