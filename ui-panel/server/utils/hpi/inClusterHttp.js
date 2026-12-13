/**
 * Reaching HTTP services that run inside the active cluster, for the HyperPod
 * Inference pages (PLAN.md §5 通用).
 *
 * - podProxyGet / serviceProxyGet: small GETs (for example a pod's /metrics)
 *   through the API server proxy, so no port-forward process is needed.
 * - withServicePortForward: a temporary `kubectl port-forward` for streaming
 *   requests (chat); always closed when the callback settles.
 * - postStream: streaming POST with Node's fetch.
 *
 * Callers validate namespace / pod / service names at the route boundary; the
 * kubectl calls here use argv (execFile), never a shell string.
 */

const net = require('net');
const { runKubectl } = require('../kubectl');
const portForwardManager = require('../../portForwardManager');

function normalizePath(p) {
  if (!p) return '/';
  return p.startsWith('/') ? p : `/${p}`;
}

function podProxyGet({ ns, pod, port, path = '/metrics', context, timeout = 10000 }) {
  const url = `/api/v1/namespaces/${ns}/pods/${pod}:${port}/proxy${normalizePath(path)}`;
  return runKubectl(['get', '--raw', url], { timeout, context });
}

function serviceProxyGet({ ns, service, port, path = '/', context, timeout = 10000 }) {
  const url = `/api/v1/namespaces/${ns}/services/${service}:${port}/proxy${normalizePath(path)}`;
  return runKubectl(['get', '--raw', url], { timeout, context });
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function withServicePortForward({ ns, service, port, context }, fn) {
  const localPort = await getFreePort();
  const pf = await portForwardManager.startTemporary(service, ns, port, localPort, { context });
  try {
    return await fn(`http://127.0.0.1:${localPort}`);
  } finally {
    portForwardManager.stop(pf.requestId);
  }
}

function postStream(url, body, { headers = {}, signal } = {}) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    signal,
  });
}

module.exports = {
  podProxyGet,
  serviceProxyGet,
  getFreePort,
  withServicePortForward,
  postStream,
};
