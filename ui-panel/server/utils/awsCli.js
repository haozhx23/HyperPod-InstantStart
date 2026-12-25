/**
 * 以参数数组调用 aws CLI，不经过 shell。kubectl 的对应物是 utils/kubectl.js 的 runKubectl([...])。
 *
 * 来自请求、集群对象或其他命令输出的值要从这里传，不要拼进 execAsync 的命令字符串。
 * Kubernetes 不校验 spec / status / annotations 里的引用字段，它们可以是任意文本。
 */
const { execFile } = require('child_process');

/**
 * @param {string[]} args 例如 ['ec2', 'describe-vpcs', '--region', region]
 * @param {object} [options] 透传给 execFile（timeout、env 等）；默认不限时
 * @returns {Promise<string>} stdout。失败时 reject 的 message 只有子命令和 AWS 的报错，不含全部
 *   参数，可以直接给用户看；`killed` 为 true 表示超时
 */
function runAws(args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile('aws', args, { maxBuffer: 16 * 1024 * 1024, ...options }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      const reason = error.killed && options.timeout
        ? `no response within ${options.timeout / 1000}s`
        : (stderr.trim() || error.message);
      reject(Object.assign(new Error(`aws ${args.slice(0, 2).join(' ')} failed: ${reason}`), { stderr, killed: error.killed }));
    });
  });
}

module.exports = { runAws };
