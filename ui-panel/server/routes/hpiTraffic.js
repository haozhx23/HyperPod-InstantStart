/**
 * HyperPod Inference — Slice T: Traffic（Gateways / Global Inference Gateway）.
 *
 * Feature: managed-inference（随该 feature 一起发布 / 剥离，见 release-manifest.yaml）。
 * 接口约定见 ui-panel/developer-docs/261207-hyperpod-inference-ui/PLAN.md §5.3。
 * 挂载在 /api 下，路由路径以 /hpi/ 开头。
 *
 * SSE endpoints (chat) stop their work when the client disconnects (sse.signal).
 * Request sizes are capped server-side; over-limit requests are rejected with 400
 * rather than silently clamped.
 *
 * Gateway management (create / attach / detach / switch) only uses the operator path:
 * a deployment joins a gateway through its IEC `spec.inferenceGateway`, and the operator
 * writes and removes the scheduler entry. Entries written directly in the IGC are listed
 * (managedBy: 'direct') but not changed here. Rules: servingRules.gatewayAttachState /
 * gatewaySwitchState. Every write supports `?dryRun=1` (kubectl --dry-run=server).
 */

const express = require('express');
const YAML = require('yaml');
const { runKubectl } = require('../utils/kubectl');
const { kubectlStdin, createArgs } = require('../utils/hpi/kubectlStdin');
const capabilities = require('../utils/hpi/capabilities');
const insp = require('../utils/hpi/endpointInspector');
const rules = require('../utils/hpi/servingRules');
const { collectInvalid, rejectInvalid } = require('../utils/validateInput');
const { getEffectiveRegion } = require('../utils/regionResolver');
const { openSSE } = require('../utils/hpi/sse');
const { streamChat } = require('../utils/hpi/chatStream');
const { parseChatBody } = require('../utils/hpi/chatRequest');
const kubectlContext = require('../utils/kubectlContext');
const gatewayInspector = require('../utils/hpi/gatewayInspector');
const globalGateway = require('../utils/hpi/globalGateway');
const lastResult = require('../utils/hpi/lastResult');

const router = express.Router();

let deps = {};

function initialize(injected) {
  deps = injected || {};
}

function checkNsName(req, res) {
  const { ns, name } = req.params;
  const problems = collectInvalid([['ns', ns, 'token', { maxLength: 63 }], ['name', name, 'token']]);
  if (problems.length) {
    rejectInvalid(res, problems, req.path);
    return null;
  }
  return { ns, name };
}

function checkGigId(req, res) {
  const problems = collectInvalid([['id', req.params.id, 'token', { maxLength: 63 }]]);
  if (problems.length) {
    rejectInvalid(res, problems, req.path);
    return null;
  }
  return req.params.id;
}

function bad(res, problems, path) {
  return rejectInvalid(res, problems, path);
}

const isDryRun = (req) => ['1', 'true'].includes(String(req.query.dryRun || '').toLowerCase());
const DNS_LABEL = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
const ACM_ARN = /^arn:aws[a-z-]*:acm:[a-z0-9-]+:\d{12}:certificate\/[A-Za-z0-9-]+$/;

/** Deployment names in a request body (`fields`: body keys). Returns the values, or null after a 400. */
function checkBodyNames(req, res, fields) {
  const body = req.body || {};
  const problems = collectInvalid(fields.map((f) => [f, body[f], 'token']));
  if (problems.length) {
    rejectInvalid(res, problems, req.path);
    return null;
  }
  return fields.map((f) => body[f]);
}

/**
 * New gateway with no models: an empty IGC is a valid idle state (CRD: Envoy / BBR stay up,
 * model requests 404 until a scheduler is added). tls {} = auto-issue via cert-manager + ACM.
 * Reserved instance types get a NotIn node affinity in podDefaults (BBR / EPP pods); the
 * Envoy proxy pods are not covered by podDefaults.
 */
