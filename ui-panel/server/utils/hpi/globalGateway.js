/**
 * Global Inference Gateway (GIG) access over SigV4 (PLAN.md §4.6 / §5.3).
 *
 * - Control plane: SageMaker JSON 1.1 protocol, `POST https://api.sagemaker.<region>.amazonaws.com/`
 *   with `X-Amz-Target: SageMaker.<Operation>`. Operations and fields follow the
 *   "API reference" section of
 *   https://docs.aws.amazon.com/sagemaker/latest/dg/sagemaker-hyperpod-model-deployment-global-inference-gateway.html
 *   (confirmed live 2026-12-07: GlobalInferenceGatewaySummaries / InferenceGatewaySummaries,
 *   CreationTime in epoch seconds, `Routing: {Weights: {}}` = default weights).
 * - Data plane: OpenAI-compatible `POST <EndpointUrl>/v1/chat/completions`, SigV4 service `sagemaker`.
 *
 * The container's AWS CLI (2.36) has none of these commands, hence the hand-written signer.
 */

const { sign, fetchHeaders } = require('../sigv4');
const { getCredentials } = require('../awsCredentials');

const WEIGHT_KEYS = ['KVHeadroom', 'QueueDepth', 'RegionProximity', 'ErrorRate'];
const DEFAULT_WEIGHTS = { KVHeadroom: 0.2, QueueDepth: 0.25, RegionProximity: 0.4, ErrorRate: 0.15 };

class AwsApiError extends Error {
  constructor(message, { status, code } = {}) {
    super(message);
    this.code = code;
    // Upstream 4xx map to 4xx for the panel (bad id, conflict ...); upstream 5xx / network map to 502.
    // SageMaker reports an unknown identifier as HTTP 400 ResourceNotFound.
    this.status = code === 'ResourceNotFound' ? 404 : status >= 400 && status < 500 ? status : 502;
  }
}

async function readError(res, what) {
  const text = await res.text().catch(() => '');
  let code = res.headers.get('x-amzn-errortype') || '';
  let message = text;
  try {
    const d = JSON.parse(text);
    code = code || d.__type || (d.error && d.error.code) || '';
    message = d.message || d.Message || (typeof d.error === 'string' ? d.error : d.error && d.error.message) || text;
  } catch {
    // keep raw text
  }
  code = String(code).split(':')[0].split('#').pop();
  return new AwsApiError(`${what} failed: HTTP ${res.status}${code ? ` ${code}` : ''}: ${String(message).slice(0, 500)}`, { status: res.status, code });
}

async function signedFetch({ method, url, headers, body, region, service, signal }) {
  const credentials = await getCredentials();
  const signed = sign({ method, url, headers, body, region, service, credentials });
  return fetch(url, { method, headers: fetchHeaders(signed.headers), body: body || undefined, signal });
}

