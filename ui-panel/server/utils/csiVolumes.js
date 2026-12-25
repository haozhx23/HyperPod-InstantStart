/**
 * S3 和 FSx 存储共用：按 CSI 驱动列出 default 命名空间的 PVC 及其 PV，以及删除它们。
 *
 * PV 整体取回，再按名字匹配，不逐个 `kubectl get pv <volumeName>`。API server 不校验 PVC 的
 * spec.volumeName，它可以是任意文本：拼进 shell 会执行命令，单独作为一个参数时也可能是
 * `--server=…` 这样的选项。
 */
const { runKubectl } = require('./kubectl');
const { listResources } = require('./kubeResources');
const { assertSafeToken } = require('./validateInput');

/**
 * @param {string} driver CSI 驱动名，例如 's3.csi.aws.com'
 * @returns {Promise<Array<{pvc: object, pv: object}>>} kubectl 失败时 reject
 */
async function listPvcsByCsiDriver(driver) {
  const [pvcs, pvs] = (await Promise.all([
    runKubectl(['get', 'pvc', '-o', 'json']),
    runKubectl(['get', 'pv', '-o', 'json']),
  ])).map(output => JSON.parse(output).items || []);

  const pvByName = new Map(
    pvs.filter(pv => pv.spec?.csi?.driver === driver).map(pv => [pv.metadata.name, pv])
  );
  return pvcs
    .filter(pvc => pvByName.has(pvc.spec?.volumeName))
    .map(pvc => ({ pvc, pv: pvByName.get(pvc.spec.volumeName) }));
}

/**
 * 删除 PVC 和它的 PV。有 Pod 引用这个 PVC 时不删，报错并列出 Pod。
 *
 * 必须先查：删除标记不能撤回，打上之后新的 Pod 就挂不上这个 PVC 了。已结束的 Pod 也算在用，
 * Kubernetes 要等这些 Pod 对象删掉才真正删除 PVC（pvc_protection_controller 的 podUsesPVC）。
 */
async function deletePvcAndPv(pvcName, pvName) {
  assertSafeToken(pvcName, 'pvcName', { maxLength: 63 });
  assertSafeToken(pvName, 'pvName', { maxLength: 63 });

  const users = (await listResources(['pods'])).filter(pod =>
    (pod.spec.volumes || []).some(volume => volume.persistentVolumeClaim?.claimName === pvcName));
  if (users.length > 0) {
    const names = users.slice(0, 5).map(pod => `${pod.metadata.name} (${pod.status?.phase})`).join(', ');
    throw new Error(`${pvcName} is used by ${users.length} Pod(s): ${names}${users.length > 5 ? ', …' : ''}. Delete them first.`);
  }

  await runKubectl(['delete', 'pvc', pvcName, '--ignore-not-found=true']);
  await runKubectl(['delete', 'pv', pvName, '--ignore-not-found=true']);
}

module.exports = { listPvcsByCsiDriver, deletePvcAndPv };
