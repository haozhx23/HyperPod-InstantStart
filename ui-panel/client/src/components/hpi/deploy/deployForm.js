// Deploy 页的表单状态与纯函数（不含 UI）。规则不在这里写：哪些选项可用由后端
// /api/hpi/endpoints/render 的 `options` 决定（server/utils/hpi/servingRules.js）。
import i18n from '../../../i18n';

// 'standard' 只是内部 key（API / URL 不变），界面上叫 Colocated（AWS DPD 文档的 “standard colocated deployment”），
// 避免让人以为另外两种不是托管的。'dgd' 不单独占一个模式卡片：在 Dynamo 卡片里用 “Bring your own DGD” 切换。
export const MODES = [
  { key: 'standard', labelKey: 'managedInference.hpi.common.mode.standard', summaryKey: 'managedInference.hpi.deploy.modes.standardSummary' },
  { key: 'dpd', labelKey: 'managedInference.hpi.deploy.modes.dpd', summaryKey: 'managedInference.hpi.deploy.modes.dpdSummary' },
  { key: 'dynamo', labelKey: 'managedInference.hpi.deploy.modes.dynamo', summaryKey: 'managedInference.hpi.deploy.modes.dynamoSummary' },
  { key: 'dgd', labelKey: 'managedInference.hpi.deploy.modes.dgd' },
];
export const MODE_KEYS = MODES.map((m) => m.key);
export const normalizeMode = (m) => (MODE_KEYS.includes(m) ? m : 'standard');

export const ENGINES = [
  { value: 'vllm', label: 'vLLM' },
  { value: 'sglang', label: 'SGLang' },
];
export const ROUTING_STRATEGIES = [
  { value: 'prefixaware', label: 'prefix-aware' },
  { value: 'kvaware', label: 'kv-aware' },
  { value: 'session', label: 'session' },
  { value: 'roundrobin', label: 'round-robin' },
];
export const DYNAMO_ROUTING = [
  { value: 'kv-aware', label: 'kv-aware' },
  { value: 'round-robin', label: 'round-robin' },
  { value: 'random', label: 'random' },
];

/** 引擎参数的默认值：上下文长度限制在 4096。SGLang 不认识 --max-model-len，启动时会报错退出。 */
export const DEFAULT_ENGINE_ARGS = {
  vllm: ['--max-model-len', '4096'],
  sglang: ['--context-length', '4096'],
};

const base = (mode) => ({
  mode,
  name: '',
  // 对外模型名（spec.modelName）；空 = 部署名。只在 Colocated 显示（servingRules.servedModelName）
  servedModelName: '',
  namespace: 'default',
  engine: 'vllm',
  instanceType: '',
  model: { source: 's3', s3Uri: '', s3Region: '', hfModelId: '', hfTokenSecret: '', fsxFileSystemId: '', fsxLocation: '' },
  image: '',
  port: 8000,
  replicas: 1,
  gpusPerReplica: 1,
  engineArgs: DEFAULT_ENGINE_ARGS.vllm,
  entry: { type: 'direct', routingStrategy: 'prefixaware', gatewayName: '' },
  kvCache: { l1: false, l2: false, l2Backend: 'tieredstorage', l2RedisUrl: '' },
  modelCache: { weights: false, image: false },
  autoscaling: {
    enabled: false, min: 1, max: 2, trigger: 'cloudwatch', targetValue: undefined, prometheusServerAddress: '',
    roles: { prefill: { min: 1, max: 2 }, decode: { min: 1, max: 2 } },
  },
  advanced: { env: [], cpu: '', memory: '', maxDeployTimeInSeconds: 3600, readinessProbe: { enabled: false, path: '/health', initialDelaySeconds: 30 } },
});

export function defaultForm(mode) {
  const f = base(mode);
  if (mode === 'dpd') {
    f.gpusPerReplica = 4;
    f.dpd = { routingThreshold: 2048, prefill: { replicas: 1, args: [] }, decode: { replicas: 1, args: [] } };
  }
  if (mode === 'dynamo') {
    f.dynamo = {
      serving: 'aggregated',
      routingMode: 'kv-aware',
      frontendReplicas: 1,
      worker: { replicas: 1, tp: 1, nodesPerReplica: 1 },
      prefill: { replicas: 1, tp: 1, nodesPerReplica: 1, instanceType: '' },
      decode: { replicas: 1, tp: 1, nodesPerReplica: 1, instanceType: '' },
    };
  }
  return f;
}

/** 不可变地设置嵌套字段：setIn(form, 'dynamo.prefill.tp', 4) */
export function setIn(obj, path, value) {
  const keys = Array.isArray(path) ? path : String(path).split('.');
  const [k, ...rest] = keys;
  const cur = obj && typeof obj === 'object' ? obj : {};
  return { ...cur, [k]: rest.length ? setIn(cur[k], rest, value) : value };
}

export function getIn(obj, path) {
  return String(path).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

/** 新开一个模式时的初始表单：用集群里第一个可选的加速器实例和第一个模型填空位。 */
export function initialForm(mode, caps) {
  const f = defaultForm(mode);
  if (!caps) return f;
  // instanceType 只接受 ml.*；优先已有节点、未保留的机型。capabilities 里 GPU 机型排在 Neuron 前面；
  // Neuron 机型只支持 Colocated
  const candidates = (caps.instances || []).filter((i) => i.gpus > 0 && i.type.startsWith('ml.') && (mode === 'standard' || i.acceleratorUnit === 'gpu'));
  const preferred = mode === 'dpd'
    ? candidates.find((i) => i.dpdCapable)
    : candidates.find((i) => !i.reserved && i.count > 0) || candidates.find((i) => !i.reserved) || candidates[0];
  if (preferred) {
    f.instanceType = preferred.type;
    // Neuron 按整颗设备申请：从一颗设备的 logical NeuronCore 数起步
    if (preferred.perDevice > 1) f.gpusPerReplica = preferred.perDevice;
  }
  if (caps.bucket) f.model = { ...f.model, s3Region: caps.bucket.region };
  return f;
}

/** 引擎参数：一行一个 token（与 YAML 里的 args 列表一一对应，不做 shell 解析）。 */
export const argsToText = (args) => (Array.isArray(args) ? args.join('\n') : '');
export const textToArgs = (text) => String(text || '').split('\n').map((s) => s.trim()).filter(Boolean);

/** antd Segmented / Radio 的 options：附上后端给出的禁用原因。 */
export function withReasons(choices, reasons) {
  return choices.map((c) => {
    const reason = reasons ? reasons[c.value] : null;
    return { ...c, disabled: !!reason, reason: reason || null };
  });
}

/** 按钮状态：Validate 只要能生成对象就可用；Deploy 还要求没有 errors。 */
export function actionState(preview, { busy } = {}) {
  if (!preview || !preview.object) return { canValidate: false, canDeploy: false, deployReason: i18n.t('managedInference.hpi.deploy.fillFormFirst') };
  const errs = preview.errors || [];
  return {
    canValidate: !busy,
    canDeploy: !busy && errs.length === 0,
    deployReason: errs.length ? errs.map((e) => e.message).join(' · ') : null,
  };
}

/** 这份表单是否命中了所选实例的保留标记（卡片上用）。 */
export const deployBlockedByInstance = (options, type) => (options && options.instances && options.instances[type] ? options.instances[type].deploy : null);