// The GIG control-plane APIs throttle at low request rates (seen 2026-12-07 when Overview and
// Playbooks loaded /hpi/global together). Throttling is retried a bounded number of times.
const THROTTLE_RETRY_MS = [300, 900, 2000];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function sagemakerCall(region, operation, payload, { signal } = {}) {
  const url = `https://api.sagemaker.${region}.amazonaws.com/`;
  for (let attempt = 0; ; attempt += 1) {
    const res = await signedFetch({
      method: 'POST',
      url,
      headers: { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': `SageMaker.${operation}` },
      body: JSON.stringify(payload || {}),
      region,
      service: 'sagemaker',
      signal,
    });
    if (res.ok) {
      const text = await res.text();
      return text ? JSON.parse(text) : {};
    }
    const err = await readError(res, `SageMaker ${operation}`);
    const throttled = res.status === 429 || /Throttl/.test(err.code || '');
    if (!throttled || attempt >= THROTTLE_RETRY_MS.length) throw err;
    await sleep(THROTTLE_RETRY_MS[attempt] * (0.75 + Math.random() * 0.5));
  }
}

async function listAll(region, operation, payload, key) {
  const items = [];
  let NextToken;
  do {
    const page = await sagemakerCall(region, operation, { ...payload, ...(NextToken ? { NextToken } : {}) });
    items.push(...(page[key] || []));
    NextToken = page.NextToken;
  } while (NextToken);
  return items;
}

const epochToIso = (v) => (typeof v === 'number' ? new Date(v * 1000).toISOString() : v || null);

function parseClusterArn(arn) {
  // arn:aws:sagemaker:<region>:<account>:cluster/<cluster-id>
  const m = /^arn:aws[a-z-]*:sagemaker:([a-z0-9-]+):\d+:cluster\/(.+)$/.exec(arn || '');
  return m ? { region: m[1], clusterId: m[2] } : { region: null, clusterId: null };
}

/** 'default' when no weights are set (`{Weights: {}}`, the service defaults apply), otherwise 'custom'. */
function routingPreset(routing) {
  const w = (routing && routing.Weights) || {};
  return Object.keys(w).length ? 'custom' : 'default';
}

function shapeGateway(desc, members) {
  const weights = desc.Routing && desc.Routing.Weights && Object.keys(desc.Routing.Weights).length
    ? desc.Routing.Weights
    : null;
  return {
    id: desc.Id,
    name: desc.Name,
    arn: desc.Arn,
    status: desc.Status,
    failureReason: desc.FailureReason || null,
    endpointUrl: desc.EndpointUrl || null,
    vpcEndpointServiceName: desc.VpcEndpointServiceName || null,
    createdAt: epochToIso(desc.CreationTime),
    routing: {
      preset: routingPreset(desc.Routing),
      weights: weights || DEFAULT_WEIGHTS,
      isDefault: !weights,
    },
    members: (members || []).map((m) => ({
      clusterArn: m.ClusterArn,
      ...parseClusterArn(m.ClusterArn),
      namespace: m.Namespace,
      name: m.Name,
      status: m.Status,
      failureReason: m.FailureReason || null,
    })),
  };
}

async function describeGateway(region, identifier) {
  const [desc, members] = await Promise.all([
    sagemakerCall(region, 'DescribeGlobalInferenceGateway', { Identifier: identifier }),
    listAll(region, 'ListInferenceGateways', { Identifier: identifier }, 'InferenceGatewaySummaries'),
  ]);
  return shapeGateway(desc, members);
}

// Concurrent page loads (Overview + Playbooks both read /hpi/global) share one in-flight listing.
const listInFlight = new Map();

async function listGatewaysUncached(region) {
  const summaries = await listAll(region, 'ListGlobalInferenceGateways', {}, 'GlobalInferenceGatewaySummaries');
  const out = [];
  // one gateway at a time keeps the burst of control-plane calls small
  for (const s of summaries) out.push(await describeGateway(region, s.Id || s.Arn));
  return out;
}

function listGateways(region) {
  if (!listInFlight.has(region)) {
    listInFlight.set(region, listGatewaysUncached(region).finally(() => listInFlight.delete(region)));
  }
  return listInFlight.get(region);
}

/** Validates `{KVHeadroom, QueueDepth, RegionProximity, ErrorRate}` (all four, each 0..1, sum 1.0). */
function validateWeights(weights) {
  if (!weights || typeof weights !== 'object' || Array.isArray(weights)) return ['weights must be an object'];
  const keys = Object.keys(weights);
  if (keys.length === 0) return []; // {} = reset to the service defaults
  const problems = [];
  for (const k of keys) if (!WEIGHT_KEYS.includes(k)) problems.push(`unknown weight ${k}`);
  for (const k of WEIGHT_KEYS) {
    const v = weights[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) problems.push(`${k} must be a number between 0 and 1, got ${JSON.stringify(v)}`);
  }
  if (!problems.length) {
    const sum = WEIGHT_KEYS.reduce((a, k) => a + weights[k], 0);
    if (Math.abs(sum - 1) > 0.001) problems.push(`weights must add up to 1.0, got ${sum.toFixed(3)}`);
  }
  return problems;
}

async function updateRouting(region, identifier, weights) {
  const Weights = Object.keys(weights).length
    ? Object.fromEntries(WEIGHT_KEYS.map((k) => [k, Math.round(weights[k] * 1000) / 1000]))
    : {};
  await sagemakerCall(region, 'UpdateGlobalInferenceGateway', { Identifier: identifier, Routing: { Weights } });
  return describeGateway(region, identifier);
}

/**
 * The body chatStream() will actually send: it spreads the caller's body and then sets
 * `stream` and `stream_options.include_usage`. Pre-setting both (same key order) makes
 * JSON.stringify of this object byte-identical to what goes on the wire, which is what
 * the SigV4 payload hash covers.
 */
function streamingBody(body) {
  return { ...body, stream: true, stream_options: { ...(body && body.stream_options), include_usage: true } };
}

/**
 * Headers for one SigV4-signed data-plane POST to `<endpointUrl><path>` with the given body
 * (already shaped by streamingBody). Content-Type is left unsigned on purpose: postStream()
 * adds its own `Content-Type`, and a second, differently-cased copy would be merged by fetch
 * into "application/json, application/json".
 */
async function signedDataPlaneHeaders({ endpointUrl, path, region, body }) {
  const credentials = await getCredentials();
  const url = `${endpointUrl.replace(/\/+$/, '')}${path}`;
  const signed = sign({ method: 'POST', url, body: JSON.stringify(body), region, service: 'sagemaker', credentials });
  return fetchHeaders(signed.headers);
}

module.exports = {
  WEIGHT_KEYS,
  DEFAULT_WEIGHTS,
  AwsApiError,
  sagemakerCall,
  listGateways,
  describeGateway,
  updateRouting,
  validateWeights,
  routingPreset,
  parseClusterArn,
  streamingBody,
  signedDataPlaneHeaders,
};
