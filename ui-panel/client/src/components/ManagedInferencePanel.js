import { useState, useMemo, useCallback, useEffect } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { selectDeploymentStatus } from '../store/selectors';
import { clearDeploymentStatus } from '../store/slices/webSocketSlice';
import resourceEventBus from '../utils/resourceEventBus';
import { fetchAvailableInstanceTypes } from '../utils/hyperPodInstanceTypes';
import { useTranslation, Trans } from 'react-i18next';
import LoadErrorAlert from './LoadErrorAlert';
import {
  Form,
  Input,
  InputNumber,
  Button,
  Space,
  Alert,
  Tooltip,
  Row,
  Col,
  AutoComplete,
  Select,
  message,
  Collapse,
  Switch,
  Card,
  Typography,
  Divider,
  Radio
} from 'antd';
import {
  RocketOutlined,
  InfoCircleOutlined,
  CheckCircleOutlined,
  ExclamationCircleOutlined,
  CodeOutlined,
  DockerOutlined,
  TagOutlined,
  ThunderboltOutlined,
  DatabaseOutlined,
  GlobalOutlined,
  CloudServerOutlined,
  ReloadOutlined,
  ThunderboltFilled,
  ApiOutlined,
  LinkOutlined
} from '@ant-design/icons';

const { TextArea } = Input;
const { Option } = Select;
const { Panel } = Collapse;
const { Text, Paragraph } = Typography;

