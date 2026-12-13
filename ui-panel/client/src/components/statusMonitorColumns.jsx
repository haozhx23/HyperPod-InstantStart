/**
 * Table column builders extracted from StatusMonitorRedux.js.
 *
 * Each builder receives the component-scoped callbacks/state it closes over and
 * returns the antd column array verbatim — behavior is identical to the inline
 * definitions, only the free variables are now explicit parameters. This keeps
 * the giant component focused on state/effects while the (large, static) column
 * markup lives here.
 *
 * buildDeploymentColumns carries one inference-operator release-sentinel block (a
 * single deployment-type icon/color case). That feature is public:true in both the
 * standard and .ec2 manifests, so its markers are clean-only (code always ships);
 * the sentinel lines ride along verbatim so the release tooling's bookkeeping is
 * preserved.
 *
 * Covered by StatusMonitorRedux.test.js, which seeds pod/service/rayjob/trainingjob/
 * deployment rows so these render functions actually execute under test.
 */
import React from 'react';
import { Space, Typography, Select, Tag, Badge, Tooltip, Button, Popconfirm } from 'antd';
import {
  ContainerOutlined, FileTextOutlined, InfoCircleOutlined, ApiOutlined, DeleteOutlined,
  LoadingOutlined, CheckCircleOutlined, ExclamationCircleOutlined, ClockCircleOutlined,
  ExperimentOutlined, SyncOutlined, CloseCircleOutlined,
  GlobalOutlined, LockOutlined, ThunderboltOutlined, CodeOutlined
} from '@ant-design/icons';
import i18n, { localeTag } from '../i18n';
import { getPodStatus, getPodStatusColor, getPodStatusIcon } from './podStatusHelpers';

const { Text } = Typography;
const { Option } = Select;

/**
 * Reusable, compact "Namespace" column shared by every Monitoring table.
 *
 * Two data shapes flow through these tables:
 *   - raw k8s objects   → namespace lives at metadata.namespace  (pass raw=true)
 *   - server-processed  → namespace is a top-level `namespace`    (pass raw=false)
 *
 * Rendered as a small blue Tag matching the other resource columns, and
 * given a fixed width so it plays well with the table-layout:fixed mode enabled by
 * each table's scroll.x.
 *
 * t is optional because components/hpi/endpoints/EndpointsTable.js calls this
 * without it; the default resolves in the current language at call time.
 */
export const buildNamespaceColumn = (raw = false, t = (...args) => i18n.t(...args)) => ({
  title: t('common.field.namespace'),
  dataIndex: raw ? ['metadata', 'namespace'] : 'namespace',
  key: 'namespace',
  width: 130,
  render: (ns) => <Tag color="blue">{ns || 'default'}</Tag>,
});

