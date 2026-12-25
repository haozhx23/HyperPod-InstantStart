const fs = require('fs-extra');
const path = require('path');
const crypto = require('crypto');

const AUTH_CONFIG_PATH = path.join(__dirname, '../../config/auth.json');

/**
 * 定长时间比较，避免用 === 逐字符短路泄漏前缀正确性。
 * 长度本身不算秘密（hash 固定 64 个十六进制字符），所以长度不等直接返回 false；
 * timingSafeEqual 对长度不等的 Buffer 会抛异常，必须先挡掉。
 */
function safeCompare(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * 读取访问控制配置。只有两种情况不需要密钥：auth.json 明确写了 `enabled: false`，
 * 或者本地开发（NODE_ENV 不是 production）时没有这个文件。
 *
 * 其余情况——文件缺失、读不了、不是合法 JSON、没有 hash——都返回 `problem`，调用方必须
 * 拒绝请求。以前读取失败等于关闭鉴权：auth.json 多一个逗号，面板就对所有人开放。
 */
function getAuthConfig() {
  let config;
  let problem = null;
  try {
    config = fs.readJsonSync(AUTH_CONFIG_PATH);
  } catch (error) {
    if (error.code === 'ENOENT' && process.env.NODE_ENV !== 'production') return { enabled: false, hash: '' };
    // 不带 JSON 解析器的原始消息：它会引用出错位置附近的原文，里面可能有密钥
    problem = error.code ? `cannot be read (${error.code})` : 'is not valid JSON';
  }

  const enabled = config?.enabled !== false;
  const hash = typeof config?.hash === 'string' ? config.hash : '';
  if (!problem && enabled && !hash) problem = 'has no "hash"';
  reportProblem(problem);
  return problem ? { enabled: true, hash: '', problem } : { enabled, hash };
}

let reportedProblem = null;

// 每个请求都会读一次配置，同一个问题只在出现时打一条日志
function reportProblem(problem) {
  if (problem && problem !== reportedProblem) {
    console.error(`[auth] All requests are rejected: ${AUTH_CONFIG_PATH} ${problem}. Fix the file or run start-prod.sh again.`);
  }
  reportedProblem = problem;
}

/** @returns {'ok'|'denied'|'misconfigured'} */
function checkAccess(token) {
  const { enabled, hash, problem } = getAuthConfig();
  if (problem) return 'misconfigured';
  if (!enabled) return 'ok';
  return safeCompare(token, hash) ? 'ok' : 'denied';
}

const MISCONFIGURED_MESSAGE = 'Access control is misconfigured on the server. See the server log.';

function authMiddleware(req, res, next) {
  const access = checkAccess(req.headers['x-auth-token']);
  if (access === 'ok') return next();
  if (access === 'misconfigured') return res.status(503).json({ error: MISCONFIGURED_MESSAGE });
  res.status(401).json({ error: 'Unauthorized' });
}

function verifyHandler(req, res) {
  const { enabled, problem } = getAuthConfig();
  if (problem) return res.status(503).json({ valid: false, misconfigured: true, error: MISCONFIGURED_MESSAGE });
  if (!enabled) return res.json({ valid: true, authDisabled: true });
  const { token } = req.body || {};
  res.json({ valid: checkAccess(token) === 'ok' });
}

/**
 * `ws` 的 verifyClient 回调：在握手阶段校验密钥，不通过直接返回 HTTP 状态码，不建立连接。
 *
 * 以前是先接受连接、再在 connection 回调里关闭，未登录的人能用两种方式让进程退出：
 * 非法的 Host 头让 `new URL()` 抛异常；被拒的连接没有 error 监听，再发一个非法帧就是未捕获错误。
 *
 * 浏览器建 WebSocket 时只能设置子协议这一个请求头，密钥以 `key.<base64url>` 的形式放在里面，
 * 不放在 URL 里：URL 会被浏览器控制台和代理记进日志。见 client/src/utils/panelSocket.js。
 */
function verifyWebSocketClient({ req }, done) {
  const offered = (req.headers['sec-websocket-protocol'] || '').split(',').map(name => name.trim());
  const key = offered.find(name => name.startsWith('key.'));
  const access = checkAccess(key && Buffer.from(key.slice(4), 'base64url').toString());
  done(access === 'ok', access === 'misconfigured' ? 503 : 401);
}

/** 服务端必须从页面提出的子协议里选一个答复；不能选带密钥的那个 */
function selectWebSocketProtocol(offered) {
  return offered.has('instantstart') && 'instantstart';
}

module.exports = { authMiddleware, verifyHandler, verifyWebSocketClient, selectWebSocketProtocol, getAuthConfig, safeCompare };
