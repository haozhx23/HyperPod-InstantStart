import i18n from '../i18n';

/** Lines kept per Pod. The server replays as many to a page that joins later (RECENT_LOG_LINES in server/index.js). */
export const MAX_LOG_LINES = 1000;

export const NO_LOGS = { streaming: false, lines: [], partial: null };

// `id` is the React key: with an index as key, dropping the oldest line would re-render all the others.
let nextId = 0;
const toLine = ({ timestamp, text }, isError = false) => ({ id: nextId++, timestamp, text, isError });

/** Applies messages of the log WebSocket to { [podName]: { streaming, lines, partial } }. */
export function applyLogMessages(pods, messages) {
  const next = { ...pods };
  for (const message of messages) {
    const pod = next[message.podName] || NO_LOGS;
    const append = (lines) => [...pod.lines, ...lines].slice(-MAX_LOG_LINES);
    const errorLine = () => toLine({ timestamp: message.timestamp, text: i18n.t('monitoring.logs.errorLine', { error: message.error }) }, true);

    switch (message.type) {
      // The server sends the log from its beginning, or the recent lines: they replace what is shown.
      case 'log_stream_started':
        next[message.podName] = { ...NO_LOGS, streaming: true };
        break;
      case 'log_data':
        next[message.podName] = {
          ...pod,
          lines: append(message.lines.slice(-MAX_LOG_LINES).map(line => toLine(line))),
          partial: message.partial && toLine(message.partial),
        };
        break;
      case 'log_error':
        next[message.podName] = { ...pod, lines: append([errorLine()]) };
        break;
      case 'log_stream_error':
        next[message.podName] = { ...pod, streaming: false, lines: append([errorLine()]) };
        break;
      case 'log_stream_closed':
        next[message.podName] = { ...pod, streaming: false };
        break;
      default:
        break;
    }
  }
  return next;
}
