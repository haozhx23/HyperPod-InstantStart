/**
 * 面板和面板主机各用一份 kubeconfig。
 *
 * `aws eks update-kubeconfig` 每次写入都会把该文件的 current-context 改成目标集群，
 * CLI 没有参数能关掉。面板以前和主机共用 `~/.kube/config`，于是在面板里切集群、导入、
 * 测连接、装依赖都会改掉主机终端里 kubectl 的默认集群。
 *
 * - PANEL_KUBECONFIG：面板自己写的文件。`index.js` 启动时把 `KUBECONFIG` 指向它，
 *   面板起的 kubectl / helm / aws / eksctl 子进程都继承这个值。面板的 kubectl / helm
 *   调用都显式带集群上下文（见 `kubectlContext.js`），所以这份文件的 current-context
 *   只在解析活跃集群失败时才会被用到。
 * - LOCAL_KUBECONFIG：面板主机上 kubectl 默认读的文件。只有用户明确要求同步时才写。
 *
 * 容器把宿主 `~/.kube` 挂到 `/home/node/.kube`（`start-prod.sh`），两份文件在宿主上
 * 分别是 `~/.kube/instantstart.config` 和 `~/.kube/config`。直接在主机上跑 dev 时
 * HOME 就是宿主 home，路径相同。Dockerfile 里的 `ENV KUBECONFIG` 与 PANEL_KUBECONFIG
 * 保持一致，供 `docker exec` 进容器排查时使用。
 */
const os = require('os');
const path = require('path');

const KUBE_DIR = path.join(os.homedir(), '.kube');

const PANEL_KUBECONFIG = path.join(KUBE_DIR, 'instantstart.config');
const LOCAL_KUBECONFIG = path.join(KUBE_DIR, 'config');

module.exports = { PANEL_KUBECONFIG, LOCAL_KUBECONFIG };
