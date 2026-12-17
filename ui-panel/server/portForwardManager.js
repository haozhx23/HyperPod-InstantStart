const { spawn } = require('./utils/exec');
const kubectlContext = require('./utils/kubectlContext');

// requestId 后缀：同一毫秒内对同一 Service 的两次请求（并发对话）不能撞号，否则后一个会覆盖
// map 里的条目，先结束的请求会杀掉别人的 port-forward、自己的进程却再没人 stop。
let sequence = 0;

class PortForwardManager {
  constructor() {
    this.activeProcesses = new Map();
    // 还没打印 "Forwarding from" 的进程（最多 5 秒）；stopAll 也要杀掉它们
    this.startingProcesses = new Set();
  }

  /**
   * @param {object} [options]
   * @param {string} [options.context] 目标集群的 kubectl context；不传时由 utils/exec 在 spawn 时刻注入活跃集群
   */
  async startTemporary(serviceName, namespace = 'default', servicePort = 8000, localPort = 2020, { context } = {}) {
    sequence += 1;
    const requestId = `${serviceName}-${Date.now()}-${sequence}`;
    
    return new Promise((resolve, reject) => {
      try {
        const process = spawn('kubectl', kubectlContext.injectContextIntoArgs([
          'port-forward',
          `-n`, namespace,
          `service/${serviceName}`,
          `${localPort}:${servicePort}`
        ], context));
        this.startingProcesses.add(process);

        let isReady = false;
        let stderrText = '';

        const startupTimer = setTimeout(() => {
          if (!isReady) {
            process.kill();
            reject(new Error('Port-forward startup timeout'));
          }
        }, 5000);

        process.stdout.on('data', (data) => {
          const output = data.toString();
          console.log(`[Port-Forward ${requestId}] ${output.trim()}`);
          
          if (output.includes('Forwarding from') && !isReady) {
            isReady = true;
            clearTimeout(startupTimer);
            this.startingProcesses.delete(process);
            
            this.activeProcesses.set(requestId, {
              process,
              port: localPort,
              serviceName,
              startTime: Date.now()
            });
            
            resolve({
              success: true,
              requestId,
              localPort
            });
          }
        });

        process.stderr.on('data', (data) => {
          stderrText += data.toString();
          console.error(`[Port-Forward ${requestId} Error] ${data.toString()}`);
        });

        // 用 'close' 而不是 'exit'：'exit' 触发时 stderr 可能还没读完，报错里会缺原因
        process.on('close', (code) => {
          console.log(`[Port-Forward ${requestId}] Exited with code ${code}`);
          this.activeProcesses.delete(requestId);
          this.startingProcesses.delete(process);
          // 本地端口被占、Service 不存在、RBAC 拒绝时 kubectl 会立即退出；不在这里 reject 的话
          // 调用方要白等 5 秒，拿到的还只是 startup timeout，真实原因只在日志里
          if (!isReady) {
            clearTimeout(startupTimer);
            reject(new Error(`kubectl port-forward service/${serviceName} -n ${namespace} ${localPort}:${servicePort} exited with code ${code} before it was ready: ${stderrText.trim() || '(no stderr)'}`));
          }
        });

        // spawn 失败（如找不到 kubectl）只发 'error'；没有监听时会作为未捕获异常让进程退出
        process.on('error', (error) => {
          console.error(`[Port-Forward ${requestId} Error] ${error.message}`);
          this.activeProcesses.delete(requestId);
          this.startingProcesses.delete(process);
          clearTimeout(startupTimer);
          if (!isReady) reject(error);
        });

      } catch (error) {
        reject(error);
      }
    });
  }

  stop(requestId) {
    const pf = this.activeProcesses.get(requestId);
    if (pf) {
      console.log(`[Port-Forward] Stopping ${requestId}`);
      pf.process.kill();
      this.activeProcesses.delete(requestId);
      return true;
    }
    return false;
  }

  // 面板退出时调用：子进程不会随 node 退出，直接跑在宿主机上时会变成孤儿继续占着本地端口
  stopAll() {
    const ids = [...this.activeProcesses.keys()];
    ids.forEach(id => this.stop(id));
    const starting = [...this.startingProcesses];
    starting.forEach(p => p.kill());
    this.startingProcesses.clear();
    return ids.length + starting.length;
  }

  getActiveCount() {
    return this.activeProcesses.size;
  }
}

module.exports = new PortForwardManager();