function buildGateway({ namespace, name, tls, reserved }) {
  const spec = { bbr: { enabled: true }, tls: tls.mode === 'acm' ? { acmArn: tls.acmArn } : {}, schedulers: [] };
  const types = Object.keys(reserved || {});
  if (types.length) {
    spec.podDefaults = {
      affinity: { nodeAffinity: { requiredDuringSchedulingIgnoredDuringExecution: { nodeSelectorTerms: [{ matchExpressions: [{ key: 'node.kubernetes.io/instance-type', operator: 'NotIn', values: types }] }] } } },
    };
  }
  return { apiVersion: 'inference.sagemaker.aws.amazon.com/v1alpha1', kind: 'InferenceGatewayConfig', metadata: { name, namespace }, spec };
}

/** merge-patch the IEC's spec.inferenceGateway (attach: {enabled, name}; detach: {enabled: false}). */
function patchInferenceGateway(ns, name, value, { context, dryRun }) {
  const args = ['patch', insp.IEC, name, '-n', ns, '--type', 'merge', '-p', JSON.stringify({ spec: { inferenceGateway: value } })];
  if (dryRun) args.push('--dry-run=server');
  return runKubectl(args, { context });
}

// Switch waits for the operator to drop the old scheduler entry before attaching the new
// deployment (modelName must stay unique in the IGC). Exposed for tests.
const SWITCH_WAIT = { pollMs: 2000, timeoutMs: 120000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForSchedulerRemoval(ns, gatewayName, scheduler, context) {
  const deadline = Date.now() + SWITCH_WAIT.timeoutMs;
  for (;;) {
    const igc = await gatewayInspector.getRawGateway(ns, gatewayName, { context });
    if (!((igc.spec && igc.spec.schedulers) || []).some((s) => s.name === scheduler)) return true;
    if (Date.now() >= deadline) return false;
    await sleep(SWITCH_WAIT.pollMs);
  }
}

/** Streams one chat call to SSE: token … → metrics → done. */
async function pipeChat(sse, opts) {
  const summary = await streamChat({
    ...opts,
    signal: sse.signal,
    onToken: (text, info) => sse.send('token', { text, reasoning: !!(info && info.reasoning) }),
  });
  const { text, reasoningText, ...metrics } = summary;
  sse.send('metrics', metrics);
  sse.send('done', { finishReason: metrics.finishReason, chars: text.length + reasoningText.length });
}

/** HyperPod cluster name / ARN of the active cluster (from its cluster_info.json), for matching GIG members. */
async function activeHyperPodCluster() {
  const tag = deps.clusterManager && deps.clusterManager.getActiveCluster();
  const info = tag ? await deps.clusterManager.getClusterInfo(tag) : null;
  const hp = (info && info.hyperPodCluster) || {};
  return { tag: tag || null, name: hp.ClusterName || null, arn: hp.ClusterArn || null };
}

// ---------------------------------------------------------------------------
// Gateways
// ---------------------------------------------------------------------------

// 每个请求开头取一次活跃集群的 context，请求内的多次 kubectl 与 port-forward 都打到同一个集群
const activeContext = () => kubectlContext.resolveActiveContext() || undefined;

const activeTag = () => deps.clusterManager && deps.clusterManager.getActiveCluster();

router.get('/hpi/gateways', async (req, res) => {
  const body = await lastResult.respond(req, `gateways|${activeTag()}`, async () => {
    const r = await gatewayInspector.listGateways({ context: activeContext() });
    return { items: r.items, ...(r.notice ? { notice: r.notice } : {}) };
  });
  res.json({ success: true, ...body });
});

router.post('/hpi/gateways', async (req, res) => {
  const b = req.body || {};
  const namespace = b.namespace === undefined || b.namespace === '' ? 'default' : b.namespace;
  // tls 省略 = auto-issue（CRD 文档的默认写法 tls: {}）
  const tls = b.tls === undefined ? { mode: 'auto' } : b.tls;
  const problems = [];
  if (typeof b.name !== 'string' || b.name.length > 63 || !DNS_LABEL.test(b.name)) problems.push('name must be a lowercase DNS label: a-z, 0-9 and "-", at most 63 characters');
  if (typeof namespace !== 'string' || namespace.length > 63 || !DNS_LABEL.test(namespace)) problems.push('namespace must be a lowercase DNS label');
  if (!tls || typeof tls !== 'object' || !['auto', 'acm'].includes(tls.mode)) problems.push('tls.mode must be auto or acm');
  else if (tls.mode === 'acm' && !(typeof tls.acmArn === 'string' && ACM_ARN.test(tls.acmArn))) problems.push('tls.acmArn must be an ACM certificate ARN (arn:aws:acm:<region>:<account>:certificate/<id>)');
  if (problems.length) return bad(res, problems, req.path);

  const tag = deps.clusterManager && deps.clusterManager.getActiveCluster();
  if (!tag) return res.status(409).json({ success: false, error: 'No active cluster; select a cluster first' });
  let reserved;
  try {
    reserved = capabilities.readReserved(deps.clusterManager.getClusterDir(tag));
  } catch (err) {
    return res.status(409).json({ success: false, error: `Reserved instance types could not be read (${err.message}); creating a gateway stays blocked so its pods do not land on reserved nodes.` });
  }
  const object = buildGateway({ namespace, name: b.name, tls, reserved });
  const dryRun = isDryRun(req);
  const result = await kubectlStdin(createArgs(dryRun), YAML.stringify(object), activeContext());
  if (!result.ok) return res.status(/AlreadyExists|already exists/.test(result.message) ? 409 : 500).json({ success: false, error: result.message });
  res.json({ success: true, dryRun, namespace, name: b.name, message: result.message, object });
});

router.get('/hpi/gateways/:ns/:name', async (req, res) => {
  const t = checkNsName(req, res);
  if (!t) return;
  res.json({ success: true, gateway: await gatewayInspector.getGateway(t.ns, t.name, { context: activeContext() }) });
});

router.get('/hpi/gateways/:ns/:name/scoreboard', async (req, res) => {
  const t = checkNsName(req, res);
  if (!t) return;
  const context = activeContext();
  const gw = await gatewayInspector.getGateway(t.ns, t.name, { context });
  const rows = await gatewayInspector.scoreboard(gw, { context });
  res.json({ success: true, takenAt: new Date().toISOString(), items: rows });
});

// IECs in the gateway's namespace that are not attached to it, each with why it can or cannot
// attach, and — when the gateway already serves its model name through another deployment — switch.
router.get('/hpi/gateways/:ns/:name/candidates', async (req, res) => {
  const t = checkNsName(req, res);
  if (!t) return;
  const context = activeContext();
  const [gw, list] = await Promise.all([
    gatewayInspector.getGateway(t.ns, t.name, { context }),
    runKubectl(['get', insp.IEC, '-n', t.ns, '-o', 'json'], { context, timeout: 30000 }),
  ]);
  const items = (JSON.parse(list).items || []).map(insp.gatewayTarget).filter((d) => d.gateway !== gw.name).map((d) => {
    const route = gw.schedulers.find((s) => s.managedBy === 'operator' && s.modelName === d.modelName);
    return {
      name: d.name,
      modelName: d.modelName,
      mode: d.mode,
      engine: d.engine,
      state: d.state,
      health: d.health,
      attach: rules.gatewayAttachState(d, gw),
      switch: route ? { from: route.deployment, ...rules.gatewaySwitchState({ name: route.deployment }, d, gw) } : null,
    };
  });
  items.sort((a, b) => a.name.localeCompare(b.name));
  res.json({ success: true, namespace: t.ns, items });
});

router.post('/hpi/gateways/:ns/:name/attach', async (req, res) => {
  const t = checkNsName(req, res);
  if (!t) return;
  const names = checkBodyNames(req, res, ['deployment']);
  if (!names) return;
  const [dep] = names;
  const context = activeContext();
  const [gw, root] = await Promise.all([gatewayInspector.getGateway(t.ns, t.name, { context }), insp.getRoot(t.ns, dep, context)]);
  const st = rules.gatewayAttachState(insp.gatewayTarget(root), gw);
  if (st.reason) return res.status(409).json({ success: false, error: st.reason, code: st.code, params: st.params });
  const dryRun = isDryRun(req);
  await patchInferenceGateway(t.ns, dep, { enabled: true, name: t.name }, { context, dryRun });
  res.json({ success: true, dryRun, deployment: dep, warnings: st.warnings });
});

// The operator removes only this model's scheduler entry; the gateway and the deployment's own ALB stay.
router.post('/hpi/gateways/:ns/:name/detach', async (req, res) => {
  const t = checkNsName(req, res);
  if (!t) return;
  const names = checkBodyNames(req, res, ['deployment']);
  if (!names) return;
  const [dep] = names;
  const context = activeContext();
  const root = await insp.getRoot(t.ns, dep, context);
  if (insp.gatewayTarget(root).gateway !== t.name) return res.status(409).json({ success: false, error: `${t.ns}/${dep} is not attached to gateway ${t.name}` });
  const dryRun = isDryRun(req);
  await patchInferenceGateway(t.ns, dep, { enabled: false }, { context, dryRun });
  res.json({ success: true, dryRun, deployment: dep });
});

// Same model name, new deployment: detach `from`, wait until the operator drops its scheduler
// entry, attach `to`. Requests for that model return 404 in between. A dry run checks both
// patches without waiting.
router.post('/hpi/gateways/:ns/:name/switch', async (req, res) => {
  const t = checkNsName(req, res);
  if (!t) return;
  const names = checkBodyNames(req, res, ['from', 'to']);
  if (!names) return;
  const [from, to] = names;
  const context = activeContext();
  const [gw, fromRoot, toRoot] = await Promise.all([
    gatewayInspector.getGateway(t.ns, t.name, { context }),
    insp.getRoot(t.ns, from, context),
    insp.getRoot(t.ns, to, context),
  ]);
  const st = rules.gatewaySwitchState(insp.gatewayTarget(fromRoot), insp.gatewayTarget(toRoot), gw);
  if (st.reason) return res.status(409).json({ success: false, error: st.reason, code: st.code, params: st.params });
  const modelName = toRoot.spec.modelName;
  const dryRun = isDryRun(req);
  if (dryRun) {
    await patchInferenceGateway(t.ns, from, { enabled: false }, { context, dryRun });
    await patchInferenceGateway(t.ns, to, { enabled: true, name: t.name }, { context, dryRun });
    return res.json({ success: true, dryRun, from, to, modelName, warnings: st.warnings });
  }
  const started = Date.now();
  await patchInferenceGateway(t.ns, from, { enabled: false }, { context, dryRun });
  const gone = await waitForSchedulerRemoval(t.ns, t.name, from, context);
  if (!gone) {
    return res.status(504).json({
      success: false,
      detached: from,
      error: `${from} was detached, but its scheduler entry was still in ${t.name} after ${Math.round(SWITCH_WAIT.timeoutMs / 1000)} s, so ${to} was not attached. Requests for ${modelName} return 404 until you attach ${to} on the Gateways tab.`,
    });
  }
  try {
    await patchInferenceGateway(t.ns, to, { enabled: true, name: t.name }, { context, dryRun });
  } catch (err) {
    return res.status(500).json({ success: false, detached: from, error: `${from} was detached, but attaching ${to} failed: ${err.message}. Requests for ${modelName} return 404 until ${to} is attached.` });
  }
  res.json({ success: true, dryRun, from, to, modelName, waitedMs: Date.now() - started, warnings: st.warnings });
});

// SSE: meta {route, model} → token {text, reasoning} … → metrics {…} → done; error {message}
router.post('/hpi/gateways/:ns/:name/chat', async (req, res) => {
  const t = checkNsName(req, res);
  if (!t) return;
  const { body, problems } = parseChatBody(req.body);
  if (problems) return bad(res, problems, req.path);
  const context = activeContext();
  const gw = await gatewayInspector.getGateway(t.ns, t.name, { context });
  if (!gw.schedulers.some((s) => s.modelName === body.model)) {
    return bad(res, [`model ${JSON.stringify(body.model)} is not served by ${t.ns}/${t.name} (schedulers: ${gw.schedulers.map((s) => s.modelName).join(', ')})`], req.path);
  }
  const sse = openSSE(res);
  try {
    await gatewayInspector.withGatewayBaseUrl(t.ns, t.name, async (baseUrl, info) => {
      sse.send('meta', { route: `port-forward ${info.service} → /v1/chat/completions (model "${body.model}")`, model: body.model, via: info.via, address: gw.address });
      await pipeChat(sse, { baseUrl, body });
    }, { context });
    sse.close();
  } catch (err) {
    if (!sse.closed) sse.fail(err);
  }
});

// ---------------------------------------------------------------------------
// Global Inference Gateway
// ---------------------------------------------------------------------------

/**
 * Members on the active cluster get `isCurrentCluster` and the models their IGC serves.
 * If the IGC lookup fails, members carry `modelsError` instead of models.
 */
async function annotateMembers(items, cluster) {
  const local = items.flatMap((g) => g.members).filter((m) => cluster.arn && m.clusterArn === cluster.arn);
  let igcs = null;
  let igcError = null;
  if (local.length) {
    try {
      igcs = (await gatewayInspector.listGateways({ context: activeContext() })).items;
    } catch (err) {
      igcError = err.message;
    }
  }
  for (const g of items) {
    for (const m of g.members) {
      m.isCurrentCluster = !!(cluster.arn && m.clusterArn === cluster.arn);
      m.clusterName = m.isCurrentCluster ? cluster.name : null;
      if (!m.isCurrentCluster) continue;
      if (igcError) {
        m.modelsError = igcError;
        continue;
      }
      const igc = igcs.find((x) => x.namespace === m.namespace && x.name === m.name);
      m.models = igc ? igc.schedulers.map((s) => ({ modelName: s.modelName, pods: s.pods.length, podsReady: s.podsReady, instanceTypes: s.instanceTypes })) : [];
      m.igc = igc ? { ready: igc.ready, globalRouting: igc.globalRouting } : null;
    }
  }
  return items;
}

router.get('/hpi/global', async (req, res) => {
  const region = getEffectiveRegion();
  const body = await lastResult.respond(req, `global|${region}|${activeTag()}`, async () => {
    const cluster = await activeHyperPodCluster();
    const items = await annotateMembers(await globalGateway.listGateways(region), cluster);
    return {
      region,
      cluster: { name: cluster.name, arn: cluster.arn },
      presets: { default: globalGateway.DEFAULT_WEIGHTS },
      items,
    };
  });
  res.json({ success: true, ...body });
});

router.put('/hpi/global/:id/routing', async (req, res) => {
  const id = checkGigId(req, res);
  if (!id) return;
  const weights = req.body && req.body.weights;
  const problems = globalGateway.validateWeights(weights);
  if (problems.length) return bad(res, problems, req.path);
  const gateway = await globalGateway.updateRouting(getEffectiveRegion(), id, weights);
  res.json({ success: true, gateway });
});

router.post('/hpi/global/:id/chat', async (req, res) => {
  const id = checkGigId(req, res);
  if (!id) return;
  const { body, problems } = parseChatBody(req.body);
  if (problems) return bad(res, problems, req.path);
  const region = getEffectiveRegion();
  const gig = await globalGateway.describeGateway(region, id);
  if (!gig.endpointUrl) return res.status(409).json({ success: false, error: `Global Inference Gateway ${id} has no EndpointUrl yet (status ${gig.status})` });
  const path = '/v1/chat/completions';
  const wire = globalGateway.streamingBody(body);
  const headers = await globalGateway.signedDataPlaneHeaders({ endpointUrl: gig.endpointUrl, path, region, body: wire });
  const sse = openSSE(res);
  try {
    sse.send('meta', { route: `SigV4 (sagemaker, ${region}) → ${gig.endpointUrl}${path}`, model: body.model, via: 'sigv4' });
    await pipeChat(sse, { baseUrl: gig.endpointUrl, path, body: wire, headers });
    sse.close();
  } catch (err) {
    if (!sse.closed) sse.fail(err);
  }
});

module.exports = { router, initialize, _deps: () => deps, _test: { buildGateway, SWITCH_WAIT } };
