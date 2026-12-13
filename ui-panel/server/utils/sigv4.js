/**
 * AWS Signature Version 4 request signer (Node crypto only, no SDK).
 *
 * The panel calls AWS through the AWS CLI; this signer covers the requests the CLI
 * cannot make: AMP PromQL queries (utils/ampQuery.js, service `aps`) and the Global
 * Inference Gateway control plane (SageMaker JSON 1.1) and data plane (service
 * `sagemaker`), which AWS CLI 2.36 in the container has no commands for
 * (utils/hpi/globalGateway.js). Credentials come from utils/awsCredentials.js.
 *
 * Reference: https://docs.aws.amazon.com/IAM/latest/UserGuide/create-signed-request.html
 * Verified against the AWS SigV4 test suite vectors and botocore output in
 * server/__tests__/utils/sigv4.test.js.
 */

const crypto = require('crypto');

const ALGORITHM = 'AWS4-HMAC-SHA256';

const sha256Hex = (data) => crypto.createHash('sha256').update(data || '', 'utf8').digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data, 'utf8').digest();

// RFC 3986 encoding: encodeURIComponent leaves !'()* unescaped, SigV4 does not.
function encodeRfc3986(s) {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

// Non-S3 services: each path segment of the (already encoded) request path is encoded again.
function canonicalUri(pathname) {
  if (!pathname || pathname === '/') return '/';
  return pathname.split('/').map((seg) => encodeRfc3986(seg)).join('/');
}

function canonicalQuery(searchParams) {
  const pairs = [];
  for (const [k, v] of searchParams) pairs.push([encodeRfc3986(k), encodeRfc3986(v)]);
  pairs.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));
  return pairs.map(([k, v]) => `${k}=${v}`).join('&');
}

function amzDate(date) {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, '');
}

function signingKey(secret, dateStamp, region, service) {
  const kDate = hmac(`AWS4${secret}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, 'aws4_request');
}

/**
 * Sign one HTTP request.
 *
 * @param {object} req
 * @param {string} req.method
 * @param {string} req.url        absolute URL
 * @param {object} [req.headers]  headers to send (all of them are signed)
 * @param {string} [req.body]     exact body bytes that will be sent (string)
 * @param {string} req.region
 * @param {string} req.service    signing name, e.g. `sagemaker`, `monitoring`
 * @param {{accessKeyId:string, secretAccessKey:string, sessionToken?:string}} req.credentials
 * @param {Date}   [req.date]     signing time (tests pin it)
 * @returns {{headers: object, canonicalRequest: string, stringToSign: string, signature: string}}
 *          `headers` includes host, x-amz-date, x-amz-security-token (when present) and authorization.
 */
function sign({ method, url, headers = {}, body = '', region, service, credentials, date = new Date() }) {
  if (!credentials || !credentials.accessKeyId || !credentials.secretAccessKey) {
    throw new Error('sigv4: credentials with accessKeyId and secretAccessKey are required');
  }
  if (!region || !service) throw new Error('sigv4: region and service are required');

  const u = new URL(url);
  const stamp = amzDate(date);
  const dateStamp = stamp.slice(0, 8);

  const all = {};
  for (const [k, v] of Object.entries(headers)) all[k.toLowerCase()] = String(v);
  all.host = u.host;
  all['x-amz-date'] = stamp;
  if (credentials.sessionToken) all['x-amz-security-token'] = credentials.sessionToken;
  delete all.authorization;

  const names = Object.keys(all).sort();
  const canonicalHeaders = names.map((n) => `${n}:${all[n].trim().replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaders = names.join(';');

  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri(u.pathname),
    canonicalQuery(u.searchParams),
    canonicalHeaders,
    signedHeaders,
    sha256Hex(body),
  ].join('\n');

  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [ALGORITHM, stamp, scope, sha256Hex(canonicalRequest)].join('\n');
  const signature = crypto
    .createHmac('sha256', signingKey(credentials.secretAccessKey, dateStamp, region, service))
    .update(stringToSign, 'utf8')
    .digest('hex');

  all.authorization = `${ALGORITHM} Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { headers: all, canonicalRequest, stringToSign, signature };
}

/** Headers for fetch(): fetch sets Host itself from the URL (same value as signed). */
function fetchHeaders(signedHeaders) {
  const { host, ...rest } = signedHeaders;
  return rest;
}

module.exports = { sign, fetchHeaders, encodeRfc3986, _internals: { canonicalUri, canonicalQuery, amzDate } };
