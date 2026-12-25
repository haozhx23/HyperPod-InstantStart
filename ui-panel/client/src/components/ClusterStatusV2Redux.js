import React, { useEffect, useCallback, useState, useMemo } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import {
  Table,
  Progress,
  Tag,
  Button,
  Space,
  Statistic,
  Row,
  Col,
  Card,
  message,
  Tooltip,
  Spin,
  Alert,
  Modal,
  Select,
  Typography
} from 'antd';
import {
  ReloadOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  ExclamationCircleOutlined,
  ClusterOutlined,
  WarningOutlined,
  PartitionOutlined,
  RollbackOutlined,
  QuestionCircleOutlined,
} from '@ant-design/icons';
import { Trans, useTranslation } from 'react-i18next';
import confirmByName from '../utils/confirmByName';


// Redux imports
import { refreshClusterData } from '../store/slices/clusterStatusSlice';
import {
  selectClusterNodes,
  selectPendingGPUs,
  selectNeuronPending,
  selectClusterStatusLoading,
  selectClusterStatusError,
  selectCalculatedClusterStats
} from '../store/selectors';

// 新的事件总线
import resourceEventBus from '../utils/resourceEventBus';
import { acceleratorUnitKey } from '../utils/accelerator';

const { Text } = Typography;

// 汇总行的固定顺序，避免节点增减时行序跳动
const UNIT_ORDER = ['gpu', 'neuroncore', 'neurondevice'];


