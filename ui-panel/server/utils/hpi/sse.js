/**
 * Server-Sent Events for HyperPod Inference "operation streams".
 *
 * Live views in the HyperPod Inference pages (chat) are driven by one POST
 * request whose response is an SSE stream; the front end adds no timers of its
 * own (DEVELOPER_GUIDE 前端刷新系统 规则 3, PLAN.md §2.6).
 *
 * Disconnect detection listens on `res` 'close', not `req` 'close': since Node 16
 * an IncomingMessage emits 'close' as soon as its body has been consumed, which
 * for a JSON POST is before the handler even starts streaming.
 *
 * Routes await kubectl / AWS calls before opening the stream. A client that left
 * during that time has already fired `res` 'close', so openSSE() also checks
 * `res.destroyed` and aborts at once. Measured on Node 22.22 and 26.14 with
 * express.json(): after the client disconnects `res.destroyed` is true; for a
 * client that is still connected it is false while `req.destroyed` is already
 * true (body consumed), so `req.destroyed` cannot be used.
 */

const HEARTBEAT_MS = 15000;

function openSSE(res, { heartbeatMs = HEARTBEAT_MS } = {}) {
  res.status(200);
  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();

  const controller = new AbortController();
  let ended = false;

  const heartbeat = setInterval(() => {
    if (!ended) res.write(': ping\n\n');
  }, heartbeatMs);
  heartbeat.unref();

  function onClientGone() {
    clearInterval(heartbeat);
    if (!ended) {
      ended = true;
      controller.abort();
    }
  }
  res.on('close', onClientGone);
  if (res.destroyed) onClientGone();

  // `event` is always a constant chosen by our code; `data` goes through
  // JSON.stringify, so a payload cannot inject extra SSE fields.
  function send(event, data) {
    if (ended) return false;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data === undefined ? {} : data)}\n\n`);
    return true;
  }

  function close() {
    if (ended) return;
    ended = true;
    clearInterval(heartbeat);
    res.end();
  }

  function fail(err) {
    send('error', { message: (err && err.message) || String(err) });
    close();
  }

  return {
    send,
    close,
    fail,
    signal: controller.signal,
    get closed() {
      return ended;
    },
  };
}

module.exports = { openSSE };
