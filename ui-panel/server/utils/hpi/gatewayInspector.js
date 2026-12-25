/**
 * Inference Gateway inspection for the Gateways page (PLAN.md §4.5 / §5.3).
 *
 * - InferenceGatewayConfig (IGC, `inference.sagemaker.aws.amazon.com/v1alpha1`) in all
 *   namespaces, with each scheduler's model-serving pods (resolved through `modelSelector`),
 *   the address (ALB ingress, else the Gateway's NLB), TLS, `spec.auth.jwt` and global
 *   routing state (condition `GlobalRoutingReady`, `status.globalRouting.vpcEndpointServiceName`,
 *   condition `MetricsPublisherReady`).
 * - Pod scoreboard from each pod's model-server `/metrics` (API server pod proxy, port =
 *   scheduler `targetPort`; on HyperPod pods that is the nginx sidecar, which proxies the
 *   model server's /metrics).
 * - `withGatewayBaseUrl()`: temporary port-forward to the gateway's Envoy service, which
 *   works from any host that can reach the API server (the internal ALB/NLB usually cannot
 *   be reached from the panel host: the node security group only admits itself).
 *
 * Schema: https://docs.aws.amazon.com/sagemaker/latest/dg/sagemaker-hyperpod-model-deployment-inference-gateway.html
 */

const { runKubectl } = require('../kubectl');
const { podProxyGet, withServicePortForward } = require('./inClusterHttp');
const { IEC } = require('./endpointInspector');

const IGC = 'inferencegatewayconfigs.inference.sagemaker.aws.amazon.com';
const MANAGED_BY = 'app.kubernetes.io/managed-by=sagemaker-inference-gateway';
const CONFIG_NAME = 'inference.sagemaker.aws.amazon.com/config-name';
const CONFIG_NS = 'inference.sagemaker.aws.amazon.com/config-namespace';

// Model-server metric names per engineType. vLLM renamed gpu_cache_usage_perc to
// kv_cache_usage_perc (v0.34.0 on this cluster exposes only the new name); both are read.
const ENGINE_METRICS = {
  vllm: {
    kv: ['vllm:kv_cache_usage_perc', 'vllm:gpu_cache_usage_perc'],
    waiting: ['vllm:num_requests_waiting'],
    running: ['vllm:num_requests_running'],
    // summed over finished_reason (stop / length / abort / error / repetition)
    requests: ['vllm:request_success_total'],
  },
  sglang: {
    kv: ['sglang:token_usage'],
    waiting: ['sglang:num_queue_reqs'],
    running: ['sglang:num_running_reqs'],
    requests: [],
  },
};

class NotFoundError extends Error {
  constructor(message) {
    super(message);
    this.status = 404;
  }
}

const isNoResourceType = (err) => /doesn't have a resource type|the server could not find the requested resource/.test(err && err.message);

async function kubectlJson(args, opts) {
  const out = await runKubectl([...args, '-o', 'json'], { timeout: 30000, ...opts });
  return JSON.parse(out);
}

// ---------------------------------------------------------------------------
// Prometheus text format
// ---------------------------------------------------------------------------

/** `name{a="b"} 1.0 [ts]` lines → Map<name, [{labels, value}]>. Comments / blanks skipped. */
function parsePrometheusText(text) {
  const out = new Map();
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{(.*)\})?\s+(\S+)(\s+\S+)?$/.exec(line);
    if (!m) continue;
    const labels = {};
    if (m[3]) {
      for (const lm of m[3].matchAll(/([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g)) labels[lm[1]] = lm[2];
    }
    const value = Number(m[4]);
    if (!out.has(m[1])) out.set(m[1], []);
    out.get(m[1]).push({ labels, value });
  }
  return out;
}

/** The first of these metrics the server exports, summed over its samples (one per engine in the pod). */
function sumFirst(metrics, names) {
  for (const n of names) {
    const samples = metrics.get(n);
    if (samples && samples.length) {
      return { name: n, count: samples.length, value: samples.reduce((a, s) => a + (Number.isFinite(s.value) ? s.value : 0), 0) };
    }
  }
  return null;
}

