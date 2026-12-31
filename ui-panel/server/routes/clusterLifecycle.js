/**
 * clusterLifecycle.js
 *
 * 从 index.js 抽离（Phase 3 波6）。
 * 多集群列表/切换 + 集群导入/创建/配置/日志/状态查询。
 * 全部委托 multiClusterAPIs / multiClusterStatus 两个自建实例；只注入 broadcast。
 *
 * 被委托的 handler 是 async。Express 5 会把它们返回的 rejected Promise 交给
 * index.js 末尾的 routeErrorHandler（E8），所以这里直接返回 Promise 即可，不需要
 * 逐个包装。
 */

const express = require('express');
const router = express.Router();

const MultiClusterAPIs = require('../multiClusterApis');
const MultiClusterStatus = require('../multiClusterStatus');
const { getClusterOverview } = require('../utils/clusterOverview');

let broadcast = () => {};

function initialize(deps) {
  broadcast = deps.broadcast;
}

const multiClusterAPIs = new MultiClusterAPIs({ broadcast: message => broadcast(message) });
const multiClusterStatus = new MultiClusterStatus();

// 多集群管理API
router.get('/multi-cluster/list', (req, res) => multiClusterAPIs.handleGetClusters(req, res));
// 所有集群的实时资源，供 MCP 的 cluster_list_all 使用；页面的集群列表用上面的 list，只读本地元数据
router.get('/multi-cluster/overview', async (req, res) => res.json(await getClusterOverview()));
router.post('/multi-cluster/switch', (req, res) => multiClusterAPIs.handleSwitchCluster(req, res));
router.post('/multi-cluster/switch-kubectl', (req, res) => multiClusterAPIs.handleSwitchKubectlConfig(req, res));
router.get('/multi-cluster/local-kubectl', (req, res) => multiClusterAPIs.handleGetLocalKubectl(req, res));

// 集群导入API
router.post('/cluster/import', (req, res) => multiClusterAPIs.handleImportCluster(req, res));
router.post('/cluster/test-connection', (req, res) => multiClusterAPIs.handleTestConnection(req, res));
router.post('/cluster/:clusterTag/redetect-state', (req, res) => multiClusterAPIs.handleRedetectClusterState(req, res));

// 重写现有的集群API以支持多集群
router.post('/cluster/save-config', (req, res) => multiClusterAPIs.handleSaveConfig(req, res));
router.post('/cluster/launch', (req, res) => multiClusterAPIs.handleLaunch(req, res));
router.post('/cluster/configure', (req, res) => multiClusterAPIs.handleConfigure(req, res));
router.post('/cluster/clear-status-cache', (req, res) => multiClusterAPIs.handleClearStatusCache(req, res));

// 重写状态检查API以支持多集群
router.get('/cluster/step1-status', (req, res) => multiClusterStatus.handleStep1Status(req, res));
router.get('/cluster/step2-status', (req, res) => multiClusterStatus.handleStep2Status(req, res));
router.get('/cluster/cloudformation-status', (req, res) => multiClusterStatus.handleCloudFormationStatus(req, res));

// 启动时由 index.js 调用一次：把已登记的集群写进面板自己的 kubeconfig
const ensurePanelKubeconfig = () => multiClusterAPIs.ensurePanelKubeconfig();
const registerKubeconfigEntry = clusterTag => multiClusterAPIs.registerKubeconfigEntry(clusterTag);

module.exports = { router, initialize, ensurePanelKubeconfig, registerKubeconfigEntry };
