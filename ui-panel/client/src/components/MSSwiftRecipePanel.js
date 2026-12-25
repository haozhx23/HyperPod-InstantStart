import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';
import { selectDeploymentStatus } from '../store/selectors';
import useInstanceInfo from '../hooks/useInstanceInfo';
import { useRecipeConfig } from '../utils/useRecipeConfig';
import RecipeConfigActions from './RecipeConfigActions';
import { useTranslation } from 'react-i18next';
import {
  Form,
  Input,
  InputNumber,
  Button,
  Space,
  Row,
  Col,
  Alert,
  Collapse,
  Typography,
  Tooltip,
  Select,
  AutoComplete
} from 'antd';
import {
  ExperimentOutlined,
  PlayCircleOutlined,
  SettingOutlined,
  ThunderboltOutlined,
  CodeOutlined,
  DatabaseOutlined,
  CloudServerOutlined,
  QuestionCircleOutlined
} from '@ant-design/icons';

const { TextArea } = Input;
const { Panel } = Collapse;
const { Text } = Typography;

const MSSwiftRecipePanel = ({ onLaunch, hyperPodInstanceTypes, instanceTypesLoading, refreshInstanceTypes }) => {
  const deploymentStatus = useSelector(selectDeploymentStatus);
  const { t } = useTranslation();
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const { fetchInstanceInfo, infoLoading } = useInstanceInfo(form, { gpu: 'nprocPerNode', efa: 'efaCount' });
  const [commandOptions, setCommandOptions] = useState([]);
  const [commandsMap, setCommandsMap] = useState({});
  const loadedCommandsRef = useRef(false);

  const { saving, loadConfig, saveConfig } = useRecipeConfig({
    endpoint: '/api/msswift-config',
    form,
  });

  const loadCommandOptions = useCallback(async () => {
    try {
      const response = await fetch('/api/msswift-commands');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json();
      if (!result.success) throw new Error(result.error || 'Load commands failed');

      setCommandsMap(result.commands);
      setCommandOptions(Object.keys(result.commands).map((key) => ({ label: key, value: key })));
    } catch (error) {
      console.error('Error loading MS-Swift commands:', error);
    }
  }, []);

  useEffect(() => {
    if (loadedCommandsRef.current) return;
    loadedCommandsRef.current = true;
    loadCommandOptions();
  }, [loadCommandOptions]);

  const handleSubmit = async (values) => {
    setLoading(true);
    try {
      await saveConfig({ silent: true, values }).catch(() => {});

      // 将 key 转换为 value 用于 YAML 填充
      let commandValue = commandsMap[values.msswiftCommandType];
      if (!commandValue) {
        // 手动输入的命令，根据前缀自动转换
        const input = values.msswiftCommandType.trim();
        if (input.startsWith('swift ')) {
          commandValue = `swift.cli.${input.substring(6)}`;
        } else if (input.startsWith('megatron ')) {
          commandValue = `swift.cli._megatron.${input.substring(9)}`;
        } else {
          // 其他情况直接透传
          commandValue = input;
        }
      }
      
      await onLaunch({ 
        ...values, 
        msswiftCommandType: commandValue,
        recipeType: 'msswift' 
      });
    } finally {
      setLoading(false);
    }
  };

  const getStatusAlert = () => {
    if (!deploymentStatus) return null;

    const { type, status, message: statusMessage } = deploymentStatus;
    
    if (type === 'training_launch') {
      return (
        <Alert
          message={statusMessage}
          type={status === 'success' ? 'success' : 'error'}
          showIcon
          style={{ marginBottom: 16 }}
        />
      );
    }
    
    return null;
  };

  return (
    <div>
      <RecipeConfigActions
        saving={saving}
        onSave={() => saveConfig()}
        onReload={async () => {
          await Promise.allSettled([
            loadConfig(),
            loadCommandOptions(),
            refreshInstanceTypes?.(),
          ]);
        }}
        reloadTooltip={t('training.msswift.reloadTooltip')}
      />
      {getStatusAlert()}

      <Form
        form={form}
        layout="vertical"
        onFinish={handleSubmit}
      >
        {/* 基础配置 */}
        <Row gutter={16}>
          <Col span={12}>
            <Form.Item
              label={
                <Space>
                  <ExperimentOutlined />
                  <Text strong>{t('training.recipe.field.jobName')}</Text>
                </Space>
              }
              name="trainingJobName"
              rules={[
                { required: true, message: t('training.recipe.validation.trainingJobNameRequired') },
                { pattern: /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/, message: t('training.recipe.validation.jobNameInvalid') }
              ]}
            >
              <Input placeholder="msswift-1" />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item
              label={
                <Space>
                  <CloudServerOutlined />
                  <Text strong>{t('common.field.instanceType')}</Text>
                </Space>
              }
              name="instanceType"
              rules={[{ required: true, message: t('training.recipe.validation.instanceTypeRequired') }]}
            >
              <Select
                placeholder={t('training.recipe.field.instanceTypePlaceholder')}
                options={hyperPodInstanceTypes}
                loading={instanceTypesLoading}
                showSearch
                filterOption={(inputValue, option) =>
                  option.label.toLowerCase().indexOf(inputValue.toLowerCase()) !== -1
                }
                onSelect={(value, option) => {
                  const instanceType = option.instanceType || value.split('-')[0];
                  form.setFieldValue('instanceType', instanceType);
                  fetchInstanceInfo(instanceType);
                }}
                style={{ width: '100%' }}
              />
            </Form.Item>
          </Col>
        </Row>

        {/* Docker Image */}
        <Form.Item
          label={
            <Space>
              <DatabaseOutlined />
              <Text strong>{t('training.recipe.field.dockerImage')}</Text>
            </Space>
          }
          name="dockerImage"
          rules={[{ required: true, message: t('training.recipe.validation.dockerImageRequired') }]}
        >
          <Input placeholder="public.ecr.aws/t5u4s6i0/hypd-msswift-torch210-pub:v1214" />
        </Form.Item>

        {/* 资源配置 */}
        <Row gutter={16}>
          <Col span={8}>
            <Form.Item
              label={
                <Space>
                  <SettingOutlined />
                  <Text strong>{t('training.recipe.field.requestEfasPerNode')}</Text>
                </Space>
              }
              name="efaCount"
              rules={[{ required: true, message: t('training.recipe.validation.efaCountRequired') }]}
            >
              <InputNumber min={0} max={32} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item
              label={
                <Space>
                  <SettingOutlined />
                  <Text strong>{t('training.recipe.field.requestGpusPerNode')}</Text>
                </Space>
              }
              name="nprocPerNode"
              rules={[{ required: true, message: t('training.recipe.validation.gpusPerNodeRequired') }]}
            >
              <InputNumber min={1} max={64} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item
              label={
                <Space>
                  <ThunderboltOutlined />
                  <Text strong>{t('training.recipe.field.requestNodes')}</Text>
                </Space>
              }
              name="replicas"
              rules={[{ required: true, message: t('training.recipe.validation.replicasRequired') }]}
            >
              <InputNumber min={1} max={100} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
        </Row>

        {/* MS-Swift配置 */}
        <Row gutter={16}>
          <Col span={8}>
            <Form.Item
              label={
                <Space>
                  <CodeOutlined />
                  <Text strong>{t('training.msswift.project')}</Text>
                  <Tooltip title={t('training.msswift.projectTooltip')}>
                    <QuestionCircleOutlined style={{ color: 'var(--theme-info-text)' }} />
                  </Tooltip>
                </Space>
              }
              name="msswiftRecipeRunPath"
              rules={[{ required: true, message: t('training.msswift.projectRequired') }]}
            >
              <Input placeholder="/s3/train-recipes/ms-swift-project/" />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item
              label={
                <Space>
                  <CodeOutlined />
                  <Text strong>{t('training.msswift.commandType')}</Text>
                </Space>
              }
              name="msswiftCommandType"
              rules={[{ required: true, message: t('training.msswift.commandTypeRequired') }]}
            >
              <AutoComplete
                placeholder={t('training.msswift.commandTypePlaceholder')}
                options={commandOptions}
                filterOption={(inputValue, option) =>
                  option.label.toLowerCase().indexOf(inputValue.toLowerCase()) >= 0
                }
              />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item
              label={
                <Space>
                  <CodeOutlined />
                  <Text strong>{t('training.msswift.configFile')}</Text>
                </Space>
              }
              name="msswiftRecipeYamlFile"
              rules={[
                { required: true, message: t('training.msswift.configFileRequired') }
              ]}
            >
              <Input placeholder="sample1-sft.json" />
            </Form.Item>
          </Col>
        </Row>

        {/* MLFlow配置 */}
        {/* Temporarily hidden - SageMaker MLFlow ARN field
        <Form.Item
          label={
            <Space>
              <DatabaseOutlined />
              <Text strong>SageMaker MLFlow ARN (Optional)</Text>
            </Space>
          }
          name="mlflowTrackingUri"
          rules={[
            { 
              pattern: /^(arn:aws:sagemaker:|$)/, 
              message: 'Must be a valid SageMaker ARN or leave empty to disable MLFlow' 
            }
          ]}
          extra="Leave empty to disable MLFlow tracking for this training job"
        >
          <Input placeholder="" />
        </Form.Item>
        */}

        {/* 高级配置。forceRender：折叠着的字段也要注册，否则提交和保存时会丢掉它的值 */}
        <Collapse ghost>
          <Panel 
            forceRender
            header={
              <Space>
                <SettingOutlined />
                <Text strong>{t('training.recipe.field.advancedSettings')}</Text>
              </Space>
            } 
            key="logMonitoring"
          >
            <Form.Item
              label={
                <Space>
                  <DatabaseOutlined />
                  <Text strong>{t('training.recipe.field.logMonitoringConfig')}</Text>
                </Space>
              }
              name="logMonitoringConfig"
              extra={t('training.recipe.field.logMonitoringConfigExtra')}
            >
              <TextArea
                rows={6}
                placeholder={`logMonitoringConfiguration: 
  - name: "JobStart"
    logPattern: ".*Experiment configuration.*"
    expectedStartCutOffInSeconds: 120
  - name: "HighLossDetection"
    logPattern: ".*\\[train\\.py:\\d+\\] Batch \\d+ Loss: (\\d+\\.\\d+).*"
    metricThreshold: 1
    operator: "lteq"
    metricEvaluationDataPoints: 100`}
              />
            </Form.Item>
          </Panel>
        </Collapse>

        {/* 部署按钮 */}
        <Form.Item style={{ marginTop: 24 }}>
          <Button
            type="primary"
            htmlType="submit"
            icon={<PlayCircleOutlined />}
            loading={loading}
            disabled={infoLoading}
            className="form-submit"
          >
            {t('training.recipe.launch.hyperpodTraining')}
          </Button>
        </Form.Item>
      </Form>
    </div>
  );
};

export default MSSwiftRecipePanel;
