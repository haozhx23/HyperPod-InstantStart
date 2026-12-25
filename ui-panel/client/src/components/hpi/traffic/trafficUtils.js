// Gateways 前端纯函数（可单测）：路由权重、实例名缩写。
import i18n from '../../../i18n';

export const WEIGHT_KEYS = ['KVHeadroom', 'QueueDepth', 'RegionProximity', 'ErrorRate'];

// 权重名 → 说明文字的 i18n key
export const WEIGHT_HELP_KEYS = {
  KVHeadroom: 'managedInference.hpi.traffic.weights.help.kvHeadroom',
  QueueDepth: 'managedInference.hpi.traffic.weights.help.queueDepth',
  RegionProximity: 'managedInference.hpi.traffic.weights.help.regionProximity',
  ErrorRate: 'managedInference.hpi.traffic.weights.help.errorRate',
};

// 服务只定义四个权重和一组默认值；UI 不另起预设名。
export const ROUTING_OPTIONS = [
  { value: 'default', labelKey: 'managedInference.hpi.traffic.weights.defaults' },
  { value: 'custom', labelKey: 'managedInference.hpi.traffic.weights.custom' },
];

const round2 = (n) => Math.round(n * 100) / 100;

export function weightsSum(w) {
  return round2(WEIGHT_KEYS.reduce((a, k) => a + (Number(w?.[k]) || 0), 0));
}

/** Custom weights are valid when all four are in [0,1] and sum to 1.0 (±0.001). */
export function weightsProblem(w) {
  for (const k of WEIGHT_KEYS) {
    const v = w?.[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) return i18n.t('managedInference.hpi.traffic.weights.outOfRange', { name: k });
  }
  const sum = WEIGHT_KEYS.reduce((a, k) => a + w[k], 0);
  if (Math.abs(sum - 1) > 0.001) return i18n.t('managedInference.hpi.traffic.weights.badSum', { sum: sum.toFixed(2) });
  return null;
}

/** PUT body: "default" resets to the service defaults ({}); "custom" sends the four weights. */
export function routingRequest(choice, customWeights) {
  if (choice === 'default') return { weights: {} };
  return { weights: Object.fromEntries(WEIGHT_KEYS.map((k) => [k, round2(customWeights[k])])) };
}

/** Short instance label for chips: ml.g6.12xlarge → g6.12xlarge */
export const shortInstance = (t) => String(t || '').replace(/^ml\./, '');

/** Label selector → "app=x, tier In (a,b)"，用于直接写在 IGC 里的条目（不经 operator，没有对应部署）。 */
export function selectorText(sel) {
  const ml = Object.entries((sel && sel.matchLabels) || {}).map(([k, v]) => `${k}=${v}`);
  const ex = ((sel && sel.matchExpressions) || []).map((e) => `${e.key} ${e.operator}${e.values && e.values.length ? ` (${e.values.join(',')})` : ''}`);
  return [...ml, ...ex].join(', ');
}

/** arn:aws:sagemaker:<region>:<account>:global-inference-gateway/<id> → { region, id }；不是这个形状返回 null。 */
export function parseGigArn(arn) {
  const m = /^arn:aws[a-z-]*:sagemaker:([a-z0-9-]+):\d{12}:global-inference-gateway\/(.+)$/.exec(String(arn || ''));
  return m ? { region: m[1], id: m[2] } : null;
}

/**
 * Gateways tab 的层级：每个全局网关一组，组里是它的成员；本集群的成员带上对应的网关（找不到时 gateway 为 null），
 * 其他集群的成员只有成员信息。没被任何已列出的全局网关接入的网关进 standalone。
 * 一个网关同一时间只能属于一个全局网关（文档 Quotas and limits），所以每个网关最多出现一次。
 */
export function groupGateways(gateways, gigs) {
  const byKey = new Map((gateways || []).map((g) => [`${g.namespace}/${g.name}`, g]));
  const claimed = new Set();
  const groups = (gigs || []).map((gig) => ({
    gig,
    members: gig.members.map((m) => {
      const key = `${m.namespace}/${m.name}`;
      const gateway = m.isCurrentCluster ? byKey.get(key) || null : null;
      if (gateway) claimed.add(key);
      return { member: m, gateway };
    }),
  }));
  const standalone = (gateways || []).filter((g) => !claimed.has(`${g.namespace}/${g.name}`));
  return { groups, standalone };
}

// 网关规则（servingRules.gatewayAttachState / gatewaySwitchState）的 code → 界面文案。
// 后端新加了这里没有的 code 时显示它给的英文原文（ruleText 的 fallback）。
export const RULE_TEXT_KEYS = {
  dynamo: 'managedInference.hpi.traffic.rule.dynamo',
  dpd: 'managedInference.hpi.traffic.rule.dpd',
  namespace: 'managedInference.hpi.traffic.rule.namespace',
  intelligentRouting: 'managedInference.hpi.traffic.rule.intelligentRouting',
  alreadyHere: 'managedInference.hpi.traffic.rule.alreadyHere',
  otherGateway: 'managedInference.hpi.traffic.rule.otherGateway',
  engine: 'managedInference.hpi.traffic.rule.engine',
  engineVersion: 'managedInference.hpi.traffic.rule.engineVersion',
  modelTaken: 'managedInference.hpi.traffic.rule.modelTaken',
  modelTakenDirect: 'managedInference.hpi.traffic.rule.modelTakenDirect',
  modelDetaching: 'managedInference.hpi.traffic.rule.modelDetaching',
  globalCap: 'managedInference.hpi.traffic.rule.globalCap',
  switchNotAttached: 'managedInference.hpi.traffic.rule.switchNotAttached',
  switchSame: 'managedInference.hpi.traffic.rule.switchSame',
  switchModelName: 'managedInference.hpi.traffic.rule.switchModelName',
  switchNotReady: 'managedInference.hpi.traffic.rule.switchNotReady',
  versionUnknown: 'managedInference.hpi.traffic.rule.versionUnknown',
  sglangMetrics: 'managedInference.hpi.traffic.rule.sglangMetrics',
};

/** 规则结果（{ code, params } 加英文原文 fallback）→ 当前语言的说明。 */
export function ruleText(t, code, params, fallback) {
  return RULE_TEXT_KEYS[code] ? t(RULE_TEXT_KEYS[code], params || {}) : fallback;
}
