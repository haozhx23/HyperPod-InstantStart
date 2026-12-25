import { useCallback, useEffect, useRef, useState } from 'react';
import { getAuthToken } from '../components/AuthGate';
import { applyLogMessages } from '../utils/podLogs';

const RECONNECT_DELAY = 3000;
// Lines can arrive by the thousand. The page is updated at most this often.
const UPDATE_INTERVAL = 100;

const withoutLines = (pods) => Object.fromEntries(
  Object.entries(pods).map(([name, pod]) => [name, { ...pod, lines: [], partial: null }])
);

/**
 * Live Pod logs over one WebSocket, for the log windows.
 *
 * When the connection is lost it connects again and asks again for every stream that was
 * running: the server ends a stream when its last viewer is gone.
 *
 * @param {object} [options]
 * @param {boolean} [options.enabled=true] connected only while true
 * @param {(message: object) => void} [options.onMessage] gets every message, also those not about logs
 * @returns {{status: 'connecting'|'connected'|'disconnected'|'error', pods: object, start, stop, stopAll, clear}}
 *   `pods` is { [podName]: { streaming, lines, partial } }, see utils/podLogs.js
 */
export default function usePodLogStreams({ enabled = true, onMessage } = {}) {
  const [status, setStatus] = useState('connecting');
  const [pods, setPods] = useState({});
  const socketRef = useRef(null);
  const wantedRef = useRef(new Map()); // podName -> the message that starts its stream
  const queueRef = useRef([]); // received, not yet shown
  const updateTimerRef = useRef(null);
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;

  const flush = useCallback(() => {
    const messages = queueRef.current;
    queueRef.current = [];
    clearTimeout(updateTimerRef.current);
    updateTimerRef.current = null;
    setPods(current => applyLogMessages(current, messages));
  }, []);

  const send = useCallback((message) => {
    if (socketRef.current?.readyState === WebSocket.OPEN) socketRef.current.send(JSON.stringify(message));
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    const wanted = wantedRef.current;
    let ended = false;
    let reconnectTimer = null;

    const connect = () => {
      setStatus('connecting');
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const token = getAuthToken();
      const socket = new WebSocket(`${protocol}//${window.location.host}/ws${token ? `?token=${token}` : ''}`);
      socketRef.current = socket;

      socket.onopen = () => {
        setStatus('connected');
        wanted.forEach(send);
      };
      socket.onmessage = (event) => {
        const message = JSON.parse(event.data);
        // Lines that were on their way when the stream was stopped are dropped.
        if (wanted.has(message.podName)) {
          if (message.type === 'log_stream_closed' || message.type === 'log_stream_error') wanted.delete(message.podName);
          queueRef.current.push(message);
          if (!updateTimerRef.current) updateTimerRef.current = setTimeout(flush, UPDATE_INTERVAL);
        }
        onMessageRef.current?.(message);
      };
      socket.onerror = () => setStatus('error');
      socket.onclose = () => {
        if (ended) return;
        setStatus('disconnected');
        reconnectTimer = setTimeout(connect, RECONNECT_DELAY);
      };
    };
    connect();

    return () => {
      ended = true;
      clearTimeout(reconnectTimer);
      wanted.clear();
      flush();
      setPods({});
      // The server ends the streams of a connection that is closed. Closing also works while still connecting.
      socketRef.current.close(1000);
    };
  }, [enabled, send, flush]);

  const start = useCallback((podName, { jobName, namespace }) => {
    const message = { type: 'start_log_stream', jobName, podName, namespace };
    wantedRef.current.set(podName, message);
    send(message); // not connected yet: sent when the connection opens
  }, [send]);

  const stop = useCallback((podName) => {
    const message = wantedRef.current.get(podName);
    if (!message) return;
    wantedRef.current.delete(podName);
    send({ ...message, type: 'stop_log_stream' });
    queueRef.current.push({ type: 'log_stream_closed', podName });
    flush();
  }, [send, flush]);

  const stopAll = useCallback(() => {
    wantedRef.current.clear();
    send({ type: 'stop_all_log_streams' });
    flush();
    setPods({});
  }, [send, flush]);

  const clear = useCallback(() => {
    flush();
    setPods(withoutLines);
  }, [flush]);

  return { status, pods, start, stop, stopAll, clear };
}