const ManagedInferencePanel = ({ engine = 'vllm' }) => {
  const { t } = useTranslation();
  const deploymentStatus = useSelector(selectDeploymentStatus);
  const dispatch = useDispatch();
  const [deploymentForm] = Form.useForm();
  const [loading, setLoading] = useState(false);

  // Engine-aware 默认值。两个 tab 共用本组件，通过 engine prop 区分。
  // sglang 隐藏 Advanced Features，并把默认镜像/端口/启动命令切到 SGLang 风格。
  const isVllm = engine === 'vllm';
  const defaultDockerImage = isVllm
    ? 'vllm/vllm-openai:latest'
    : 'lmsysorg/sglang:latest';
  const defaultPort = isVllm ? 8000 : 22022;

  // KV Cache 和 Intelligent Routing 状态
  const [enableKvCache, setEnableKvCache] = useState(false);
  const [enableL1Cache, setEnableL1Cache] = useState(false);
  const [enableL2Cache, setEnableL2Cache] = useState(false);
  const [l2CacheBackend, setL2CacheBackend] = useState('tieredstorage'); // 'tieredstorage' or 'redis'
  const [enableIntelligentRouting, setEnableIntelligentRouting] = useState(false);
  const [routingStrategy, setRoutingStrategy] = useState('prefixaware');

  // Prefetch：默认开启 —— operator init container 预拉模型到 /opt/ml/model
  const [prefetchEnabled, setPrefetchEnabled] = useState(true);

  // 实例类型相关状态 - 只需要 HyperPod 实例类型
  const [instanceTypes, setInstanceTypes] = useState({
    hyperpod: [],
    karpenterHyperPod: []
  });
  const [instanceTypesLoading, setInstanceTypesLoading] = useState(false);
  const [instanceTypesError, setInstanceTypesError] = useState(null);
  const [s3Buckets, setS3Buckets] = useState([]);
  const [s3Region, setS3Region] = useState('');

  // 路由策略选项和说明
  const routingStrategyOptions = useMemo(() => [
    {
      value: 'prefixaware',
      label: t('managedInference.panel.routing.prefixAware.label'),
      description: t('managedInference.panel.routing.prefixAware.description'),
      recommended: true
    },
    {
      value: 'roundrobin',
      label: t('managedInference.panel.routing.roundRobin.label'),
      description: t('managedInference.panel.routing.roundRobin.description')
    },
    {
      value: 'session',
      label: t('managedInference.panel.routing.session.label'),
      description: t('managedInference.panel.routing.session.description'),
      requiresSessionKey: true
    },
    {
      value: 'kvaware',
      label: t('managedInference.panel.routing.kvAware.label'),
      description: t('managedInference.panel.routing.kvAware.description'),
      requiresSessionKey: true,
      advanced: true
    }
  ], [t]);

  // Docker镜像预设选项
  const dockerImageOptions = useMemo(() => [
    {
      value: 'vllm/vllm-openai:latest',
      label: 'vllm/vllm-openai:latest'
    },
    {
      value: 'lmsysorg/sglang:latest',
      label: 'lmsysorg/sglang:latest'
    }
  ], []);

  // 根据Docker镜像获取对应的默认命令（bash 风格，参考 ConfigPanel）
  const getDefaultCommandByImage = useCallback((dockerImage, deploymentName) => {
    if (!dockerImage) {
      return '';
    }

    const modelName = deploymentName || 'model-name';

    if (dockerImage.includes('sglang')) {
      return `python3 -m sglang.launch_server \\
--model-path /opt/ml/model \\
--host 0.0.0.0 \\
--port 22022 \\
--tp-size 1 \\
--enable-metrics \\
--trust-remote-code`;
    } else {
      // vLLM: 显示完整命令（用户友好），后端会自动去掉 vllm serve
      // 必须包含 --model /opt/ml/model 参数
      return `vllm serve \\
--model /opt/ml/model \\
--served-model-name ${modelName} \\
--port 8000 \\
--max-num-seqs 32 \\
--max-model-len 1280 \\
--tensor-parallel-size 1 \\
--dtype auto`;
    }
  }, []);

  // 处理Docker镜像选择变化
  const handleDockerImageChange = useCallback((value) => {
    const deploymentName = deploymentForm.getFieldValue('deploymentName');
    const newCommand = getDefaultCommandByImage(value, deploymentName);
    deploymentForm.setFieldsValue({ workerCommand: newCommand });

    // SGLang 使用 22022 端口，vLLM 使用 8000
    const defaultPort = value.includes('sglang') ? 22022 : 8000;
    deploymentForm.setFieldsValue({ port: defaultPort });
  }, [getDefaultCommandByImage, deploymentForm]);

  // 处理 Deployment Name 变化
  const handleDeploymentNameChange = useCallback((e) => {
    const deploymentName = e.target.value;
    const dockerImage = deploymentForm.getFieldValue('dockerImage');
    if (dockerImage) {
      const newCommand = getDefaultCommandByImage(dockerImage, deploymentName);
      deploymentForm.setFieldsValue({ workerCommand: newCommand });
    }
  }, [getDefaultCommandByImage, deploymentForm]);

  // 获取集群可用实例类型
  const fetchInstanceTypes = useCallback(async () => {
    setInstanceTypesLoading(true);
    try {
      const { hyperpod, karpenterHyperPod } = await fetchAvailableInstanceTypes();
      setInstanceTypes({ hyperpod, karpenterHyperPod });
      setInstanceTypesError(null);
    } catch (error) {
      console.error('Error fetching instance types:', error);
      setInstanceTypesError(error.message);
    } finally {
      setInstanceTypesLoading(false);
    }
  }, []);

  // 获取 S3 存储桶和默认 region
  const fetchS3Buckets = useCallback(async () => {
    try {
      // 获取集群信息以获取默认 region 和 S3 bucket
      const clusterInfoResponse = await fetch('/api/cluster/info');
      const clusterInfo = await clusterInfoResponse.json();

      if (clusterInfo.success) {
        // 设置默认 region
        if (clusterInfo.region) {
          deploymentForm.setFieldsValue({ s3Region: clusterInfo.region });
          setS3Region(clusterInfo.region);
        }

        // 尝试获取 S3 bucket（从环境变量或 metadata）
        const s3Response = await fetch('/api/cluster/s3-buckets');
        const s3Data = await s3Response.json();

        if (s3Data.success && s3Data.clusterBucket) {
          deploymentForm.setFieldsValue({
            s3BucketName: s3Data.clusterBucket.name
          });
          setS3Buckets([s3Data.clusterBucket]);
          // s3Region 写进 modelSourceConfig.s3Storage.region，指的是 bucket 的 region。
          // bucket 可能和集群不在同一 region（例如面板主机的 workspace bucket），有就以它为准。
          if (s3Data.clusterBucket.region) {
            deploymentForm.setFieldsValue({ s3Region: s3Data.clusterBucket.region });
            setS3Region(s3Data.clusterBucket.region);
          }
        }
      }
    } catch (error) {
      console.error('Error fetching cluster info:', error);
    }
  }, [deploymentForm]);

  // 获取 AMP Workspace URL
  // 组件挂载时获取数据
  useEffect(() => {
    fetchInstanceTypes();
    fetchS3Buckets();
  }, [fetchInstanceTypes, fetchS3Buckets]);

  // 实例类型选项
  const instanceTypeOptions = useMemo(() => {
    const options = [];

    // HyperPod 实例
    if (instanceTypes.hyperpod.length > 0) {
      options.push(
        <Select.OptGroup key="hyperpod" label="HyperPod (ml.*)">
          {instanceTypes.hyperpod.map(type => (
            <Option key={`hp-${type.type}`} value={type.type}>
              {t('common.instanceTypeOption', { type: type.type, group: type.group, count: type.count })}
            </Option>
          ))}
        </Select.OptGroup>
      );
    }

    // Karpenter HyperPod 实例
    if (instanceTypes.karpenterHyperPod.length > 0) {
      options.push(
        <Select.OptGroup key="karpenter-hyperpod" label="Karpenter HyperPod (ml.*)">
          {instanceTypes.karpenterHyperPod.map((type, index) => (
            <Option key={`kar-hp-${type.type}-${type.nodePool}-${index}`} value={type.type}>
              {type.type} (Karpenter: {type.nodePool})
            </Option>
          ))}
        </Select.OptGroup>
      );
    }

    return options;
  }, [instanceTypes, t]);

  const handleSubmit = async (values) => {
    console.log('ManagedInferencePanel handleSubmit called with values:', values);

    setLoading(true);
    try {
      const deploymentConfig = {
        ...values,
        prefetchEnabled,
        // KV Cache 配置
        kvCache: enableKvCache ? {
          enableL1Cache: enableL1Cache,
          enableL2Cache: enableL2Cache,
          l2CacheBackend: enableL2Cache ? l2CacheBackend : undefined,
          l2CacheUrl: (enableL2Cache && l2CacheBackend === 'redis') ? values.l2CacheUrl : undefined
        } : undefined,
        // Intelligent Routing 配置
        intelligentRouting: enableIntelligentRouting ? {
          enabled: true,
          strategy: routingStrategy,
          sessionKey: (routingStrategy === 'session' || routingStrategy === 'kvaware')
            ? values.sessionKey
            : undefined
        } : undefined
      };

      console.log('Managed inference deployment config:', deploymentConfig);
      console.log('Calling /api/deploy/managed-inference');

      const response = await fetch('/api/deploy/managed-inference', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(deploymentConfig),
      });

      const result = await response.json();
      console.log('API response:', result);

      if (result.success) {
        message.success(t('managedInference.panel.deploy.succeeded', { tag: result.deploymentTag }));
        // 触发刷新事件
        resourceEventBus.emit('model-deploy', {
          deploymentTag: result.deploymentTag,
          deploymentType: 'managed-inference'
        });
      } else {
        message.error(t('managedInference.panel.deploy.failedWithError', { error: result.error }));
      }
    } catch (error) {
      console.error('Error in handleSubmit:', error);
      message.error(t('managedInference.panel.deploy.submitFailed'));
    } finally {
      setLoading(false);
    }
  };

  const getStatusAlert = () => {
    if (!deploymentStatus) return null;

    const { status, message: msg } = deploymentStatus;
    const onClose = () => dispatch(clearDeploymentStatus());

    if (status === 'success') {
      return (
        <Alert
          message={t('managedInference.panel.deploy.statusSucceeded')}
          description={msg}
          type="success"
          icon={<CheckCircleOutlined />}
          showIcon
          closable
          onClose={onClose}
          style={{ marginBottom: 16 }}
        />
      );
    } else if (status === 'error') {
      return (
        <Alert
          message={t('managedInference.panel.deploy.statusFailed')}
          description={msg}
          type="error"
          icon={<ExclamationCircleOutlined />}
          showIcon
          closable
          onClose={onClose}
          style={{ marginBottom: 16 }}
        />
      );
    }

    return null;
  };

  return (
    <div>
      {getStatusAlert()}

      <Form
        form={deploymentForm}
        layout="vertical"
        onFinish={handleSubmit}
        initialValues={{
          replicas: 1,
          gpuCount: 1,
          gpuMemory: -1,
          port: defaultPort,
          cpuRequest: -1,
          memoryRequest: -1,
          s3Region: '',
          dockerImage: defaultDockerImage,
          workerCommand: getDefaultCommandByImage(defaultDockerImage)
        }}
      >
        <Row gutter={16}>
          <Col span={18}>
            <Form.Item
              label={
                <Space>
                  <TagOutlined />
                  {t('managedInference.panel.form.deploymentName')}
                  <Tooltip title={t('managedInference.panel.form.deploymentNameTooltip')}>
                    <InfoCircleOutlined />
                  </Tooltip>
                </Space>
              }
              name="deploymentName"
              rules={[
                { required: true, message: t('managedInference.panel.form.deploymentNameRequired') },
                { pattern: /^[a-z0-9-]+$/, message: t('managedInference.panel.form.deploymentNamePattern') }
              ]}
            >
              <Input
                placeholder={t('managedInference.panel.form.deploymentNamePlaceholder')}
                style={{ fontFamily: 'monospace' }}
                onChange={handleDeploymentNameChange}
              />
            </Form.Item>
          </Col>
          <Col span={6}>
            <Form.Item
              label={
                <Space>
                  <ThunderboltOutlined />
                  {t('common.field.replicas')}
                  <Tooltip title={t('managedInference.panel.form.replicasTooltip')}>
                    <InfoCircleOutlined />
                  </Tooltip>
                </Space>
              }
              name="replicas"
              rules={[
                { required: true, message: t('managedInference.panel.form.replicasRequired') },
                { type: 'number', min: 1, max: 10, message: t('managedInference.panel.form.replicasRange') }
              ]}
            >
              <InputNumber
                min={1}
                max={10}
                style={{ width: '100%' }}
                placeholder={t('common.field.replicas')}
              />
            </Form.Item>
          </Col>
        </Row>

        <Row gutter={16}>
          <Col span={6}>
            <Form.Item
              label={
                <Space>
                  {t('managedInference.panel.form.gpuCount')}
                  <Tooltip title={t('managedInference.panel.form.gpuCountTooltip')}>
                    <InfoCircleOutlined />
                  </Tooltip>
                </Space>
              }
              name="gpuCount"
              rules={[
                { required: true, message: t('managedInference.panel.form.gpuCountRequired') },
                { type: 'number', min: 1, max: 8, message: t('managedInference.panel.form.gpuCountRange') }
              ]}
            >
              <InputNumber
                min={1}
                max={8}
                style={{ width: '100%' }}
                placeholder={t('managedInference.panel.form.gpuCountPlaceholder')}
              />
            </Form.Item>
          </Col>
          <Col span={6}>
            <Form.Item
              label={
                <Space>
                  {t('managedInference.panel.form.gpuMemory')}
                  <Tooltip title={t('managedInference.panel.form.gpuMemoryTooltip')}>
                    <InfoCircleOutlined />
                  </Tooltip>
                </Space>
              }
              name="gpuMemory"
              rules={[
                { required: true, message: t('managedInference.panel.form.gpuMemoryRequired') },
                { type: 'number', min: -1, message: t('managedInference.panel.form.gpuMemoryMin') }
              ]}
            >
              <InputNumber
                min={-1}
                addonAfter="MB"
                style={{ width: '100%' }}
                placeholder={t('managedInference.panel.form.gpuMemoryPlaceholder')}
              />
            </Form.Item>
          </Col>
          <Col span={6}>
            <Form.Item
              label={
                <Space>
                  CPU
                  <Tooltip title={t('managedInference.panel.form.cpuTooltip')}>
                    <InfoCircleOutlined />
                  </Tooltip>
                </Space>
              }
              name="cpuRequest"
              rules={[
                { required: true, message: t('managedInference.panel.validation.required') },
                { type: 'number', min: -1, message: t('managedInference.panel.validation.minusOneOrPositive') }
              ]}
            >
              <InputNumber
                min={-1}
                addonAfter={t('managedInference.panel.form.cpuUnit')}
                placeholder="-1"
                style={{ width: '100%' }}
              />
            </Form.Item>
          </Col>
          <Col span={6}>
            <Form.Item
              label={
                <Space>
                  {t('managedInference.panel.form.memory')}
                  <Tooltip title={t('managedInference.panel.form.memoryTooltip')}>
                    <InfoCircleOutlined />
                  </Tooltip>
                </Space>
              }
              name="memoryRequest"
              rules={[
                { required: true, message: t('managedInference.panel.validation.required') },
                { type: 'number', min: -1, message: t('managedInference.panel.validation.minusOneOrPositive') }
              ]}
            >
              <InputNumber
                min={-1}
                addonAfter="Gi"
                placeholder="-1"
                style={{ width: '100%' }}
              />
            </Form.Item>
          </Col>
        </Row>

        <LoadErrorAlert title={t('common.error.instanceTypesFailed')} error={instanceTypesError} />
        <Row gutter={16}>
          <Col span={24}>
            <Form.Item
              label={
                <Space>
                  <CloudServerOutlined />
                  {t('common.field.instanceType')}
                  <Tooltip title={t('managedInference.panel.form.instanceTypeTooltip')}>
                    <InfoCircleOutlined />
                  </Tooltip>
                </Space>
              }
              required
            >
              <Space.Compact style={{ width: '100%' }}>
                <Form.Item
                  name="instanceType"
                  noStyle
                  rules={[
                    { required: true, message: t('managedInference.panel.form.instanceTypeRequired') }
                  ]}
                >
                  <Select
                    placeholder={t('managedInference.panel.form.instanceTypePlaceholder')}
                    loading={instanceTypesLoading}
                    style={{ fontFamily: 'monospace', flex: 1 }}
                    allowClear
                    notFoundContent={instanceTypesLoading ? t('common.state.loading') : t('managedInference.panel.form.instanceTypeNone')}
                  >
                    {instanceTypeOptions}
                  </Select>
                </Form.Item>
                <Button
                  icon={<ReloadOutlined />}
                  loading={instanceTypesLoading}
                  onClick={fetchInstanceTypes}
                  title={t('managedInference.panel.form.instanceTypeRefresh')}
                />
              </Space.Compact>
            </Form.Item>
          </Col>
        </Row>

        <Row gutter={16}>
          <Col span={12}>
            <Form.Item
              label={
                <Space>
                  <DockerOutlined />
                  {t('managedInference.panel.form.dockerImage')}
                  <Tooltip title={t('managedInference.panel.form.dockerImageTooltip')}>
                    <InfoCircleOutlined />
                  </Tooltip>
                </Space>
              }
              name="dockerImage"
              rules={[{ required: true, message: t('managedInference.panel.form.dockerImageRequired') }]}
            >
              <AutoComplete
                options={dockerImageOptions}
                placeholder={t('managedInference.panel.form.dockerImagePlaceholder')}
                style={{ fontFamily: 'monospace' }}
                onChange={handleDockerImageChange}
                filterOption={false}
                allowClear
              />
            </Form.Item>
          </Col>
          <Col span={6}>
            <Form.Item
              label={
                <Space>
                  <GlobalOutlined />
                  {t('common.field.port')}
                  <Tooltip title={t('managedInference.panel.form.portTooltip')}>
                    <InfoCircleOutlined />
                  </Tooltip>
                </Space>
              }
              name="port"
              rules={[{ required: true, message: t('managedInference.panel.form.portRequired') }]}
            >
              <InputNumber min={1} max={65535} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col span={6}>
            <Form.Item
              label={
                <Space>
                  {t('managedInference.panel.form.serviceType')}
                  <Tooltip title={t('managedInference.panel.form.serviceTypeTooltip')}>
                    <InfoCircleOutlined />
                  </Tooltip>
                </Space>
              }
              name="serviceType"
              initialValue="internal"
              rules={[{ required: true, message: t('managedInference.panel.form.serviceTypeRequired') }]}
            >
              <Radio.Group>
                <Radio value="external">
                  <Space>
                    <GlobalOutlined />
                    {t('managedInference.panel.form.serviceTypeExternal')}
                  </Space>
                </Radio>
                <Radio value="internal">
                  <Space>
                    <LinkOutlined />
                    {t('managedInference.panel.form.serviceTypeInternal')}
                  </Space>
                </Radio>
              </Radio.Group>
            </Form.Item>
          </Col>
        </Row>

        <Alert
          message={
            <Space>
              <span>{t('managedInference.panel.s3Source.intro')}</span>
              <Divider type="vertical" />
              <Switch
                checked={prefetchEnabled}
                onChange={setPrefetchEnabled}
                size="small"
              />
              <Text strong>{t('managedInference.panel.s3Source.prefetch')}</Text>
              <Tooltip title={t('managedInference.panel.s3Source.prefetchTooltip')}>
                <InfoCircleOutlined />
              </Tooltip>
            </Space>
          }
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
        />

        <Row gutter={16}>
          <Col span={8}>
            <Form.Item
              label={
                <Space>
                  <GlobalOutlined />
                  {t('managedInference.panel.s3Source.region')}
                  <Tooltip title={t('managedInference.panel.s3Source.regionTooltip')}>
                    <InfoCircleOutlined />
                  </Tooltip>
                </Space>
              }
              name="s3Region"
              rules={[{ required: true, message: t('managedInference.panel.s3Source.regionRequired') }]}
            >
              <Input
                placeholder={t('managedInference.panel.s3Source.regionPlaceholder')}
                style={{ fontFamily: 'monospace' }}
              />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item
              label={
                <Space>
                  <DatabaseOutlined />
                  {t('managedInference.panel.s3Source.bucket')}
                  <Tooltip title={t('managedInference.panel.s3Source.bucketTooltip')}>
                    <InfoCircleOutlined />
                  </Tooltip>
                </Space>
              }
              name="s3BucketName"
              rules={[{ required: true, message: t('managedInference.panel.s3Source.bucketRequired') }]}
            >
              <Input
                placeholder={t('managedInference.panel.s3Source.bucketPlaceholder')}
                style={{ fontFamily: 'monospace' }}
              />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item
              label={
                <Space>
                  <DatabaseOutlined />
                  {t('managedInference.panel.s3Source.modelPath')}
                  <Tooltip title={t('managedInference.panel.s3Source.modelPathTooltip')}>
                    <InfoCircleOutlined />
                  </Tooltip>
                </Space>
              }
              name="modelLocation"
              rules={[{ required: true, message: t('managedInference.panel.s3Source.modelPathRequired') }]}
            >
              <Input
                placeholder={t('managedInference.panel.s3Source.modelPathPlaceholder')}
                style={{ fontFamily: 'monospace' }}
              />
            </Form.Item>
          </Col>
        </Row>

        <Form.Item
          label={
            <Space>
              <CodeOutlined />
              {t('managedInference.panel.command.label')}
              <Tooltip title={t('managedInference.panel.command.tooltip')}>
                <InfoCircleOutlined />
              </Tooltip>
            </Space>
          }
          name="workerCommand"
          rules={[{ required: true, message: t('managedInference.panel.command.required') }]}
          extra={t('managedInference.panel.command.extra')}
        >
          <TextArea
            rows={8}
            placeholder={t('managedInference.panel.command.placeholder')}
            style={{ fontFamily: 'monospace', fontSize: '12px' }}
          />
        </Form.Item>

        {isVllm && (
          <>
            <Alert
              message={
                <Space>
                  <ThunderboltOutlined />
                  <Text strong>{t('managedInference.panel.advanced.title')}</Text>
                </Space>
              }
              type="info"
              showIcon={false}
              style={{ marginBottom: 16, marginTop: 16 }}
            />

            <Collapse
              defaultActiveKey={[]}
              style={{ marginBottom: 24 }}
            >
          {/* KV Cache Configuration */}
          <Panel
            header={
              <Space>
                <DatabaseOutlined />
                <Text strong>{t('managedInference.panel.kvCache.title')}</Text>
                <Switch
                  checked={enableKvCache}
                  onChange={(checked) => {
                    setEnableKvCache(checked);
                    if (!checked) {
                      setEnableL1Cache(false);
                      setEnableL2Cache(false);
                    }
                  }}
                  onClick={(_, e) => e.stopPropagation()}
                />
                {enableKvCache && (
                  <Text type="secondary" style={{ fontSize: '12px' }}>
                    (L1: {enableL1Cache ? t('common.state.on') : t('common.state.off')}, L2: {enableL2Cache ? t('common.state.on') : t('common.state.off')})
                  </Text>
                )}
              </Space>
            }
            key="kv-cache"
          >
            <Card size="small" style={{ marginBottom: 16, backgroundColor: 'var(--theme-info-bg)' }}>
              <Paragraph style={{ marginBottom: 0, fontSize: '13px' }}>
                <Trans i18nKey="managedInference.panel.kvCache.intro" components={{ b: <strong /> }} />
                <ul style={{ marginTop: 8, marginBottom: 0 }}>
                  <li><Trans i18nKey="managedInference.panel.kvCache.introL1" components={{ b: <strong /> }} /></li>
                  <li><Trans i18nKey="managedInference.panel.kvCache.introL2" components={{ b: <strong /> }} /></li>
                </ul>
              </Paragraph>
            </Card>

            <Space direction="vertical" style={{ width: '100%' }} size="middle">
              <Card
                size="small"
                title={
                  <Space>
                    <Switch
                      checked={enableL1Cache}
                      onChange={setEnableL1Cache}
                      disabled={!enableKvCache}
                    />
                    <Text>{t('managedInference.panel.kvCache.l1Title')}</Text>
                  </Space>
                }
                style={{ 
                  borderColor: enableL1Cache ? 'var(--theme-success-text)' : 'var(--theme-border-secondary)',
                  opacity: enableKvCache ? 1 : 0.5
                }}
              >
                <Text type="secondary" style={{ fontSize: '12px' }}>
                  {t('managedInference.panel.kvCache.l1Description')}
                </Text>
              </Card>

              <Card
                size="small"
                title={
                  <Space>
                    <Switch
                      checked={enableL2Cache}
                      onChange={setEnableL2Cache}
                      disabled={!enableKvCache}
                    />
                    <Text>{t('managedInference.panel.kvCache.l2Title')}</Text>
                  </Space>
                }
                style={{
                  borderColor: enableL2Cache ? 'var(--theme-success-text)' : 'var(--theme-border-secondary)',
                  opacity: enableKvCache ? 1 : 0.5
                }}
              >
                <Text type="secondary" style={{ fontSize: '12px', display: 'block', marginBottom: 12 }}>
                  {t('managedInference.panel.kvCache.l2Description')}
                </Text>

                {enableL2Cache && (
                  <>
                    <Form.Item
                      label={t('managedInference.panel.kvCache.l2Backend')}
                      style={{ marginBottom: 12 }}
                    >
                      <Select
                        value={l2CacheBackend}
                        onChange={setL2CacheBackend}
                        disabled={!enableKvCache || !enableL2Cache}
                        style={{ width: '100%' }}
                      >
                        <Option value="tieredstorage">
                          <Space>
                            <Text>Tiered Storage</Text>
                            <Text type="success" style={{ fontSize: '11px' }}>{t('managedInference.panel.advanced.recommended')}</Text>
                          </Space>
                        </Option>
                        <Option value="redis">Redis</Option>
                      </Select>
                    </Form.Item>

                    {l2CacheBackend === 'redis' && (
                      <>
                        <Form.Item
                          label="Redis URL"
                          name="l2CacheUrl"
                          rules={[
                            { required: l2CacheBackend === 'redis', message: t('managedInference.panel.kvCache.redisUrlRequired') },
                            { pattern: /^redis:\/\/.+/, message: t('managedInference.panel.kvCache.redisUrlPattern') }
                          ]}
                          style={{ marginBottom: 8 }}
                        >
                          <Input
                            placeholder="redis://redis.default.svc.cluster.local:6379"
                            style={{ fontFamily: 'monospace' }}
                            disabled={!enableKvCache || !enableL2Cache}
                          />
                        </Form.Item>
                        <Alert
                          message={t('managedInference.panel.kvCache.redisUrlFormat')}
                          description={
                            <Text code style={{ fontSize: '11px' }}>
                              redis://{'<service-name>.<namespace>.svc.cluster.local:6379'}
                            </Text>
                          }
                          type="info"
                          showIcon
                          style={{ fontSize: '12px' }}
                        />
                      </>
                    )}
                  </>
                )}
              </Card>
            </Space>
          </Panel>

          {/* Intelligent Routing Configuration */}
          <Panel
            header={
              <Space>
                <ApiOutlined />
                <Text strong>{t('managedInference.panel.routing.title')}</Text>
                <Switch
                  checked={enableIntelligentRouting}
                  onChange={setEnableIntelligentRouting}
                  onClick={(_, e) => e.stopPropagation()}
                />
                {enableIntelligentRouting && (
                  <Text type="secondary" style={{ fontSize: '12px' }}>
                    ({routingStrategyOptions.find(opt => opt.value === routingStrategy)?.label})
                  </Text>
                )}
              </Space>
            }
            key="intelligent-routing"
          >
            <Card size="small" style={{ marginBottom: 16, backgroundColor: 'var(--theme-info-bg)' }}>
              <Paragraph style={{ marginBottom: 0, fontSize: '13px' }}>
                <Trans i18nKey="managedInference.panel.routing.intro" components={{ b: <strong /> }} />
              </Paragraph>
            </Card>

            <Form.Item
              label={t('managedInference.panel.routing.strategy')}
              name="routingStrategy"
              initialValue="prefixaware"
              rules={[{ required: enableIntelligentRouting, message: t('managedInference.panel.routing.strategyRequired') }]}
            >
              <Select
                disabled={!enableIntelligentRouting}
                onChange={(value) => setRoutingStrategy(value)}
                style={{ width: '100%' }}
                optionLabelProp="label"
              >
                {routingStrategyOptions.map(option => (
                  <Option 
                    key={option.value} 
                    value={option.value}
                    label={
                      <Space>
                        <Text strong>{option.label}</Text>
                        {option.recommended && (
                          <Text type="success" style={{ fontSize: '11px' }}>{t('managedInference.panel.advanced.recommended')}</Text>
                        )}
                        {option.advanced && (
                          <Text type="warning" style={{ fontSize: '11px' }}>{t('managedInference.panel.advanced.advancedTag')}</Text>
                        )}
                      </Space>
                    }
                  >
                    <Space direction="vertical" size={0} style={{ width: '100%' }}>
                      <Space>
                        <Text strong>{option.label}</Text>
                        {option.recommended && (
                          <Text type="success" style={{ fontSize: '11px' }}>{t('managedInference.panel.advanced.recommended')}</Text>
                        )}
                        {option.advanced && (
                          <Text type="warning" style={{ fontSize: '11px' }}>{t('managedInference.panel.advanced.advancedTag')}</Text>
                        )}
                      </Space>
                      <Text type="secondary" style={{ fontSize: '12px' }}>
                        {option.description}
                      </Text>
                    </Space>
                  </Option>
                ))}
              </Select>
            </Form.Item>

            {/* Session Key - 仅在 session 或 kvaware 策略时显示 */}
            {enableIntelligentRouting && (routingStrategy === 'session' || routingStrategy === 'kvaware') && (
              <Form.Item
                label={
                  <Space>
                    {t('managedInference.panel.routing.sessionKey')}
                    <Tooltip title={t('managedInference.panel.routing.sessionKeyTooltip')}>
                      <InfoCircleOutlined />
                    </Tooltip>
                  </Space>
                }
                name="sessionKey"
                rules={[
                  { 
                    required: true, 
                    message: t('managedInference.panel.routing.sessionKeyRequired') 
                  }
                ]}
                initialValue="user_id"
              >
                <Input
                  placeholder={t('managedInference.panel.routing.sessionKeyPlaceholder')}
                  style={{ fontFamily: 'monospace' }}
                />
              </Form.Item>
            )}

            {/* 策略说明卡片 */}
            {enableIntelligentRouting && (
              <Card size="small" style={{ marginTop: 16, backgroundColor: 'var(--theme-warning-bg)' }}>
                <Text strong style={{ fontSize: '12px', display: 'block', marginBottom: 8 }}>
                  {t('managedInference.panel.routing.comparisonTitle')}
                </Text>
                <ul style={{ fontSize: '11px', marginBottom: 0, paddingLeft: 20 }}>
                  <li><Trans i18nKey="managedInference.panel.routing.prefixAware.comparison" components={{ b: <strong /> }} /></li>
                  <li><Trans i18nKey="managedInference.panel.routing.roundRobin.comparison" components={{ b: <strong /> }} /></li>
                  <li><Trans i18nKey="managedInference.panel.routing.session.comparison" components={{ b: <strong /> }} /></li>
                  <li><Trans i18nKey="managedInference.panel.routing.kvAware.comparison" components={{ b: <strong /> }} /></li>
                </ul>
              </Card>
            )}
          </Panel>
        </Collapse>
          </>
        )}

        <Form.Item>
          <Button
            type="primary"
            htmlType="submit"
            icon={<RocketOutlined />}
            loading={loading}
            block
            size="large"
          >
            {t('managedInference.panel.deploy.submit')}
          </Button>
        </Form.Item>
      </Form>
    </div>
  );
};

export default ManagedInferencePanel;