export const buildPodColumns = ({
  t,
  isPoolPod,
  assigningPods,
  handlePodAssign,
  businessServices,
  setLogModalPod,
  setDescribeModalPod,
}) => [
  {
    title: t('monitoring.pods.colName'),
    dataIndex: ['metadata', 'name'],
    key: 'name',
    render: (text) => (
      <Space>
        <ContainerOutlined />
        <span style={{ fontFamily: 'monospace', fontSize: '12px' }}>{text}</span>
      </Space>
    ),
    width: 300, // 设置固定宽度替代ellipsis
  },
  buildNamespaceColumn(true, t),
  {
    title: t('common.field.status'),
    key: 'status',
    width: 120,
    render: (_, pod) => {
      const status = getPodStatus(pod);
      return (
        <Tag
          color={getPodStatusColor(status)}
          icon={getPodStatusIcon(status)}
        >
          {status}
        </Tag>
      );
    },
  },
  {
    title: t('monitoring.pods.colBusiness'),
    key: 'business',
    width: 170,
    render: (_, pod) => {
      if (!isPoolPod(pod)) {
        return <Text type="secondary">{t('common.state.notAvailable')}</Text>;
      }

      const currentBusiness = pod.metadata.labels?.business || 'unassigned';
      const podName = pod.metadata.name;
      const isAssigning = assigningPods.has(podName);

      return (
        <Select
          value={currentBusiness}
          onChange={(value) => handlePodAssign(podName, value)}
          style={{ width: 140 }}
          size="small"
          loading={isAssigning}
          disabled={isAssigning}
        >
          <Option value="unassigned">
            <Text type="secondary">{t('monitoring.pods.unassigned')}</Text>
          </Option>
          {businessServices.map(service => (
            <Option key={service.businessTag} value={service.businessTag}>
              <Text>{service.displayName}</Text>
            </Option>
          ))}
        </Select>
      );
    },
  },
  {
    title: t('monitoring.pods.colReady'),
    key: 'ready',
    width: 80,
    render: (_, pod) => {
      const containerStatuses = pod.status?.containerStatuses || [];
      const readyCount = containerStatuses.filter(c => c.ready).length;
      const totalCount = containerStatuses.length;

      return (
        <Badge
          count={`${readyCount}/${totalCount}`}
          style={{
            backgroundColor: readyCount === totalCount ? '#52c41a' : '#faad14'
          }}
        />
      );
    },
  },
  {
    title: t('monitoring.pods.colRestarts'),
    key: 'restarts',
    width: 80,
    render: (_, pod) => {
      const containerStatuses = pod.status?.containerStatuses || [];
      const totalRestarts = containerStatuses.reduce((sum, c) => sum + (c.restartCount || 0), 0);

      return (
        <Badge
          count={totalRestarts}
          showZero={true}
          style={{
            backgroundColor: totalRestarts === 0 ? '#52c41a' : '#ff4d4f'
          }}
        />
      );
    },
  },
  {
    title: t('common.field.age'),
    key: 'age',
    width: 80,
    render: (_, pod) => {
      const creationTime = new Date(pod.metadata.creationTimestamp);
      const now = new Date();
      const ageMs = now - creationTime;
      const ageMinutes = Math.floor(ageMs / 60000);

      if (ageMinutes < 60) {
        return `${ageMinutes}m`;
      } else if (ageMinutes < 1440) {
        return `${Math.floor(ageMinutes / 60)}h`;
      } else {
        return `${Math.floor(ageMinutes / 1440)}d`;
      }
    },
  },
  {
    title: t('common.field.actions'),
    key: 'actions',
    width: 220,
    render: (_, pod) => {
      const podName = pod.metadata?.name;
      const namespace = pod.metadata?.namespace;
      const phase = pod.status?.phase;
      return (
        <Space size={0}>
          <Tooltip title={t('monitoring.pods.logsTooltip')}>
            <Button
              size="small"
              type="link"
              icon={<FileTextOutlined />}
              disabled={!phase || phase === 'Pending'}
              onClick={() => setLogModalPod({ name: podName, namespace })}
            >
              {t('common.action.logs')}
            </Button>
          </Tooltip>
          <Tooltip title={t('monitoring.pods.describeTooltip')}>
            <Button
              size="small"
              type="link"
              icon={<InfoCircleOutlined />}
              onClick={() => setDescribeModalPod({ name: podName, namespace })}
            >
              {t('common.action.describe')}
            </Button>
          </Tooltip>
        </Space>
      );
    },
  },
];

