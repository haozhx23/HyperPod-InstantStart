import i18n from '../i18n';
import { store } from '../store';
import { setPodsServices } from '../store/slices/appStatusSlice';
import { setDeploymentStatus } from '../store/slices/webSocketSlice';
import { activeClusterReported } from '../store/slices/clustersSlice';
import resourceEventBus from './resourceEventBus';

// 1:1 port of the WebSocket message switch that used to live in App.js (94-454).
// ctx = {
//   dispatch,            // Redux dispatch
//   message,             // antd message API
//   operationRefresh,    // operationRefreshManager instance
//                        // （原先还有 globalRefresh: globalRefreshManager 实例，
//                        //   该管理器被 env 硬关闭、已于 2026-09-20 移除，
//                        //   其调用点改为 operationRefresh.refreshAll()）
// }
// Each case preserves the exact text, call order, and refresh trigger semantics
// (text the frontend composes is now an i18n key; data.message is the backend's
// text and is shown as sent)
// of the original inline switch. Do not change behavior here without a matching
// Plan update — this file is the "reference implementation" of pre-refactor WS.
export function handleWsMessage(data, ctx) {
  const { dispatch, message, operationRefresh } = ctx;

  // An agent can change a cluster that this page does not show: say so with the name of
  // the cluster, and leave the page as it is.
  const { activeCluster } = store.getState().clusters;
  if (data.targetCluster && activeCluster && data.targetCluster !== activeCluster) {
    const show = message[data.status] || message.info;
    if (data.message) show(`[${data.targetCluster}] ${data.message}`);
    return;
  }

  switch (data.type) {
    case 'status_update':
      console.log('📊 Status update:', data.pods?.length, 'pods,', data.services?.length, 'services');
      dispatch(setPodsServices({ pods: data.pods || [], services: data.services || [] }));
      break;

    case 'request_status_update_broadcast':
      console.log('🔄 Server requested status update');
      operationRefresh.refreshAll({
        operationType: 'websocket-broadcast',
        refreshType: 'immediate',
      });
      break;

    // On connecting and after every switch, from any page, user or agent
    case 'active_cluster':
      dispatch(activeClusterReported(data.activeCluster));
      break;

    case 'pong':
      console.log('❤️ WebSocket pong received');
      break;

    case 'deployment':
      dispatch(setDeploymentStatus(data));
      if (data.status === 'success') {
        message.success(data.message);
        operationRefresh.triggerOperationRefresh('model-deploy', data);
      } else {
        message.error(data.message);
      }
      break;

    case 'service_deployment':
      if (data.status === 'success') {
        message.success(data.message);
        operationRefresh.triggerOperationRefresh('service-deploy', data);
      } else {
        message.error(data.message);
      }
      break;

    case 'service_deleted':
      if (data.status === 'success') {
        message.success(data.message);
        operationRefresh.triggerOperationRefresh('service-delete', data);
      } else {
        message.error(data.message);
      }
      break;

    case 'training_launch':
      operationRefresh.triggerOperationRefresh('training-start', data);
      break;

    case 'nodegroup_creation_started':
      if (data.status === 'success' || data.status === 'info') {
        message.success(data.message);
      } else {
        message.error(data.message);
      }
      operationRefresh.triggerOperationRefresh('nodegroup-create', data);
      break;

    case 'nodegroup_creation_completed':
      if (data.status === 'success') {
        message.success(data.message);
      } else {
        message.error(data.message);
      }
      operationRefresh.triggerOperationRefresh('nodegroup-create', data);
      break;

    case 'nodegroup_creation_failed':
      message.error(data.message);
      operationRefresh.triggerOperationRefresh('nodegroup-create', data);
      break;

    case 'nodegroup_dependencies_started':
      if (data.status === 'success' || data.status === 'info') {
        message.info(data.message);
      }
      break;

    case 'nodegroup_dependencies_completed':
      if (data.status === 'success') {
        message.success(data.message);
      } else {
        message.error(data.message);
      }
      operationRefresh.triggerOperationRefresh('nodegroup-create', data);
      break;

    case 'nodegroup_dependencies_failed':
      message.error(data.message);
      operationRefresh.triggerOperationRefresh('nodegroup-create', data);
      break;

    case 'hyperpod_creation_started':
      if (data.status === 'success' || data.status === 'info') {
        message.info(data.message);
        operationRefresh.triggerOperationRefresh('hyperpod-create', data);
      } else {
        message.error(data.message);
      }
      break;

    case 'hyperpod_creation_completed':
      if (data.status === 'success') {
        message.success(data.message);
      } else {
        message.warning(data.message, 10); // 集群已创建，但依赖配置失败
      }
      operationRefresh.triggerOperationRefresh('hyperpod-create', data);
      break;

    case 'hyperpod_creation_failed':
      message.error(data.message);
      operationRefresh.triggerOperationRefresh('hyperpod-create', data);
      break;

    case 'hyperpod_deletion_started':
      message.info(data.message);
      operationRefresh.triggerOperationRefresh('hyperpod-delete', data);
      break;

    case 'hyperpod_deletion_completed':
      message.success(i18n.t('shell.ws.hyperpodDeleted'));
      operationRefresh.triggerOperationRefresh('hyperpod-delete', data);
      break;

    case 'hyperpod_deletion_failed':
      message.error(i18n.t('shell.ws.hyperpodDeleteFailed'));
      operationRefresh.triggerOperationRefresh('hyperpod-delete', data);
      break;

    case 'karpenter_installation_completed':
      message.success(i18n.t('shell.ws.karpenterInstalled'));
      // Karpenter 安装/卸载按钮只能靠这几条消息解除 loading（后台操作要几分钟）
      resourceEventBus.emitTo(['karpenter-operation'], data.type, data);
      break;

    case 'karpenter_installation_failed':
      message.error(i18n.t('shell.ws.karpenterInstallFailed', { error: data.error }), 10);
      resourceEventBus.emitTo(['karpenter-operation'], data.type, data);
      break;

    case 'karpenter_uninstallation_completed':
      message.success(i18n.t('shell.ws.karpenterUninstalled'));
      resourceEventBus.emitTo(['karpenter-operation'], data.type, data);
      break;

    case 'karpenter_uninstallation_failed':
      message.error(i18n.t('shell.ws.karpenterUninstallFailed', { error: data.error }), 10);
      resourceEventBus.emitTo(['karpenter-operation'], data.type, data);
      break;

    case 'undeployment':
      if (data.status === 'success') {
        message.success(data.message);
        operationRefresh.triggerOperationRefresh('model-undeploy', data);
      } else {
        message.error(data.message);
      }
      break;

    case 'sglang_router_deletion':
      if (data.status === 'success') {
        message.success(i18n.t('shell.ws.routerDeleted', { name: data.deploymentName }));
        operationRefresh.triggerOperationRefresh('router-delete', data);
      } else {
        message.error(i18n.t('shell.ws.routerDeleteFailed', { error: data.error }));
      }
      break;

    case 'rayjob_deleted':
      operationRefresh.triggerOperationRefresh('rayjob-delete', data);
      break;

    case 'pod_assigned':
      if (data.status === 'success') {
        message.success(data.message);
        operationRefresh.triggerOperationRefresh('pod-assign', data);
      } else {
        message.error(data.message);
      }
      break;

    case 'training_job_deleted':
      operationRefresh.triggerOperationRefresh('training-delete', data);
      break;

    case 'model_download':
      if (data.status === 'success') {
        message.success(data.message);
        operationRefresh.triggerOperationRefresh('model-download', data);
      } else {
        message.error(data.message);
      }
      break;

    case 'nodegroup_updated':
      if (data.status === 'success') {
        message.success(data.message);
        operationRefresh.triggerOperationRefresh('nodegroup-scale', data);
      } else {
        message.error(data.message);
      }
      break;

    case 'hyperpod_software_update':
      if (data.status === 'success') {
        message.success(data.message);
        operationRefresh.triggerOperationRefresh('hyperpod-software-update', data);
      } else {
        message.error(data.message);
      }
      break;

    case 'cluster_dependencies_started':
      if (data.status === 'success' || data.status === 'info') {
        message.info(data.message);
      }
      break;

    case 'cluster_dependencies_completed':
      if (data.status === 'success') {
        message.success(data.message);
        operationRefresh.refreshAll({ operationType: 'cluster_dependencies_completed' });
      }
      break;

    case 'cluster_dependencies_failed':
      if (data.status === 'warning') {
        message.warning(data.message);
        operationRefresh.refreshAll({ operationType: 'cluster_dependencies_failed' });
      } else {
        message.error(data.message);
      }
      break;

    case 'cluster_creation_failed':
      message.error(data.message, 10);
      break;

    case 'cluster_creation_cancelled':
      if (data.status === 'info') {
        message.info(data.message);
      }
      break;

    case 'cluster_creation_cancel_failed':
      if (data.status === 'error') {
        message.error(data.message);
      }
      break;

    case 'keda_deployment':
      if (data.status === 'success') {
        message.success(data.message);
        operationRefresh.triggerOperationRefresh('keda-deploy', data);
      } else {
        message.error(data.message);
      }
      break;

    case 'keda_scaledobject_deleted':
      if (data.status === 'success') {
        message.success(data.message);
        operationRefresh.triggerOperationRefresh('keda-delete', data);
      } else {
        message.error(data.message);
      }
      break;

    case 'sglang_router_deployment':
      if (data.status === 'success') {
        message.success(data.message);
        operationRefresh.triggerOperationRefresh('sglang-router-deploy', data);
      } else {
        message.error(data.message);
      }
      break;

    default:
      console.log('❓ Unknown message type:', data.type);
      break;
  }
}
