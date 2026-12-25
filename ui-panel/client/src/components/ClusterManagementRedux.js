import React, { useState, useEffect, useRef } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import {
  Card,
  Form,
  Input,
  Button,
  Space,
  Tag,
  Spin,
  message,
  Select,
  Modal,
  Drawer,
  Tabs,
  Row,
  Col,
  Typography,
  Alert,
  Divider,
  InputNumber,
  Tooltip,
  Collapse,
  Checkbox,
  Radio
} from 'antd';
import {
  CloudServerOutlined,
  ReloadOutlined,
  PlayCircleOutlined,
  CheckCircleOutlined,
  ImportOutlined,
  InfoCircleOutlined,
  AppstoreOutlined,
  CodeOutlined
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { localeTag } from '../i18n';
import NodeGroupManager from './NodeGroupManagerRedux';
import EksClusterCreationPanel from './EksClusterCreationPanel';
import {
  fetchClusters,
  switchCluster as switchClusterAction
} from '../store/slices/clustersSlice';
import {
  fetchAdvancedFeatures,
  updateAdvancedFeatures,
  fetchNodeGroups
} from '../store/slices/nodeGroupsSlice';
import {
  selectActiveCluster,
  selectClustersList,
  selectClusterLoading,
  selectClusterError,
  selectHyperPodGroups
} from '../store/selectors';
import operationRefreshManager from '../hooks/useOperationRefresh';
import AwsRegionInput, { awsRegionRules } from './AwsRegionInput';

const { Title, Text } = Typography;
const { Option } = Select;

/**
 * Advanced Features 字段声明表
 *
 * 提交时只发送与打开弹窗时读到的值不同的选项（见 buildAddonUpdates）。不能用 antd 的
 * isFieldTouched 判断：setFieldsValue 会把值有变化的字段也标记为 touched，于是重新打开弹窗
 * 后，加载时变化过的字段会跟着一起提交，可能把正在更新的组件卸载掉。
 *
 * 每行含义：
 *   - keys: form 字段名数组，第一个是开关。任一字段有变化就更新这个 feature；聚合字段
 *           （如自动扩缩容的 disruption）会有多项。
 *   - updateKey: 后端 updates 对象里对应的 key（见 managedFeaturesManager.updateAdvancedFeatures），
 *                也是状态接口返回对象里的 key。
 *   - label / labelKey: 组件名称，用在卸载确认和“读不到状态”的提示里。
 *   - build(values): 从 form values 组装成后端期望的对象结构。
 *   - hyperPodOnly: true 表示该 feature 仅在当前集群有 HyperPod 时才提交。
 *
 * 新增 feature 时：
 *   1. 在 handleOpenAddons 的 loaded 里加一行，把 addon 状态映射到 form 字段
 *   2. 在这里加一行
 *   （不用改 handleSubmitAddons）
 *
 * HAMi 不在此表：它走独立 API (/api/cluster/hami/install|uninstall)，由 handleSubmitAddons 单独处理。
 */
const ADDON_FIELD_MAP = [
  // 通用功能（不依赖 HyperPod）
  {
    keys: ['kuberayOperatorEnabled'],
    updateKey: 'kuberayOperator',
    label: 'KubeRay Operator',
    build: (v) => ({ enabled: v.kuberayOperatorEnabled }),
  },
  {
    keys: ['certManagerEnabled'],
    updateKey: 'certManager',
    label: 'cert-manager',
    build: (v) => ({ enabled: v.certManagerEnabled }),
  },
  {
    keys: ['fsxCsiDriverEnabled'],
    updateKey: 'fsxCsiDriver',
    label: 'FSx Lustre CSI Driver',
    build: (v) => ({ enabled: v.fsxCsiDriverEnabled }),
  },
  // HyperPod 专属
  {
    keys: ['inferenceOperatorEnabled'],
    updateKey: 'inferenceOperator',
    label: 'HyperPod Inference Operator',
    build: (v) => ({ enabled: v.inferenceOperatorEnabled }),
    hyperPodOnly: true,
  },
  {
    keys: ['trainingOperatorEnabled'],
    updateKey: 'trainingOperator',
    label: 'HyperPod Training Operator',
    build: (v) => ({ enabled: v.trainingOperatorEnabled }),
    hyperPodOnly: true,
  },
  {
    keys: ['tieredStorageEnabled', 'tieredStorageMode', 'tieredStoragePercentage'],
    updateKey: 'tieredStorage',
    labelKey: 'cluster.tieredStorage.title',
    build: (v) => ({
      enabled: v.tieredStorageEnabled,
      configMode: v.tieredStorageMode,
      percentage: v.tieredStorageMode === 'custom' ? v.tieredStoragePercentage : null,
    }),
    hyperPodOnly: true,
  },
  {
    keys: [
      'karpenterEnabled',
      'karpenterConsolidationPolicy',
      'karpenterConsolidateAfter',
      'karpenterBudgetNodes',
    ],
    updateKey: 'karpenter',
    labelKey: 'cluster.hyperpodKarpenter.title',
    build: (v) => ({
      enabled: v.karpenterEnabled,
      disruption: {
        consolidationPolicy: v.karpenterConsolidationPolicy,
        consolidateAfter: v.karpenterConsolidateAfter,
        budgetNodes: v.karpenterBudgetNodes,
      },
    }),
    hyperPodOnly: true,
  },
];

const HAMI_KEYS = ['hamiEnabled', 'hamiSplitCount', 'hamiNodePolicy', 'hamiGpuPolicy'];

// 没有显示出来的字段不在 values 里，算作没有变化
const hasChanged = (keys, values, loaded) =>
  keys.some((key) => values[key] !== undefined && values[key] !== loaded[key]);

/** 发给后端的 updates：只包含与 loaded（打开弹窗时读到的值）不同的 feature */
export function buildAddonUpdates(values, loaded, hasHyperPod) {
  const updates = {};
  for (const field of ADDON_FIELD_MAP) {
    if (field.hyperPodOnly && !hasHyperPod) continue;
    if (hasChanged(field.keys, values, loaded)) updates[field.updateKey] = field.build(values);
  }
  return updates;
}

// 自定义滚动条样式 - 深色主题
const customScrollbarStyle = `
  .custom-scrollbar::-webkit-scrollbar {
    width: 8px;
  }

  .custom-scrollbar::-webkit-scrollbar-track {
    background: var(--theme-scrollbar-track);
    border-radius: 4px;
  }

  .custom-scrollbar::-webkit-scrollbar-thumb {
    background: var(--theme-scrollbar-thumb);
    border-radius: 4px;
    border: 1px solid var(--theme-border);
  }

  .custom-scrollbar::-webkit-scrollbar-thumb:hover {
    background: var(--theme-text-muted);
  }

  .custom-scrollbar::-webkit-scrollbar-thumb:active {
    background: var(--theme-text-muted);
  }

  .custom-scrollbar::-webkit-scrollbar-corner {
    background: var(--theme-scrollbar-track);
  }
`;

const ClusterManagementRedux = () => {
  // Redux hooks
  const dispatch = useDispatch();
  const { t } = useTranslation();
  const clustersFromStore = useSelector(selectClustersList);
  const clusters = Array.isArray(clustersFromStore) ? clustersFromStore : [];
  const activeCluster = useSelector(selectActiveCluster);
  const loading = useSelector(selectClusterLoading);
  // const error = useSelector(selectClusterError); // Unused

  const hyperPodGroups = useSelector(selectHyperPodGroups);

  // 本地状态管理
  const [showImportModal, setShowImportModal] = useState(false);
  const [importForm] = Form.useForm();
  const [importLoading, setImportLoading] = useState(false);
  const [activeTab, setActiveTab] = useState('manage');
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  // 切换集群确认框：switchTarget 非空时打开。默认只切换面板，不动面板主机上的 kubectl
  const [switchTarget, setSwitchTarget] = useState(null);
  const [syncLocalKubectl, setSyncLocalKubectl] = useState(false);
  const [switching, setSwitching] = useState(false);
  // 面板主机上 kubectl 的 current-context：{ loading, currentContext, clusterTag, error }
  const [localKubectl, setLocalKubectl] = useState({ loading: false });
  const [localSyncing, setLocalSyncing] = useState(false);

  // Advanced Features (Advanced Features) 状态
  const [addonsModalVisible, setAddonsModalVisible] = useState(false);
  const [addonsForm] = Form.useForm();
  const [addonsData, setAddonsData] = useState(null);
  const [addonsLoading, setAddonsLoading] = useState(false);
  const [addonsUpdating, setAddonsUpdating] = useState(false);
  // 打开弹窗时读到的 form 值，提交时与它比较
  const [loadedAddons, setLoadedAddons] = useState({});

  const [form] = Form.useForm();
  const [currentStep, setCurrentStep] = useState(0);

  // 打开导入弹窗时，region 默认填面板主机所在的 region；集群在别的 region 时由用户改掉
  useEffect(() => {
    if (!showImportModal || importForm.getFieldValue('awsRegion')) return;
    fetch('/api/aws/current-region')
      .then(response => response.json())
      .then(result => {
        if (result.success && result.region && !importForm.getFieldValue('awsRegion')) {
          importForm.setFieldValue('awsRegion', result.region);
        }
      })
      .catch(error => console.error('Error fetching current AWS region:', error));
  }, [showImportModal, importForm]);

  // 导入现有集群
  const importExistingCluster = async (values) => {
    setImportLoading(true);
    try {
      const response = await fetch('/api/cluster/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values)
      });

      const result = await response.json();
      if (result.success) {
        message.success(t('cluster.import.success', { name: values.eksClusterName }));
        (result.warnings || []).forEach(w => message.warning(w, 10));
        setShowImportModal(false);
        importForm.resetFields();

        // 刷新集群列表
        await dispatch(fetchClusters()).unwrap();

        // 不自动切换，让用户手动选择（与创建集群流程一致）
        // await dispatch(switchClusterAction(values.eksClusterName)).unwrap();

      } else {
        message.error(t('cluster.import.failed', { error: result.error }));
      }
    } catch (error) {
      console.error('Error importing cluster:', error);
      message.error(t('cluster.import.error', { error: error.message }));
    } finally {
      setImportLoading(false);
    }
  };

  // 测试集群连接
  const testClusterConnection = async () => {
    const values = importForm.getFieldsValue();
    if (!values.eksClusterName || !values.awsRegion) {
      message.warning(t('cluster.import.fillRequired'));
      return;
    }

    setImportLoading(true);
    try {
      const response = await fetch('/api/cluster/test-connection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values)
      });

      const result = await response.json();
      if (result.success) {
        message.success(t('cluster.import.testSuccess', { nodes: result.nodeCount || 0 }));
        if (result.endpointWarning) message.warning(result.endpointWarning, 10);
      } else {
        message.error(t('cluster.import.testFailed', { error: result.error }));
      }
    } catch (error) {
      console.error('Error testing connection:', error);
      message.error(t('cluster.import.testError', { error: error.message }));
    } finally {
      setImportLoading(false);
    }
  };

  // 读面板主机上 kubectl 的 current-context，在切换确认框里显示
  const fetchLocalKubectl = async () => {
    setLocalKubectl({ loading: true });
    try {
      const response = await fetch('/api/multi-cluster/local-kubectl');
      const body = await response.json().catch(() => ({}));
      if (!response.ok || body.success === false) {
        throw new Error(body.error || `HTTP ${response.status}`);
      }
      setLocalKubectl({ loading: false, currentContext: body.currentContext, clusterTag: body.clusterTag });
    } catch (error) {
      setLocalKubectl({ loading: false, error: error.message });
    }
  };

  // 选中另一个集群时先弹确认框，由用户决定是否同时改面板主机上的 kubectl
  const handleSwitchCluster = (clusterTag) => {
    if (!clusterTag || clusterTag === activeCluster) return;
    setSwitchTarget(clusterTag);
    setSyncLocalKubectl(false);
    fetchLocalKubectl();
  };

  // 切换集群
  const confirmSwitchCluster = async () => {
    const clusterTag = switchTarget;
    setSwitching(true);

    try {
      const result = await dispatch(switchClusterAction({ clusterTag, syncLocalKubectl })).unwrap();

      // 只有后端确认 active cluster 已提交才刷新。失败时不刷新、不显示成功。
      message.success(t('cluster.switchCluster.success', { name: result.clusterTag || clusterTag }));

      // 面板已切换，但主机 kubectl 没改成功：等用户看到提示再刷新页面
      if (result.localKubectl && !result.localKubectl.synced) {
        setSwitchTarget(null);
        Modal.warning({
          title: t('cluster.switchCluster.localSyncFailedTitle'),
          content: t('cluster.switchCluster.localSyncFailed', { name: clusterTag, error: result.localKubectl.error }),
          onOk: () => window.location.reload(),
        });
        return;
      }

      window.location.reload();

    } catch (error) {
      // rejectWithValue 的对象会出现在 error.payload；createAsyncThunk 的
      // 默认 message/error 字段只用于兜底。
      const payload = error?.payload;
      const detail = payload?.details?.error || payload?.message || error?.message || error;
      message.error(t('cluster.switchCluster.failed', { error: detail }));
      setSwitchTarget(null);
      setSwitching(false);
    }
  };

  // 不切换面板，只让面板主机上的 kubectl 指向当前集群（切换时没勾选、之后又需要时用）
  const handleSyncLocalKubectl = async () => {
    setLocalSyncing(true);
    try {
      const response = await fetch('/api/multi-cluster/switch-kubectl', { method: 'POST' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || body.success === false) {
        throw new Error(body.error || `HTTP ${response.status}`);
      }
      message.success(t('cluster.localKubectl.syncSuccess', { name: body.clusterTag || activeCluster }));
    } catch (error) {
      message.error(t('cluster.localKubectl.syncFailed', { error: error.message }));
    } finally {
      setLocalSyncing(false);
    }
  };

  // 统一的全局刷新函数
  const refreshAllStatus = async () => {
    try {
      await dispatch(fetchClusters()).unwrap();

      // 触发NodeGroupManager刷新
      setRefreshTrigger(prev => prev + 1);

      message.success(t('cluster.refresh.success'));
    } catch (error) {
      // fetchClusters 以字符串形式给出失败原因
      console.error('Error refreshing status:', error);
      message.error(t('cluster.refresh.failed', { error }));
    }
  };

  // 初始加载
  useEffect(() => {
    dispatch(fetchClusters());
  }, [dispatch]);

  // 注册到操作刷新管理器：WS 事件触发的操作刷新会经 refreshAll() 调到这里
  useEffect(() => {
    const componentId = 'cluster-management-redux';

    return operationRefreshManager.subscribe(componentId, refreshAllStatus);
  }, []);

  // Advanced Features: 判断当前集群是否有 HyperPod
  const currentCluster = clusters.find(c => c.clusterTag === activeCluster);
  const hasHyperPod = !!(
    currentCluster?.hyperPodCluster ||
    (Array.isArray(hyperPodGroups) && hyperPodGroups.length > 0)
  );

  const addonLabel = (field) => (field.labelKey ? t(field.labelKey) : field.label);
  // 读不到状态的组件不能修改：不知道它装没装，勾选或取消都可能做错
  const isAddonUnknown = (updateKey) => addonsData?.[updateKey]?.status === 'UNKNOWN';
  const unknownAddons = [
    ...(isAddonUnknown('hami') ? [t('cluster.addons.hamiTitle')] : []),
    ...ADDON_FIELD_MAP.filter((field) => isAddonUnknown(field.updateKey)).map(addonLabel),
  ];

  // Advanced Features: 打开 Modal
  const handleOpenAddons = async () => {
    setAddonsModalVisible(true);
    setAddonsLoading(true);

    try {
      const [result, hamiResponse] = await Promise.all([
        dispatch(fetchAdvancedFeatures()).unwrap(),
        fetch('/api/cluster/hami/status')
      ]);
      const hamiData = await hamiResponse.json();
      setAddonsData({
        ...result.advancedFeatures,
        hami: { status: hamiData.error ? 'UNKNOWN' : hamiData.status }
      });

      const loaded = {
        hamiEnabled: hamiData.installed || false,
        hamiSplitCount: hamiData.config?.splitCount || 10,
        hamiNodePolicy: hamiData.config?.nodePolicy || 'binpack',
        hamiGpuPolicy: hamiData.config?.gpuPolicy || 'spread',
        tieredStorageEnabled: result.advancedFeatures.tieredStorage.enabled,
        tieredStorageMode: result.advancedFeatures.tieredStorage.configMode,
        tieredStoragePercentage: result.advancedFeatures.tieredStorage.percentage || 50,
        inferenceOperatorEnabled: result.advancedFeatures.inferenceOperator.enabled || false,
        trainingOperatorEnabled: result.advancedFeatures.trainingOperator?.enabled || false,
        kuberayOperatorEnabled: result.advancedFeatures.kuberayOperator?.enabled || false,
        certManagerEnabled: result.advancedFeatures.certManager?.enabled || false,
        fsxCsiDriverEnabled: result.advancedFeatures.fsxCsiDriver?.enabled || false,
        karpenterEnabled: result.advancedFeatures.karpenter?.enabled || false,
        karpenterConsolidationPolicy: result.advancedFeatures.karpenter?.disruption?.consolidationPolicy || 'WhenEmptyOrUnderutilized',
        karpenterConsolidateAfter: result.advancedFeatures.karpenter?.disruption?.consolidateAfter || '0s',
        karpenterBudgetNodes: result.advancedFeatures.karpenter?.disruption?.budgetNodes || '90%',
      };
      setLoadedAddons(loaded);
      addonsForm.setFieldsValue(loaded);
    } catch (error) {
      console.error('Error fetching cluster add-ons:', error);
      message.error(t('cluster.addons.loadFailed', { error }));
      setAddonsModalVisible(false);
    } finally {
      setAddonsLoading(false);
    }
  };

  // Advanced Features: 列出将被卸载的组件，用户确认后返回 true
  const confirmUninstall = (names) => new Promise((resolve) => {
    Modal.confirm({
      title: t('cluster.addons.uninstallTitle'),
      content: (
        <>
          <ul style={{ paddingLeft: 20 }}>{names.map((name) => <li key={name}>{name}</li>)}</ul>
          {t('cluster.addons.uninstallContent')}
        </>
      ),
      okText: t('cluster.addons.uninstallOk'),
      okType: 'danger',
      cancelText: t('common.action.cancel'),
      onOk: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });

  // Advanced Features: 提交更新。只发送有变化的选项，字段见 ADDON_FIELD_MAP；HAMi 走独立 API
  const handleSubmitAddons = async () => {
    try {
      const values = await addonsForm.validateFields();
      const updates = buildAddonUpdates(values, loadedAddons, hasHyperPod);
      const hamiChanged = hasChanged(HAMI_KEYS, values, loadedAddons);

      if (!hamiChanged && Object.keys(updates).length === 0) {
        setAddonsModalVisible(false);
        addonsForm.resetFields();
        return;
      }

      const uninstalling = ADDON_FIELD_MAP
        .filter((field) => updates[field.updateKey]?.enabled === false && loadedAddons[field.keys[0]])
        .map(addonLabel);
      if (hamiChanged && !values.hamiEnabled) uninstalling.unshift(t('cluster.addons.hamiTitle'));
      if (uninstalling.length > 0 && !(await confirmUninstall(uninstalling))) return;

      setAddonsUpdating(true);

      if (hamiChanged && values.hamiEnabled) {
        const hamiResponse = await fetch('/api/cluster/hami/install', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            splitCount: values.hamiSplitCount,
            nodePolicy: values.hamiNodePolicy,
            gpuPolicy: values.hamiGpuPolicy
          })
        });
        const hamiResult = await hamiResponse.json();
        if (!hamiResult.success) {
          throw new Error(hamiResult.message || t(loadedAddons.hamiEnabled ? 'cluster.addons.hamiUpdateFailed' : 'cluster.addons.hamiInstallFailed'));
        }
      } else if (hamiChanged) {
        const hamiResponse = await fetch('/api/cluster/hami/uninstall', { method: 'DELETE' });
        const hamiResult = await hamiResponse.json();
        if (!hamiResult.success) throw new Error(hamiResult.message || t('cluster.addons.hamiUninstallFailed'));
      }

      // 更新其他功能
      if (Object.keys(updates).length > 0) {
        const result = await dispatch(updateAdvancedFeatures(updates)).unwrap();
        // 后端逐个 feature 处理，某一项失败时 HTTP 仍是 200，靠 envelope 的 success
        // 区分。不看这个字段就会把「HyperPod cluster required for Tiered Storage」
        // 显示成更新成功（2026-09-20 修，配套后端 updateAdvancedFeatures 的汇总）。
        if (result && result.success === false) {
          throw new Error(result.message || t('cluster.addons.updateFeaturesFailed'));
        }
      }

      message.success(t('cluster.addons.updateSuccess'));
      setAddonsModalVisible(false);
      addonsForm.resetFields();

      dispatch(fetchNodeGroups());
    } catch (error) {
      console.error('Error updating cluster add-ons:', error);
      message.error(t('cluster.addons.updateFailed', { error: error.message || error }));
    } finally {
      setAddonsUpdating(false);
    }
  };

  return (
    <>
      {/* 注入自定义滚动条样式 */}
      <style>{customScrollbarStyle}</style>

      <div>
        <Tabs
          activeKey={activeTab}
          onChange={setActiveTab}
          items={[
            {
              key: 'manage',
              label: (
                <Space>
                  <InfoCircleOutlined />
                  <span>{t('cluster.tabs.info')}</span>
                </Space>
              ),
              children: (
                <>
                  {/* 集群选择器：整行宽度 */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16 }}>
                    <Select
                      value={activeCluster}
                      onChange={handleSwitchCluster}
                      style={{ flex: 1 }}
                      placeholder={clusters.length === 0 ? t('cluster.info.noClustersPlaceholder') : t('cluster.info.selectPlaceholder')}
                      loading={loading}
                      allowClear
                      showSearch
                      optionFilterProp="children"
                    >
                      {clusters.map(cluster => (
                        <Option key={cluster.clusterTag} value={cluster.clusterTag}>
                          <Space>
                            <span>{cluster.clusterTag}</span>
                            <Tag color={cluster.type === 'imported' ? 'blue' : 'green'} size="small">
                              {cluster.type === 'imported' ? t('cluster.info.typeImported') : t('cluster.info.typeCreated')}
                            </Tag>
                            <Text type="secondary" style={{ fontSize: '12px' }}>
                              {cluster.region || t('common.state.notAvailable')}
                            </Text>
                            <Text type="secondary" style={{ fontSize: '12px' }}>
                              {new Date(cluster.lastModified).toLocaleDateString(localeTag())}
                            </Text>
                          </Space>
                        </Option>
                      ))}
                    </Select>
                    <Tag color="blue" style={{ margin: 0, fontSize: '14px', padding: '2px 10px' }}>
                      {clusters.length}
                    </Tag>
                    <Button
                      size="small"
                      icon={<ReloadOutlined />}
                      onClick={refreshAllStatus}
                      loading={loading}
                    >
                      {t('cluster.refresh.button')}
                    </Button>
                    <Tooltip title={t('cluster.localKubectl.syncTooltip')}>
                      <Button
                        size="small"
                        icon={<CodeOutlined />}
                        onClick={handleSyncLocalKubectl}
                        loading={localSyncing}
                        disabled={!activeCluster}
                      >
                        {t('cluster.localKubectl.syncButton')}
                      </Button>
                    </Tooltip>
                  </div>

                  <Row gutter={24} style={{ height: '100%' }}>
                    {/* 左侧：集群选择和管理 */}
                    <Col xs={24} lg={10}>
                      <div>
                        {/* 集群操作按钮 */}
                        <Space style={{ marginBottom: 16 }} wrap>
                          <Button
                            icon={<ImportOutlined />}
                            onClick={() => setShowImportModal(true)}
                          >
                            {t('cluster.import.button')}
                          </Button>
                          {activeCluster && (
                            <Button
                              icon={<AppstoreOutlined />}
                              onClick={handleOpenAddons}
                            >
                              {t('cluster.addons.title')}
                            </Button>
                          )}
                        </Space>

                        {/* 集群信息显示 */}
                        {activeCluster && (() => {
                          const cluster = clusters.find(c => c.clusterTag === activeCluster);
                          if (!cluster) {
                            // 集群不存在时的处理
                            if (clusters.length === 0) {
                              return <Text type="secondary">{t('cluster.info.noClusters')}</Text>;
                            } else {
                              return <Text type="secondary">{t('cluster.info.notFound', { name: activeCluster })}</Text>;
                            }
                          }

                          // 统一从 cluster 对象获取所有信息
                          const clusterTag = cluster.clusterTag || t('common.state.notAvailable');
                          const region = cluster.region || t('common.state.notAvailable');
                          const eksClusterName = cluster.eksCluster?.name || t('common.state.notAvailable');
                          const vpcId = cluster.eksCluster?.vpcId || t('common.state.notAvailable');

                          return (
                            <Card title={t('cluster.info.detailsTitle')} size="small" className="theme-card analytics">
                              <Space direction="vertical" size="middle" style={{ width: '100%' }}>
                                <Row gutter={[16, 16]}>
                                  <Col span={12}>
                                    <div>
                                      <Text strong>{t('cluster.info.customTag')}</Text>
                                      <br />
                                      <Text code>{clusterTag}</Text>
                                    </div>
                                  </Col>
                                  <Col span={12}>
                                    <div>
                                      <Text strong>{t('cluster.info.awsRegion')}</Text>
                                      <br />
                                      <Text code>{region}</Text>
                                    </div>
                                  </Col>
                                </Row>
                                <Row gutter={[16, 16]}>
                                  <Col span={12}>
                                    <div>
                                      <Text strong>{t('cluster.info.eksClusterName')}</Text>
                                      <br />
                                      <Text code>{eksClusterName}</Text>
                                    </div>
                                  </Col>
                                  <Col span={12}>
                                    <div>
                                      <Text strong>{t('cluster.info.clusterVpc')}</Text>
                                      <br />
                                      <Text code>{vpcId}</Text>
                                    </div>
                                  </Col>
                                </Row>
                                <Row gutter={[16, 16]}>
                                  <Col span={24}>
                                    <div>
                                      <Text strong>Grafana:</Text>
                                      <br />
                                      {cluster.quickLinks?.grafana ? (
                                        <a href={cluster.quickLinks.grafana} target="_blank" rel="noopener noreferrer">
                                          {cluster.quickLinks.grafana} ↗
                                        </a>
                                      ) : (
                                        <Tag>{t('cluster.info.notConfigured')}</Tag>
                                      )}
                                    </div>
                                  </Col>
                                </Row>
                              </Space>
                            </Card>
                          );
                        })()}
                      </div>
                    </Col>

                    {/* 右侧：Node Groups（仅在已选中集群时显示） */}
                    {activeCluster && (
                      <Col xs={24} lg={14}>
                        <NodeGroupManager
                          activeCluster={activeCluster}
                          refreshTrigger={refreshTrigger}
                          cluster={clusters.find(c => c.clusterTag === activeCluster)}
                        />
                      </Col>
                    )}
                  </Row>
                </>
              )
            },
            {
              key: 'create-eks',
              label: (
                <Space>
                  <CloudServerOutlined />
                  <span>{t('cluster.tabs.createEks')}</span>
                </Space>
              ),
              children: <EksClusterCreationPanel />
            },
          ]}
        />
      </div>

      {/* 切换集群确认 Modal：默认只切换面板，勾选后才改面板主机上的 kubectl */}
      <Modal
        title={t('cluster.switchCluster.confirmTitle', { name: switchTarget })}
        open={!!switchTarget}
        onOk={confirmSwitchCluster}
        onCancel={() => setSwitchTarget(null)}
        okText={t('cluster.switchCluster.confirmOk')}
        confirmLoading={switching}
        cancelButtonProps={{ disabled: switching }}
        closable={!switching}
        maskClosable={!switching}
      >
        {localKubectl.loading ? (
          <Spin size="small" />
        ) : localKubectl.clusterTag === switchTarget ? (
          <Text type="secondary">{t('cluster.switchCluster.localAlready')}</Text>
        ) : (
          <Space direction="vertical" size={8} style={{ width: '100%' }}>
            <Text type="secondary">
              {localKubectl.error
                ? t('cluster.switchCluster.localReadFailed', { error: localKubectl.error })
                : localKubectl.currentContext
                  ? t('cluster.switchCluster.localCurrent', { target: localKubectl.clusterTag || localKubectl.currentContext })
                  : t('cluster.switchCluster.localNotSet')}
            </Text>
            <Checkbox
              checked={syncLocalKubectl}
              onChange={e => setSyncLocalKubectl(e.target.checked)}
              disabled={switching}
            >
              {t('cluster.switchCluster.syncLocal', { name: switchTarget })}
            </Checkbox>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {t('cluster.switchCluster.syncLocalHelp')}
            </Text>
          </Space>
        )}
      </Modal>

      {/* 导入现有集群 Modal */}
      <Modal
        title={
          <Space>
            <ImportOutlined />
            <span>{t('cluster.import.modalTitle')}</span>
          </Space>
        }
        open={showImportModal}
        onCancel={() => {
          setShowImportModal(false);
          importForm.resetFields();
        }}
        footer={null}
        width={600}
      >
        <Alert
          message={t('cluster.import.alertTitle')}
          description={t('cluster.import.alertDesc')}
          type="info"
          showIcon
          style={{ marginBottom: 24 }}
        />

        <Form
          form={importForm}
          layout="vertical"
          onFinish={importExistingCluster}
        >
          <Form.Item
            label={t('cluster.import.eksClusterName')}
            name="eksClusterName"
            rules={[{ required: true, message: t('cluster.import.eksClusterNameRequired') }]}
            extra={t('cluster.import.eksClusterNameExtra')}
          >
            <Input placeholder="my-eks-cluster" />
          </Form.Item>

          <Form.Item
            label={t('cluster.region.label')}
            name="awsRegion"
            rules={awsRegionRules(t)}
            extra={t('cluster.import.awsRegionExtra')}
          >
            <AwsRegionInput />
          </Form.Item>

          <Collapse
            ghost
            style={{ marginBottom: 16, marginLeft: -16 }}
            items={[
              {
                key: 'optional',
                label: t('cluster.import.optionalConfigs'),
                style: { paddingLeft: 0 },
                children: (
                  <div style={{ paddingLeft: 8 }}>
                    <Form.Item
                      label={t('cluster.import.computeSecurityGroup')}
                      name="computeSecurityGroup"
                      extra={t('cluster.import.computeSecurityGroupExtra')}
                    >
                      <Input placeholder="sg-xxxxxxxx" />
                    </Form.Item>

                    <Form.Item
                      label={t('cluster.import.hyperpodClusterName')}
                      name="hyperPodClusters"
                      extra={t('cluster.import.hyperpodClusterNameExtra')}
                      style={{ marginBottom: 0 }}
                    >
                      <Input placeholder="hp-cluster-name" />
                    </Form.Item>
                  </div>
                )
              }
            ]}
          />

          <Divider />

          <Space style={{ width: '100%', justifyContent: 'space-between' }}>
            <Button
              onClick={testClusterConnection}
              loading={importLoading}
              icon={<CheckCircleOutlined />}
            >
              {t('cluster.import.testConnection')}
            </Button>

            <Space>
              <Button onClick={() => {
                setShowImportModal(false);
                importForm.resetFields();
              }}>
                {t('common.action.cancel')}
              </Button>
              <Button
                type="primary"
                htmlType="submit"
                loading={importLoading}
                icon={<ImportOutlined />}
              >
                {t('cluster.import.button')}
              </Button>
            </Space>
          </Space>
        </Form>
      </Modal>

      {/* Advanced Features Modal */}
      <Modal
        title={t('cluster.addons.title')}
        open={addonsModalVisible}
        onOk={handleSubmitAddons}
        onCancel={() => {
          if (addonsUpdating) return;
          setAddonsModalVisible(false);
          addonsForm.resetFields();
        }}
        okText={t('cluster.addons.applyChanges')}
        confirmLoading={addonsUpdating}
        cancelButtonProps={{ disabled: addonsUpdating }}
        width={700}
      >
        <Spin spinning={addonsLoading}>
          <Form form={addonsForm} layout="vertical">
            {unknownAddons.length > 0 && (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 16 }}
                message={t('cluster.addons.statusUnknown', { names: unknownAddons.join(', ') })}
              />
            )}

            {/* ── General Section ── */}
            <Divider orientation="left" style={{ marginTop: 0 }}>{t('cluster.addons.general')}</Divider>

            {/* HAMi GPU Virtualization */}
            <Card size="small" style={{ marginBottom: 16, backgroundColor: 'var(--theme-bg-subtle)' }}>
              <Form.Item name="hamiEnabled" valuePropName="checked" style={{ marginBottom: 12 }}>
                <Checkbox disabled={isAddonUnknown('hami')}><Text strong>{t('cluster.addons.hamiTitle')}</Text></Checkbox>
              </Form.Item>
              <Form.Item noStyle shouldUpdate={(prev, curr) => prev.hamiEnabled !== curr.hamiEnabled}>
                {({ getFieldValue }) =>
                  getFieldValue('hamiEnabled') ? (
                    <>
                      <Alert
                        message={t('cluster.addons.hamiDesc')}
                        type="info" showIcon style={{ marginBottom: 12 }}
                      />
                      <Form.Item name="hamiSplitCount" label={t('cluster.addons.hamiSplitCount')}
                        rules={[{ required: true, message: t('cluster.addons.hamiSplitCountRequired') }]}
                        tooltip={t('cluster.addons.hamiSplitCountTooltip')}>
                        <Select>
                          {[2,3,4,5,6,7,8,9,10].map(n => (
                            <Select.Option key={n} value={n}>{n}</Select.Option>
                          ))}
                        </Select>
                      </Form.Item>
                      <Row gutter={16}>
                        <Col span={12}>
                          <Form.Item name="hamiNodePolicy" label={t('cluster.addons.hamiNodePolicy')}
                            rules={[{ required: true, message: t('cluster.addons.hamiNodePolicyRequired') }]}
                            tooltip={t('cluster.addons.hamiNodePolicyTooltip')}>
                            <Select>
                              <Select.Option value="binpack">{t('cluster.addons.policyBinpack')}</Select.Option>
                              <Select.Option value="spread">{t('cluster.addons.policySpread')}</Select.Option>
                            </Select>
                          </Form.Item>
                        </Col>
                        <Col span={12}>
                          <Form.Item name="hamiGpuPolicy" label={t('cluster.addons.hamiGpuPolicy')}
                            rules={[{ required: true, message: t('cluster.addons.hamiGpuPolicyRequired') }]}
                            tooltip={t('cluster.addons.hamiGpuPolicyTooltip')}>
                            <Select>
                              <Select.Option value="binpack">{t('cluster.addons.policyBinpack')}</Select.Option>
                              <Select.Option value="spread">{t('cluster.addons.policySpread')}</Select.Option>
                            </Select>
                          </Form.Item>
                        </Col>
                      </Row>
                    </>
                  ) : null
                }
              </Form.Item>
            </Card>

            {/* KubeRay Operator */}
            <Card size="small" style={{ marginBottom: 16, backgroundColor: 'var(--theme-bg-subtle)' }}>
              <Form.Item name="kuberayOperatorEnabled" valuePropName="checked" style={{ marginBottom: 12 }}>
                <Checkbox disabled={isAddonUnknown('kuberayOperator')}><Text strong>KubeRay Operator</Text></Checkbox>
              </Form.Item>
              <Form.Item noStyle shouldUpdate={(prev, curr) => prev.kuberayOperatorEnabled !== curr.kuberayOperatorEnabled}>
                {({ getFieldValue }) =>
                  getFieldValue('kuberayOperatorEnabled') ? (
                    <Alert
                      message={t('cluster.kuberayOperator.desc')}
                      type="info" showIcon style={{ marginBottom: 12 }}
                    />
                  ) : null
                }
              </Form.Item>
            </Card>

            {/* Infrastructure Add-ons (Collapsible) */}
            <Collapse
              size="small"
              style={{ marginBottom: 16 }}
              items={[{
                key: 'infra',
                label: <Text strong>{t('cluster.addons.addOns')}</Text>,
                children: (
                  <>
                    {/* cert-manager */}
                    <Card size="small" style={{ marginBottom: 16, backgroundColor: 'var(--theme-bg-subtle)' }}>
                      <Form.Item name="certManagerEnabled" valuePropName="checked" style={{ marginBottom: 12 }}>
                        <Checkbox disabled={isAddonUnknown('certManager')}><Text strong>cert-manager</Text></Checkbox>
                      </Form.Item>
                      <Form.Item noStyle shouldUpdate={(prev, curr) => prev.certManagerEnabled !== curr.certManagerEnabled}>
                        {({ getFieldValue }) =>
                          getFieldValue('certManagerEnabled') ? (
                            <Alert message={t('cluster.addons.certManagerDesc')}
                              type="info" showIcon style={{ marginBottom: 12 }} />
                          ) : null
                        }
                      </Form.Item>
                      {addonsData?.certManager?.status === 'CREATING' && (
                        <Alert message={t('cluster.addons.certManagerInstalling')} type="warning" showIcon style={{ marginBottom: 12 }} />
                      )}
                    </Card>


                    {/* FSx CSI Driver */}
                    <Card size="small" style={{ backgroundColor: 'var(--theme-bg-subtle)' }}>
                      <Form.Item name="fsxCsiDriverEnabled" valuePropName="checked" style={{ marginBottom: 12 }}>
                        <Checkbox disabled={isAddonUnknown('fsxCsiDriver')}><Text strong>FSx Lustre CSI Driver</Text></Checkbox>
                      </Form.Item>
                      <Form.Item noStyle shouldUpdate={(prev, curr) => prev.fsxCsiDriverEnabled !== curr.fsxCsiDriverEnabled}>
                        {({ getFieldValue }) =>
                          getFieldValue('fsxCsiDriverEnabled') ? (
                            <Alert message={t('cluster.fsxCsiDriver.desc')}
                              type="info" showIcon style={{ marginBottom: 12 }} />
                          ) : null
                        }
                      </Form.Item>
                      {addonsData?.fsxCsiDriver?.status === 'CREATING' && (
                        <Alert message={t('cluster.fsxCsiDriver.installing')} type="warning" showIcon style={{ marginBottom: 12 }} />
                      )}
                    </Card>
                  </>
                )
              }]}
            />

            {/* ── HyperPod Section ── */}
            {hasHyperPod && (
              <>
                <Divider orientation="left">HyperPod</Divider>

                {/* Tiered Storage */}
                <Card size="small" style={{ marginBottom: 16, backgroundColor: 'var(--theme-bg-subtle)' }}>
                  <Form.Item name="tieredStorageEnabled" valuePropName="checked" style={{ marginBottom: 12 }}>
                    <Checkbox><Text strong>{t('cluster.tieredStorage.title')}</Text></Checkbox>
                  </Form.Item>
                  <Form.Item noStyle shouldUpdate={(prev, curr) => prev.tieredStorageEnabled !== curr.tieredStorageEnabled}>
                    {({ getFieldValue }) =>
                      getFieldValue('tieredStorageEnabled') ? (
                        <>
                          <Alert
                            message={t('cluster.tieredStorage.desc', { sa: addonsData?.tieredStorage?.irsa?.saName || 'tiered-storage-sa' })}
                            type="info" showIcon style={{ marginBottom: 12 }}
                          />
                          <Form.Item name="tieredStorageMode" label={t('cluster.tieredStorage.mode')}
                            rules={[{ required: true, message: t('cluster.tieredStorage.modeRequired') }]}>
                            <Radio.Group>
                              <Space direction="vertical">
                                <Radio value="default">
                                  <Text>{t('cluster.tieredStorage.modeDefault')}</Text>
                                  <br />
                                  <Text type="secondary" style={{ fontSize: 12 }}>{t('cluster.tieredStorage.modeDefaultDesc')}</Text>
                                </Radio>
                                <Radio value="custom">
                                  <Text>{t('cluster.tieredStorage.modeCustom')}</Text>
                                  <br />
                                  <Text type="secondary" style={{ fontSize: 12 }}>{t('cluster.tieredStorage.modeCustomDesc')}</Text>
                                </Radio>
                              </Space>
                            </Radio.Group>
                          </Form.Item>
                          <Form.Item noStyle shouldUpdate={(prev, curr) => prev.tieredStorageMode !== curr.tieredStorageMode}>
                            {({ getFieldValue }) =>
                              getFieldValue('tieredStorageMode') === 'custom' ? (
                                <Form.Item name="tieredStoragePercentage" label={t('cluster.tieredStorage.percentage')}
                                  rules={[
                                    { required: true, message: t('cluster.tieredStorage.percentageRequired') },
                                    { type: 'number', min: 20, max: 80, message: t('cluster.tieredStorage.percentageRange') }
                                  ]}>
                                  <InputNumber min={20} max={80} style={{ width: '100%' }} addonAfter="%" placeholder="50" />
                                </Form.Item>
                              ) : null
                            }
                          </Form.Item>
                        </>
                      ) : null
                    }
                  </Form.Item>
                </Card>

                {/* HyperPod Karpenter */}
                <Card size="small" style={{ marginBottom: 16, backgroundColor: 'var(--theme-bg-subtle)' }}>
                  <Form.Item name="karpenterEnabled" valuePropName="checked" style={{ marginBottom: 12 }}>
                    <Checkbox><Text strong>{t('cluster.hyperpodKarpenter.title')}</Text></Checkbox>
                  </Form.Item>
                  <Form.Item noStyle shouldUpdate={(prev, curr) => prev.karpenterEnabled !== curr.karpenterEnabled}>
                    {({ getFieldValue }) =>
                      getFieldValue('karpenterEnabled') ? (
                        <>
                          <Alert
                            message={t('cluster.hyperpodKarpenter.desc')}
                            type="info" showIcon style={{ marginBottom: 12 }}
                          />
                          {addonsData?.karpenter?.status === 'Updating' && (
                            <Alert message={t('cluster.hyperpodKarpenter.configuring')} type="warning" showIcon style={{ marginBottom: 12 }} />
                          )}
                          <Form.Item name="karpenterConsolidationPolicy" label={t('cluster.hyperpodKarpenter.consolidationPolicy')}
                            tooltip={t('cluster.hyperpodKarpenter.consolidationPolicyTooltip')}>
                            <Select>
                              <Select.Option value="WhenEmptyOrUnderutilized">{t('cluster.hyperpodKarpenter.policyAggressive')}</Select.Option>
                              <Select.Option value="WhenEmpty">{t('cluster.hyperpodKarpenter.policyConservative')}</Select.Option>
                            </Select>
                          </Form.Item>
                          <Row gutter={16}>
                            <Col span={12}>
                              <Form.Item name="karpenterConsolidateAfter" label={t('cluster.hyperpodKarpenter.consolidateAfter')}
                                tooltip={t('cluster.hyperpodKarpenter.consolidateAfterTooltip')}>
                                <Select>
                                  <Select.Option value="0s">{t('cluster.hyperpodKarpenter.afterImmediate')}</Select.Option>
                                  <Select.Option value="30s">30s</Select.Option>
                                  <Select.Option value="60s">60s</Select.Option>
                                  <Select.Option value="300s">{t('cluster.hyperpodKarpenter.after5min')}</Select.Option>
                                  <Select.Option value="600s">{t('cluster.hyperpodKarpenter.after10min')}</Select.Option>
                                </Select>
                              </Form.Item>
                            </Col>
                            <Col span={12}>
                              <Form.Item name="karpenterBudgetNodes" label={t('cluster.hyperpodKarpenter.budget')}
                                tooltip={t('cluster.hyperpodKarpenter.budgetTooltip')}>
                                <Select>
                                  <Select.Option value="10%">{t('cluster.hyperpodKarpenter.budgetVerySafe')}</Select.Option>
                                  <Select.Option value="50%">50%</Select.Option>
                                  <Select.Option value="90%">{t('cluster.hyperpodKarpenter.budgetDefault')}</Select.Option>
                                  <Select.Option value="100%">100%</Select.Option>
                                </Select>
                              </Form.Item>
                            </Col>
                          </Row>
                        </>
                      ) : null
                    }
                  </Form.Item>
                </Card>

                {/* Inference Operator */}
                <Card size="small" style={{ marginBottom: 16, backgroundColor: 'var(--theme-bg-subtle)' }}>
                  <Form.Item name="inferenceOperatorEnabled" valuePropName="checked" style={{ marginBottom: 12 }}>
                    <Checkbox disabled={isAddonUnknown('inferenceOperator')}><Text strong>HyperPod Inference Operator</Text></Checkbox>
                  </Form.Item>
                  <Form.Item noStyle shouldUpdate={(prev, curr) => prev.inferenceOperatorEnabled !== curr.inferenceOperatorEnabled}>
                    {({ getFieldValue }) =>
                      getFieldValue('inferenceOperatorEnabled') ? (
                        <Alert
                          message={t('cluster.inferenceOperator.desc')}
                          type="info" showIcon style={{ marginBottom: 12 }}
                        />
                      ) : null
                    }
                  </Form.Item>
                </Card>

                {/* Training Operator */}
                <Card size="small" style={{ marginBottom: 16, backgroundColor: 'var(--theme-bg-subtle)' }}>
                  <Form.Item name="trainingOperatorEnabled" valuePropName="checked" style={{ marginBottom: 12 }}>
                    <Checkbox disabled={isAddonUnknown('trainingOperator')}><Text strong>HyperPod Training Operator</Text></Checkbox>
                  </Form.Item>
                  <Form.Item noStyle shouldUpdate={(prev, curr) => prev.trainingOperatorEnabled !== curr.trainingOperatorEnabled}>
                    {({ getFieldValue }) =>
                      getFieldValue('trainingOperatorEnabled') ? (
                        <Alert
                          message={t('cluster.hpTrainingOperator.desc')}
                          type="info" showIcon style={{ marginBottom: 12 }}
                        />
                      ) : null
                    }
                  </Form.Item>
                  {addonsData?.trainingOperator?.status === 'CREATING' && (
                    <Alert message={t('cluster.hpTrainingOperator.installing')} type="warning" showIcon style={{ marginBottom: 12 }} />
                  )}
                </Card>
              </>
            )}

          </Form>
        </Spin>
      </Modal>
    </>
  );
};

export default ClusterManagementRedux;
