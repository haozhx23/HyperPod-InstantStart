/**
 * default 命名空间里由指定 CSI 驱动提供的 PVC，连同它引用的 PV。
 *
 * PV 整体取回，再按名字匹配，不逐个 `kubectl get pv <volumeName>`。API server 不校验 PVC 的
 * spec.volumeName，它可以是任意文本：拼进 shell 会执行命令，单独作为一个参数时也可能是
 * `--server=…` 这样的选项。
 */
const { runKubectl } = require('./kubectl');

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

module.exports = { listPvcsByCsiDriver };
