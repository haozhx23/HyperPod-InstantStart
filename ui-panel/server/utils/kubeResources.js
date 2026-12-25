const { runKubectl } = require('./kubectl');

/**
 * `kubectl get <args> -o json` 返回的对象。
 *
 * 集群没装对应的 CRD 时返回空数组，表示没有这类资源。其他失败（集群不可达、超时、权限不足）照常抛出：
 * 返回空数组的话，查询失败会显示成“没有”或“未安装”，用户可能因此重复创建或重复安装。
 *
 * @param {string[]} args 资源类型和筛选条件，例如 ['nodepool']、['deployments', '-l', 'service-type=router']
 * @param {object} [opts] 见 runKubectl
 * @returns {Promise<object[]>}
 */
async function listResources(args, opts) {
  try {
    return JSON.parse(await runKubectl(['get', ...args, '-o', 'json'], opts)).items || [];
  } catch (error) {
    if (error.isResourceTypeNotFound) return [];
    throw error;
  }
}

module.exports = { listResources };
