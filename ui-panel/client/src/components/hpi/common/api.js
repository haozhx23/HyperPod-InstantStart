// HyperPod Inference 前端 API 封装（PLAN.md §5）。
// 鉴权头由 utils/authFetch.js 对 window.fetch 的全局拦截注入，这里不重复处理。
import i18n from '../../../i18n';

const BASE = '/api/hpi';

async function request(method, path, body) {
  const init = { method };
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`${BASE}${path}`, init);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { success: false, error: text };
  }
  if (!res.ok || (data && data.success === false)) {
    const err = new Error((data && data.error) || i18n.t('managedInference.hpi.common.requestFailed', { method, path: `${BASE}${path}`, status: res.status }));
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export const hpiApi = {
  get: (path) => request('GET', path),
  post: (path, body) => request('POST', path, body === undefined ? {} : body),
  put: (path, body) => request('PUT', path, body === undefined ? {} : body),
  patch: (path, body) => request('PATCH', path, body === undefined ? {} : body),
  del: (path) => request('DELETE', path),
};

export const encodeSeg = (s) => encodeURIComponent(String(s));

function parseEvent(raw) {
  let event = 'message';
  const dataLines = [];
  for (const line of raw.split('\n')) {
    if (!line || line.startsWith(':')) continue;
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
  }
  if (dataLines.length === 0) return null;
  let data = dataLines.join('\n');
  try {
    data = JSON.parse(data);
  } catch {
    // 非 JSON 的 data 原样返回
  }
  return { event, data };
}

/**
 * POST 一个 SSE「操作流」接口（PLAN.md §2.6），逐个事件回调 onEvent(type, data)。
 * 用 AbortController 的 signal 取消。服务端发出 `error` 事件时 onEvent 会收到，
 * 由调用方决定如何展示；HTTP 层失败（非 2xx）直接 throw。
 */
export async function streamSSE(path, body, { onEvent, signal } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body || {}),
    signal,
  });
  if (!res.ok) {
    const text = await res.text();
    let msg = text;
    try {
      msg = JSON.parse(text).error || text;
    } catch {
      // 保留原文
    }
    throw new Error(msg || i18n.t('managedInference.hpi.common.requestFailed', { method: 'POST', path: `${BASE}${path}`, status: res.status }));
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const ev = parseEvent(buf.slice(0, idx));
      buf = buf.slice(idx + 2);
      if (ev && onEvent) onEvent(ev.event, ev.data);
    }
  }
}

export const _parseEventForTest = parseEvent;
