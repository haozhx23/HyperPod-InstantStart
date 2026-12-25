/* Shared render-smoke scaffolding for big monitor/management components.
 * NOT a test file (kept out of __tests__) — imported by the render smoke tests. */
import { configureStore } from '@reduxjs/toolkit';
import appStatusReducer from '../store/slices/appStatusSlice';
import nodeGroupsReducer from '../store/slices/nodeGroupsSlice';
import clustersReducer from '../store/slices/clustersSlice';
import clusterStatusReducer from '../store/slices/clusterStatusSlice';
import trainingReducer from '../store/slices/trainingSlice';
import webSocketReducer from '../store/slices/webSocketSlice';

export function makeStore() {
  return configureStore({
    reducer: {
      appStatus: appStatusReducer,
      nodeGroups: nodeGroupsReducer,
      clusters: clustersReducer,
      clusterStatus: clusterStatusReducer,
      training: trainingReducer,
      webSocket: webSocketReducer
    }
  });
}

export function installBrowserMocks() {
  global.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() {} };
  // NOTE: use a PLAIN function, not vi.fn(). Under CRA's jest config
  // (`resetMocks: true`, until 2026-11-08) a mock's implementation was wiped
  // after beforeAll, making fetch() return undefined and crash components that
  // chain `.then` on it inside an unguarded useEffect. Vitest does not reset
  // mocks by default, but a plain function stays correct either way. These are
  // render-smoke tests; they don't assert on fetch calls.
  const fetchStub = () =>
    Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true, clusters: [], jobs: [], instanceTypes: [], items: [] }), text: async () => '' });
  global.fetch = fetchStub;
  // components call bare `fetch` (→ window.fetch in jsdom) on mount, so set both.
  if (typeof window !== 'undefined') window.fetch = fetchStub;
  // antd responsive components call matchMedia, which jsdom lacks.
  if (typeof window !== 'undefined' && !window.matchMedia) {
    window.matchMedia = () => ({
      matches: false, media: '', onchange: null,
      addListener() {}, removeListener() {},
      addEventListener() {}, removeEventListener() {},
      dispatchEvent() { return false; }
    });
  }
}