export const buildServiceColumns = ({
  t,
  getServicePodCount,
  handleServiceDelete,
  deletingServices,
}) => [
  {
    title: t('monitoring.services.colName'),
    dataIndex: ['metadata', 'name'],
    key: 'name',
    render: (text) => (
      <Space>
        <ApiOutlined />
        <span style={{ fontFamily: 'monospace', fontSize: '12px' }}>{text}</span>
      </Space>
    ),
    width: 300, // 设置固定宽度替代ellipsis
  },
  buildNamespaceColumn(true, t),
  {
    title: t('common.field.type'),
    dataIndex: ['spec', 'type'],
    key: 'type',
    width: 130,
    render: (type) => (
      <Tag color={type === 'LoadBalancer' ? 'blue' : 'default'}>
        {type}
      </Tag>
    ),
  },
  {
    title: 'Pods',
    key: 'pods',
    width: 80,
    render: (_, service) => {
      const podCount = getServicePodCount(service);
      return (
        <Badge
          count={podCount}
          style={{
            backgroundColor: podCount > 0 ? '#52c41a' : '#d9d9d9',
            color: podCount > 0 ? 'white' : '#666'
          }}
        />
      );
    },
  },
  {
    title: t('monitoring.services.colClusterIp'),
    dataIndex: ['spec', 'clusterIP'],
    key: 'clusterIP',
    width: 140,
    render: (ip) => <Text code>{ip}</Text>,
  },
  {
    title: t('monitoring.services.colExternalIp'),
    key: 'externalIP',
    width: 160,
    render: (_, service) => {
      const ingress = service.status?.loadBalancer?.ingress;
      if (ingress && ingress.length > 0) {
        const externalIP = ingress[0].hostname || ingress[0].ip;
        return <Text code>{externalIP}</Text>;
      }

      if (service.spec.type === 'LoadBalancer') {
        return <Text type="secondary">{t('monitoring.services.externalIpPending')}</Text>;
      }

      return <Text type="secondary">-</Text>;
    },
  },
  {
    title: t('monitoring.services.colPorts'),
    key: 'ports',
    width: 180,
    render: (_, service) => {
      const ports = service.spec?.ports || [];
      return (
        <Space wrap>
          {ports.map((port, index) => (
            <Tag key={index} color="geekblue">
              {port.port}:{port.targetPort}
            </Tag>
          ))}
        </Space>
      );
    },
  },
  {
    title: t('common.field.actions'),
    key: 'actions',
    width: 80,
    render: (_, service) => {
      // 系统Service不显示删除按钮
      const isSystemService = service.metadata.name === 'kubernetes' ||
        service.metadata.namespace === 'kube-system' ||
        service.metadata.labels?.['kubernetes.io/managed-by'];

      if (isSystemService) {
        return <Text type="secondary">{t('monitoring.services.systemService')}</Text>;
      }

      return (
        <Popconfirm
          title={t('monitoring.services.deleteTitle')}
          description={t('monitoring.services.deleteConfirm', { name: service.metadata.name })}
          onConfirm={() => handleServiceDelete(service.metadata.name)}
          okText={t('common.state.yes')}
          cancelText={t('common.state.no')}
          placement="left"
        >
          <Button
            type="primary"
            danger
            size="small"
            icon={<DeleteOutlined />}
            loading={deletingServices.has(service.metadata.name)}
          >
            {t('common.action.delete')}
          </Button>
        </Popconfirm>
      );
    }
  },
];

export const buildRayJobColumns = ({
  t,
  handleDeleteRayJob,
  deletingRayJob,
}) => [
  {
    title: t('monitoring.columns.jobName'),
    dataIndex: ['metadata', 'name'],
    key: 'name',
    width: 200,
    render: (name) => <Text strong>{name}</Text>
  },
  buildNamespaceColumn(true, t),
  {
    title: t('monitoring.rayJobs.colJobStatus'),
    dataIndex: ['status', 'jobStatus'],
    key: 'jobStatus',
    width: 140,
    render: (status) => {
      const statusConfig = {
        'RUNNING': { color: 'processing', icon: <LoadingOutlined /> },
        'SUCCEEDED': { color: 'success', icon: <CheckCircleOutlined /> },
        'FAILED': { color: 'error', icon: <ExclamationCircleOutlined /> },
        'PENDING': { color: 'warning', icon: <ClockCircleOutlined /> }
      };
      const config = statusConfig[status] || { color: 'default', icon: null };
      return <Tag color={config.color} icon={config.icon}>{status || t('common.state.unknown')}</Tag>;
    }
  },
  {
    title: t('monitoring.rayJobs.colRayCluster'),
    dataIndex: ['status', 'rayClusterName'],
    key: 'rayClusterName',
    width: 160,
    render: (name) => <Text code>{name}</Text>
  },
  {
    title: t('monitoring.columns.startTime'),
    dataIndex: ['status', 'startTime'],
    key: 'startTime',
    width: 180,
    render: (time) => time ? new Date(time).toLocaleString(localeTag()) : t('common.state.notAvailable')
  },
  {
    title: t('common.field.age'),
    dataIndex: ['metadata', 'creationTimestamp'],
    key: 'age',
    width: 90,
    render: (timestamp) => {
      if (!timestamp) return t('common.state.notAvailable');
      const age = Date.now() - new Date(timestamp).getTime();
      const minutes = Math.floor(age / 60000);
      const hours = Math.floor(minutes / 60);
      if (hours > 0) return `${hours}h ${minutes % 60}m`;
      return `${minutes}m`;
    }
  },
  {
    title: t('common.field.actions'),
    key: 'actions',
    width: 100,
    render: (_, record) => (
      <Popconfirm
        title={t('monitoring.rayJobs.deleteTitle')}
        description={t('monitoring.appStatus.confirmDelete', { name: record.metadata.name })}
        onConfirm={() => handleDeleteRayJob(record.metadata.name)}
        okText={t('common.state.yes')}
        cancelText={t('common.state.no')}
      >
        <Button
          type="primary"
          danger
          size="small"
          icon={<DeleteOutlined />}
          loading={deletingRayJob}
        >
          {t('common.action.delete')}
        </Button>
      </Popconfirm>
    )
  }
];