/** One pod's /metrics text → scoreboard numbers; a metric the server does not export is null. */
function scoreFromMetrics(text, engineType = 'vllm') {
  const names = ENGINE_METRICS[engineType] || ENGINE_METRICS.vllm;
  const metrics = parsePrometheusText(text);
  const kv = sumFirst(metrics, names.kv);
  const waiting = sumFirst(metrics, names.waiting);
  const running = sumFirst(metrics, names.running);
  const requests = sumFirst(metrics, names.requests);
  return {
    // a ratio per engine: averaged, not summed
    kvCachePct: kv ? Math.round((kv.value / kv.count) * 1000) / 10 : null,
    waiting: waiting ? waiting.value : null,
    running: running ? running.value : null,
    requestsTotal: requests ? requests.value : null,
    metricNames: { kv: kv && kv.name, waiting: waiting && waiting.name, running: running && running.name, requests: requests && requests.name },
  };
}

// ---------------------------------------------------------------------------
// Label selectors
// ---------------------------------------------------------------------------

function matchesSelector(labels = {}, selector = {}) {
  const ml = selector.matchLabels || {};
  for (const [k, v] of Object.entries(ml)) if (labels[k] !== v) return false;
  for (const e of selector.matchExpressions || []) {
    const has = Object.prototype.hasOwnProperty.call(labels, e.key);
    const vals = e.values || [];
    if (e.operator === 'In' && !(has && vals.includes(labels[e.key]))) return false;
    if (e.operator === 'NotIn' && has && vals.includes(labels[e.key])) return false;
    if (e.operator === 'Exists' && !has) return false;
    if (e.operator === 'DoesNotExist' && has) return false;
  }
  // An empty selector selects nothing here: an IGC scheduler always carries one.
  return Object.keys(ml).length > 0 || (selector.matchExpressions || []).length > 0;
}

const podReady = (p) => (p.status?.conditions || []).some((c) => c.type === 'Ready' && c.status === 'True');

// ---------------------------------------------------------------------------
// Shaping
// ---------------------------------------------------------------------------

const condition = (conds, type) => (conds || []).find((c) => c.type === type) || null;

function shapeConditions(conds) {
  return (conds || []).map((c) => ({
    type: c.type,
    status: c.status,
    reason: c.reason || '',
    message: c.message || '',
    at: c.lastTransitionTime || null,
  }));
}

/**
 * operator 写的条目：同 namespace 里有一个 IEC 名字等于 scheduler 名，并且它的 spec.inferenceGateway 指向这个网关
 * （operator v3.8.3 用 IEC 名作 scheduler 名，见 CLUSTER_SETUP.md）。
 * detaching：这个 IEC 刚从本网关移出（关掉了，或改挂到别的网关），operator 还没删掉条目。
 * 其余是直接写在 IGC 里的条目，operator 不管。
 */
function schedulerOwner(s, igc, iecs) {
  const iec = iecs.find((i) => i.metadata.namespace === igc.metadata.namespace && i.metadata.name === s.name);
  const gw = iec?.spec?.inferenceGateway || {};
  const names = [gw.name, iec?.status?.inferenceGateway?.name].filter(Boolean);
  if (!names.includes(igc.metadata.name)) return { managedBy: 'direct', deployment: null };
  return { managedBy: gw.enabled && names[0] === igc.metadata.name ? 'operator' : 'detaching', deployment: iec.metadata.name };
}

