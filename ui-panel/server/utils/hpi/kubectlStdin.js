/**
 * YAML 经 stdin 交给 kubectl（`kubectl create [--dry-run=server] -f -`）。
 * Deploy（hpiDeploy.js）与创建 Inference Gateway（hpiTraffic.js）共用。
 */

const { spawn } = require('../exec');
const kubectlContext = require('../kubectlContext');

const KUBECTL_TIMEOUT_MS = 60000;

/**
 * 把 YAML 经 stdin 交给 kubectl；返回 { ok, message }（kubectl 自己的输出或错误原文）。
 * context：目标集群（facts.context）；没有时由 utils/exec 在 spawn 时刻注入活跃集群。
 */
function kubectlStdin(args, input, context) {
  return new Promise((resolve, reject) => {
    const child = spawn('kubectl', kubectlContext.injectContextIntoArgs(args, context), { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      resolve({ ok: false, message: `kubectl ${args[0]} timed out after ${KUBECTL_TIMEOUT_MS / 1000}s` });
    }, KUBECTL_TIMEOUT_MS);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0
        ? { ok: true, message: stdout.trim() || 'ok' }
        : { ok: false, message: (stderr || stdout).trim() || `kubectl exited with code ${code}` });
    });
    child.stdin.end(input);
  });
}

const createArgs = (dryRun) => ['create', ...(dryRun ? ['--dry-run=server'] : []), '-f', '-'];

module.exports = { kubectlStdin, createArgs };