export const buildTrainingJobColumns = ({
  t,
  handleTrainingJobDelete,
  deletingTrainingJobs,
}) => [
  {
    title: t('monitoring.columns.jobName'),
    dataIndex: 'name',
    key: 'name',
    width: 220,
    render: (name) => (
      <Space>
        <ExperimentOutlined style={{ color: '#1890ff' }} />
        <Text strong>{name}</Text>
      </Space>
    ),
  },
  buildNamespaceColumn(false, t),
  {
    title: t('common.field.status'),
    dataIndex: 'status',
    key: 'status',
    width: 140,
    render: (statusObj) => {
      // 完全匹配原始HyperPodJobManager的状态处理逻辑
      let status = 'Unknown';

      if (typeof statusObj === 'string') {
        status = statusObj;
      } else if (statusObj && typeof statusObj === 'object') {
        // 从状态对象中提取状态信息
        if (statusObj.conditions && Array.isArray(statusObj.conditions)) {
          const lastCondition = statusObj.conditions[statusObj.conditions.length - 1];
          if (lastCondition && lastCondition.type) {
            status = lastCondition.type;
          }
        } else if (statusObj.phase) {
          status = statusObj.phase;
        } else if (statusObj.state) {
          status = statusObj.state;
        }
      }

      // 完全匹配原始HyperPodJobManager的状态配置
      const statusConfig = {
        'Running': { color: 'processing', icon: <SyncOutlined /> },
        'Succeeded': { color: 'success', icon: <CheckCircleOutlined /> },
        'Failed': { color: 'error', icon: <CloseCircleOutlined /> },
        'Pending': { color: 'warning', icon: <ClockCircleOutlined /> },
        'Unknown': { color: 'default', icon: <ClockCircleOutlined /> },
        'Created': { color: 'default', icon: <ClockCircleOutlined /> },
        'Completed': { color: 'success', icon: <CheckCircleOutlined /> }
      };

      const config = statusConfig[status] || statusConfig['Unknown'];

      return (
        <Tag color={config.color} icon={config.icon}>
          {status}
        </Tag>
      );
    },
  },
  {
    title: t('common.field.created'),
    dataIndex: 'creationTimestamp',
    key: 'creationTimestamp',
    width: 200,
    render: (timestamp) => {
      if (!timestamp) return '-';
      const date = new Date(timestamp);
      return (
        <Tooltip title={date.toLocaleString(localeTag())}>
          <Text type="secondary">
            {date.toLocaleDateString(localeTag())} {date.toLocaleTimeString(localeTag())}
          </Text>
        </Tooltip>
      );
    },
  },
  {
    title: t('monitoring.columns.duration'),
    key: 'duration',
    width: 110,
    render: (_, record) => {
      if (!record.creationTimestamp) return '-';

      const startTime = new Date(record.creationTimestamp);
      const now = new Date();
      const diffMs = now - startTime;

      const hours = Math.floor(diffMs / (1000 * 60 * 60));
      const minutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));

      if (hours > 0) {
        return <Text type="secondary">{hours}h {minutes}m</Text>;
      } else if (minutes > 0) {
        return <Text type="secondary">{minutes}m</Text>;
      } else {
        return <Text type="secondary">{'< 1m'}</Text>;
      }
    },
  },
  {
    title: t('common.field.actions'),
    key: 'actions',
    width: 100,
    render: (_, record) => (
      <Popconfirm
        title={t('monitoring.hyperpodJobs.deleteTitle')}
        description={t('monitoring.appStatus.confirmDelete', { name: record.name })}
        onConfirm={() => handleTrainingJobDelete(record.name)}
        okText={t('common.state.yes')}
        cancelText={t('common.state.no')}
      >
        <Button
          type="primary"
          danger
          size="small"
          icon={<DeleteOutlined />}
          loading={deletingTrainingJobs.has(record.name)}
        >
          {t('common.action.delete')}
        </Button>
      </Popconfirm>
    ),
  },
];