function shapeGateway(igc, { pods, nodes, gateways, ingresses, iecs = [] }) {
  const ns = igc.metadata.namespace;
  const name = igc.metadata.name;
  const spec = igc.spec || {};
  const status = igc.status || {};
  const conds = status.conditions || [];
  const readyCond = condition(conds, 'Ready');
  const grCond = condition(conds, 'GlobalRoutingReady');
  const mpCond = condition(conds, 'MetricsPublisherReady');
  const owns = (o) => o.metadata?.labels?.[CONFIG_NAME] === name && o.metadata?.labels?.[CONFIG_NS] === ns;

  const ing = ingresses.find(owns);
  const gw = gateways.find(owns);
  const albHost = ing?.status?.loadBalancer?.ingress?.[0]?.hostname || null;
  const nlbHost = (gw?.status?.addresses || []).find((a) => a.value)?.value || null;
  const tlsOn = spec.tls !== undefined && spec.tls !== null;
  const address = albHost ? `${tlsOn ? 'https' : 'http'}://${albHost}` : nlbHost ? `http://${nlbHost}` : null;

  const schedStatus = Object.fromEntries((status.schedulers || []).map((s) => [s.name, s]));
  const nsPods = pods.filter((p) => p.metadata.namespace === ns);
  const schedulers = (spec.schedulers || []).map((s) => {
    const matched = nsPods.filter((p) => matchesSelector(p.metadata.labels, s.modelSelector) && p.status?.phase !== 'Succeeded' && p.status?.phase !== 'Failed');
    const st = schedStatus[s.name] || {};
    const instanceTypes = [...new Set(matched.map((p) => nodes[p.spec?.nodeName]).filter(Boolean))];
    return {
      name: s.name,
      modelName: s.modelName,
      ...schedulerOwner(s, igc, iecs),
      selector: s.modelSelector || null,
      // status.currentScheduler is the EPP image URI (with the account ID); report the type from spec.
      scheduler: s.scheduler || 'llm-d',
      engineType: s.engineType || 'vllm',
      targetPort: s.targetPort || 8000,
      rolloutState: st.rolloutState || null,
      conditions: shapeConditions(st.conditions),
      weights: s.weights || null,
      loraAdapters: s.loraAdapters || [],
      instanceTypes,
      pods: matched.map((p) => p.metadata.name),
      podsReady: matched.filter(podReady).length,
    };
  });

  const jwt = spec.auth && spec.auth.jwt;
  return {
    namespace: ns,
    name,
    ready: readyCond ? readyCond.status === 'True' : false,
    readyReason: readyCond ? readyCond.reason || '' : 'NoStatus',
    readyMessage: readyCond ? readyCond.message || '' : 'The controller has not reported a Ready condition yet',
    address,
    addresses: { alb: albHost, nlb: nlbHost },
    tls: {
      enabled: tlsOn,
      mode: !tlsOn ? 'off' : spec.tls.acmArn ? 'acm' : 'auto-issue',
      dnsNames: status.tls?.dnsNames || [],
      issuedAt: status.tls?.issuedAt || null,
    },
    auth: {
      jwt: !!(jwt && jwt.provider),
      provider: jwt && jwt.provider ? { name: jwt.provider.name, issuer: jwt.provider.issuer } : null,
    },
    globalRouting: {
      enabled: !!spec.globalRouting?.enabled,
      state: grCond ? grCond.reason || (grCond.status === 'True' ? 'Ready' : 'NotReady') : null,
      ready: grCond ? grCond.status === 'True' : false,
      message: grCond ? grCond.message || '' : '',
      vpceService: status.globalRouting?.vpcEndpointServiceName || null,
      // 指标发布器上报的目标全局网关（status.globalRouting.metrics.gigArn）。Gateways 页按 AWS 的成员列表分组，
      // 这个字段只用来标出“接入了不在本区域列表里的全局网关”
      gigArn: status.globalRouting?.metrics?.gigArn || null,
      metricsPublisher: mpCond ? { status: mpCond.status, reason: mpCond.reason || '', message: mpCond.message || '' } : null,
    },
    bbr: { enabled: !!spec.bbr?.enabled, replicas: spec.bbr?.replicas ?? null },
    schedulers,
    conditions: shapeConditions(conds),
    createdAt: igc.metadata.creationTimestamp || null,
  };
}

async function loadContext(namespaces, { context } = {}) {
  const [podLists, iecLists, nodeText, gateways, ingresses] = await Promise.all([
    Promise.all(namespaces.map((ns) => kubectlJson(['get', 'pods', '-n', ns], { context }))),
    Promise.all(namespaces.map((ns) => kubectlJson(['get', IEC, '-n', ns], { context }).catch((err) => {
      if (isNoResourceType(err)) return { items: [] };
      throw err;
    }))),
    runKubectl(['get', 'nodes', '-o', 'custom-columns=NAME:.metadata.name,TYPE:.metadata.labels.node\\.kubernetes\\.io/instance-type', '--no-headers'], { timeout: 30000, context }),
    kubectlJson(['get', 'gateways.gateway.networking.k8s.io', '-A', '-l', MANAGED_BY], { context }).then((d) => d.items || []).catch((err) => {
      if (isNoResourceType(err)) return [];
      throw err;
    }),
    kubectlJson(['get', 'ingresses', '-A', '-l', MANAGED_BY], { context }).then((d) => d.items || []),
  ]);
  const nodes = {};
  for (const line of nodeText.split('\n')) {
    const [n, t] = line.trim().split(/\s+/);
    if (n) nodes[n] = t && t !== '<none>' ? t : null;
  }
  return { pods: podLists.flatMap((l) => l.items || []), iecs: iecLists.flatMap((l) => l.items || []), nodes, gateways, ingresses };
}