const ClusterStatusV2Redux = () => {
  const dispatch = useDispatch();
  const { t } = useTranslation();

  // Redux 状态
  const clusterNodes = useSelector(selectClusterNodes);
  const pendingGPUs = useSelector(selectPendingGPUs);
  const neuronPending = useSelector(selectNeuronPending);
  const loading = useSelector(selectClusterStatusLoading);
  const error = useSelector(selectClusterStatusError);
  const clusterStats = useSelector(selectCalculatedClusterStats);

  // HAMi 节点控制状态
  const [partitionModalVisible, setPartitionModalVisible] = useState(false);
  const [applyLoading, setApplyLoading] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [selectedNode, setSelectedNode] = useState(null);

  // 节点操作状态
  const [nodeActionModalVisible, setNodeActionModalVisible] = useState(false);
  const [nodeActionLoading, setNodeActionLoading] = useState(false);


  // 过滤器状态
  const [filterNodeType, setFilterNodeType] = useState('__all__');
  const [filterCapacityType, setFilterCapacityType] = useState('__all__');
  const [filterGpuAvail, setFilterGpuAvail] = useState('__all__');

  // 初始化时获取数据（只执行一次）
  useEffect(() => {
    dispatch(refreshClusterData());

    // 订阅资源变化事件
    const refreshCallback = (eventType) => {
      // 只响应需要 GPU 的操作，忽略 'app-status-only' 事件
      if (eventType === 'app-status-only') {
        console.log('[ClusterStatus] Ignoring app-status-only event');
        return;
      }
      
      console.log('[ClusterStatus] Refreshing for event:', eventType);
      dispatch(refreshClusterData({ force: true }));
    };
    
    const unsubscribe = resourceEventBus.subscribe('cluster-status', refreshCallback);

    // 清理订阅
    return () => {
      unsubscribe();
    };
  }, [dispatch]); // 只依赖dispatch，避免无限循环


  // 手动刷新
  const handleRefresh = useCallback(async () => {
    try {
      await dispatch(refreshClusterData({ force: true })).unwrap();
      message.success(t('clusterStatus.refresh.success'));
    } catch (error) {
      console.error('Error refreshing cluster status:', error);
      message.error(t('clusterStatus.refresh.failed', { error: error.message || error }));
    }
  }, [dispatch, t]);

  // HAMi 节点操作
  const handlePartitionClick = (node) => {
    setSelectedNode(node);
    setPartitionModalVisible(true);
  }

  // 节点操作
  const handleNodeActionClick = (node) => {
    setSelectedNode(node);
    setNodeActionModalVisible(true);
  };

  const handleNodeReboot = async () => {
    if (!selectedNode) return;
    
    try {
      setNodeActionLoading(true);
      
      const response = await fetch('/api/cluster/hyperpod/node/reboot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nodeId: selectedNode.nodeName
        })
      });
      
      const result = await response.json();
      if (result.success) {
        message.success(t('clusterStatus.nodeOps.rebootStarted', { name: selectedNode.nodeName }));
        setNodeActionModalVisible(false);
        setSelectedNode(null);
      } else {
        message.error(result.message || t('clusterStatus.nodeOps.rebootFailed'));
      }
    } catch (error) {
      console.error('Node reboot error:', error);
      message.error(t('clusterStatus.nodeOps.rebootFailed'));
    } finally {
      setNodeActionLoading(false);
    }
  };

  const handleNodeReplace = async () => {
    if (!selectedNode) return;
    
    try {
      setNodeActionLoading(true);
      
      const response = await fetch('/api/cluster/hyperpod/node/replace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nodeId: selectedNode.nodeName
        })
      });
      
      const result = await response.json();
      if (result.success) {
        message.success(t('clusterStatus.nodeOps.replaceStarted', { name: selectedNode.nodeName }));
        setNodeActionModalVisible(false);
        setSelectedNode(null);
      } else {
        message.error(result.message || t('clusterStatus.nodeOps.replaceFailed'));
      }
    } catch (error) {
      console.error('Node replace error:', error);
      message.error(t('clusterStatus.nodeOps.replaceFailed'));
    } finally {
      setNodeActionLoading(false);
    }
  };

  const handleNodeDelete = () => confirmByName({
    title: t('clusterStatus.nodeOps.deleteTitle'),
    content: t('clusterStatus.nodeOps.deleteWarning'),
    name: selectedNode.nodeName,
    okText: t('common.action.delete'),
    onOk: deleteSelectedNode,
  });

  const deleteSelectedNode = async () => {
    try {
      setNodeActionLoading(true);
      
      const response = await fetch('/api/cluster/hyperpod/node/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nodeId: selectedNode.nodeName
        })
      });
      
      const result = await response.json();
      if (result.success) {
        message.success(t('clusterStatus.nodeOps.deleteStarted', { name: selectedNode.nodeName }));
        setNodeActionModalVisible(false);
        setSelectedNode(null);
      } else {
        message.error(result.message || t('clusterStatus.nodeOps.deleteFailed'));
      }
    } catch (error) {
      console.error('Node delete error:', error);
      message.error(t('clusterStatus.nodeOps.deleteFailed'));
    } finally {
      setNodeActionLoading(false);
    }
  };

  const handleEnableNode = async () => {
    try {
      setApplyLoading(true);
      
      const response = await fetch('/api/cluster/hami/node/enable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nodeName: selectedNode?.nodeName
        })
      });
      
      const result = await response.json();
      if (result.success) {
        message.success(t('clusterStatus.hami.enabled', { name: selectedNode.nodeName }));
        setPartitionModalVisible(false);
        setSelectedNode(null);
      } else {
        message.error(result.message || t('clusterStatus.hami.enableFailed'));
      }
    } catch (error) {
      console.error('HAMi node enable error:', error);
      message.error(t('clusterStatus.hami.enableFailed'));
    } finally {
      setApplyLoading(false);
    }
  };

  const handleDisableNode = async () => {
    if (!selectedNode) return;
    
    try {
      setResetLoading(true);
      
      const response = await fetch('/api/cluster/hami/node/disable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nodeName: selectedNode.nodeName
        })
      });
      
      const result = await response.json();
      if (result.success) {
        message.success(t('clusterStatus.hami.disabled', { name: selectedNode.nodeName }));
        setPartitionModalVisible(false);
        setSelectedNode(null);
      } else {
        message.error(result.message || t('clusterStatus.hami.disableFailed'));
      }
    } catch (error) {
      console.error('HAMi node disable error:', error);
      message.error(t('clusterStatus.hami.disableFailed'));
    } finally {
      setResetLoading(false);
    }
  };

  // 从节点 labels/字段派生出过滤分桶
  const deriveNodeType = (record) => {
    const labels = record.labels || {};
    const isKarpenter = labels['karpenter.sh/nodepool'] != null || labels['karpenter.sh/nodeclaim'] != null;
    if (labels['sagemaker.amazonaws.com/compute-type'] === 'hyperpod' && isKarpenter) return 'hyperpod-karpenter';
    if (labels['sagemaker.amazonaws.com/compute-type'] === 'hyperpod') return 'hyperpod';
    if (labels['eks.amazonaws.com/nodegroup']) return 'eks-nodegroup';
    return 'unknown';
  };

  const deriveCapacityType = (record, nodeType) => {
    const labels = record.labels || {};
    const isHyperPodCapacity =
      nodeType === 'hyperpod' ||
      nodeType === 'hyperpod-karpenter' ||
      false;
    if (isHyperPodCapacity) {
      if (record.capacityType === 'spot') return 'spot';
      if (record.capacityType === 'training-plan') return 'ftp';
      return 'on-demand';
    }
    if (nodeType === 'eks-nodegroup') {
      return (labels['eks.amazonaws.com/capacityType'] || '').toUpperCase() === 'SPOT' ? 'spot' : 'on-demand';
    }
    return null;
  };

  const deriveGpuBucket = (record) => {
    const total = record.totalGPU || 0;
    const avail = record.availableGPU || 0;
    if (total === 0) return 'cpu-only';
    if (avail > 0) return 'has-available';
    return 'no-available';
  };

  const filteredNodes = useMemo(() => {
    return clusterNodes.filter((record) => {
      const nodeType = deriveNodeType(record);
      if (filterNodeType !== '__all__' && nodeType !== filterNodeType) return false;
      if (filterCapacityType !== '__all__') {
        const cap = deriveCapacityType(record, nodeType);
        if (cap !== filterCapacityType) return false;
      }
      if (filterGpuAvail !== '__all__') {
        if (deriveGpuBucket(record) !== filterGpuAvail) return false;
      }
      return true;
    });
  }, [clusterNodes, filterNodeType, filterCapacityType, filterGpuAvail]);

  const isFiltered = filterNodeType !== '__all__' || filterCapacityType !== '__all__' || filterGpuAvail !== '__all__';

  // 汇总卡片按 (unit, lnc) 分组：GPU 卡数和 NeuronCore 数不能相加。
  // 没有加速器节点、或只有 GPU 待调度时保留 GPU 一组，和原来的显示一致
  const acceleratorGroups = useMemo(() => {
    const groups = [];
    for (const node of clusterNodes) {
      if (!node.acceleratorUnit) continue;
      let group = groups.find(g => g.unit === node.acceleratorUnit && g.lnc === node.lnc);
      if (!group) {
        group = { unit: node.acceleratorUnit, lnc: node.lnc, total: 0, allocatable: 0, used: 0, available: 0, pending: 0 };
        groups.push(group);
      }
      group.total += node.totalGPU || 0;
      group.allocatable += node.allocatableGPU || 0;
      group.used += node.usedGPU || 0;
      group.available += node.availableGPU || 0;
    }
    const gpuGroup = groups.find(g => g.unit === 'gpu');
    if (gpuGroup) {
      gpuGroup.pending = pendingGPUs;
    } else if (pendingGPUs > 0 || groups.length === 0) {
      groups.unshift({ unit: 'gpu', lnc: null, total: 0, allocatable: 0, used: 0, available: 0, pending: pendingGPUs });
    }
    for (const entry of neuronPending) {
      const group = groups.find(g => g.unit === entry.unit && g.lnc === entry.lnc);
      if (group) group.pending = entry.pending;
    }
    return groups.sort((a, b) => UNIT_ORDER.indexOf(a.unit) - UNIT_ORDER.indexOf(b.unit));
  }, [clusterNodes, pendingGPUs, neuronPending]);

  // 单位名；Neuron 节点附带 LNC 和计数说明
  const renderAcceleratorUnit = (unit, lnc) => {
    const label = t(acceleratorUnitKey(unit));
    if (unit === 'neuroncore') {
      return (
        <Tooltip title={t('clusterStatus.accelerator.lncTooltip', { lnc })}>
          <span style={{ whiteSpace: 'nowrap' }}>{`${label} (LNC=${lnc})`}</span>
        </Tooltip>
      );
    }
    if (unit === 'neurondevice') {
      return (
        <Tooltip title={t('clusterStatus.accelerator.deviceTooltip')}>
          <span style={{ whiteSpace: 'nowrap' }}>{label}</span>
        </Tooltip>
      );
    }
    return <span style={{ whiteSpace: 'nowrap' }}>{label}</span>;
  };

  // 表格列定义 - 与原版相同
  const columns = [
    {
      title: t('clusterStatus.column.nodeName'),
      dataIndex: 'nodeName',
      key: 'nodeName',
      width: 240,
      render: (text, record) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <ClusterOutlined />
          <Text ellipsis={{ tooltip: text }} style={{ minWidth: 0, fontFamily: 'monospace', fontSize: 12 }}>{text}</Text>
          {!record.nodeReady && (
            <Tooltip title={t('clusterStatus.state.notReadyTooltip')}>
              <WarningOutlined style={{ color: 'var(--theme-warning-text)' }} />
            </Tooltip>
          )}
        </div>
      ),
    },
    {
      title: t('common.field.instanceType'),
      dataIndex: 'instanceType',
      key: 'instanceType',
      width: 125,
      render: (text) => (
        <span style={{ fontFamily: 'monospace', fontSize: 12 }}>
          {text && text !== 'Unknown' ? text : '-'}
        </span>
      ),
    },
    {
      title: t('clusterStatus.column.capacityType'),
      key: 'capacityType',
      width: 140,
      render: (_, record) => {
        const labels = record.labels || {};
        
        // 判断是否为 Karpenter 管理的节点（任一标签不为 null）
        const isKarpenter = labels['karpenter.sh/nodepool'] != null || labels['karpenter.sh/nodeclaim'] != null;

        // HyperPod Karpenter节点 (优先判断)
        if (labels['sagemaker.amazonaws.com/compute-type'] === 'hyperpod' && isKarpenter) {
          const capacityType = record.capacityType; // 从后端获取的 capacity type
          const typeLabel = capacityType === 'spot' ? 'Spot' : capacityType === 'training-plan' ? 'FTP' : t('clusterStatus.capacity.onDemand');
          return (
            <div>
              <Tag color="magenta">HyperPod Karpenter</Tag>
              <div style={{ fontSize: '11px', color: 'var(--theme-text-secondary)', marginTop: 2 }}>
                {typeLabel}
              </div>
            </div>
          );
        }

        // HyperPod节点
        if (labels['sagemaker.amazonaws.com/compute-type'] === 'hyperpod') {
          const capacityType = record.capacityType; // 从后端获取的 capacity type
          const typeLabel = capacityType === 'spot' ? 'Spot' : capacityType === 'training-plan' ? 'FTP' : t('clusterStatus.capacity.onDemand');
          return (
            <div>
              <Tag color="purple">HyperPod</Tag>
              {capacityType && (
                <div style={{ fontSize: '11px', color: 'var(--theme-text-secondary)', marginTop: 2 }}>
                  {typeLabel}
                </div>
              )}
            </div>
          );
        }


        // EKS NodeGroup节点
        if (labels['eks.amazonaws.com/nodegroup']) {
          const capacityType = labels['eks.amazonaws.com/capacityType'] || 'ON_DEMAND';
          return (
            <div>
              <Tag color="blue">EKS NodeGroup</Tag>
              <div style={{ fontSize: '11px', color: 'var(--theme-text-secondary)', marginTop: 2 }}>
                {capacityType === 'SPOT' ? 'Spot' : t('clusterStatus.capacity.onDemand')}
              </div>
            </div>
          );
        }

        // 未知类型
        return <Tag>{t('common.state.unknown')}</Tag>;
      },
    },
    {
      title: t('clusterStatus.column.groupPool'),
      key: 'groupPool',
      width: 110,
      render: (_, record) => {
        const labels = record.labels || {};

        // HyperPod节点
        if (labels['sagemaker.amazonaws.com/compute-type'] === 'hyperpod') {
          const instanceGroup = labels['sagemaker.amazonaws.com/instance-group-name'] || 'unknown';
          return <span style={{ fontSize: '12px' }}>{t('clusterStatus.group', { name: instanceGroup })}</span>;
        }


        // EKS NodeGroup节点
        if (labels['eks.amazonaws.com/nodegroup']) {
          const nodegroup = labels['eks.amazonaws.com/nodegroup'];
          return <span style={{ fontSize: '12px' }}>{t('clusterStatus.group', { name: nodegroup })}</span>;
        }

        return <span style={{ color: 'var(--theme-text-muted)' }}>-</span>;
      },
    },
    {
      title: t('clusterStatus.column.gpuUsage'),
      key: 'gpuUsage',
      width: 130,
      render: (_, record) => {
        const { acceleratorUnit, lnc, totalGPU = 0, usedGPU = 0, availableGPU = 0, allocatableGPU = 0, pendingGPU = 0 } = record;
        const percentage = totalGPU > 0 ? (usedGPU / totalGPU) * 100 : 0;

        return (
          <div>
            <Progress
              percent={Math.round(percentage)}
              size="small"
              status={percentage > 80 ? 'exception' : percentage > 60 ? 'active' : 'success'}
              format={() => `${usedGPU}/${totalGPU}`}
            />
            <div style={{ fontSize: '12px', color: 'var(--theme-text-secondary)', marginTop: 4 }}>
              <Space size={[8, 0]} wrap>
                {acceleratorUnit && renderAcceleratorUnit(acceleratorUnit, lnc)}
                <span>{t('clusterStatus.gpu.available', { n: availableGPU })}</span>
                {allocatableGPU !== totalGPU && (
                  <Tooltip title={t('clusterStatus.gpu.capacityTooltip', { total: totalGPU, alloc: allocatableGPU })}>
                    <span style={{ color: 'var(--theme-info-text)' }}>
                      {t('clusterStatus.gpu.alloc', { n: allocatableGPU })}
                    </span>
                  </Tooltip>
                )}
                {pendingGPU > 0 && (
                  <Tooltip title={t('clusterStatus.gpu.pendingTooltip')}>
                    <span style={{ color: 'var(--theme-warning-text)' }}>
                      {t('clusterStatus.gpu.pending', { n: pendingGPU })}
                    </span>
                  </Tooltip>
                )}
              </Space>
            </div>
          </div>
        );
      },
    },
    {
      title: t('common.field.status'),
      key: 'status',
      width: 110,
      render: (_, record) => {
        const { totalGPU = 0, availableGPU = 0, error, nodeReady, unschedulable } = record;

        if (error) {
          return (
            <Tooltip title={error}>
              <Tag color="red" icon={<ExclamationCircleOutlined />}>
                {t('clusterStatus.state.error')}
              </Tag>
            </Tooltip>
          );
        }

        if (!nodeReady) {
          return (
            <Tag color="orange" icon={<WarningOutlined />}>
              {t('clusterStatus.state.notReady')}
            </Tag>
          );
        }

        if (unschedulable) {
          return (
            <Tag color="orange" icon={<WarningOutlined />}>
              {t('clusterStatus.state.cordoned')}
            </Tag>
          );
        }

        if (availableGPU === 0 && totalGPU > 0) {
          return (
            <Tag color="orange" icon={<ExclamationCircleOutlined />}>
              {t('clusterStatus.state.full')}
            </Tag>
          );
        }

        return (
          <Tag color="green" icon={<CheckCircleOutlined />}>
            {t('clusterStatus.state.available')}
          </Tag>
        );
      },
    },
    {
      title: 'HAMi',
      key: 'hami',
      align: 'center',
      width: 64,
      render: (_, record) => {
        // 只对 GPU 节点显示（排除 CPU 节点、Neuron 节点和 Karpenter 控制节点）
        const isGPUNode = record.acceleratorUnit === 'gpu' && 
                          !record.nodeName.includes('karpenter-controller');
        
        if (!isGPUNode) return <span style={{ color: 'var(--theme-text-muted)' }}>-</span>;
        
        return (
          <Tooltip title={t('clusterStatus.hami.configureTooltip')}>
            <Button 
              type="text"
              size="small" 
              icon={<PartitionOutlined />}
              aria-label={t('clusterStatus.hami.configureTooltip')}
              onClick={() => handlePartitionClick(record)}
            />
          </Tooltip>
        );
      },
    },
    {
      title: t('clusterStatus.column.action'),
      key: 'action',
      align: 'center',
      width: 80,
      render: (_, record) => {
        const labels = record.labels || {};
        const isHyperPod = labels['sagemaker.amazonaws.com/compute-type'] === 'hyperpod';

        const actions = [];

        if (isHyperPod) {
          actions.push(
            <Tooltip key="ops" title={t('clusterStatus.nodeOps.title')}>
              <Button
                type="text"
                size="small"
                icon={<RollbackOutlined />}
                aria-label={t('clusterStatus.nodeOps.title')}
                onClick={() => handleNodeActionClick(record)}
              />
            </Tooltip>
          );
        }

        if (actions.length === 0) return <span style={{ color: 'var(--theme-text-muted)' }}>-</span>;
        return <Space size={0}>{actions}</Space>;
      },
    },
  ];

  return (
    <Spin spinning={loading} tip={t('clusterStatus.refresh.loading')}>
      <div>
        {/* 简单错误提示 - 可选显示 */}
        {error && (
          <Alert
            message={t('clusterStatus.refresh.fetchError')}
            type="warning"
            showIcon
            style={{ marginBottom: 16 }}
            closable
          />
        )}

        {/* 总体统计：每种加速器单位一行，节点卡片只在第一行 */}
        {acceleratorGroups.map((group, index) => {
          const unit = t(acceleratorUnitKey(group.unit));
          const requested = group.used + group.pending;
          return (
            <Row key={`${group.unit}:${group.lnc}`} gutter={[16, 16]} style={{ marginBottom: 16 }}>
              <Col xs={8} lg={4}>
                {index === 0 && (
                  <Card size="small" style={{ height: '100%' }}>
                    <Statistic
                      title={t('common.field.nodes')}
                      value={clusterStats.readyNodes}
                      suffix={`/ ${clusterStats.totalNodes}`}
                      prefix={<ClusterOutlined />}
                      valueStyle={{
                        color: clusterStats.readyNodes === clusterStats.totalNodes ? 'var(--theme-success-text)' : 'var(--theme-warning-text)'
                      }}
                    />
                    {clusterStats.errorNodes > 0 && (
                      <div style={{ fontSize: '12px', color: 'var(--theme-error-text)', marginTop: 4 }}>
                        {t('clusterStatus.stats.errors', { n: clusterStats.errorNodes })}
                      </div>
                    )}
                  </Card>
                )}
              </Col>
              <Col xs={8} lg={4}>
                <Card size="small" style={{ height: '100%' }}>
                  <Statistic
                    title={
                      <span>
                        {t('clusterStatus.stats.totalGpus', { unit })}
                        {group.unit === 'neuroncore' && (
                          <Tooltip title={t('clusterStatus.accelerator.lncTooltip', { lnc: group.lnc })}>
                            <QuestionCircleOutlined style={{ marginLeft: 4 }} />
                          </Tooltip>
                        )}
                        {group.unit === 'neurondevice' && (
                          <Tooltip title={t('clusterStatus.accelerator.deviceTooltip')}>
                            <QuestionCircleOutlined style={{ marginLeft: 4 }} />
                          </Tooltip>
                        )}
                      </span>
                    }
                    value={group.total}
                  />
                  {group.allocatable !== group.total && (
                    <div style={{ fontSize: '12px', color: 'var(--theme-text-secondary)', marginTop: 4 }}>
                      {t('clusterStatus.stats.allocatable', { n: group.allocatable })}
                    </div>
                  )}
                </Card>
              </Col>
              <Col xs={8} lg={4}>
                <Card size="small" style={{ height: '100%' }}>
                  <Statistic
                    title={t('clusterStatus.stats.requestedGpus', { unit })}
                    value={requested}
                    valueStyle={{
                      color: requested > group.total
                        ? 'var(--theme-error-text)' : undefined
                    }}
                  />
                </Card>
              </Col>
              <Col xs={8} lg={4}>
                <Card size="small" style={{ height: '100%' }}>
                  <Statistic
                    title={t('clusterStatus.stats.usedGpus', { unit })}
                    value={group.used}
                  />
                </Card>
              </Col>
              <Col xs={8} lg={4}>
                <Card size="small" style={{ height: '100%' }}>
                  <Statistic
                    title={t('clusterStatus.stats.availableGpus', { unit })}
                    value={group.available}
                  />
                </Card>
              </Col>
              <Col xs={8} lg={4}>
                <Card size="small" style={{ height: '100%' }}>
                  <Statistic
                    title={t('clusterStatus.stats.pendingGpus', { unit })}
                    value={group.pending}
                    valueStyle={group.pending > 0 ? { color: 'var(--theme-warning-text)' } : undefined}
                  />
                </Card>
              </Col>
            </Row>
          );
        })}

        {/* 过滤器 + 刷新按钮 */}
        <div style={{
          marginBottom: 16,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8
        }}>
          <Space size={8} wrap>
            <Select
              size="small"
              value={filterNodeType}
              onChange={setFilterNodeType}
              style={{ minWidth: 180 }}
              options={[
                { value: '__all__', label: t('clusterStatus.filter.allNodeTypes') },
                { value: 'hyperpod', label: 'HyperPod' },
                { value: 'hyperpod-karpenter', label: 'HyperPod Karpenter' },
                { value: 'eks-nodegroup', label: 'EKS NodeGroup' },
                { value: 'unknown', label: t('common.state.unknown') },
              ]}
            />
            <Select
              size="small"
              value={filterCapacityType}
              onChange={setFilterCapacityType}
              style={{ minWidth: 160 }}
              options={[
                { value: '__all__', label: t('clusterStatus.filter.allCapacityTypes') },
                { value: 'on-demand', label: t('clusterStatus.capacity.onDemand') },
                { value: 'spot', label: 'Spot' },
                { value: 'ftp', label: 'FTP (training-plan)' },
              ]}
            />
            <Select
              size="small"
              value={filterGpuAvail}
              onChange={setFilterGpuAvail}
              style={{ minWidth: 180 }}
              options={[
                { value: '__all__', label: t('clusterStatus.filter.allGpuAvailability') },
                { value: 'has-available', label: t('clusterStatus.filter.hasAvailableGpu') },
                { value: 'no-available', label: t('clusterStatus.filter.noAvailableGpu') },
                { value: 'cpu-only', label: t('clusterStatus.filter.cpuOnly') },
              ]}
            />
            <Text type="secondary" style={{ fontSize: 12 }}>
              {isFiltered && filteredNodes.length !== clusterNodes.length ? (
                <>
                  <Tag color="blue" style={{ marginInlineEnd: 4 }}>{filteredNodes.length}</Tag>
                  {t('clusterStatus.filter.ofTotal', { total: clusterNodes.length })}
                </>
              ) : (
                <>{t('clusterStatus.filter.total', { total: clusterNodes.length })}</>
              )}
            </Text>
          </Space>
          <Button
            icon={<ReloadOutlined />}
            onClick={handleRefresh}
            loading={loading}
            size="small"
          >
            {t('common.action.refresh')}
          </Button>
        </div>

        {/* 节点详情表格 */}
        <Table
          columns={columns}
          dataSource={filteredNodes}
          rowKey="nodeName"
          size="small"
          sticky
          scroll={{ x: 1000 }} // sum of the column widths; narrower than this, scroll instead of overlapping
          pagination={false}
          locale={{
            emptyText: loading
              ? t('clusterStatus.empty.loading')
              : (isFiltered ? t('clusterStatus.empty.noMatch') : t('clusterStatus.empty.noData'))
          }}
          rowClassName={(record) => {
            if (record.error) return 'cluster-row-error';
            if (!record.nodeReady) return 'cluster-row-warning';
            return '';
          }}
        />

        {/* HAMi Node Control Modal */}
        <Modal
          title={t('clusterStatus.hami.modalTitle')}
          open={partitionModalVisible}
          centered
          onCancel={() => {
            setPartitionModalVisible(false);
            setSelectedNode(null);
          }}
          footer={
            (() => {
              const isEnabled = selectedNode?.labels?.gpu === 'on';
              return [
                <Button 
                  key="cancel" 
                  onClick={() => {
                    setPartitionModalVisible(false);
                    setSelectedNode(null);
                  }}
                >
                  {t('common.action.cancel')}
                </Button>,
                isEnabled ? (
                  <Button 
                    key="disable" 
                    danger
                    onClick={handleDisableNode}
                    loading={resetLoading}
                  >
                    {t('clusterStatus.hami.disable')}
                  </Button>
                ) : (
                  <Button 
                    key="enable" 
                    type="primary" 
                    onClick={handleEnableNode}
                    loading={applyLoading}
                  >
                    {t('clusterStatus.hami.enable')}
                  </Button>
                )
              ];
            })()
          }
          width={500}
        >
          <div style={{ marginBottom: 16 }}>
            <div style={{ marginBottom: 8 }}>
              <Text strong>{t('clusterStatus.hami.nodeName')}</Text>
            </div>
            <Text code style={{ fontSize: '13px' }}>
              {selectedNode?.nodeName || '-'}
            </Text>
          </div>

          {/* 当前状态显示 */}
          <div style={{ marginBottom: 16 }}>
            <div style={{ marginBottom: 8 }}>
              <Text strong>{t('clusterStatus.hami.currentStatus')}</Text>
            </div>
            {selectedNode?.labels?.gpu === 'on' ? (
              <Tag color="success" icon={<CheckCircleOutlined />}>
                {t('clusterStatus.hami.enabledTag')}
              </Tag>
            ) : (
              <Tag color="default" icon={<CloseCircleOutlined />}>
                {t('clusterStatus.hami.disabledTag')}
              </Tag>
            )}
          </div>

          <Alert
            message={t('clusterStatus.hami.helpTitle')}
            description={
              <div>
                <p><Trans i18nKey="clusterStatus.hami.enableHelp" components={{ strong: <strong />, code: <code /> }} /></p>
                <p><Trans i18nKey="clusterStatus.hami.disableHelp" components={{ strong: <strong /> }} /></p>
                <p style={{ marginTop: 8, marginBottom: 0 }}>
                  <Text type="secondary">{t('clusterStatus.hami.note')}</Text>
                </p>
              </div>
            }
            type="info"
            showIcon
          />
        </Modal>

        {/* Node Action Modal */}
        <Modal
          title={t('clusterStatus.nodeOps.modalTitle')}
          open={nodeActionModalVisible}
          centered
          onCancel={() => {
            setNodeActionModalVisible(false);
            setSelectedNode(null);
          }}
          footer={[
            <Button 
              key="cancel" 
              onClick={() => {
                setNodeActionModalVisible(false);
                setSelectedNode(null);
              }}
            >
              {t('common.action.cancel')}
            </Button>,
            <Button 
              key="reboot" 
              type="primary"
              onClick={handleNodeReboot}
              loading={nodeActionLoading}
            >
              {t('clusterStatus.nodeOps.reboot')}
            </Button>,
            <Button 
              key="replace" 
              onClick={handleNodeReplace}
              loading={nodeActionLoading}
            >
              {t('clusterStatus.nodeOps.replace')}
            </Button>,
            <Button 
              key="delete" 
              danger
              onClick={handleNodeDelete}
              loading={nodeActionLoading}
            >
              {t('common.action.delete')}
            </Button>
          ]}
          width={600}
        >
          <div style={{ marginBottom: 16 }}>
            <div style={{ marginBottom: 8 }}>
              <Text strong>{t('clusterStatus.nodeOps.nodeNameInstanceId')}</Text>
            </div>
            <Text code style={{ fontSize: '13px' }}>
              {selectedNode?.nodeName || '-'}
            </Text>
          </div>

          <Alert
            message={t('clusterStatus.nodeOps.title')}
            description={
              <div>
                <p><Trans i18nKey="clusterStatus.nodeOps.rebootHelp" components={{ strong: <strong /> }} /></p>
                <p><Trans i18nKey="clusterStatus.nodeOps.replaceHelp" components={{ strong: <strong /> }} /></p>
                <p><Trans i18nKey="clusterStatus.nodeOps.deleteHelp" components={{ strong: <strong /> }} /></p>
                <p style={{ marginTop: 8, marginBottom: 0 }}>
                  <Text type="danger">{t('clusterStatus.nodeOps.warning')}</Text>
                </p>
              </div>
            }
            type="warning"
            showIcon
          />
        </Modal>


        <style jsx>{`
          .cluster-row-error {
            background-color: var(--theme-error-bg);
          }
          .cluster-row-warning {
            background-color: var(--theme-warning-bg);
          }
        `}</style>
      </div>
    </Spin>
  );
};

export default ClusterStatusV2Redux;
