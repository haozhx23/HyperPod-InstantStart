// Playground 纯函数：prompt token 估算、长文档生成、DPD 路由阈值说明、指标格式化。
import i18n from '../../../i18n';

// 粗估：英文约 4 字符 / token，每条消息另加 4 个模板 token。只用于发送前的提示；
// 发送后以服务端 usage.prompt_tokens 为准。
export function estimateTokens(text) {
  return Math.ceil(String(text || '').length / 4);
}

export function estimateMessagesTokens(messages) {
  return (messages || []).reduce((s, m) => s + estimateTokens(m.content) + 4, 0);
}

const PARAGRAPHS = [
  'Section {n}. The cluster runs inference workloads on GPU nodes grouped into instance groups. Each node reports health to the control plane, and a node that fails deep health checks is cordoned, drained and replaced without operator action.',
  'Section {n}. Requests arrive at a load balancer, are authenticated, and are routed to a model server replica. Long prompts spend most of their time in prefill, while short chat turns are dominated by decode; mixing both on one replica makes tail latency unpredictable.',
  'Section {n}. Key-value cache blocks produced during prefill can be reused by later requests that share the same prefix. Routing a request to the replica that already holds its prefix avoids recomputing those blocks and lowers time to first token.',
  'Section {n}. Capacity planning tracks queue depth, KV cache utilisation and request rate per replica. Autoscaling adds replicas when queues grow and removes them after a stabilisation window, never going below the configured minimum.',
];

/** Deterministic filler text of about `targetTokens` tokens (by the same estimate as above). */
export function makeLongDocument(targetTokens) {
  const target = Math.max(50, Number(targetTokens) || 0);
  const out = [];
  let n = 1;
  while (estimateTokens(out.join('\n\n')) < target) {
    out.push(PARAGRAPHS[(n - 1) % PARAGRAPHS.length].replace('{n}', String(n)));
    n += 1;
  }
  return `Read the following operations document and answer the question after it.\n\n${out.join('\n\n')}\n\nQuestion: In two sentences, what does the document say about long prompts?`;
}

/** Default size of "Insert long document": just above the DPD threshold, else ~3000 tokens (fits max-model-len 4096). */
export function defaultLongDocTokens(routingThreshold) {
  if (routingThreshold) return Math.round(routingThreshold * 1.25);
  return 3000;
}

/**
 * DPD routing note. Requests shorter than routingThreshold tokens go straight to
 * the decoder; longer ones are prefilled on the prefill pool first.
 */
export function thresholdNote(routingThreshold, promptTokens, { estimated = false } = {}) {
  if (!routingThreshold || !Number.isFinite(promptTokens)) return null;
  const exceeds = promptTokens > routingThreshold;
  const approx = estimated ? '≈' : '';
  return {
    exceeds,
    text: exceeds
      ? i18n.t('managedInference.hpi.playground.threshold.over', { approx, tokens: promptTokens, threshold: routingThreshold })
      : i18n.t('managedInference.hpi.playground.threshold.under', { approx, tokens: promptTokens, threshold: routingThreshold }),
  };
}

export function fmtMs(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  if (v >= 10000) return `${(v / 1000).toFixed(1)} s`;
  return `${Math.round(v)} ms`;
}

export function fmtNum(v, digits = 1) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return Number.isInteger(v) ? String(v) : v.toFixed(digits);
}
