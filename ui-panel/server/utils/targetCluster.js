/**
 * 写请求的目标集群。
 *
 * 面板只有一个活跃集群，任何一个页面、用户或 agent 切换它，所有请求的目标就都变了：
 * 在 A 的页面上点删除，删的可能是 B。这个中间件做两件事：
 *
 * 1. 请求头 `X-Cluster-Tag` 写明调用方在操作哪个集群。和活跃集群不一致时返回 409，什么也不做。
 *    页面由 client/src/utils/authFetch.js 自动带上；没带这个头的请求（脚本）照常执行。
 * 2. 把请求开始时的活跃集群固定到整个请求，包括它启动的后台任务：处理到一半有人切换集群，
 *    后面的步骤仍在原来的集群上执行。
 *
 * 响应头 `X-Cluster-Tag` 是实际操作的集群。
 */
const kubectlContext = require('./kubectlContext');

const HEADER = 'x-cluster-tag';
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// 和活跃集群无关的写请求：切换集群，以及创建、导入另一个集群
const NOT_ABOUT_ACTIVE_CLUSTER = new RegExp(`^/(${[
  'multi-cluster/switch',
  'cluster/import',
  'cluster/test-connection',
  'cluster/create-eks',
  'cluster/cancel-creation/[^/]+',
  'cluster/generate-cidr-config',
  'cluster/validate-cidr',
].join('|')})/?$`);

function targetCluster(req, res, next) {
  if (READ_METHODS.has(req.method) || NOT_ABOUT_ACTIVE_CLUSTER.test(req.path)) return next();

  const active = kubectlContext.readActiveClusterTag(kubectlContext.BASE_DIR);
  const expected = req.headers[HEADER];
  if (expected && expected !== active) {
    console.warn(`[target-cluster] ${req.method} ${req.path} was made for ${expected}, but the active cluster is ${active}: refused`);
    return res.status(409).json({
      success: false,
      code: 'ACTIVE_CLUSTER_CHANGED',
      error: `This request is for cluster ${expected}, but the active cluster is now ${active || 'not set'}. Nothing was changed.`,
      activeCluster: active,
    });
  }
  if (!active) return next();

  res.set(HEADER, active);
  return kubectlContext.runWithCluster(active, next);
}

module.exports = { targetCluster };
