/**
 * Cluster-level JSON state files that are read-modified-written by multiple
 * request paths. Centralizing the paths is important: the lock only protects
 * writers that go through the same file, so every writer must use this module.
 */
const path = require('path');
const { readJsonSync, updateJsonFileSync } = require('./jsonFileStore');

// 必须是 start-prod.sh 挂载到宿主机的那个目录，否则重建容器会丢掉创建中的记录
const DEFAULT_BASE_DIR = path.join(__dirname, '..', '..', 'managed_clusters_info');

function createClusterStateStore(baseDir = DEFAULT_BASE_DIR) {
  const paths = {
    activeCluster: path.join(baseDir, 'active_cluster.json'),
    creatingEks: path.join(baseDir, 'creating-clusters.json'),
    creatingHyperPod: path.join(baseDir, 'creating-hyperpod-clusters.json'),
  };

  const read = (file, fallback) => readJsonSync(file, { fallback });
  const update = (file, updater) => updateJsonFileSync(file, updater, { fallback: {} });

  return {
    baseDir,
    paths,

    getActiveCluster() {
      return read(paths.activeCluster, null);
    },
    updateActiveCluster(updater) {
      return update(paths.activeCluster, updater);
    },

    getCreatingEksClusters() {
      return read(paths.creatingEks, {}) || {};
    },
    updateCreatingEksClusters(updater) {
      return update(paths.creatingEks, updater);
    },

    getCreatingHyperPodClusters() {
      return read(paths.creatingHyperPod, {}) || {};
    },
    updateCreatingHyperPodClusters(updater) {
      return update(paths.creatingHyperPod, updater);
    },
  };
}

const defaultStore = createClusterStateStore();

module.exports = {
  createClusterStateStore,
  ...defaultStore,
};