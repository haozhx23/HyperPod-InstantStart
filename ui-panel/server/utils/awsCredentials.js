/**
 * AWS credentials for the hand-written SigV4 calls (sigv4.js): AMP queries
 * (ampQuery.js) and the Global Inference Gateway (hpi/globalGateway.js) share
 * this one provider and cache.
 *
 * Source: `aws configure export-credentials --format process`, i.e. exactly the
 * credentials the panel's other `aws` CLI calls use (env, profile, SSO, instance
 * role ...). The result is cached until 5 minutes before `Expiration`; long-lived
 * keys (no Expiration) are re-read every 15 minutes so a rotated key is picked up.
 * Concurrent callers share one in-flight CLI process.
 */

const { execFile } = require('child_process');

const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const STATIC_TTL_MS = 15 * 60 * 1000;

function runExportCredentials() {
  return new Promise((resolve, reject) => {
    execFile('aws', ['configure', 'export-credentials', '--format', 'process'], { timeout: 20000 }, (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr || err.message).trim().split('\n').slice(-2).join(' ');
        reject(new Error(`aws configure export-credentials failed: ${detail}`));
        return;
      }
      resolve(stdout);
    });
  });
}

function parseProcessCredentials(text) {
  let d;
  try {
    d = JSON.parse(text);
  } catch {
    throw new Error('aws configure export-credentials returned non-JSON output');
  }
  if (!d || !d.AccessKeyId || !d.SecretAccessKey) {
    throw new Error('aws configure export-credentials returned no AccessKeyId/SecretAccessKey');
  }
  const expiresAt = d.Expiration ? Date.parse(d.Expiration) : null;
  if (d.Expiration && !Number.isFinite(expiresAt)) {
    throw new Error(`aws configure export-credentials returned an unparseable Expiration: ${d.Expiration}`);
  }
  return {
    accessKeyId: d.AccessKeyId,
    secretAccessKey: d.SecretAccessKey,
    sessionToken: d.SessionToken || undefined,
    expiresAt,
  };
}

function createCredentialProvider({ run = runExportCredentials, now = () => Date.now() } = {}) {
  let cached = null;
  let validUntil = 0;
  let pending = null;

  async function load() {
    const creds = parseProcessCredentials(await run());
    cached = creds;
    validUntil = creds.expiresAt ? creds.expiresAt - REFRESH_MARGIN_MS : now() + STATIC_TTL_MS;
    return creds;
  }

  async function get({ forceRefresh = false } = {}) {
    if (!forceRefresh && cached && now() < validUntil) return cached;
    if (!pending) {
      pending = load().finally(() => {
        pending = null;
      });
    }
    return pending;
  }

  function clear() {
    cached = null;
    validUntil = 0;
  }

  return { get, clear };
}

const defaultProvider = createCredentialProvider();

module.exports = {
  getCredentials: (opts) => defaultProvider.get(opts),
  clearCredentials: () => defaultProvider.clear(),
  createCredentialProvider,
  parseProcessCredentials,
};
