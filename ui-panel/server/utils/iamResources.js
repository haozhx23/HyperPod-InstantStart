/**
 * 面板为各个组件创建的 IAM 角色和策略。
 *
 * 以前卸载组件时，每条删除命令都带 `2>/dev/null || true`：权限不足或被限流时角色留在账号里，
 * 页面却显示卸载成功。
 */
const { runAws } = require('./awsCli');

const isMissing = (error) => error.message.includes('NoSuchEntity');

/** 先解绑全部策略再删角色：角色挂着策略时删不掉；即使最后删不掉，它也不再有任何权限 */
async function deleteRole(roleName) {
  const role = ['--role-name', roleName];
  const list = async (command, key) => JSON.parse(await runAws(['iam', command, ...role, '--output', 'json']))[key];

  for (const { PolicyArn } of await list('list-attached-role-policies', 'AttachedPolicies')) {
    await runAws(['iam', 'detach-role-policy', ...role, '--policy-arn', PolicyArn]);
  }
  for (const name of await list('list-role-policies', 'PolicyNames')) {
    await runAws(['iam', 'delete-role-policy', ...role, '--policy-name', name]);
  }
  await runAws(['iam', 'delete-role', ...role]);
}

/** 策略还有非默认版本时删不掉，也最多只能有 5 个版本 */
async function deleteOldPolicyVersions(policyArn) {
  const policy = ['--policy-arn', policyArn];
  const { Versions } = JSON.parse(await runAws(['iam', 'list-policy-versions', ...policy, '--output', 'json']));
  for (const { VersionId, IsDefaultVersion } of Versions) {
    if (!IsDefaultVersion) await runAws(['iam', 'delete-policy-version', ...policy, '--version-id', VersionId]);
  }
}

/**
 * 删除角色和它专用的策略。一项失败不影响其余各项，已经不存在的不算失败。
 *
 * @param {string} roleName
 * @param {string[]} [policyArns] 面板为这个角色创建的策略。AWS 托管策略只解绑，不要放进来
 * @returns {Promise<string[]>} 没能删除的资源和原因，全部删除时为空数组
 */
async function deleteRoleAndPolicies(roleName, policyArns = []) {
  const leftovers = [];
  const attempt = async (what, remove) => {
    try {
      await remove();
    } catch (error) {
      if (isMissing(error)) return;
      console.error(`Could not delete ${what}: ${error.message}`);
      leftovers.push(`${what} (${error.message})`);
    }
  };

  await attempt(`role ${roleName}`, () => deleteRole(roleName));
  for (const arn of policyArns) {
    await attempt(`policy ${arn.split('/').pop()}`, async () => {
      await deleteOldPolicyVersions(arn);
      await runAws(['iam', 'delete-policy', '--policy-arn', arn]);
    });
  }
  return leftovers;
}

/**
 * 创建策略。同名策略已经存在时换成新的内容：它可能是旧版本面板建的，权限比现在宽。
 */
async function createOrUpdatePolicy(policyArn, document) {
  const content = ['--policy-document', JSON.stringify(document)];
  try {
    await runAws(['iam', 'create-policy', '--policy-name', policyArn.split('/').pop(), ...content]);
  } catch (error) {
    if (!error.message.includes('EntityAlreadyExists')) throw error;
    await deleteOldPolicyVersions(policyArn);
    await runAws(['iam', 'create-policy-version', '--policy-arn', policyArn, ...content, '--set-as-default']);
  }
}

module.exports = { deleteRoleAndPolicies, createOrUpdatePolicy };
