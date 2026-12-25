/**
 * EKS add-on 的状态。
 *
 * “没有安装”和“读不到”是两回事。凭证过期、限流或超时时返回 'UNKNOWN'，不能当成 'NOT_FOUND'：
 * 页面会把已安装的组件显示成未勾选，之后的提交可能重装或卸载它。以前的命令都带
 * `|| echo "NOT_FOUND"`，两种情况分不开。
 */
const { runAws } = require('./awsCli');

/** @returns {Promise<string>} AWS 的 addon.status，没有安装是 'NOT_FOUND'，读取失败是 'UNKNOWN' */
async function getAddonStatus(eksClusterName, region, addonName) {
  try {
    const stdout = await runAws([
      'eks', 'describe-addon', '--cluster-name', eksClusterName, '--addon-name', addonName,
      '--region', region, '--query', 'addon.status', '--output', 'text',
    ], { timeout: 30000 });
    return stdout.trim();
  } catch (error) {
    if (error.message.includes('ResourceNotFoundException')) return 'NOT_FOUND';
    console.error(`Cannot read the status of add-on ${addonName}: ${error.message}`);
    return 'UNKNOWN';
  }
}

/** 高级功能接口用的 { installed, status }；读不到时 installed 是 null，不是 false */
function toFeatureStatus(status) {
  return { installed: status === 'UNKNOWN' ? null : status === 'ACTIVE', status };
}

/**
 * 读不到当前状态时不安装也不卸载，让用户先解决查询失败的问题。
 * @throws {Error} status 为 'UNKNOWN'
 */
function requireKnownStatus(status, name) {
  if (status === 'UNKNOWN') {
    throw new Error(`Cannot read the current status of ${name}, so it was not changed. Check the AWS credentials and cluster access, then try again.`);
  }
}

module.exports = { getAddonStatus, toFeatureStatus, requireKnownStatus };
