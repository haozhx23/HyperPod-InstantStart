/**
 * Streaming OpenAI-compatible chat call with per-request latency metrics
 * (PLAN.md §4.4 Playground, §5.2 chat; Slice T reuses it for gateway / global
 * chat).
 *
 * Metric definitions (measured on this host, so they include the network path
 * from the panel to the endpoint):
 * - ttftMs: request start → first chunk that carries generated text (content
 *   or reasoning_content).
 * - tpotMs: (end − first token) / (outputTokens − 1); null when outputTokens < 2.
 * - tokensPerSec: outputTokens / (end − request start), the per-request output
 *   throughput; decodeTokensPerSec is 1000 / tpotMs.
 * - promptTokens / outputTokens: from the final `usage` chunk
 *   (stream_options.include_usage); when the server sends no usage, outputTokens
 *   falls back to the number of text chunks (usageReported: false).
 */

const { postStream } = require('./inClusterHttp');

function joinUrl(baseUrl, path) {
  const b = String(baseUrl).replace(/\/+$/, '');
  const p = path.startsWith('/') ? path : `/${path}`;
  return `${b}${p}`;
}

function chunkText(choice) {
  if (!choice) return null;
  const delta = choice.delta || {};
  if (typeof delta.content === 'string' && delta.content) return { text: delta.content, reasoning: false };
  const reasoning = delta.reasoning_content || delta.reasoning;
  if (typeof reasoning === 'string' && reasoning) return { text: reasoning, reasoning: true };
  // /v1/completions streams `choices[].text`
  if (typeof choice.text === 'string' && choice.text) return { text: choice.text, reasoning: false };
  return null;
}

function round(n, digits = 1) {
  if (n === null || n === undefined || !Number.isFinite(n)) return null;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function buildSummary({ t0, tFirst, tEnd, textChunks, usage, text, reasoningText, finishReason, model }) {
  const usageReported = !!(usage && Number.isFinite(usage.completion_tokens));
  const outputTokens = usageReported ? usage.completion_tokens : textChunks;
  const promptTokens = usage && Number.isFinite(usage.prompt_tokens) ? usage.prompt_tokens : null;
  const ttftMs = tFirst === null ? null : tFirst - t0;
  const tpotMs = tFirst !== null && outputTokens > 1 ? (tEnd - tFirst) / (outputTokens - 1) : null;
  const totalMs = tEnd - t0;
  return {
    ttftMs: round(ttftMs),
    tpotMs: round(tpotMs, 2),
    totalMs: round(totalMs),
    outputTokens,
    promptTokens,
    tokensPerSec: totalMs > 0 && outputTokens > 0 ? round(outputTokens / (totalMs / 1000)) : null,
    decodeTokensPerSec: tpotMs ? round(1000 / tpotMs) : null,
    usageReported,
    finishReason,
    model,
    text,
    reasoningText,
  };
}

/**
 * @param {object} opts
 * @param {string} opts.baseUrl  e.g. http://127.0.0.1:41234
 * @param {string} [opts.path='/v1/chat/completions']
 * @param {object} opts.body     OpenAI request body (model, messages, max_tokens …); stream flags are forced on
 * @param {object} [opts.headers]
 * @param {AbortSignal} [opts.signal]
 * @param {(text: string, info: {reasoning: boolean}) => void} [opts.onToken]
 * @param {(summary: object) => void} [opts.onMetrics] called once with the final summary
 * @returns {Promise<object>} summary (see header comment)
 */
async function streamChat({ baseUrl, path = '/v1/chat/completions', body, headers, signal, onToken, onMetrics }) {
  const reqBody = {
    ...body,
    stream: true,
    stream_options: { ...(body && body.stream_options), include_usage: true },
  };
  const url = joinUrl(baseUrl, path);
  const t0 = performance.now();
  const res = await postStream(url, reqBody, { headers, signal });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(`POST ${path} returned HTTP ${res.status}${text ? `: ${text.slice(0, 2000)}` : ''}`);
    err.status = res.status;
    err.body = text;
    throw err;
  }
  if (!res.body) throw new Error(`POST ${path} returned HTTP ${res.status} without a response body`);

  let tFirst = null;
  let textChunks = 0;
  let usage = null;
  let finishReason = null;
  let model = reqBody.model || null;
  let text = '';
  let reasoningText = '';
  let done = false;

  const handleData = (payload) => {
    if (payload === '[DONE]') {
      done = true;
      return;
    }
    let obj;
    try {
      obj = JSON.parse(payload);
    } catch {
      throw new Error(`Unparseable stream chunk from ${path}: ${payload.slice(0, 200)}`);
    }
    if (obj.error) {
      const msg = typeof obj.error === 'string' ? obj.error : obj.error.message || JSON.stringify(obj.error);
      throw new Error(`Model server error: ${msg}`);
    }
    if (obj.model) model = obj.model;
    if (obj.usage) usage = obj.usage;
    const choice = Array.isArray(obj.choices) ? obj.choices[0] : null;
    if (choice && choice.finish_reason) finishReason = choice.finish_reason;
    const piece = chunkText(choice);
    if (piece) {
      if (tFirst === null) tFirst = performance.now();
      textChunks += 1;
      if (piece.reasoning) reasoningText += piece.text;
      else text += piece.text;
      if (onToken) onToken(piece.text, { reasoning: piece.reasoning });
    }
  };

  const decoder = new TextDecoder();
  let buf = '';
  const drain = (final) => {
    buf = buf.replace(/\r\n/g, '\n');
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0 || (final && buf.trim())) {
      const block = idx >= 0 ? buf.slice(0, idx) : buf;
      buf = idx >= 0 ? buf.slice(idx + 2) : '';
      const dataLines = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
      if (dataLines.length) handleData(dataLines.join('\n'));
    }
  };

  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    drain(false);
    if (done) break;
  }
  buf += decoder.decode();
  drain(true);

  const summary = buildSummary({ t0, tFirst, tEnd: performance.now(), textChunks, usage, text, reasoningText, finishReason, model });
  if (onMetrics) onMetrics(summary);
  return summary;
}

module.exports = { streamChat, _buildSummaryForTest: buildSummary };
