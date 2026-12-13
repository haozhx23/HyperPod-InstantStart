/**
 * Amazon Managed Service for Prometheus（AMP）只读 PromQL 查询。
 *
 * 面板调用 AWS 一律经 AWS CLI，但 CLI 没有 PromQL 查询命令。凭证取自 utils/awsCredentials.js
 * （`aws configure export-credentials`，与面板其他 aws 调用同一条凭证链：容器挂载的
 * ~/.aws 或实例角色），请求用 utils/sigv4.js 签名，不引入 AWS SDK。
 *
 * IAM：调用方需要 `aps:QueryMetrics`（cli-min/pre-requisites/eks-hypd-workspace.yaml 的
 * EKSPlusHYPDAdminRole 已含 `aps:*`）。
 */

const { isAwsRegion } = require('./validateInput');
const { sign, fetchHeaders } = require('./sigv4');
const { getCredentials: sharedGetCredentials } = require('./awsCredentials');

const SERVICE = 'aps';
const WORKSPACE_ID = /^ws-[a-z0-9-]+$/;
const QUERY_TIMEOUT_MS = 20000;
const ERROR_BODY_LIMIT = 300;

/**
 * PromQL instant query（POST /api/v1/query）。
 *
 * @param {object} params
 * @param {string} params.region       AMP workspace 所在 region
 * @param {string} params.workspaceId  `ws-...`
 * @param {string} params.query        PromQL
 * @param {number} params.time         求值时刻（毫秒）
 * @returns {Promise<{resultType: string, result: Array}>} Prometheus 响应的 `data`
 */
async function queryInstant({ region, workspaceId, query, time, getCredentials, fetchImpl = fetch, now = () => new Date() }) {
  if (!isAwsRegion(region)) throw new Error(`Invalid AMP region: ${region}`);
  if (!WORKSPACE_ID.test(String(workspaceId))) throw new Error(`Invalid AMP workspace id: ${workspaceId}`);
  if (!Number.isFinite(time)) throw new Error('AMP query time must be a finite millisecond timestamp.');

  const url = `https://aps-workspaces.${region}.amazonaws.com/workspaces/${workspaceId}/api/v1/query`;
  const body = new URLSearchParams({ query, time: (time / 1000).toFixed(3) }).toString();
  const credentials = await getCredentials();
  const headers = fetchHeaders(sign({
    method: 'POST',
    url,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    credentials,
    region,
    service: SERVICE,
    date: now(),
  }).headers);

  const response = await fetchImpl(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(QUERY_TIMEOUT_MS) });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`AMP query to ${workspaceId} failed (HTTP ${response.status}): ${text.slice(0, ERROR_BODY_LIMIT)}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`AMP query to ${workspaceId} returned non-JSON: ${text.slice(0, ERROR_BODY_LIMIT)}`);
  }
  if (parsed.status !== 'success' || !parsed.data) {
    throw new Error(`AMP query to ${workspaceId} failed: ${parsed.errorType || 'error'} ${parsed.error || ''}`.trim());
  }
  return parsed.data;
}

/** 面板默认使用的客户端；测试通过依赖注入替换。 */
const ampClient = Object.freeze({
  query: params => queryInstant({ ...params, getCredentials: sharedGetCredentials }),
});

module.exports = {
  queryInstant,
  ampClient,
};
