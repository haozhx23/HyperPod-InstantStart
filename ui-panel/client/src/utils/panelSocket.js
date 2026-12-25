import { getAuthToken } from '../components/AuthGate';

// btoa takes only Latin-1, and a subprotocol name may contain only letters, digits and some punctuation
const encode = (text) => btoa(String.fromCharCode(...new TextEncoder().encode(text)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/**
 * Opens the panel's WebSocket. Browsers can set no header here except the subprotocols, so the
 * access key is sent as one of them. It used to be in the URL, which browser consoles and proxies
 * write to their logs. See verifyWebSocketClient in server/utils/authMiddleware.js.
 */
export function openPanelSocket() {
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const key = getAuthToken();
  return new WebSocket(`${scheme}//${window.location.host}/ws`, ['instantstart', ...(key ? [`key.${encode(key)}`] : [])]);
}
