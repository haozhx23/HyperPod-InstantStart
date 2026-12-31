/**
 * 请求的目标集群。
 *
 * 面板页面共用一个活跃集群，任何人切换它，没有指明目标的请求就都变了：在 A 的页面上点删除，
 * 删的可能是 B。这个中间件把目标固定到整个请求，包括它启动的后台任务，中途切换不影响它。
 * 目标按下面的顺序决定：
 *
 * 1. 请求头 `X-Target-Cluster`：直接操作这个集群，读写都算，和活跃集群无关。MCP 工具用它，
 *    所以多个 agent 可以同时操作不同的集群，不需要切换。集群没有登记时返回 404。
 * 2. 写请求的请求头 `X-Cluster-Tag`：页面显示的集群，由 client/src/utils/authFetch.js 带上。
 *    和活跃集群不一致说明页面过期了，返回 409，什么也不做。
 * 3. 都没有的写请求（脚本）：请求开始时的活跃集群。
 *
 * 响应头 `X-Cluster-Tag` 是实际操作的集群。
 */
const kubectlContext = require('./kubectlContext');

const HEADER = 'x-cluster-tag';
const TARGET_HEADER = 'x-target-cluster';
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// 不针对某个已登记集群的写请求：切换集群，以及创建、导入另一个集群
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
  if (NOT_ABOUT_ACTIVE_CLUSTER.test(req.path)) return next();

  const target = req.headers[TARGET_HEADER];
  if (target !== undefined) {
    if (!kubectlContext.readContextFromMetadata(kubectlContext.BASE_DIR, target)) {
      return res.status(404).json({
        success: false,
        code: 'CLUSTER_NOT_FOUND',
        error: `The panel does not manage a cluster named "${target}". Nothing was changed.`,
      });
    }
    res.set(HEADER, target);
    return kubectlContext.runWithCluster(target, next);
  }

  if (READ_METHODS.has(req.method)) return next();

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
