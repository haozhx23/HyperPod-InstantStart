import { getAuthToken } from '../components/AuthGate';
import { store } from '../store';
import { activeClusterReported } from '../store/slices/clustersSlice';

// Every request carries the access key. A request that changes something also names the cluster
// this page shows: the panel has one active cluster, and when it was switched somewhere else the
// server refuses the change (409) instead of applying it to the other cluster.
// See server/utils/targetCluster.js.
const originalFetch = window.fetch;
window.fetch = async function (url, options = {}) {
  const headers = { ...options.headers };
  const token = getAuthToken();
  if (token) headers['x-auth-token'] = token;
  const { activeCluster } = store.getState().clusters;
  if (activeCluster && options.method && options.method.toUpperCase() !== 'GET') headers['x-cluster-tag'] = activeCluster;

  const response = await originalFetch.call(this, url, { ...options, headers });
  if (response.status === 409) {
    const body = await response.clone().json().catch(() => null);
    if (body?.code === 'ACTIVE_CLUSTER_CHANGED') store.dispatch(activeClusterReported(body.activeCluster));
  }
  return response;
};
