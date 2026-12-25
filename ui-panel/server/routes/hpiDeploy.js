/**
 * HyperPod Inference — Slice D: Deploy（capabilities / render / validate / deploy / DGD import）.
 *
 * Feature: managed-inference（随该 feature 一起发布 / 剥离，见 release-manifest.yaml）。
 * 页面与接口说明见 ui-panel/developer-docs/INFERENCE_MODULE.md。
 * 挂载在 /api 下，路由路径以 /hpi/ 开头。
 *
 * 提交方式：对象 → YAML.stringify() → stdin 交给 `kubectl create [--dry-run=server] -f -`
 * （带 facts.context，即这次采集集群事实时所用的集群；中途切了活跃集群也不会建到别的集群上）。用 create 而不是 apply：同名端点已存在时
 * 直接报 AlreadyExists，而不是悄悄改掉别人正在跑的端点（intelligentRoutingSpec 等字段也
 * 不支持对已有端点修改）。Validate 用同一条命令的 server dry-run，所以名字冲突也能提前发现。
 */

const express = require('express');
const YAML = require('yaml');
const { kubectlStdin, createArgs } = require('../utils/hpi/kubectlStdin');
const capabilities = require('../utils/hpi/capabilities');
const { render } = require('../utils/hpi/iecBuilder');
const { collectInvalid, rejectInvalid } = require('../utils/validateInput');

const router = express.Router();

let deps = {};

function initialize(injected) {
  deps = injected || {};
}

const DNS_LABEL = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;

function requireForm(req, res) {
  const form = req.body;
  if (!form || typeof form !== 'object' || Array.isArray(form)) {
    res.status(400).json({ success: false, error: 'Request body must be a deploy form JSON object' });
    return null;
  }
  return form;
}

async function factsFor({ fresh }) {
  const { clusterManager, s3StorageManager } = deps;
  if (!fresh) {
    const cached = capabilities.cachedFacts(clusterManager);
    if (cached) return cached;
  }
  return capabilities.remember(await capabilities.gatherFacts({ clusterManager, s3StorageManager }));
}

// ?cached=1：有活跃集群最近一次的采集结果就直接返回（cached: true），没有才现采（一次约数秒）。
// Deploy 进入时先用它显示，再不带参数后台重新采集。
router.get('/hpi/capabilities', async (req, res) => {
  const hit = req.query.cached === '1' ? capabilities.cachedFacts(deps.clusterManager) : null;
  const facts = hit || await factsFor({ fresh: true });
  res.json({ success: true, cached: !!hit, ...capabilities.toCapabilities(facts) });
});

/** 本集群 S3 存储用到的 bucket → region（浏览模型目录、检查模型路径时只在这些 bucket 里查）。 */
async function storageBuckets(facts) {
  const r = await deps.s3StorageManager.getStorages();
  if (!r.success) throw new Error(r.error);
  const out = {};
  for (const st of r.storages || []) {
    if (!st.bucketName || out[st.bucketName]) continue;
    out[st.bucketName] = st.region && st.region !== 'Unknown' ? st.region : facts.cluster.region;
  }
  return out;
}

// 模型目录逐层浏览：GET /hpi/s3/folders?bucket=<b>&prefix=<p/>，只列一层子目录
router.get('/hpi/s3/folders', async (req, res) => {
  const bucket = String(req.query.bucket || '');
  const prefix = String(req.query.prefix || '');
  const problems = collectInvalid([['bucket', bucket, 'bucket']]);
  if (prefix.length > 1024 || /[\u0000-\u001f]/.test(prefix) || (prefix && !prefix.endsWith('/'))) problems.push('prefix must be empty or end with "/" (max 1024 characters)');
  if (problems.length) return rejectInvalid(res, problems, req.path);
  const facts = await factsFor({ fresh: false });
  const region = (await storageBuckets(facts))[bucket];
  if (!region) return res.status(404).json({ success: false, error: `Bucket ${bucket} is not used by any S3 storage in this cluster` });
  const folders = await capabilities.listFolders({ name: bucket, region }, prefix);
  res.json({ success: true, bucket, region, prefix, folders });
});

/**
 * S3 模型路径下是否有对象。返回 null（不是 S3 来源 / 无法判断时附 note）或 { missing, message }。
 * 只检查本集群 S3 存储里的 bucket；面板凭证读不到时不阻止（operator 用的是自己的角色）。
 */
