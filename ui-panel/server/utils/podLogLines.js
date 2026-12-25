/**
 * 处理 `kubectl logs -f --timestamps` 的输出。
 *
 * kubectl 的输出按缓冲区切块：一块里可能有很多行，也可能停在半行。每次执行都从容器日志的第一行
 * 开始，所以写文件时要跳过文件里已经有的行，否则打开几次日志窗口，文件里就重复几遍。
 */
const fs = require('fs');

// 一直用 \r 刷新、从不换行的进度条不能让半行无限增长
const MAX_LINE = 256 * 1024;
// 页面上一行最多显示的字符数。每条日志流在内存里保留最近 1000 行，单行不能没有上限；完整内容在文件里
const MAX_SHOWN = 10000;
// 找最后一行的时间只读文件末尾；要大于一行的最大长度
const TAIL = 1024 * 1024;

/** 统一成 UTC、九位小数，字符串比较的结果就是时间先后。不是时间戳时返回 null */
function normalizeTimestamp(text) {
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/.exec(text);
  if (!match) return null;
  const [, seconds, fraction = '', zone] = match;
  return `${new Date(seconds + zone).toISOString().slice(0, 19)}.${fraction.padEnd(9, '0')}Z`;
}

/** 终端上这一行最后显示的内容：进度条每次用 \r 回到行首覆盖自己 */
function lastFrame(text) {
  const shown = text.replace(/\r+$/, '').split('\r').pop();
  return shown.length > MAX_SHOWN ? `${shown.slice(0, MAX_SHOWN)}… (${shown.length} characters)` : shown;
}

class PodLogLines {
  constructor() {
    this.rest = '';
    this.timestamp = normalizeTimestamp(new Date().toISOString());
  }

  /** @returns {{lines: {timestamp: string, text: string}[], partial: object|null}} partial 是还没换行的最后半行 */
  feed(chunk) {
    const lines = (this.rest + chunk).split('\n');
    this.rest = lines.pop();
    if (this.rest.length > MAX_LINE) {
      lines.push(this.rest);
      this.rest = '';
    }
    return { lines: lines.map(line => this._parse(line)), partial: this.rest ? this._parse(this.rest) : null };
  }

  /** 输出结束：最后一行可能没有换行符 */
  finish() {
    return this.rest ? this.feed('\n').lines : [];
  }

  _parse(line) {
    const space = line.indexOf(' ');
    const timestamp = normalizeTimestamp(line.slice(0, space));
    if (!timestamp) return { timestamp: this.timestamp, text: line };
    this.timestamp = timestamp;
    return { timestamp, text: line.slice(space + 1) };
  }
}

/** 日志文件里最后一行的时间；没有文件、读不了、或者里面没有时间时返回空串 */
function lastRecordedTimestamp(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return '';  // 文件有问题只影响存档，不影响页面看日志；接下来写文件时会报出原因
  }
  try {
    const { size } = fs.fstatSync(fd);
    const tail = Buffer.alloc(Math.min(size, TAIL));
    fs.readSync(fd, tail, 0, tail.length, size - tail.length);
    const stamps = tail.toString('utf8').match(/^\[[^\]\n]+(?=\] )/gm) || [];
    return stamps.map(stamp => normalizeTimestamp(stamp.slice(1))).filter(Boolean).pop() || '';
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { PodLogLines, lastFrame, lastRecordedTimestamp };
