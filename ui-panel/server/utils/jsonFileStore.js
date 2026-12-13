/**
 * Small JSON file store with a process-wide lock and atomic replacement.
 *
 * Why this exists:
 * - Several managers implement `readFileSync -> mutate -> writeFileSync`.
 *   Two concurrent writers both read the same old object, so the later write
 *   silently drops the earlier update.
 * - Writing the target file in place also exposes a half-written JSON document
 *   to readers if the process exits mid-write.
 *
 * Guarantees:
 * - `updateJsonFileSync()` holds a lock file across the whole read-modify-write.
 * - The target is written to a sibling temp file and renamed, so readers see
 *   either the old complete document or the new complete document.
 * - Locks are per file. A stale lock (default 30s) is reclaimed.
 *
 * This is intentionally synchronous: the existing callers are synchronous and
 * the critical sections are small local JSON files. Do not use it for large
 * payloads or network filesystems.
 */
const fs = require('fs');
const path = require('path');

const LOCK_STALE_MS = 30_000;
const LOCK_RETRY_MS = 20;
const LOCK_TIMEOUT_MS = 10_000;

// Reentrancy only matters within one process. It prevents a future caller from
// deadlocking itself if one helper calls another helper for the same file.
const heldLocks = new Map();

function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(sab), 0, 0, ms);
}

function lockPathFor(file) {
  return `${file}.lock`;
}

function ensureParent(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
}

function tryAcquire(lockPath) {
  let fd;
  try {
    fd = fs.openSync(lockPath, 'wx');
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
    return fd;
  } catch (error) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_) { /* ignore */ }
      // We created the lock but could not initialize it. Leaving it behind
      // would block writers until the stale timeout.
      try { fs.unlinkSync(lockPath); } catch (_) { /* ignore */ }
    }
    if (error.code !== 'EEXIST') throw error;
    return null;
  }
}

function removeIfStale(lockPath, staleMs) {
  try {
    const stat = fs.statSync(lockPath);
    if (Date.now() - stat.mtimeMs > staleMs) {
      fs.unlinkSync(lockPath);
      return true;
    }
  } catch (error) {
    if (error.code === 'ENOENT') return true;
  }
  return false;
}

function acquireLock(file, { staleMs = LOCK_STALE_MS, timeoutMs = LOCK_TIMEOUT_MS } = {}) {
  const lockPath = lockPathFor(file);
  ensureParent(file);
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    const fd = tryAcquire(lockPath);
    if (fd !== null) return { fd, lockPath };

    if (removeIfStale(lockPath, staleMs)) continue;
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for JSON file lock: ${lockPath}`);
    }
    sleepSync(LOCK_RETRY_MS);
  }
}

function releaseLock({ fd, lockPath }) {
  try { fs.closeSync(fd); } catch (_) { /* ignore */ }
  try { fs.unlinkSync(lockPath); } catch (error) {
    if (error.code !== 'ENOENT') {
      // A missing lock is fine. Any other cleanup failure is surfaced because
      // it can make the next writer wait for the stale timeout.
      throw error;
    }
  }
}

function withFileLockSync(file, fn, options) {
  const existing = heldLocks.get(file);
  if (existing) {
    existing.depth += 1;
    try {
      return fn();
    } finally {
      existing.depth -= 1;
      if (existing.depth === 0) heldLocks.delete(file);
    }
  }

  const lock = acquireLock(file, options);
  heldLocks.set(file, { depth: 1, lock });
  try {
    return fn();
  } finally {
    heldLocks.delete(file);
    releaseLock(lock);
  }
}

function readJsonSync(file, { fallback = undefined, missingOk = true } = {}) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT' && missingOk) return fallback;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid JSON in ${file}: ${error.message}`);
  }
}

function atomicWriteJsonSync(file, value) {
  ensureParent(file);
  const mode = fs.existsSync(file) ? fs.statSync(file).mode : 0o666;
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  let fd;
  try {
    fd = fs.openSync(tmp, 'w', mode);
    fs.writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, file);
  } catch (error) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_) { /* ignore */ }
    }
    try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
    throw error;
  }
}

/**
 * Replace a JSON document under the file lock.
 * Use this when the caller intentionally owns the whole document.
 */
function writeJsonFileSync(file, value, options) {
  return withFileLockSync(file, () => {
    atomicWriteJsonSync(file, value);
    return value;
  }, options);
}

/**
 * Read-modify-write under the file lock.
 *
 * `updater(current)` may mutate and return the object, or return a replacement.
 * If the file does not exist, `fallback` is passed to the updater.
 */
function updateJsonFileSync(file, updater, { fallback = {}, ...options } = {}) {
  return withFileLockSync(file, () => {
    const current = readJsonSync(file, { fallback });
    const base = current === undefined ? fallback : current;
    const next = updater(base);
    if (next === undefined) {
      throw new Error(`JSON updater for ${file} returned undefined`);
    }
    atomicWriteJsonSync(file, next);
    return next;
  }, options);
}

module.exports = {
  readJsonSync,
  writeJsonFileSync,
  updateJsonFileSync,
  withFileLockSync,
  atomicWriteJsonSync,
  lockPathFor,
  LOCK_STALE_MS,
  LOCK_TIMEOUT_MS,
};