async function checkModelPath(form, facts) {
  const model = form && form.model;
  if (!model || (model.source || 's3') !== 's3') return null;
  const m = /^s3:\/\/([^/]+)\/(.+?)\/*$/.exec(String(model.s3Uri || ''));
  if (!m) return null;
  try {
    const region = (await storageBuckets(facts))[m[1]];
    if (!region) return { missing: false, message: `Model path not checked: bucket ${m[1]} is not used by an S3 storage in this cluster` };
    const found = await capabilities.hasObjects({ name: m[1], region }, `${m[2]}/`);
    return found ? { missing: false, message: null } : { missing: true, message: `No objects under s3://${m[1]}/${m[2]}/ — check the model path` };
  } catch (error) {
    return { missing: false, message: `Model path not checked: ${error.message}` };
  }
}

// 纯计算：只用最近一次 capabilities 采集到的事实，不碰集群
router.post('/hpi/endpoints/render', async (req, res) => {
  const form = requireForm(req, res);
  if (!form) return;
  const facts = capabilities.cachedFacts(deps.clusterManager);
  res.json({ success: true, ...render(form, facts) });
});

router.post('/hpi/endpoints/validate', async (req, res) => {
  const form = requireForm(req, res);
  if (!form) return;
  const facts = await factsFor({ fresh: false });
  const out = render(form, facts);
  if (!out.object) return res.status(400).json({ success: false, error: out.errors.map((e) => e.message).join('; '), errors: out.errors });
  const [result, modelCheck] = await Promise.all([kubectlStdin(createArgs(true), out.yaml, facts.context), checkModelPath(form, facts)]);
  const message = [modelCheck && modelCheck.message, result.message].filter(Boolean).join('\n');
  const ok = result.ok && !(modelCheck && modelCheck.missing);
  res.json({ success: true, ok, message, errors: out.errors, warnings: out.warnings, deployable: out.errors.length === 0 && ok });
});

router.post('/hpi/endpoints', async (req, res) => {
  const form = requireForm(req, res);
  if (!form) return;
  // 部署前重新采集：保留实例、空闲 GPU 以当前为准
  const facts = await factsFor({ fresh: true });
  const out = render(form, facts);
  if (!out.object || out.errors.length) {
    return res.status(400).json({ success: false, error: out.errors.map((e) => e.message).join('; '), errors: out.errors });
  }
  const modelCheck = await checkModelPath(form, facts);
  if (modelCheck && modelCheck.missing) return res.status(400).json({ success: false, error: modelCheck.message });
  const { namespace, name } = out.object.metadata;
  const result = await kubectlStdin(createArgs(false), out.yaml, facts.context);
  if (!result.ok) {
    return res.status(/AlreadyExists|already exists/.test(result.message) ? 409 : 500).json({ success: false, error: result.message });
  }
  if (typeof deps.broadcast === 'function') {
    deps.broadcast({ type: 'deployment', status: 'success', message: `Created InferenceEndpointConfig ${namespace}/${name}` });
  }
  res.json({ success: true, namespace, name, message: result.message, warnings: out.warnings });
});

// ---------------------------------------------------------------------------
// Import DGD：原始 DynamoGraphDeployment YAML → 解析、校验 kind、重新 stringify → dry-run / create
// ---------------------------------------------------------------------------
const INSTANCE_TYPE_LABELS = ['node.kubernetes.io/instance-type', 'beta.kubernetes.io/instance-type'];

/** DGD 里每个会产生 Pod 的部分和它的 Pod spec（v1beta1 的 components、v1alpha1 的 services，以及多节点组件的 roles）。 */
function dgdPodSpecs(obj) {
  const spec = obj.spec || {};
  const components = Array.isArray(spec.components)
    ? spec.components.map((c) => [c.name, c])
    : Object.entries(spec.services || {});
  return components.flatMap(([name, component]) => {
    const own = component?.podTemplate?.spec || component?.extraPodSpec || {};
    const roles = component?.roles || [];
    return roles.length ? roles.map((role) => [`${name}/${role.name}`, role.podTemplate?.spec || own]) : [[name, own]];
  });
}

/** 调度规则是否允许 Pod 落到这种实例上：nodeSelector 和 required nodeAffinity（term 之间是或，term 内是与）。 */
function canRunOn(type, podSpec) {
  if (INSTANCE_TYPE_LABELS.some((label) => (podSpec.nodeSelector?.[label] ?? type) !== type)) return false;
  const terms = podSpec.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms || [];
  return !terms.length || terms.some((term) => (term.matchExpressions || [])
    .filter((e) => INSTANCE_TYPE_LABELS.includes(e.key))
    .every((e) => ({ In: (e.values || []).includes(type), NotIn: !(e.values || []).includes(type), DoesNotExist: false }[e.operator] ?? true)));
}

function parseDgd(text, reserved) {
  if (typeof text !== 'string' || !text.trim()) return { error: 'Paste a DynamoGraphDeployment YAML document' };
  const docs = YAML.parseAllDocuments(text).filter((d) => d.contents !== null);
  if (docs.length !== 1) return { error: `Expected exactly one YAML document, got ${docs.length}` };
  const doc = docs[0];
  if (doc.errors.length) return { error: `YAML parse error: ${doc.errors[0].message}` };
  const obj = doc.toJS();
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { error: 'YAML must be a mapping' };
  if (obj.kind !== 'DynamoGraphDeployment') return { error: `kind must be DynamoGraphDeployment, got ${JSON.stringify(obj.kind)}` };
  if (typeof obj.apiVersion !== 'string' || !obj.apiVersion.startsWith('nvidia.com/')) return { error: `apiVersion must be nvidia.com/<version>, got ${JSON.stringify(obj.apiVersion)}` };
  const md = obj.metadata && typeof obj.metadata === 'object' ? obj.metadata : {};
  if (typeof md.name !== 'string' || md.name.length > 63 || !DNS_LABEL.test(md.name)) return { error: 'metadata.name must be a lowercase DNS label' };
  const namespace = md.namespace === undefined ? 'default' : md.namespace;
  if (typeof namespace !== 'string' || !DNS_LABEL.test(namespace)) return { error: 'metadata.namespace must be a lowercase DNS label' };
  obj.metadata = { ...md, namespace };
  // status 等服务端字段不提交
  delete obj.status;
  // 能落到保留实例上的组件，不管是选中了它，还是没有写避开它的规则
  const reservedUse = Object.keys(reserved || {}).flatMap((type) => {
    const components = dgdPodSpecs(obj).filter(([, podSpec]) => canRunOn(type, podSpec)).map(([name]) => name);
    return components.length ? [{ type, components }] : [];
  });
  const warnings = [];
  if (!/kubernetes\.io\/instance-type/.test(JSON.stringify(obj))) warnings.push('No component pins node.kubernetes.io/instance-type; pods can land on any node with free GPUs.');
  return { obj, namespace, name: md.name, yaml: YAML.stringify(obj, { lineWidth: 0 }), reservedUse, warnings };
}

async function handleDgd(req, res, dryRun) {
  const facts = await factsFor({ fresh: !dryRun });
  const parsed = parseDgd(req.body && req.body.yaml, facts.reserved);
  if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
  // 与 servingRules 的 facts-reserved 一致：保留实例表没读到，就无法确认 DGD 没用到保留机型
  const settingsNotice = !dryRun && (facts.notices || []).find((n) => n.source === 'settings');
  if (settingsNotice) {
    return res.status(400).json({ success: false, error: `Reserved instance types could not be read (${settingsNotice.message}); Validate only until they can be.` });
  }
  if (!dryRun && parsed.reservedUse.length) {
    return res.status(400).json({
      success: false,
      error: `${parsed.reservedUse.map(({ type, components }) => `${components.join(', ')} can run on reserved instance type ${type} (${facts.reserved[type]})`).join('; ')}. ` +
        'Select another node.kubernetes.io/instance-type, or exclude it with nodeAffinity NotIn. Until then, Validate only.',
    });
  }
  const result = await kubectlStdin(createArgs(dryRun), parsed.yaml, facts.context);
  if (!dryRun) {
    if (!result.ok) return res.status(/AlreadyExists|already exists/.test(result.message) ? 409 : 500).json({ success: false, error: result.message });
    if (typeof deps.broadcast === 'function') {
      deps.broadcast({ type: 'deployment', status: 'success', message: `Created DynamoGraphDeployment ${parsed.namespace}/${parsed.name}` });
    }
  }
  res.json({
    success: true, ok: result.ok, message: result.message, namespace: parsed.namespace, name: parsed.name,
    yaml: parsed.yaml, warnings: parsed.warnings, reservedUse: parsed.reservedUse,
  });
}

router.post('/hpi/dgd/validate', (req, res) => handleDgd(req, res, true));
router.post('/hpi/dgd', (req, res) => handleDgd(req, res, false));

module.exports = { router, initialize, _deps: () => deps, _test: { parseDgd, kubectlStdin } };
