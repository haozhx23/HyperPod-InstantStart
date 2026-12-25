import { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { selectDeploymentStatus } from '../store/selectors';
import { clearDeploymentStatus } from '../store/slices/webSocketSlice';
import resourceEventBus from '../utils/resourceEventBus';
import { fetchAvailableInstanceTypes } from '../utils/hyperPodInstanceTypes';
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
  Radio,
  message
} from 'antd';
import {
  RocketOutlined,
  InfoCircleOutlined,
  CheckCircleOutlined,
  ExclamationCircleOutlined,
  CodeOutlined,
  GlobalOutlined,
  DockerOutlined,
  TagOutlined,
  LinkOutlined,
  ThunderboltOutlined,
  DatabaseOutlined,
  ReloadOutlined
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import LoadErrorAlert from './LoadErrorAlert';

const { TextArea } = Input;
const { Option, OptGroup } = Select;


const ConfigPanel = () => {
  const { t } = useTranslation();
  const deploymentStatus = useSelector(selectDeploymentStatus);
  const dispatch = useDispatch();
  const [deploymentForm] = Form.useForm();
  const [loading, setLoading] = useState(false);

  // 实例类型相关状态
  const [instanceTypes, setInstanceTypes] = useState({
    hyperpod: [],
    eksNodeGroup: [],
    karpenter: [],
    karpenterHyperPod: []  // 新增：Karpenter HyperPod 实例类型
  });
  const [instanceTypesLoading, setInstanceTypesLoading] = useState(false);
  const [instanceTypesError, setInstanceTypesError] = useState(null);

  // Docker镜像预设选项 - 使用useMemo避免重新创建导致焦点丢失
  // 固定版本号而不用 latest：latest 会随上游发布漂移（SGLang 1.0 曾让 latest 去掉了旧 router）
  const dockerImageOptions = useMemo(() => [
    {
      value: 'vllm/vllm-openai:v0.35.0',
      label: 'vllm/vllm-openai:v0.35.0'
    },
    {
      value: 'lmsysorg/sglang:v1.0.0',
      label: 'lmsysorg/sglang:v1.0.0'
    }
  ], []);

  // 根据Docker镜像获取对应的默认命令
  const getDefaultCommandByImage = useCallback((dockerImage) => {
    if (!dockerImage) {
      return ''; // 没有选择镜像时返回空命令
    }
    
    if (dockerImage.includes('sglang')) {
      // --kv-events-config：SGL 路由的 cache_aware 策略靠引擎发布的 KV 事件做前缀匹配，SGLang 默认不发布
      return `sglang serve \\
--model-path Qwen/Qwen3-0.6B \\
--tp-size 1 \\
--host 0.0.0.0 \\
--port 8000 \\
--trust-remote-code \\
--kv-events-config '{"publisher":"zmq","endpoint":"tcp://*:5557"}'`;
    } else {
      // 默认VLLM serve命令
      return `vllm serve \\
/s3/Qwen-Qwen3-0.6B \\
--max-num-seqs 32 \\
--max-model-len 1280 \\
--tensor-parallel-size 1 \\
--host 0.0.0.0 \\
--port 8000 \\
--trust-remote-code`;
    }
  }, []);

  // 处理Docker镜像选择变化。只替换上次自动填入的命令；用户写好（或清空）的命令在改镜像时保留
  const filledCommand = useRef('');
  const handleDockerImageChange = useCallback((value) => {
    const newCommand = getDefaultCommandByImage(value);
    if (deploymentForm.getFieldValue('deploymentCommand') === filledCommand.current) {
      deploymentForm.setFieldsValue({ deploymentCommand: newCommand });
    }
    filledCommand.current = newCommand;
  }, [getDefaultCommandByImage, deploymentForm]);

  // 获取集群可用实例类型
  const fetchInstanceTypes = useCallback(async () => {
    setInstanceTypesLoading(true);
    try {
      setInstanceTypes(await fetchAvailableInstanceTypes());
      setInstanceTypesError(null);
    } catch (error) {
      console.error('Error fetching instance types:', error);
      setInstanceTypesError(error.message);
    } finally {
      setInstanceTypesLoading(false);
    }
  }, []);

  // 组件挂载时获取实例类型
  useEffect(() => {
    fetchInstanceTypes();
  }, []); // 只在组件挂载时执行一次，避免全局刷新触发重新加载

  // 移除不再使用的过滤函数

  // 使用useMemo优化实例类型选项渲染，避免频繁重新创建
  const instanceTypeOptions = useMemo(() => (
    <>
      <OptGroup label="HyperPod (ml.*)">
        {instanceTypes.hyperpod.map(type => (
          <Option key={`hp-${type.type}`} value={type.type}>
            {t('common.instanceTypeOption', { type: type.type, group: type.group, count: type.count })}
          </Option>
        ))}
      </OptGroup>
      <OptGroup label="HyperPod Karpenter (ml.*)">
        {instanceTypes.karpenterHyperPod.map((type, index) => (
          <Option key={`kar-hp-${type.type}-${type.nodePool}-${index}`} value={`${type.type}#karpenter-hyperpod#${type.nodePool}`}>
            {type.type} (Karpenter: {type.nodePool})
          </Option>
        ))}
      </OptGroup>
      <OptGroup label="EC2">
        {/* EKS NodeGroup 实例 */}
        {instanceTypes.eksNodeGroup.map(type => (
          <Option key={`eks-${type.type}-${type.nodeGroup}`} value={type.type}>
            {t('inference.instanceType.nodeGroupOption', { type: type.type, nodeGroup: type.nodeGroup, count: type.count })}
          </Option>
        ))}
        {/* Karpenter 实例 - 使用唯一的key和value来避免相同机型选择冲突 */}
        {instanceTypes.karpenter.map((type, index) => (
          <Option key={`kar-${type.type}-${type.nodePool}-${index}`} value={`${type.type}#karpenter-ec2#${type.nodePool}`}>
            {type.type} (Karpenter: {type.nodePool})
          </Option>
        ))}
      </OptGroup>
    </>
  ), [instanceTypes, t]);

  // 校验Container Entry命令格式
  const validateDeploymentCommand = (_, value) => {
    // 允许留空，使用容器镜像的默认 ENTRYPOINT/CMD
    if (!value || !value.trim()) {
      return Promise.resolve();
    }

    // 如果有值，检查命令是否有效
    const cleanCommand = value
      .replace(/\\\s*\n/g, ' ')  // 处理反斜杠换行
      .replace(/\s+/g, ' ')      // 合并多个空格
      .trim();

    if (!cleanCommand) {
      return Promise.reject(new Error(t('inference.config.invalidCommand')));
    }

    return Promise.resolve();
  };

  // 移除标签切换处理 - 不再需要

  // 处理实例类型选择，将Karpenter特殊格式转换为纯实例类型，并去重
  const processInstanceTypes = (instanceTypes) => {
    if (!instanceTypes || !Array.isArray(instanceTypes)) {
      return []; // 返回空数组而不是原值
    }

    // 处理格式转换
    const processedTypes = instanceTypes.map(type => {
      // 如果是Karpenter的特殊格式（type#source#nodePool），提取纯实例类型
      if (type.includes('#')) {
        return type.split('#')[0];
      }
      return type;
    });

    // 去重：确保没有重复的实例类型传递给后端
    return [...new Set(processedTypes)];
  };

  const handleSubmit = async (values) => {
    console.log('handleSubmit called with values:', values);

    setLoading(true);
    try {
      const deploymentConfig = {
        ...values,
        // 处理实例类型，确保后端接收到纯实例类型数组
        instanceTypes: processInstanceTypes(values.instanceTypes),
        // 如果未填写命令，传递空字符串，后端将使用镜像默认 ENTRYPOINT/CMD
        deploymentCommand: values.deploymentCommand && values.deploymentCommand.trim()
          ? values.deploymentCommand
          : ''
      };

      console.log('deploymentConfig:', deploymentConfig);
      console.log('Calling /api/deploy/container');

      const response = await fetch('/api/deploy/container', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(deploymentConfig),
      });

      const result = await response.json();
      console.log('API response:', result);

      if (result.success) {
        message.success(t('inference.config.deploySuccess', { tag: result.deploymentTag }));
        // 触发刷新事件
        resourceEventBus.emit('model-deploy', {
          deploymentTag: result.deploymentTag,
          deploymentType: 'container'
        });
      } else {
        message.error(t('inference.config.deployFailed', { error: result.error }));
      }
    } catch (error) {
      console.error('Error in handleSubmit:', error);
      message.error(t('inference.config.deployRequestFailed'));
    } finally {
      setLoading(false);
    }
  };

  const getStatusAlert = () => {
    if (!deploymentStatus) return null;
    
    const { status, message } = deploymentStatus;
    const onClose = () => dispatch(clearDeploymentStatus());
    
    if (status === 'success') {
      return (
        <Alert
          message={t('inference.config.alertSuccess')}
          description={message}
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
          message={t('inference.config.alertFailed')}
          description={message}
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

  const DeploymentForm = () => (
    <Form
      form={deploymentForm}
      layout="vertical"
      onFinish={handleSubmit}
      onFinishFailed={(errorInfo) => {
        console.log('Deployment Form validation failed:', errorInfo);
      }}
      initialValues={{
        replicas: 1,
        gpuCount: 1,
        gpuMemory: -1,
        instanceTypes: [],
        serviceType: 'clusterip',
        deploymentName: '',
        dockerImage: '', // 改为空，用户必须选择
        deploymentCommand: '', // 命令也为空，等待用户选择镜像后自动填充
        port: 8000, // 添加端口默认值
        cpuRequest: -1, // 修改为-1，表示不设置限制
        memoryRequest: -1 // 修改为-1，表示不设置限制
      }}
    >
      <Row gutter={16}>
        <Col span={12}>
          <Form.Item
            label={
              <Space>
                <TagOutlined />
                {t('inference.config.deploymentName')}
                <Tooltip title={t('inference.config.deploymentNameTooltip')}>
                  <InfoCircleOutlined />
                </Tooltip>
              </Space>
            }
            name="deploymentName"
            rules={[
              { required: true, message: t('inference.config.deploymentNameRequired') },
              { pattern: /^[a-z0-9-]+$/, message: t('inference.validation.lowercaseName') }
            ]}
          >
            <Input 
              placeholder={t('common.example', { value: 'qwen3-chat, llama2-7b' })}
              style={{ fontFamily: 'monospace' }}
            />
          </Form.Item>
        </Col>
        <Col span={12}>
          <Form.Item
            label={
              <Space>
                <ThunderboltOutlined />
                {t('common.field.replicas')}
                <Tooltip title={t('inference.config.replicasTooltip')}>
                  <InfoCircleOutlined />
                </Tooltip>
              </Space>
            }
            name="replicas"
            rules={[
              { required: true, message: t('inference.config.replicasRequired') },
              { type: 'number', min: 1, max: 10, message: t('inference.config.replicasRange') }
            ]}
          >
            <InputNumber 
              min={1} 
              max={10} 
              style={{ width: '100%' }}
              placeholder={t('inference.config.replicasPlaceholder')}
            />
          </Form.Item>
        </Col>
      </Row>

      <Row gutter={16}>
        <Col span={6}>
          <Form.Item
            label={
              <Space>
                {t('inference.config.gpuCount')}
                <Tooltip title={t('inference.config.gpuCountTooltip')}>
                  <InfoCircleOutlined />
                </Tooltip>
              </Space>
            }
            name="gpuCount"
            rules={[
              { required: true, message: t('inference.config.gpuCountRequired') },
              { type: 'number', min: 0, max: 8, message: t('inference.config.gpuCountRange') }
            ]}
          >
            <InputNumber
              min={0}
              max={8}
              style={{ width: '100%' }}
              placeholder={t('inference.config.gpuCountPlaceholder')}
            />
          </Form.Item>
        </Col>
        <Col span={6}>
          <Form.Item
            label={
              <Space>
                {t('inference.config.gpuMemory')}
                <Tooltip title={t('inference.config.gpuMemoryTooltip')}>
                  <InfoCircleOutlined />
                </Tooltip>
              </Space>
            }
            name="gpuMemory"
            rules={[
              { required: true, message: t('inference.config.gpuMemoryRequired') },
              { type: 'number', min: -1, message: t('inference.config.gpuMemoryRange') }
            ]}
          >
            <InputNumber 
              min={-1}
              addonAfter="MB"
              style={{ width: '100%' }}
              placeholder={t('inference.config.gpuMemoryPlaceholder')}
            />
          </Form.Item>
        </Col>
        <Col span={6}>
          <Form.Item
            label={t('inference.config.cpuRequest')}
            name="cpuRequest"
            rules={[
              { required: true, message: t('inference.config.cpuRequestRequired') },
              { type: 'number', min: -1, max: 32, message: t('inference.config.cpuRequestRange') }
            ]}
          >
            <InputNumber
              min={-1}
              max={32}
              addonAfter={t('inference.config.cores')}
              style={{ width: '100%' }}
              placeholder={t('inference.config.noLimitPlaceholder')}
            />
          </Form.Item>
        </Col>
        <Col span={6}>
          <Form.Item
            label={t('inference.config.memoryRequest')}
            name="memoryRequest"
            rules={[
              { required: true, message: t('inference.config.memoryRequestRequired') },
              { type: 'number', min: -1, max: 512, message: t('inference.config.memoryRequestRange') }
            ]}
          >
            <InputNumber
              min={-1}
              max={512}
              addonAfter="Gi"
              style={{ width: '100%' }}
              placeholder={t('inference.config.noLimitPlaceholder')}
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
                {t('inference.config.instanceTypes')}
                <Tooltip title={t('inference.config.instanceTypesTooltip')}>
                  <InfoCircleOutlined />
                </Tooltip>
              </Space>
            }
            required
          >
            <Space.Compact style={{ width: '100%' }}>
              <Form.Item
                name="instanceTypes"
                noStyle
                rules={[
                  {
                    required: true,
                    message: t('inference.config.instanceTypesRequired'),
                    validator: (_, value) => {
                      const processed = processInstanceTypes(value);
                      if (!processed || processed.length === 0) {
                        return Promise.reject(new Error(t('inference.config.instanceTypesRequired')));
                      }
                      return Promise.resolve();
                    }
                  }
                ]}
              >
                <Select
                  mode="multiple"
                  placeholder={t('inference.config.instanceTypesPlaceholder')}
                  loading={instanceTypesLoading}
                  style={{ fontFamily: 'monospace', flex: 1 }}
                  allowClear
                  notFoundContent={instanceTypesLoading ? t('common.state.loading') : t('inference.config.noInstanceTypes')}
                >
                  {instanceTypeOptions}
                </Select>
              </Form.Item>
              <Button
                icon={<ReloadOutlined />}
                loading={instanceTypesLoading}
                onClick={fetchInstanceTypes}
                title={t('inference.config.refreshInstanceTypes')}
              />
            </Space.Compact>
          </Form.Item>
        </Col>
      </Row>

      <Row gutter={16}>
        <Col span={18}>
          <Form.Item
            label={
              <Space>
                <DockerOutlined />
                {t('inference.config.dockerImage')}
                <Tooltip title={t('inference.config.dockerImageTooltip')}>
                  <InfoCircleOutlined />
                </Tooltip>
              </Space>
            }
            name="dockerImage"
            rules={[{ required: true, message: t('inference.config.dockerImageRequired') }]}
          >
            <AutoComplete
              options={dockerImageOptions}
              placeholder={t('inference.config.dockerImagePlaceholder')}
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
              </Space>
            }
            name="port"
            initialValue={8000}
            rules={[{ required: true, message: t('inference.config.portRequired') }]}
          >
            <InputNumber min={1} max={65535} style={{ width: '100%' }} />
          </Form.Item>
        </Col>
      </Row>

      <Form.Item
        label={
          <Space>
            <CodeOutlined />
            {t('inference.config.entryCommand')}
            <Tooltip title={t('inference.config.entryCommandTooltip')}>
              <InfoCircleOutlined />
            </Tooltip>
          </Space>
        }
        name="deploymentCommand"
        rules={[{ validator: validateDeploymentCommand }]}
      >
        <TextArea
          rows={8}
          placeholder={t('inference.config.entryCommandPlaceholder')}
          style={{ fontFamily: 'monospace', fontSize: '12px' }}
        />
      </Form.Item>

      {/* Service Type配置 */}
      <Row gutter={16} style={{ marginBottom: 16 }}>
        <Col span={12}>
          <Form.Item
            label={
              <Space>
                {t('inference.serviceType.label')}
                <Tooltip title={t('inference.serviceType.tooltip')}>
                  <InfoCircleOutlined />
                </Tooltip>
              </Space>
            }
            name="serviceType"
            rules={[
              { required: true, message: t('inference.serviceType.required') }
            ]}
          >
            <Radio.Group>
              <Radio value="external">
                <Space>
                  <GlobalOutlined />
                  {t('inference.serviceType.external')}
                </Space>
              </Radio>
              <Radio value="clusterip">
                <Space>
                  <LinkOutlined />
                  Cluster IP
                </Space>
              </Radio>
              <Radio value="modelpool">
                <Space>
                  <DatabaseOutlined />
                  {t('inference.serviceType.modelPool')}
                </Space>
              </Radio>
            </Radio.Group>
          </Form.Item>
        </Col>
        <Col span={12}>
          {/* 预留空间用于将来的配置选项 */}
        </Col>
      </Row>

      <div style={{ marginBottom: 16, padding: 12, backgroundColor: 'var(--theme-info-bg)', borderLeft: '2px solid var(--theme-info-text)' }}>
        <div style={{ fontSize: '12px', color: 'var(--theme-info-text)', marginBottom: 8 }}>
          <strong>{t('inference.config.instructionsTitle')}</strong>
        </div>
        <div style={{ fontSize: '11px', color: 'var(--theme-text-secondary)' }}>
          • {t('inference.config.instructionEntryPoint')}<br/>
          • {t('inference.config.instructionEngines')}<br/>
          • {t('inference.config.instructionGpuMatch')}<br/>
          • {t('inference.config.instructionExecutable')}
        </div>
      </div>

      {/* 部署按钮 */}
      <Form.Item>
        <Button
          type="primary"
          htmlType="submit"
          loading={loading}
          icon={<RocketOutlined />}
          className="form-submit"
        >
          {loading ? t('inference.config.deploying') : t('inference.config.deploy')}
        </Button>
      </Form.Item>
    </Form>
  );

  // Ollama 表单已移除 - 不再需要

  return (
    <div>
      {getStatusAlert()}

      {/* 直接显示Container配置表单，无需Tab层级 */}
      <DeploymentForm />
    </div>
  );
};

export default ConfigPanel;
