/**
 * Playground chat request validation, shared by the endpoint, gateway and global
 * chat routes (routes/hpiEndpoints.js, routes/hpiTraffic.js). Over-limit requests
 * are rejected with the problems listed, not silently clamped.
 */

const { collectPresent } = require('../validateInput');

const MAX_MESSAGES = 200;
// UTF-8 bytes of all message contents. express.json()'s default 100 kB limit counts bytes too, so an
// oversized prompt gets the route's 400 rather than the body parser's 413, for CJK text as well.
const MAX_PROMPT_BYTES = 90000;
const ROLES = new Set(['system', 'user', 'assistant']);

/**
 * Playground chat request {model?, messages, max_tokens?, temperature?, thinking?} → OpenAI chat body.
 * Shared by the endpoint, gateway and global chat routes.
 * - fallbackModel: used when the request has no model (an endpoint's served model name).
 * - modelOptional: skip the model check (endpoint route, before the served model name is known).
 * @returns {{body: object}|{problems: string[]}}
 */
function parseChatBody(body, { fallbackModel, modelOptional = false } = {}) {
  const { messages, max_tokens: maxTokens, temperature, thinking } = body || {};
  const model = (body && body.model) || fallbackModel;
  const problems = [];
  if (!(modelOptional && model === undefined) && (typeof model !== 'string' || !model || model.length > 253)) {
    problems.push('model must be a non-empty string (the served model name)');
  }
  if (!Array.isArray(messages) || !messages.length || messages.length > MAX_MESSAGES) {
    problems.push(`messages must be a non-empty array of at most ${MAX_MESSAGES} items`);
  } else {
    let bytes = 0;
    messages.forEach((m, i) => {
      if (!m || !ROLES.has(m.role) || typeof m.content !== 'string') problems.push(`messages[${i}] must be {role: system|user|assistant, content: string}`);
      else bytes += Buffer.byteLength(m.content, 'utf8');
    });
    if (bytes > MAX_PROMPT_BYTES) problems.push(`messages total ${bytes} bytes (UTF-8) exceeds ${MAX_PROMPT_BYTES}`);
  }
  problems.push(...collectPresent([
    ['max_tokens', maxTokens, 'int', { max: 32768 }],
    ['temperature', temperature, 'num', { max: 2 }],
  ]));
  if (problems.length) return { problems };
  const out = {
    model,
    messages: messages.map((m) => ({ role: m.role, content: m.content })),
    max_tokens: maxTokens !== undefined ? Number(maxTokens) : 256,
  };
  if (temperature !== undefined) out.temperature = Number(temperature);
  // Chat templates with a reasoning mode read chat_template_kwargs.enable_thinking; others ignore it.
  if (thinking === false) out.chat_template_kwargs = { enable_thinking: false };
  return { body: out };
}

module.exports = { parseChatBody, MAX_PROMPT_BYTES, MAX_MESSAGES };
