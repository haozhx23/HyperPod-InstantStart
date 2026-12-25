/**
 * Hugging Face token 存在 Kubernetes Secret 里，Deployment 和 Job 只引用它。
 * 这些 YAML 会存进 deployments/、返回给页面，有只读权限的人也能用 kubectl 看到，里面不能有明文。
 */
const { runKubectl } = require('./kubectl');
const kubectlContext = require('./kubectlContext');

const KEY = 'token';

function tokenEnv(name, secretName) {
  return { name, valueFrom: { secretKeyRef: { name: secretName, key: KEY } } };
}

/**
 * 建 Secret，执行 apply()，再把 Secret 归到 owner 名下：owner 被删除时 Kubernetes 会一起删掉它。
 * apply() 失败时删掉 Secret。
 *
 * @param {{secretName: string, token: string, owner: {kind: string, name: string}}} options
 * @param {() => Promise<string>} apply
 */
async function applyWithTokenSecret({ secretName, token, owner }, apply) {
  const opts = { context: kubectlContext.resolveActiveContext() };
  const secret = { apiVersion: 'v1', kind: 'Secret', metadata: { name: secretName }, type: 'Opaque', stringData: { [KEY]: token } };
  await runKubectl(['create', '-f', '-'], { ...opts, input: JSON.stringify(secret) });

  let output;
  try {
    output = await apply();
  } catch (error) {
    await runKubectl(['delete', 'secret', secretName, '--ignore-not-found'], opts)
      .catch(cleanupError => console.error(`Secret ${secretName} was not deleted: ${cleanupError.message}`));
    throw error;
  }

  try {
    const { apiVersion, kind, metadata: { name, uid } } = JSON.parse(await runKubectl(['get', owner.kind, owner.name, '-o', 'json'], opts));
    const patch = { metadata: { ownerReferences: [{ apiVersion, kind, name, uid }] } };
    await runKubectl(['patch', 'secret', secretName, '--type', 'merge', '-p', JSON.stringify(patch)], opts);
  } catch (error) {
    // 部署已经成功，只是以后删除它时 Secret 会留下来
    console.error(`Secret ${secretName} will not be deleted together with ${owner.kind} ${owner.name}: ${error.message}`);
  }
  return output;
}

module.exports = { tokenEnv, applyWithTokenSecret };