/** All IGCs. CRD missing → `{ items: [], notice }`; any other kubectl error propagates. */
async function listGateways({ context } = {}) {
  let list;
  try {
    list = await kubectlJson(['get', IGC, '-A'], { context });
  } catch (err) {
    if (isNoResourceType(err)) {
      return { items: [], notice: 'InferenceGatewayConfig CRD is not installed: the HyperPod Inference add-on v2.0.0 or later with inferenceGateway enabled provides it.' };
    }
    throw err;
  }
  const igcs = list.items || [];
  if (!igcs.length) return { items: [] };
  const ctx = await loadContext([...new Set(igcs.map((i) => i.metadata.namespace))], { context });
  return { items: igcs.map((igc) => shapeGateway(igc, ctx)) };
}

async function getRawGateway(ns, name, { context } = {}) {
  try {
    return await kubectlJson(['get', IGC, name, '-n', ns], { context });
  } catch (err) {
    if (/NotFound|not found/.test(err.message)) throw new NotFoundError(`InferenceGatewayConfig ${ns}/${name} not found`);
    throw err;
  }
}

async function getGateway(ns, name, { context } = {}) {
  const igc = await getRawGateway(ns, name, { context });
  const ctx = await loadContext([ns], { context });
  return shapeGateway(igc, ctx);
}

/**
 * Scoreboard rows for every pod behind the gateway, or only behind the scheduler that
 * serves `model`. A pod whose /metrics cannot be read gets `error` instead of numbers.
 */
async function scoreboard(gateway, { model, context } = {}) {
  const scheds = gateway.schedulers.filter((s) => !model || s.modelName === model);
  const jobs = scheds.flatMap((s) => s.pods.map((pod) => ({ s, pod })));
  return Promise.all(jobs.map(async ({ s, pod }) => {
    const base = { pod, scheduler: s.name, modelName: s.modelName, engineType: s.engineType };
    try {
      const text = await podProxyGet({ ns: gateway.namespace, pod, port: s.targetPort, path: '/metrics', context, timeout: 8000 });
      const score = scoreFromMetrics(text, s.engineType);
      return { ...base, ...score };
    } catch (err) {
      return { ...base, kvCachePct: null, waiting: null, running: null, requestsTotal: null, error: String(err.message || err).split('\n').slice(-1)[0].slice(0, 300) };
    }
  }));
}

/** The Envoy Service in front of the gateway (labels set by Envoy Gateway on its proxy Service). */
async function findEnvoyService(gwNamespace, gwName, { context } = {}) {
  const list = await kubectlJson([
    'get', 'services', '-n', gwNamespace,
    '-l', `gateway.envoyproxy.io/owning-gateway-name=${gwName},gateway.envoyproxy.io/owning-gateway-namespace=${gwNamespace}`,
  ], { context });
  const svc = (list.items || [])[0];
  if (!svc) throw new Error(`No Envoy Service found for Gateway ${gwNamespace}/${gwName}`);
  const port = (svc.spec.ports || []).find((p) => p.port === 80) || (svc.spec.ports || [])[0];
  return { name: svc.metadata.name, port: port.port };
}

/**
 * Runs `fn(baseUrl, info)` with a temporary port-forward to the IGC's Envoy proxy.
 * The port-forward is closed when fn settles.
 */
async function withGatewayBaseUrl(ns, name, fn, { context } = {}) {
  const gws = await kubectlJson(['get', 'gateways.gateway.networking.k8s.io', '-A', '-l', `${CONFIG_NAME}=${name},${CONFIG_NS}=${ns}`], { context });
  const gw = (gws.items || [])[0];
  if (!gw) throw new NotFoundError(`No Gateway object found for InferenceGatewayConfig ${ns}/${name} (controller not reconciled yet?)`);
  const svc = await findEnvoyService(gw.metadata.namespace, gw.metadata.name, { context });
  return withServicePortForward({ ns: gw.metadata.namespace, service: svc.name, port: svc.port, context }, (baseUrl) =>
    fn(baseUrl, { via: 'port-forward', service: `${gw.metadata.namespace}/${svc.name}:${svc.port}` }));
}

module.exports = {
  ENGINE_METRICS,
  NotFoundError,
  parsePrometheusText,
  scoreFromMetrics,
  matchesSelector,
  shapeGateway,
  listGateways,
  getGateway,
  getRawGateway,
  scoreboard,
  withGatewayBaseUrl,
};
