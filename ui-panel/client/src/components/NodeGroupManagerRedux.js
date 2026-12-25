import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { Card, Table, Button, message, Tag, Space, Modal, InputNumber, Form, Select, Input, Typography, AutoComplete, Checkbox, Row, Col, Alert, Spin, Tooltip, Switch, Divider } from 'antd';
import { ReloadOutlined, EditOutlined, ToolOutlined, PlusOutlined, DeleteOutlined, InfoCircleOutlined, CloudServerOutlined, SettingOutlined, RightOutlined, DownOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import i18n from '../i18n';
import EksNodeGroupCreationPanel from './EksNodeGroupCreationPanel';
import { buildEksColumns, buildHyperPodColumns } from './nodeGroupColumns';
import LoadErrorAlert from './LoadErrorAlert';
import confirmByName from '../utils/confirmByName';
import {
  fetchNodeGroups,
  createHyperPod,
  // deleteHyperPod, // 已隐藏 Delete HyperPod 功能 (2025-12-03)
  addInstanceGroup,
  scaleNodeGroup,
  deleteNodeGroup,
  checkHyperPodCreationStatus,
  clearHyperPodCreationStatus,
  clearNodeGroupOperationStatus,
} from '../store/slices/nodeGroupsSlice';
import {
  selectHyperPodGroups,
  selectNodeGroupsLoading,
  selectNodeGroupsError,
  selectHyperPodCreationStatus,
  selectHyperPodDeletionStatus,
  selectClusterConfig
} from '../store/selectors';
import operationRefreshManager from '../hooks/useOperationRefresh';

const { Text } = Typography;

export const getInstanceGroupSubnetSelection = (privateSubnets, availabilityZone) => {
  const matchingSubnets = availabilityZone
    ? (privateSubnets || []).filter(subnet => subnet.availabilityZone === availabilityZone)
    : [];

  return {
    matchingSubnets,
    autoSelectedSubnetId: matchingSubnets.length === 1 ? matchingSubnets[0].subnetId : undefined,
    requiresSelection: matchingSubnets.length > 1
  };
};

const NodeGroupManagerRedux = ({ activeCluster, refreshTrigger, cluster }) => {
  // Redux state
  const dispatch = useDispatch();
  const { t } = useTranslation();
  const hyperPodGroupsFromStore = useSelector(selectHyperPodGroups);
  const hyperPodGroups = Array.isArray(hyperPodGroupsFromStore) ? hyperPodGroupsFromStore : [];
  const loading = useSelector(selectNodeGroupsLoading);
  const loadError = useSelector(selectNodeGroupsError);
  const hyperPodCreationStatus = useSelector(selectHyperPodCreationStatus);
  const hyperPodDeletionStatus = useSelector(selectHyperPodDeletionStatus);
  // 失败记录带着原因留在后端，直到重试或关闭提示；它不算“正在创建”
  const hyperPodCreationFailed = hyperPodCreationStatus?.status === 'FAILED';
  const hyperPodCreating = !!hyperPodCreationStatus && !hyperPodCreationFailed;
  const clusterConfig = useSelector(selectClusterConfig);

  // Local state for UI
  const [scaleLoading, setScaleLoading] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [eksDeleteLoading, setEksDeleteLoading] = useState(false);
  const [eksDeleteTarget, setEksDeleteTarget] = useState(null);
  const [addInstanceGroupLoading, setAddInstanceGroupLoading] = useState(false);
  const [clusterInfo, setClusterInfo] = useState({ eksClusterName: '', region: '', isTerraform: false });
  const [availabilityZones, setAvailabilityZones] = useState([]);
  const [scaleModalVisible, setScaleModalVisible] = useState(false);
  const [createHyperPodModalVisible, setCreateHyperPodModalVisible] = useState(false);
  const [createEksNodeGroupModalVisible, setCreateEksNodeGroupModalVisible] = useState(false);
  const [addInstanceGroupModalVisible, setAddInstanceGroupModalVisible] = useState(false);
  const [instanceTypeOptions, setInstanceTypeOptions] = useState([]);
  const [scaleTarget, setScaleTarget] = useState(null);
  const [showInactiveGroups, setShowInactiveGroups] = useState(false);
  const [form] = Form.useForm();
  const [hyperPodForm] = Form.useForm();
  const [instanceGroupForm] = Form.useForm();

  // EFA-only 支持机型白名单（来自 /api/config/efa-only-instance-types）。
  // 仅当"加节点组"所选机型在白名单内时，才渲染 efa-only 开关。
  const [efaOnlyTypes, setEfaOnlyTypes] = useState([]);
  const addIgInstanceType = Form.useWatch('instanceType', instanceGroupForm);
  const efaOnlyEligible = !!addIgInstanceType && efaOnlyTypes.includes(addIgInstanceType);
  // Add Instance Group: private subnet 下拉数据 + AZ/newSubnet 联动
  const [privateSubnets, setPrivateSubnets] = useState([]);
  const [privateSubnetsLoading, setPrivateSubnetsLoading] = useState(false);
  const [privateSubnetsError, setPrivateSubnetsError] = useState(null);
  const addIgAz = Form.useWatch('availabilityZone', instanceGroupForm);
  const addIgNewSubnet = Form.useWatch('newSubnet', instanceGroupForm);
  const addIgSubnetSelection = getInstanceGroupSubnetSelection(privateSubnets, addIgAz);




  // HyperPod Karpenter 相关状态
  const [hyperpodKarpenterResources, setHyperpodKarpenterResources] = useState({
    nodeClasses: [],
    nodePools: [],
    managedInstanceGroups: []
  });
  const [hyperpodKarpenterLoading, setHyperpodKarpenterLoading] = useState(true);
  const [hyperpodKarpenterStatus, setHyperpodKarpenterStatus] = useState({ installed: false });
  const [hyperpodKarpenterResourceModalVisible, setHyperpodKarpenterResourceModalVisible] = useState(false);
  const [hyperpodKarpenterResourceCreating, setHyperpodKarpenterResourceCreating] = useState(false);
  const [selectedInstanceGroups, setSelectedInstanceGroups] = useState([]);
  const [deletingNodePool, setDeletingNodePool] = useState(null);
  const [nodeClaimModalVisible, setNodeClaimModalVisible] = useState(false);
  const [nodeClaimModalGroup, setNodeClaimModalGroup] = useState(null);
  const [nodeClaims, setNodeClaims] = useState([]);
  const [nodeClaimsLoading, setNodeClaimsLoading] = useState(false);

  
  // Subnets for Add Instance Group
  const [subnets, setSubnets] = useState({ publicSubnets: [], privateSubnets: [], hyperPodSubnets: [] });


  const fetchClusterInfo = async () => {
    try {
      const response = await fetch('/api/cluster/info');
      const data = await response.json();
      if (response.ok) {
        setClusterInfo({
          eksClusterName: data.eksClusterName || '',
          region: data.region || '',
          isTerraform: data.isTerraform || false
        });

        // 获取真实的可用区列表
        if (data.region) {
          const azResponse = await fetch(`/api/cluster/availability-zones?region=${data.region}`);
          const azData = await azResponse.json();
          if (azResponse.ok) {
            setAvailabilityZones(azData.zones || []);
          }
        }
      }
    } catch (error) {
      console.error('Error fetching cluster info:', error);
    }
  };

  // Delete HyperPod 功能已隐藏 (2025-12-03)
  /* const handleDeleteHyperPod = () => {
    Modal.confirm({
      title: 'Delete HyperPod Cluster',
      content: 'Are you sure you want to delete the HyperPod cluster? This action cannot be undone.',
      okText: 'Yes, Delete',
      okType: 'danger',
      cancelText: 'Cancel',
      onOk: async () => {
        try {
          await dispatch(deleteHyperPod(activeCluster)).unwrap();
          message.success('HyperPod deletion initiated successfully');
        } catch (error) {
          message.error(`Failed to delete HyperPod: ${error}`);
        }
      }
    });
  }; */


  // 获取所有子网（用于 Add Instance Group）
  const fetchSubnets = useCallback(async () => {
    try {
      const response = await fetch('/api/cluster/subnets');
      const result = await response.json();
      
      if (result.success) {
        setSubnets({
          publicSubnets: result.data.publicSubnets || [],
          privateSubnets: result.data.privateSubnets || [],
          hyperPodSubnets: result.data.hyperPodSubnets || []
        });
      }
    } catch (error) {
      console.error('Error fetching subnets:', error);
    }
  }, []);

  // 获取当前 VPC 的 private subnet（用于 Add Instance Group 按 AZ 自动选择）
  // 用 i18n.t、依赖保持 []：打开弹窗的 effect 依赖这个函数，依赖 t 会让切换语言时重新请求。
  const fetchPrivateSubnets = useCallback(async () => {
    setPrivateSubnetsLoading(true);
    setPrivateSubnetsError(null);
    setPrivateSubnets([]);
    try {
      const response = await fetch('/api/cluster/compute-subnets');
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.error || i18n.t('nodeGroups.addInstanceGroup.subnetsFetchFailed'));
      }
      setPrivateSubnets(result.data.privateSubnets || result.data.computeSubnets || []);
    } catch (error) {
      console.error('Error fetching private subnets:', error);
      setPrivateSubnetsError(error.message || i18n.t('nodeGroups.addInstanceGroup.subnetsFetchFailed'));
    } finally {
      setPrivateSubnetsLoading(false);
    }
  }, []);

  // 获取 HyperPod Karpenter 资源
  const fetchHyperPodKarpenterResources = useCallback(async () => {
    setHyperpodKarpenterLoading(true);
    try {
      const response = await fetch('/api/cluster/hyperpod-karpenter/resources');
      const data = await response.json();
      if (response.ok) {
        setHyperpodKarpenterResources(data.data);
      } else {
        console.error('Failed to fetch HyperPod Karpenter resources:', data.error);
        setHyperpodKarpenterResources({
          nodeClasses: [],
          nodePools: [],
          error: data.error
        });
      }
    } catch (error) {
      console.error('Error fetching HyperPod Karpenter resources:', error);
      setHyperpodKarpenterResources({
        nodeClasses: [],
        nodePools: [],
        error: error.message
      });
    } finally {
      setHyperpodKarpenterLoading(false);
    }
  }, []);

  // 获取 HyperPod Karpenter 安装状态
  const fetchHyperPodKarpenterStatus = useCallback(async () => {
    try {
      const response = await fetch('/api/cluster/hyperpod-karpenter/status');
      const data = await response.json();
      // installed 为 null：查询失败，不知道装没装
      setHyperpodKarpenterStatus(response.ok ? data.data : { installed: null, error: data.error });
    } catch (error) {
      console.error('Error fetching HyperPod Karpenter status:', error);
      setHyperpodKarpenterStatus({ installed: null, error: error.message });
    }
  }, []);

  // 创建 HyperPod Karpenter 资源
  const handleCreateHyperPodKarpenterResource = async () => {
    if (selectedInstanceGroups.length === 0) {
      message.error(t('nodeGroups.hyperpodKarpenter.selectAtLeastOne'));
      return;
    }

    setHyperpodKarpenterResourceCreating(true);
    try {
      const response = await fetch('/api/cluster/hyperpod-karpenter/create-resource', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instanceGroups: selectedInstanceGroups
        })
      });

      const result = await response.json();

      if (result.success) {
        message.success(t('nodeGroups.hyperpodKarpenter.created'));
        setHyperpodKarpenterResourceModalVisible(false);
        setSelectedInstanceGroups([]);
        await fetchHyperPodKarpenterResources();
      } else {
        message.error(t('nodeGroups.hyperpodKarpenter.createFailed', { error: result.error }));
      }
    } catch (error) {
      message.error(t('nodeGroups.hyperpodKarpenter.createError'));
      console.error('Creation error:', error);
    } finally {
      setHyperpodKarpenterResourceCreating(false);
    }
  };

  // NodeClaim Modal handlers
  const handleOpenNodeClaimModal = async (instanceGroupName) => {
    setNodeClaimModalGroup(instanceGroupName);
    setNodeClaimModalVisible(true);
    setNodeClaimsLoading(true);
    try {
      const response = await fetch(`/api/cluster/hyperpod-karpenter/nodeclaims/${instanceGroupName}`);
      const data = await response.json();
      setNodeClaims(data.success ? data.data : []);
    } catch (error) {
      console.error('Failed to fetch NodeClaims:', error);
      setNodeClaims([]);
    } finally {
      setNodeClaimsLoading(false);
    }
  };

  const handleDeleteNodePool = (name) => {
    Modal.confirm({
      title: t('nodeGroups.hyperpodKarpenter.deleteNodePoolTitle', { name }),
      content: t('nodeGroups.hyperpodKarpenter.deleteNodePoolContent'),
      okText: t('common.action.delete'),
      okType: 'danger',
      cancelText: t('common.action.cancel'),
      onOk: async () => {
        setDeletingNodePool(name);
        try {
          const response = await fetch(`/api/cluster/hyperpod-karpenter/nodepool/${name}`, { method: 'DELETE' });
          const data = await response.json();

          if (response.ok) {
            message.success(t('nodeGroups.hyperpodKarpenter.nodePoolDeleted', { name }));
            await fetchHyperPodKarpenterResources();
          } else {
            message.error(t('nodeGroups.hyperpodKarpenter.deleteFailed', { error: data.error || t('common.error.unknown') }));
          }
        } catch (error) {
          console.error('Error deleting NodePool:', error);
          message.error(t('nodeGroups.hyperpodKarpenter.deleteError', { error: error.message }));
        } finally {
          setDeletingNodePool(null);
        }
      }
    });
  };

  const handleDeleteNodeClaim = (nodeClaimName) => {
    Modal.confirm({
      title: t('nodeGroups.hyperpodKarpenter.drainTitle'),
      content: t('nodeGroups.hyperpodKarpenter.drainContent'),
      okText: t('nodeGroups.hyperpodKarpenter.drainOk'),
      okType: 'danger',
      onOk: async () => {
        try {
          const response = await fetch(`/api/cluster/hyperpod-karpenter/nodeclaim/${nodeClaimName}`, { method: 'DELETE' });
          const result = await response.json();
          if (result.success) {
            message.success(result.message);
            handleOpenNodeClaimModal(nodeClaimModalGroup); // refresh
          } else {
            message.error(result.error);
          }
        } catch (error) {
          message.error(t('nodeGroups.hyperpodKarpenter.deleteNodeClaimFailed'));
        }
      }
    });
  };

  const handleAddInstanceGroup = async () => {
    try {
      setAddInstanceGroupLoading(true);
      const values = await instanceGroupForm.validateFields();

      await dispatch(addInstanceGroup(values)).unwrap();

      message.success(t('nodeGroups.instanceGroups.addStarted'));
      // 成功后关闭Modal并重置表单
      setAddInstanceGroupModalVisible(false);
      instanceGroupForm.resetFields();

    } catch (error) {
      console.error('Error adding instance group:', error);
      message.error(t('nodeGroups.instanceGroups.addFailed', { error: String(error) }));
    } finally {
      setAddInstanceGroupLoading(false);
    }
  };

  const handleCreateHyperPod = async () => {
    try {
      const values = await hyperPodForm.validateFields();

      // 立即关闭Modal
      setCreateHyperPodModalVisible(false);
      hyperPodForm.resetFields();

      await dispatch(createHyperPod({ userConfig: values })).unwrap();
      
      // 立即获取完整的创建状态，避免显示空字段
      await dispatch(checkHyperPodCreationStatus());
      
      message.info(t('nodeGroups.instanceGroups.createStarted'));
    } catch (error) {
      message.error(t('nodeGroups.instanceGroups.createFailed', { error: String(error) }));
      // 失败原因、或者另一个请求正在创建的状态，都以后端记录为准
      dispatch(checkHyperPodCreationStatus());
    }
  };

  const handleDismissCreationFailure = async () => {
    await fetch(`/api/cluster/creating-hyperpod-clusters/${activeCluster}`, { method: 'DELETE' });
    dispatch(checkHyperPodCreationStatus());
  };

  const handleScale = (record, type) => {
    setScaleTarget({ ...record, type });

    if (type === 'eks') {
      form.setFieldsValue({
        minSize: record.scalingConfig.minSize,
        maxSize: record.scalingConfig.maxSize,
        desiredSize: record.scalingConfig.desiredSize
      });
    } else {
      form.setFieldsValue({
        targetCount: record.targetCount
      });
    }

    setScaleModalVisible(true);
  };

  const handleScaleSubmit = async () => {
    if (scaleLoading) return; // 防止重复点击

    try {
      setScaleLoading(true);
      const values = await form.validateFields();

      if (scaleTarget.type === 'eks') {
        await dispatch(scaleNodeGroup({
          name: scaleTarget.name,
          count: values.desiredSize,
          minSize: values.minSize,
          maxSize: values.maxSize
        })).unwrap();
      } else {
        const response = await fetch(`/api/cluster/hyperpod/instances/${scaleTarget.name}/scale`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(values)
        });

        if (!response.ok) {
          const error = await response.json();
          throw new Error(error.error || error.message || t('common.error.unknown'));
        }
      }

      message.success(scaleTarget.type === 'eks' ? t('nodeGroups.scale.successEks') : t('nodeGroups.scale.successHyperPod'));
      setScaleModalVisible(false);
      form.resetFields();
      dispatch(fetchNodeGroups());

    } catch (error) {
      console.error('Error updating scaling:', error);
      message.error(t('nodeGroups.scale.failed', { error: error.message || t('common.error.unknown') }));
    } finally {
      setScaleLoading(false);
    }
  };

  const handleDeleteInstanceGroup = async (record) => {
    Modal.confirm({
      title: t('nodeGroups.deleteInstanceGroup.title'),
      content: t('nodeGroups.deleteInstanceGroup.content', { name: record.name }),
      okText: t('common.action.delete'),
      okType: 'danger',
      cancelText: t('common.action.cancel'),
      onOk: async () => {
        try {
          setDeleteLoading(true);
          setDeleteTarget(record.name);

          const response = await fetch('/api/cluster/hyperpod/delete-instance-group', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ instanceGroupName: record.name })
          });

          if (response.ok) {
            message.success(t('nodeGroups.deleteInstanceGroup.started', { name: record.name }));
            dispatch(fetchNodeGroups());
          } else {
            const error = await response.json();
            message.error(t('nodeGroups.deleteInstanceGroup.failed', { error: error.error || error.message || t('common.error.unknown') }));
          }
        } catch (error) {
          console.error('Error deleting instance group:', error);
          message.error(t('nodeGroups.deleteInstanceGroup.error', { error: error.message || t('common.error.unknown') }));
        } finally {
          setDeleteLoading(false);
          setDeleteTarget(null);
        }
      }
    });
  };

  const handleUpdateSoftware = (record) => confirmByName({
    title: t('nodeGroups.instanceGroups.updateSoftwareTitle'),
    content: t('nodeGroups.instanceGroups.updateSoftwareWarning'),
    name: record.clusterName,
    okText: t('nodeGroups.instanceGroups.updateSoftware'),
    onOk: () => updateSoftware(record),
  });

  const updateSoftware = async (record) => {
    try {
      const response = await fetch('/api/cluster/hyperpod/update-software', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clusterArn: record.clusterArn })
      });

      if (response.ok) {
        message.success(t('nodeGroups.instanceGroups.updateSoftwareStarted'));
        dispatch(fetchNodeGroups());
      } else {
        const error = await response.json();
        message.error(t('nodeGroups.instanceGroups.updateSoftwareFailed', { error: error.error || error.message || t('common.error.unknown') }));
      }
    } catch (error) {
      console.error('Error in handleUpdateSoftware:', error);
      message.error(t('nodeGroups.instanceGroups.updateSoftwareError', { error: error.message || t('common.error.unknown') }));
    }
  };

  const handleDeleteEksNodeGroup = async (nodeGroupName) => {
    Modal.confirm({
      title: t('nodeGroups.eksDelete.title'),
      content: t('nodeGroups.eksDelete.content', { name: nodeGroupName }),
      okText: t('nodeGroups.eksDelete.ok'),
      okType: 'danger',
      cancelText: t('common.action.cancel'),
      onOk: async () => {
        try {
          setEksDeleteLoading(true);
          setEksDeleteTarget(nodeGroupName);

          await dispatch(deleteNodeGroup(nodeGroupName)).unwrap();
          message.success(t('nodeGroups.eksDelete.started', { name: nodeGroupName }));

        } catch (error) {
          message.error(t('nodeGroups.eksDelete.failed', { error: String(error) }));
        } finally {
          setEksDeleteLoading(false);
          setEksDeleteTarget(null);
        }
      }
    });
  };

  // 统一的完整刷新函数（包含必需的创建状态恢复） - fixed useCallback import
  const handleCompleteRefresh = useCallback(async () => {
    try {
      // 并行执行节点组刷新、创建状态恢复和Karpenter状态刷新
      await Promise.all([
        dispatch(fetchNodeGroups()),
        dispatch(checkHyperPodCreationStatus()), // 必需：恢复创建状态显示
        fetchHyperPodKarpenterStatus(),
        fetchHyperPodKarpenterResources(),
        // fetchSubnets() // 注释：加载所有子网 - 数据未被使用，节省 ~4.6s (2026-02-26)
        fetch('/api/config/instance-type-options').then(r => r.json()).then(d => { if (d.success) setInstanceTypeOptions(d.instanceTypes); }),
      ]);
    } catch (error) {
      console.error('Error in complete refresh:', error);
    }
  }, [
    dispatch,
    fetchHyperPodKarpenterStatus,
    fetchHyperPodKarpenterResources,
  ]);

  // 注册到操作刷新管理器（响应 WebSocket 广播）
  // 原先这里还有一份到 globalRefreshManager 的重复订阅（componentId 为
  // 'node-group-manager-redux'），该管理器已于 2026-09-20 移除，重复订阅一并删除。
  useEffect(() => {
    const componentId = 'nodegroup-manager';
    
    return operationRefreshManager.subscribe(componentId, handleCompleteRefresh);
  }, [handleCompleteRefresh]);

  // Initial data loading
  // 使用 ref 来跟踪是否已经执行过初始加载
  const hasInitiallyLoaded = useRef(false);

  // 初始加载 - 只在组件挂载时执行一次
  useEffect(() => {
    if (!hasInitiallyLoaded.current) {
      hasInitiallyLoaded.current = true;
      handleCompleteRefresh();
    }
  }, []); // 完全空的依赖数组

  // 加载 EFA-only 支持机型白名单（静态 config，加载一次即可）
  useEffect(() => {
    fetch('/api/config/efa-only-instance-types')
      .then(r => r.json())
      .then(d => {
        if (d && d.success && Array.isArray(d.instanceTypes)) {
          setEfaOnlyTypes(d.instanceTypes);
        }
      })
      .catch(err => console.warn('Failed to load efa-only instance types:', err));
  }, []);

  // 机型变为不支持时，清掉残留的 efaOnly 值，避免提交时把 efa-only 发给非法机型
  useEffect(() => {
    if (!efaOnlyEligible && instanceGroupForm.getFieldValue('efaOnly')) {
      instanceGroupForm.setFieldsValue({ efaOnly: false });
    }
  }, [efaOnlyEligible, instanceGroupForm]);

  // 打开 Add Instance Group 弹窗时拉取当前 VPC 的 private subnet
  useEffect(() => {
    if (addInstanceGroupModalVisible) {
      fetchPrivateSubnets();
    }
  }, [addInstanceGroupModalVisible, fetchPrivateSubnets]);

  // 0 个 private subnet 时留空走自动创建；1 个时自动选中；多个时保留用户的有效选择。
  useEffect(() => {
    const currentSubnetId = instanceGroupForm.getFieldValue('subnetId');

    if (!addIgAz || addIgNewSubnet) {
      if (currentSubnetId) {
        instanceGroupForm.setFieldsValue({ subnetId: undefined });
      }
      return;
    }

    const selection = getInstanceGroupSubnetSelection(privateSubnets, addIgAz);
    if (selection.autoSelectedSubnetId) {
      if (currentSubnetId !== selection.autoSelectedSubnetId) {
        instanceGroupForm.setFieldsValue({ subnetId: selection.autoSelectedSubnetId });
      }
    } else if (currentSubnetId && !selection.matchingSubnets.some(subnet => subnet.subnetId === currentSubnetId)) {
      instanceGroupForm.setFieldsValue({ subnetId: undefined });
    }
  }, [addIgAz, addIgNewSubnet, privateSubnets, instanceGroupForm]);

  // Response to external triggers
  useEffect(() => {
    if (refreshTrigger > 0) {
      handleCompleteRefresh(); // 使用完整刷新链路
    }
  }, [refreshTrigger, handleCompleteRefresh]);

  // Response to activeCluster changes
  useEffect(() => {
    if (activeCluster) {
      handleCompleteRefresh(); // 使用完整刷新链路

      // Reset operation statuses
      dispatch(clearHyperPodCreationStatus());
      dispatch(clearNodeGroupOperationStatus());
    }
  }, [activeCluster, handleCompleteRefresh, dispatch]);


  const renderEKSActions = (record) => (
    <Space>
      <Button
        size="small"
        icon={<EditOutlined />}
        onClick={() => handleScale(record, 'eks')}
      >
        {t('common.action.scale')}
      </Button>
      <Button
        size="small"
        danger
        icon={<DeleteOutlined />}
        loading={eksDeleteLoading && eksDeleteTarget === record.name}
        onClick={() => handleDeleteEksNodeGroup(record.name)}
      >
        {t('common.action.delete')}
      </Button>
    </Space>
  );

  const renderHyperPodActions = (record) => (
    <Space>
      <Button
        size="small"
        icon={<EditOutlined />}
        onClick={() => handleScale(record, 'hyperpod')}
        disabled={clusterInfo.isTerraform}
        title={clusterInfo.isTerraform ? t('nodeGroups.instanceGroups.managedByTerraform') : ""}
      >
        {t('common.action.scale')}
      </Button>
      <Button
        size="small"
        icon={<DeleteOutlined />}
        danger
        loading={deleteLoading && deleteTarget === record.name}
        onClick={() => handleDeleteInstanceGroup(record)}
        disabled={clusterInfo.isTerraform}
        title={clusterInfo.isTerraform ? t('nodeGroups.instanceGroups.managedByTerraform') : ""}
      >
        {t('common.action.delete')}
      </Button>
    </Space>
  );

  // 渲染HyperPod集群级操作按钮
  const renderHyperPodClusterActions = () => {
    // 只有当HyperPod存在且不在创建中时才显示集群级操作
    if (hyperPodGroups.length === 0 || hyperPodCreating) return null;

    // 获取第一个Instance Group的集群信息（所有Instance Group属于同一个集群）
    const clusterInfo = hyperPodGroups[0];

    return (
      <div style={{ marginBottom: '16px', padding: '12px', backgroundColor: 'var(--theme-bg-subtle)', border: '1px solid var(--theme-border)', borderRadius: '6px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <Text strong>{t('nodeGroups.instanceGroups.clusterName', { name: clusterInfo.clusterName })}</Text>
          </div>
          <Space>
            <Button
              icon={<ToolOutlined />}
              onClick={() => handleUpdateSoftware(clusterInfo)}
            >
              {t('nodeGroups.instanceGroups.updateSoftware')}
            </Button>
          </Space>
        </div>
      </div>
    );
  };

  const eksColumns = buildEksColumns({ t, renderEKSActions });

  const hyperPodColumns = buildHyperPodColumns({
    t,
    renderHyperPodActions,
    hyperpodKarpenterResources,
  });

  return (
    <div style={{ height: '100%' }}>
      {/* Refresh按钮已移除：Cluster Information的刷新按钮通过refreshTrigger已覆盖此功能
      <div style={{ marginBottom: '16px', textAlign: 'right' }}>
        <Button
          icon={<ReloadOutlined />}
          onClick={handleCompleteRefresh}
          loading={loading}
          size="small"
        >
          Refresh Node Groups
        </Button>
      </div>
      */}

      <LoadErrorAlert title={t('nodeGroups.instanceGroups.loadFailed')} error={loadError} />

      {/* HyperPod Instance Groups - 通过配置控制显示 */}
      {clusterConfig.hyperpodInstanceGroups !== 'off' && (
      <Card
        title={t('nodeGroups.instanceGroups.title')}
        style={{ marginBottom: '16px' }}
        size="small"
        extra={
          <Space>
            <Button
              type="default"
              icon={<PlusOutlined />}
              size="small"
              onClick={() => {
                setAddInstanceGroupModalVisible(true);
                fetchClusterInfo(); // 确保获取最新信息
              }}
              disabled={
                hyperPodCreating ||  // 创建中时禁用
                !!hyperPodDeletionStatus ||  // 删除中时禁用
                hyperPodGroups.length === 0 ||   // 没有HyperPod时禁用
                clusterInfo.isTerraform ||   // Terraform 管理时禁用
                addInstanceGroupLoading      // 添加中时禁用
              }
              loading={addInstanceGroupLoading}
              title={
                clusterInfo.isTerraform
                  ? t('nodeGroups.instanceGroups.managedByTerraform')
                  : hyperPodCreating
                  ? t('nodeGroups.instanceGroups.creationInProgress')
                  : hyperPodDeletionStatus
                    ? t('nodeGroups.instanceGroups.deletionInProgress')
                    : loadError
                      ? t('nodeGroups.instanceGroups.loadFailed')
                      : hyperPodGroups.length === 0
                        ? t('nodeGroups.instanceGroups.noCluster')
                        : addInstanceGroupLoading
                          ? t('nodeGroups.instanceGroups.adding')
                          : t('nodeGroups.instanceGroups.addTooltip')
              }
            >
              {t('nodeGroups.instanceGroups.add')}
            </Button>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              size="small"
              onClick={() => {
                setCreateHyperPodModalVisible(true);
                fetchClusterInfo(); // 确保获取最新信息
              }}
              disabled={
                hyperPodCreating ||  // 创建中时禁用
                !!hyperPodDeletionStatus ||  // 删除中时禁用
                !!loadError ||               // 列表没拉到时，不知道集群里有没有 HyperPod
                hyperPodGroups.length > 0    // 已存在HyperPod时禁用
              }
              loading={hyperPodCreationStatus === 'creating'}
              title={
                hyperPodCreating
                  ? t('nodeGroups.instanceGroups.creationInProgress')
                  : hyperPodDeletionStatus
                    ? t('nodeGroups.instanceGroups.deletionInProgress')
                    : loadError
                      ? t('nodeGroups.instanceGroups.loadFailed')
                      : hyperPodGroups.length > 0
                        ? t('nodeGroups.instanceGroups.alreadyExists')
                        : t('nodeGroups.instanceGroups.createTooltip')
              }
            >
              {t('nodeGroups.instanceGroups.createHyperPod')}
            </Button>
            {/* Delete HyperPod 按钮已隐藏 (2025-12-03) - 后端 API 仍保留: DELETE /api/cluster/:clusterTag/hyperpod */}
            {/* {hyperPodGroups.length > 0 && (() => {
              const isImportedWithHyperPod = cluster?.type === 'imported' && cluster?.hasHyperPod;
              return (
                <Button
                  type="default"
                  danger
                  size="small"
                  loading={hyperPodDeletionStatus === 'deleting'}
                  onClick={handleDeleteHyperPod}
                  disabled={
                    !!hyperPodCreationStatus ||
                    !!hyperPodDeletionStatus ||
                    isImportedWithHyperPod
                  }
                  title={
                    isImportedWithHyperPod
                      ? "Cannot delete HyperPod cluster from imported EKS+HyperPod setup"
                      : "Delete HyperPod cluster and all instance groups"
                  }
                >
                  Delete HyperPod
                </Button>
              );
            })()} */}
          </Space>
        }
      >
        {hyperPodCreationFailed && (
          <Alert
            type="error"
            showIcon
            closable
            onClose={handleDismissCreationFailure}
            style={{ marginBottom: '16px' }}
            message={hyperPodCreationStatus.phase === 'DELETE_FAILED'
              ? t('nodeGroups.instanceGroups.deletionFailedTitle')
              : t('nodeGroups.instanceGroups.creationFailedTitle')}
            description={
              <>
                <div style={{ overflowWrap: 'anywhere' }}>{hyperPodCreationStatus.error}</div>
                <div>
                  {hyperPodCreationStatus.phase === 'DELETE_FAILED'
                    ? t('nodeGroups.instanceGroups.deletionFailedHint')
                    : t('nodeGroups.instanceGroups.creationFailedHint')}
                </div>
              </>
            }
          />
        )}
        {hyperPodCreating && typeof hyperPodCreationStatus === 'object' && hyperPodCreationStatus.stackName && (
          <div style={{ marginBottom: '16px', padding: '12px', backgroundColor: 'var(--theme-success-bg)', border: '1px solid var(--theme-success-border)', borderRadius: '6px' }}>
            <Space>
              <Tag color="processing">{t('nodeGroups.instanceGroups.creating')}</Tag>
              <span>{t('nodeGroups.instanceGroups.clusterName', { name: hyperPodCreationStatus.stackName })}</span>
              <span>{t('nodeGroups.instanceGroups.phase', { phase: hyperPodCreationStatus.phase })}</span>
              <span>{t('nodeGroups.instanceGroups.status', { status: hyperPodCreationStatus.cfStatus || hyperPodCreationStatus.status })}</span>
            </Space>
          </div>
        )}

        {/* HyperPod集群级操作 */}
        {renderHyperPodClusterActions()}

        {hyperPodGroups.length === 0 && !hyperPodCreationStatus && !loadError && (
          <div style={{ marginBottom: '16px', padding: '12px', backgroundColor: 'var(--theme-warning-bg)', border: '1px solid var(--theme-warning-border)', borderRadius: '6px' }}>
            <Space>
              <Tag color="orange">{t('nodeGroups.instanceGroups.notFound')}</Tag>
              <span>{t('nodeGroups.instanceGroups.notFoundInEks')}</span>
            </Space>
          </div>
        )}
        {(() => {
          const activeGroups = hyperPodGroups.filter(g => Number(g.currentCount) > 0 || Number(g.targetCount) > 0);
          const emptyGroups = hyperPodGroups.filter(g => !Number(g.currentCount) && !Number(g.targetCount));
          return (
            <>
              {(activeGroups.length > 0 || emptyGroups.length === 0) && (
                <Table
                  columns={hyperPodColumns}
                  dataSource={activeGroups}
                  rowKey="name"
                  loading={loading}
                  size="small"
                  pagination={false}
                  locale={{ emptyText: loadError ? t('nodeGroups.instanceGroups.loadFailed') : t('nodeGroups.instanceGroups.empty') }}
                  style={{ minHeight: activeGroups.length === 0 ? '60px' : 'auto' }}
                />
              )}
              {emptyGroups.length > 0 && (
                <>
                  <div
                    style={{ padding: '6px 8px', cursor: 'pointer', fontSize: 12, color: 'var(--theme-text-muted)', userSelect: 'none' }}
                    onClick={() => setShowInactiveGroups(v => !v)}
                  >
                    {showInactiveGroups ? <DownOutlined style={{ fontSize: 10, marginRight: 6 }} /> : <RightOutlined style={{ fontSize: 10, marginRight: 6 }} />}
                    {t('nodeGroups.instanceGroups.inactive', { n: emptyGroups.length })}
                  </div>
                  {showInactiveGroups && (
                    <Table
                      columns={hyperPodColumns}
                      dataSource={emptyGroups}
                      rowKey="name"
                      size="small"
                      pagination={false}
                      showHeader={false}
                    />
                  )}
                </>
              )}
            </>
          );
        })()}
      </Card>
      )}

      {/* HyperPod Karpenter Resources - 通过配置控制显示 */}
      {clusterConfig.hyperpodKarpenter !== 'off' && (
      <Card
        title={t('nodeGroups.hyperpodKarpenter.title')}
        size="small"
        style={{ marginTop: 16, marginBottom: 16 }}
        extra={
          <Space>
            <Button
              type="default"
              size="small"
              icon={<PlusOutlined />}
              disabled={!hyperpodKarpenterStatus.installed || hyperPodGroups.length === 0}
              onClick={() => setHyperpodKarpenterResourceModalVisible(true)}
              title={hyperpodKarpenterStatus.installed === false ? t('nodeGroups.hyperpodKarpenter.enableFirst') : t('nodeGroups.hyperpodKarpenter.addResourceTitle')}
            >
              {t('nodeGroups.hyperpodKarpenter.addResource')}
            </Button>
          </Space>
        }
      >
        <LoadErrorAlert error={hyperpodKarpenterStatus.error || hyperpodKarpenterResources.error} />
        <Table
          dataSource={hyperpodKarpenterResources.nodePools}
          columns={[
            {
              title: 'NodePool',
              dataIndex: 'name',
              key: 'name',
              render: (text) => <Text strong>{text}</Text>
            },
            {
              title: 'HyperpodNodeClass',
              dataIndex: 'nodeClassRef',
              key: 'nodeClassRef',
              render: (text) => <Text>{text}</Text>
            },
            {
              title: t('common.field.status'),
              dataIndex: 'status',
              key: 'status',
              // 删除要等节点排空，期间 NodePool 仍在列表里
              render: (status, record) => (record.deleting
                ? <Tag color="processing">{t('nodeGroups.hyperpodKarpenter.deleting')}</Tag>
                : <Tag color={status === 'Ready' ? 'success' : 'default'}>{status}</Tag>)
            },
            {
              title: t('nodeGroups.hyperpodKarpenter.instanceGroup'),
              dataIndex: 'nodeClassRef',
              key: 'instanceGroup',
              render: (nodeClassRef) => {
                const nodeClass = hyperpodKarpenterResources.nodeClasses.find(nc => nc.name === nodeClassRef);
                return nodeClass && nodeClass.instanceGroups.length > 0 ? (
                  <Text>{nodeClass.instanceGroups.join(', ')}</Text>
                ) : '-';
              }
            },
            {
              title: t('nodeGroups.columns.instanceTypes'),
              dataIndex: 'nodeClassRef',
              key: 'instanceTypes',
              render: (nodeClassRef) => {
                const nodeClass = hyperpodKarpenterResources.nodeClasses.find(nc => nc.name === nodeClassRef);
                if (!nodeClass || nodeClass.instanceTypes.length === 0) return '-';
                return <Text>{nodeClass.instanceTypes.join(', ')}</Text>;
              }
            },
            {
              title: t('nodeGroups.columns.capacityType'),
              dataIndex: 'nodeClassRef',
              key: 'capacityType',
              render: (nodeClassRef) => {
                const nodeClass = hyperpodKarpenterResources.nodeClasses.find(nc => nc.name === nodeClassRef);
                if (!nodeClass) return '-';
                const capacityType = nodeClass.capacityType;
                return (
                  <Tag color={capacityType === 'on-demand' ? 'green' : 'orange'}>
                    {capacityType === 'on-demand' ? 'OD' : 'Spot'}
                  </Tag>
                );
              }
            },
            {
              title: t('common.field.actions'),
              key: 'actions',
              width: 160,
              render: (_, record) => {
                const nodeClass = hyperpodKarpenterResources.nodeClasses.find(nc => nc.name === record.nodeClassRef);
                const igName = nodeClass?.instanceGroups?.[0];
                return (
                <Space>
                  {igName && (
                    <Button size="small" icon={<SettingOutlined />} onClick={() => handleOpenNodeClaimModal(igName)}>
                      {t('nodeGroups.hyperpodKarpenter.manage')}
                    </Button>
                  )}
                  <Button
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    loading={deletingNodePool === record.name}
                    disabled={deletingNodePool !== null || record.deleting}
                    onClick={() => handleDeleteNodePool(record.name)}
                  >
                    {t('common.action.delete')}
                  </Button>
                </Space>
                );
              }
            }
          ]}
          rowKey="name"
          size="small"
          pagination={false}
          loading={hyperpodKarpenterLoading}
          locale={{ emptyText: t('nodeGroups.hyperpodKarpenter.empty') }}
          style={{ minHeight: hyperpodKarpenterResources.nodePools.length === 0 ? '60px' : 'auto' }}
        />
      </Card>
      )}




      <Modal
        title={scaleTarget?.type === 'eks'
          ? t('nodeGroups.scale.titleEks', { name: scaleTarget?.name })
          : t('nodeGroups.scale.titleHyperPod', { name: scaleTarget?.name })}
        open={scaleModalVisible}
        onOk={handleScaleSubmit}
        onCancel={() => {
          if (scaleLoading) return; // 防止loading时关闭
          setScaleModalVisible(false);
          form.resetFields();
        }}
        okText={t('common.action.update')}
        confirmLoading={scaleLoading}
        cancelButtonProps={{ disabled: scaleLoading }}
      >
        <Form form={form} layout="vertical">
          {scaleTarget?.type === 'eks' ? (
            <>
              <Form.Item
                name="minSize"
                label={t('nodeGroups.scale.minSize')}
                rules={[{ required: true, message: t('nodeGroups.scale.minSizeRequired') }]}
              >
                <InputNumber min={0} max={100} style={{ width: '100%' }} />
              </Form.Item>
              <Form.Item
                name="maxSize"
                label={t('nodeGroups.scale.maxSize')}
                rules={[{ required: true, message: t('nodeGroups.scale.maxSizeRequired') }]}
              >
                <InputNumber min={1} max={100} style={{ width: '100%' }} />
              </Form.Item>
              <Form.Item
                name="desiredSize"
                label={t('nodeGroups.scale.desiredSize')}
                rules={[{ required: true, message: t('nodeGroups.scale.desiredSizeRequired') }]}
              >
                <InputNumber min={0} max={100} style={{ width: '100%' }} />
              </Form.Item>
            </>
          ) : (
            <Form.Item
              name="targetCount"
              label={t('nodeGroups.scale.targetCount')}
              rules={[{ required: true, message: t('nodeGroups.scale.targetCountRequired') }]}
            >
              <InputNumber min={0} max={100} style={{ width: '100%' }} />
            </Form.Item>
          )}
        </Form>
      </Modal>

      <Modal
        title={t('nodeGroups.createHyperPod.title')}
        open={createHyperPodModalVisible}
        onOk={handleCreateHyperPod}
        onCancel={() => {
          setCreateHyperPodModalVisible(false);
          hyperPodForm.resetFields();
        }}
        okText={t('common.action.create')}
        width={700}
      >
        <Form form={hyperPodForm} layout="vertical">
          <div style={{ display: 'flex', gap: '16px' }}>
            <Form.Item
              label={t('nodeGroups.createHyperPod.eksClusterName')}
              style={{ flex: 1 }}
            >
              <Input value={clusterInfo.eksClusterName} disabled />
            </Form.Item>

            <Form.Item
              label={t('common.field.region')}
              style={{ flex: 1 }}
            >
              <Input value={clusterInfo.region} disabled />
            </Form.Item>
          </div>

          <Form.Item
            name="initInstanceGroupTag"
            label={t('nodeGroups.createHyperPod.igTag')}
            rules={[{ required: true, message: t('nodeGroups.createHyperPod.igTagRequired') }]}
            extra={t('nodeGroups.createHyperPod.igTagHelp')}
          >
            <Input placeholder="my-ig" />
          </Form.Item>

          <Form.Item
            name="AcceleratedInstanceType"
            label={t('common.field.instanceType')}
            initialValue="ml.g5.8xlarge"
            rules={[{ required: true, message: t('nodeGroups.form.instanceTypeRequired') }]}
          >
            <AutoComplete
              placeholder={t('nodeGroups.form.instanceTypePlaceholder')}
              options={instanceTypeOptions.map(t => ({ value: t, label: t }))}
              filterOption={(inputValue, option) =>
                option.value.toLowerCase().indexOf(inputValue.toLowerCase()) !== -1
              }
            />
          </Form.Item>

          <div style={{ display: 'flex', gap: '16px' }}>
            <Form.Item
              name="AcceleratedInstanceCount"
              label={t('nodeGroups.form.instanceCount')}
              initialValue={1}
              rules={[{ required: true, message: t('nodeGroups.form.instanceCountRequired') }]}
              style={{ flex: 1 }}
            >
              <InputNumber min={1} max={100} style={{ width: '100%' }} />
            </Form.Item>

            <Form.Item
              name="AcceleratedEBSVolumeSize"
              label={t('nodeGroups.form.ebsVolumeSize')}
              initialValue={500}
              rules={[{ required: true, message: t('nodeGroups.createHyperPod.ebsVolumeSizeRequired') }]}
              style={{ flex: 1 }}
            >
              <InputNumber min={100} max={10000} style={{ width: '100%' }} />
            </Form.Item>
          </div>

          <Form.Item
            name="availabilityZone"
            label={t('nodeGroups.form.availabilityZone')}
            rules={[{ required: true, message: t('nodeGroups.form.azRequired') }]}
          >
            <Select placeholder={t('nodeGroups.form.azPlaceholder')}>
              {availabilityZones.map(zone => (
                <Select.Option key={zone.ZoneName} value={zone.ZoneName}>
                  {zone.ZoneName} ({zone.ZoneId})
                </Select.Option>
              ))}
            </Select>
          </Form.Item>

          <Form.Item
            name="AcceleratedTrainingPlanArn"
            label={t('nodeGroups.createHyperPod.trainingPlanArn')}
            extra={t('nodeGroups.createHyperPod.trainingPlanHelp')}
          >
            <Input placeholder="arn:aws:sagemaker:region:account:training-plan/..." />
          </Form.Item>

          <Divider style={{ margin: '16px 0 8px 0' }} />
          
          <details style={{ marginBottom: 8 }}>
            <summary style={{ cursor: 'pointer', color: 'var(--theme-text-muted)', marginBottom: 8 }}>
              {t('nodeGroups.createHyperPod.computeSubnetId')}
            </summary>
            <Form.Item
              name="computeSubnetId"
              style={{ marginTop: 8, marginBottom: 0 }}
            >
              <Input placeholder="subnet-0123456789abcdef0" />
            </Form.Item>
          </details>
        </Form>
      </Modal>

      <Modal
        title={t('nodeGroups.instanceGroups.add')}
        open={addInstanceGroupModalVisible}
        onOk={handleAddInstanceGroup}
        onCancel={() => {
          if (addInstanceGroupLoading) return; // 防止loading时关闭
          setAddInstanceGroupModalVisible(false);
          instanceGroupForm.resetFields();
        }}
        okText={t('nodeGroups.instanceGroups.add')}
        confirmLoading={addInstanceGroupLoading}
        cancelButtonProps={{ disabled: addInstanceGroupLoading }}
        okButtonProps={{
          disabled: !addIgNewSubnet && (privateSubnetsLoading || !!privateSubnetsError)
        }}
        width={700}
      >
        <Form form={instanceGroupForm} layout="vertical">
          <Form.Item
            name="instanceGroupName"
            label={t('nodeGroups.columns.instanceGroupName')}
            rules={[{ required: true, message: t('nodeGroups.addInstanceGroup.nameRequired') }]}
            extra={t('nodeGroups.addInstanceGroup.nameHelp')}
          >
            <Input placeholder="compute-group-new" />
          </Form.Item>

          <div style={{ display: 'flex', gap: '16px' }}>
            <Form.Item
              name="instanceType"
              label={t('common.field.instanceType')}
              rules={[{ required: true, message: t('nodeGroups.form.instanceTypeRequired') }]}
              style={{ flex: 1 }}
            >
              <AutoComplete
                placeholder={t('nodeGroups.form.instanceTypePlaceholder')}
                options={instanceTypeOptions.map(t => ({ value: t, label: t }))}
                filterOption={(inputValue, option) =>
                  option.value.toLowerCase().indexOf(inputValue.toLowerCase()) !== -1
                }
              />
            </Form.Item>

            <Form.Item
              name="instanceCount"
              label={t('nodeGroups.form.instanceCount')}
              initialValue={1}
              rules={[{ required: true, message: t('nodeGroups.form.instanceCountRequired') }]}
              style={{ flex: 1 }}
            >
              <InputNumber min={0} max={100} style={{ width: '100%' }} />
            </Form.Item>
          </div>

          <Form.Item
            name="availabilityZone"
            label={t('nodeGroups.form.availabilityZone')}
            rules={[{ required: true, message: t('nodeGroups.form.azRequired') }]}
          >
            <Select placeholder={t('nodeGroups.form.azPlaceholder')} loading={!availabilityZones.length}>
              {availabilityZones.map(az => (
                <Select.Option key={az.ZoneName} value={az.ZoneName}>
                  {az.ZoneName} ({az.ZoneId})
                </Select.Option>
              ))}
            </Select>
          </Form.Item>

          <Form.Item
            name="volumeSize"
            label={t('nodeGroups.form.ebsVolumeSize')}
            initialValue={300}
            rules={[{ required: true, message: t('nodeGroups.addInstanceGroup.volumeSizeRequired') }]}
            extra={t('nodeGroups.addInstanceGroup.volumeSizeHelp')}
          >
            <InputNumber min={100} max={16000} style={{ width: '100%' }} />
          </Form.Item>

          <Form.Item
            name="isSpot"
            label={t('nodeGroups.addInstanceGroup.useSpot')}
            valuePropName="checked"
          >
            <Switch />
          </Form.Item>

          <Form.Item
            name="trainingPlanArn"
            label={t('nodeGroups.addInstanceGroup.trainingPlanArn')}
            extra={t('nodeGroups.addInstanceGroup.trainingPlanHelp')}
          >
            <Input placeholder="arn:aws:sagemaker:region:account:training-plan/..." />
          </Form.Item>

          {/* EFA-only：仅当所选机型支持（多网卡 EFA 机型）时才显示。创建时定死、不可变。 */}
          {efaOnlyEligible && (
            <details style={{ marginBottom: 8 }}>
              <summary style={{ cursor: 'pointer', color: 'var(--theme-text-muted)', marginBottom: 8 }}>
                {t('nodeGroups.addInstanceGroup.advancedNetwork')}
              </summary>
              <Form.Item
                name="efaOnly"
                label={t('nodeGroups.addInstanceGroup.efaOnly')}
                valuePropName="checked"
                style={{ marginTop: 8, marginBottom: 0 }}
                extra={t('nodeGroups.addInstanceGroup.efaOnlyHelp')}
              >
                <Switch />
              </Form.Item>
            </details>
          )}

          <details style={{ marginBottom: 8 }}>
            <summary style={{ cursor: 'pointer', color: 'var(--theme-text-muted)', marginBottom: 8 }}>
              {t('nodeGroups.addInstanceGroup.newSubnetSection')}
            </summary>
            <Form.Item
              name="newSubnet"
              label={t('nodeGroups.addInstanceGroup.newSubnet')}
              valuePropName="checked"
              style={{ marginTop: 8, marginBottom: 0 }}
              extra={t('nodeGroups.addInstanceGroup.newSubnetHelp')}
            >
              <Switch />
            </Form.Item>
          </details>

          {!addIgNewSubnet && (
            <div style={{ marginBottom: 8 }}>
              {!addIgAz ? (
                <Alert
                  type="info"
                  showIcon
                  message={t('nodeGroups.addInstanceGroup.selectAzFirst')}
                />
              ) : privateSubnetsLoading ? (
                <div style={{ padding: '8px 0' }}>
                  <Spin size="small" /> <Text type="secondary">{t('nodeGroups.addInstanceGroup.loadingSubnets')}</Text>
                </div>
              ) : privateSubnetsError ? (
                <Alert
                  type="error"
                  showIcon
                  message={t('nodeGroups.addInstanceGroup.subnetsLoadFailed')}
                  description={privateSubnetsError}
                />
              ) : addIgSubnetSelection.matchingSubnets.length === 0 ? (
                <Alert
                  type="info"
                  showIcon
                  message={t('nodeGroups.addInstanceGroup.noPrivateSubnet', { az: addIgAz })}
                  description={t('nodeGroups.addInstanceGroup.sharedSubnetAuto', { az: addIgAz })}
                />
              ) : (
                <Form.Item
                  name="subnetId"
                  label={t('nodeGroups.addInstanceGroup.computeSubnet')}
                  rules={addIgSubnetSelection.requiresSelection
                    ? [{ required: true, message: t('nodeGroups.addInstanceGroup.subnetRequired') }]
                    : []}
                  extra={addIgSubnetSelection.requiresSelection
                    ? t('nodeGroups.addInstanceGroup.subnetMultiple')
                    : t('nodeGroups.addInstanceGroup.subnetSingle')}
                >
                  <Select
                    disabled={!addIgSubnetSelection.requiresSelection}
                    showSearch
                    optionFilterProp="label"
                    placeholder={t('nodeGroups.addInstanceGroup.subnetPlaceholder')}
                    options={addIgSubnetSelection.matchingSubnets.map(subnet => ({
                      value: subnet.subnetId,
                      label: `${subnet.name} — ${subnet.subnetId} (${subnet.cidrBlock})`
                    }))}
                  />
                </Form.Item>
              )}
            </div>
          )}
        </Form>
      </Modal>

      <Modal
        title={t('nodeGroups.eksCreate.title')}
        open={createEksNodeGroupModalVisible}
        onCancel={() => setCreateEksNodeGroupModalVisible(false)}
        footer={null}
        width={600}
      >
        <EksNodeGroupCreationPanel
          onCreated={() => {
            setCreateEksNodeGroupModalVisible(false);
            dispatch(fetchNodeGroups());
          }}
        />
      </Modal>

      {/* HyperPod Karpenter Resource Modal */}
      <Modal
        title={t('nodeGroups.hyperpodKarpenter.addResourceTitle')}
        open={hyperpodKarpenterResourceModalVisible}
        onOk={handleCreateHyperPodKarpenterResource}
        onCancel={() => {
          setHyperpodKarpenterResourceModalVisible(false);
          setSelectedInstanceGroups([]);
        }}
        confirmLoading={hyperpodKarpenterResourceCreating}
        width={600}
      >
        <div style={{ marginBottom: 16 }}>
          <Text>{t('nodeGroups.hyperpodKarpenter.selectGroups')}</Text>
          <br />
          <Text type="secondary" style={{ fontSize: 12 }}>{t('nodeGroups.hyperpodKarpenter.selectGroupsHelp')}</Text>
        </div>
        <Checkbox.Group
          value={selectedInstanceGroups}
          onChange={values => setSelectedInstanceGroups(values)}
          style={{ width: '100%' }}
        >
          <Space direction="vertical" style={{ width: '100%' }}>
            {hyperPodGroups.map(group => {
              const isManaged = hyperpodKarpenterResources.managedInstanceGroups?.includes(group.name);
              return (
                <Checkbox key={group.name} value={group.name} disabled={isManaged}>
                  <Space>
                    <Text strong>{group.name}</Text>
                    <Tag>{group.instanceType}</Tag>
                    <Tag color={group.capacityType === 'on-demand' ? 'green' : 'orange'}>
                      {group.capacityType === 'on-demand' ? 'OD' : 'Spot'}
                    </Tag>
                    <Text type="secondary">{t('nodeGroups.hyperpodKarpenter.nodeCount', { n: group.currentCount })}</Text>
                    {isManaged && <Tag color="blue">{t('nodeGroups.hyperpodKarpenter.managed')}</Tag>}
                  </Space>
                </Checkbox>
              );
            })}
          </Space>
        </Checkbox.Group>
        {hyperPodGroups.length === 0 && (
          <Text type="secondary">{t('nodeGroups.hyperpodKarpenter.noGroups')}</Text>
        )}
      </Modal>

      {/* NodeClaim Modal */}
      <Modal
        title={`NodeClaims — ${nodeClaimModalGroup || ''}`}
        open={nodeClaimModalVisible}
        onCancel={() => setNodeClaimModalVisible(false)}
        footer={null}
        width={900}
      >
        <Table
          dataSource={nodeClaims}
          loading={nodeClaimsLoading}
          rowKey="name"
          size="small"
          pagination={false}
          locale={{ emptyText: t('nodeGroups.hyperpodKarpenter.noNodeClaims') }}
          columns={[
            { title: 'NodeClaim', dataIndex: 'name', key: 'name', render: t => <Text strong>{t}</Text> },
            { title: t('common.field.node'), dataIndex: 'nodeName', key: 'nodeName' },
            { title: t('common.field.type'), dataIndex: 'instanceType', key: 'instanceType' },
            { title: t('nodeGroups.columns.az'), dataIndex: 'zone', key: 'zone' },
            { title: t('common.field.status'), key: 'status', render: (_, r) => (
              <Space>
                {r.deleting
                  ? <Tag color="processing">{t('nodeGroups.hyperpodKarpenter.deleting')}</Tag>
                  : <Tag color={r.ready ? 'success' : 'warning'}>{r.ready ? t('nodeGroups.hyperpodKarpenter.ready') : t('nodeGroups.hyperpodKarpenter.pending')}</Tag>}
                {r.drifted && <Tag color="orange">Drifted</Tag>}
              </Space>
            )},
            { title: t('common.field.actions'), key: 'actions', width: 140, render: (_, r) => (
              <Button size="small" danger icon={<DeleteOutlined />} disabled={r.deleting} onClick={() => handleDeleteNodeClaim(r.name)}>
                {t('nodeGroups.hyperpodKarpenter.drainOk')}
              </Button>
            )}
          ]}
        />
      </Modal>

    </div>
  );
};

export default NodeGroupManagerRedux;