export const buildDeploymentColumns = ({
  t,
  scalingDeployments,
  showScaleModal,
  handleDeploymentDelete,
  deletingDeployments,
}) => [
    {
      title: t('monitoring.deployments.colName'),
      dataIndex: 'deploymentName',
      key: 'deploymentName',
      width: 250,
      render: (text) => (
        <strong style={{ fontFamily: 'monospace', fontSize: '12px' }}>
          {text}
        </strong>
      ),
    },
    buildNamespaceColumn(false, t),
    {
      title: t('common.field.type'),
      dataIndex: 'deploymentType',
      key: 'deploymentType',
      width: 120,
      render: (type) => {
        // 继承原部署管理的图标和颜色
        const getTypeIcon = (type) => {
          switch (type) {
            case 'VLLM':
              return <CodeOutlined />;
            case 'SGLang':
              return <ThunderboltOutlined />;
            case 'Router':
              return <ApiOutlined />;
            case 'InferenceOperator':
              return <ContainerOutlined />;
            default:
              return <InfoCircleOutlined />;
          }
        };

        const getTypeColor = (type) => {
          switch (type) {
            case 'VLLM': return 'blue';
            case 'SGLang': return 'green';
            case 'Router': return 'purple';
            case 'InferenceOperator': return 'cyan';
            default: return 'default';
          }
        };

        return (
          <Tag color={getTypeColor(type)} icon={getTypeIcon(type)}>
            {type}
          </Tag>
        );
      }
    },
    {
      title: t('common.field.status'),
      dataIndex: 'status',
      key: 'status',
      width: 160,
      render: (status, record) => {
        const getStatusColor = (status) => {
          switch (status) {
            case 'Ready': return 'success';
            case 'Pending': return 'processing';
            default: return 'error';
          }
        };

        return (
          <Tag color={getStatusColor(status)}>
            {status} ({record.readyReplicas}/{record.replicas})
          </Tag>
        );
      }
    },
    {
      title: 'Service',
      key: 'service',
      width: 150,
      render: (_, record) => (
        <div>
          <div style={{ fontFamily: 'monospace', fontSize: '12px' }}>
            {record.serviceName}
          </div>
          {record.hasService && (
            <Tag color="blue" size="small">
              {record.serviceType}
            </Tag>
          )}
        </div>
      ),
    },
    {
      title: t('monitoring.deployments.colContainerPort'),
      key: 'containerPorts',
      width: 120,
      render: (_, record) => (
        <div>
          {record.containerPorts && record.containerPorts.length > 0 ? (
            record.containerPorts.map((port, index) => (
              <Tag key={index} color="cyan" size="small" style={{ margin: '1px' }}>
                {port.containerPort}
                {port.protocol && port.protocol !== 'TCP' && `/${port.protocol}`}
              </Tag>
            ))
          ) : (
            <Tag size="small" color="default">{t('common.state.notAvailable')}</Tag>
          )}
        </div>
      ),
    },
    {
      title: t('monitoring.deployments.colAccess'),
      dataIndex: 'externalIP',
      key: 'externalIP',
      width: 160,
      render: (ip, record) => {
        // 访问类型标签的图标和颜色函数
        const getAccessIcon = (isExternal) => {
          return isExternal ? <GlobalOutlined /> : <LockOutlined />;
        };

        const getAccessColor = (isExternal) => {
          return isExternal ? 'orange' : 'purple';
        };

        // 内部访问或无服务的情况
        if (!record.isExternal) {
          return (
            <Tag
              color={getAccessColor(false)}
              icon={getAccessIcon(false)}
            >
              {t('monitoring.deployments.internalOnly')}
            </Tag>
          );
        }

        // 外部访问但状态为 Pending
        if (ip === 'Pending') {
          return (
            <Space direction="vertical" size="small">
              <Tag
                color={getAccessColor(true)}
                icon={getAccessIcon(true)}
              >
                {t('monitoring.deployments.external')}
              </Tag>
              <Tag color="orange">Pending</Tag>
            </Space>
          );
        }

        // 外部访问但无服务
        if (ip === 'N/A' || !record.hasService) {
          return (
            <Space direction="vertical" size="small">
              <Tag
                color={getAccessColor(true)}
                icon={getAccessIcon(true)}
              >
                {t('monitoring.deployments.external')}
              </Tag>
              <Tag color="default">{t('monitoring.deployments.noService')}</Tag>
            </Space>
          );
        }

        // 外部访问且有有效的 URL
        const port = record.port || '8000';
        const fullUrl = `http://${ip}:${port}`;

        return (
          <div style={{ width: '180px' }}>
            <Space direction="vertical" size="small" style={{ width: '100%' }}>
              <Tag
                color={getAccessColor(true)}
                icon={getAccessIcon(true)}
                size="small"
              >
                {t('monitoring.deployments.external')}
              </Tag>
              <Tooltip title={fullUrl}>
                <Text
                  copyable={{ text: fullUrl }}
                  style={{
                    fontFamily: 'monospace',
                    fontSize: '11px',
                    wordBreak: 'break-all',
                    width: '100%'
                  }}
                >
                  {ip.length > 12 ? `${ip.substring(0, 12)}...` : ip}:{port}
                </Text>
              </Tooltip>
            </Space>
          </div>
        );
      },
    },
    {
      title: 'ScaledObject',
      dataIndex: 'scaledObject',
      key: 'scaledObject',
      width: 180,
      render: (scaledObject) => {
        if (!scaledObject) {
          return <Text type="secondary">-</Text>;
        }
        return (
          <Tooltip title={t('monitoring.deployments.scaledObjectRange', { min: scaledObject.minReplicas, max: scaledObject.maxReplicas })}>
            <Text style={{ fontFamily: 'monospace', fontSize: '12px' }}>
              {scaledObject.name}
            </Text>
          </Tooltip>
        );
      },
    },
    {
      title: t('common.field.created'),
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: 120,
      render: (timestamp) => {
        const date = new Date(timestamp);
        const now = new Date();
        const diffMs = now - date;
        const diffMins = Math.floor(diffMs / 60000);
        const diffHours = Math.floor(diffMins / 60);
        const diffDays = Math.floor(diffHours / 24);

        let ageText;
        if (diffDays > 0) {
          ageText = t('monitoring.columns.agoDays', { n: diffDays });
        } else if (diffHours > 0) {
          ageText = t('monitoring.columns.agoHours', { n: diffHours });
        } else {
          ageText = t('monitoring.columns.agoMinutes', { n: diffMins });
        }

        return (
          <Tooltip title={date.toLocaleString(localeTag())}>
            <span style={{ fontSize: '12px', color: '#666' }}>
              {ageText}
            </span>
          </Tooltip>
        );
      },
    },
    {
      title: t('common.field.actions'),
      key: 'actions',
      width: 100,
      render: (_, record) => (
        <Space direction="vertical" size="small" style={{ display: 'flex' }}>
          <Button
            type="default"
            size="small"
            icon={<ThunderboltOutlined />}
            loading={scalingDeployments.has(record.deploymentName)}
            onClick={() => showScaleModal(record)}
            style={{ width: '90px' }}
          >
            {t('common.action.scale')}
          </Button>
          <Popconfirm
            title={t('monitoring.deployments.deleteTitle')}
            description={t('monitoring.appStatus.confirmDelete', { name: record.deploymentName })}
            onConfirm={() => handleDeploymentDelete(record.deploymentName, record.deploymentType, record.isRouter)}
            okText={t('common.action.delete')}
            cancelText={t('common.action.cancel')}
            okButtonProps={{ danger: true }}
          >
            <Button
              type="primary"
              danger
              size="small"
              icon={<DeleteOutlined />}
              loading={deletingDeployments.has(record.deploymentName)}
              style={{ width: '90px' }}
            >
              {t('common.action.delete')}
            </Button>
          </Popconfirm>
        </Space>
      )
    }
];
