import React, { useState } from 'react';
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
  Select
} from 'antd';
import {
  CodeOutlined,
  PlayCircleOutlined,
  SettingOutlined,
  ThunderboltOutlined,
  FolderOutlined,
  FileOutlined,
  CloudServerOutlined
} from '@ant-design/icons';

const { TextArea } = Input;
const { Panel } = Collapse;
const { Text } = Typography;

const ScriptRecipePanel = ({ onLaunch, hyperPodInstanceTypes, instanceTypesLoading, refreshInstanceTypes }) => {
  const deploymentStatus = useSelector(selectDeploymentStatus);
  const { t } = useTranslation();
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const { fetchInstanceInfo, infoLoading } = useInstanceInfo(form, { gpu: 'nprocPerNode', efa: 'efaCount' });

  const { saving, loadConfig, saveConfig } = useRecipeConfig({
    endpoint: '/api/script-config',
    form,
  });

  const handleSubmit = async (values) => {
    setLoading(true);
    try {
      await saveConfig({ silent: true, values }).catch(() => {});
      await onLaunch({ ...values, recipeType: 'script' });
    } catch (error) {
      console.error('Error launching script training:', error);
      throw error;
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
          await loadConfig().catch(() => {});
          await refreshInstanceTypes?.();
        }}
        reloadTooltip={t('training.recipe.actions.reloadWithInstanceTypes')}
      />
      {getStatusAlert()}

      <Form
        form={form}
        layout="vertical"
        onFinish={handleSubmit}
        initialValues={{
          trainingJobName: 'hypd-recipe-script-1',
          dockerImage: 'public.ecr.aws/t5u4s6i0/hypd-training-op-torch210-pub:v1211',
          instanceType: '',
          nprocPerNode: 1,
          replicas: 1,
          efaCount: 16,
          projectPath: '/s3/training_code/my-training-project/',
          entryPath: 'train.sh',
          mlflowTrackingUri: '',
          logMonitoringConfig: ''
        }}
      >
        {/* 基础配置 */}
        <Row gutter={16}>
          <Col span={12}>
            <Form.Item
              label={
                <Space>
                  <CodeOutlined />
                  <Text strong>{t('training.recipe.field.trainingJobName')}</Text>
                </Space>
              }
              name="trainingJobName"
              rules={[
                { required: true, message: t('training.recipe.validation.trainingJobNameRequired') },
                { pattern: /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/, message: t('training.recipe.validation.jobNameInvalid') }
              ]}
            >
              <Input placeholder="hypd-recipe-script-1" />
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

        {/* Docker Image - 单独一行 */}
        <Form.Item
          label={
            <Space>
              <CloudServerOutlined />
              <Text strong>{t('training.recipe.field.dockerImage')}</Text>
            </Space>
          }
          name="dockerImage"
          rules={[{ required: true, message: t('training.recipe.validation.dockerImageRequired') }]}
        >
          <Input placeholder="public.ecr.aws/t5u4s6i0/hypd-training-op-torch210-pub:v1211" />
        </Form.Item>

        {/* 资源配置 */}
        <Row gutter={16}>
          <Col span={8}>
            <Form.Item
              label={
                <Space>
                  <SettingOutlined />
                  <Text strong>{t('training.script.numProcPerNode')}</Text>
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
                  <Text strong>{t('training.recipe.field.numReplicas')}</Text>
                </Space>
              }
              name="replicas"
              rules={[{ required: true, message: t('training.recipe.validation.replicasRequired') }]}
            >
              <InputNumber min={1} max={100} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item
              label={
                <Space>
                  <SettingOutlined />
                  <Text strong>{t('training.script.efaCount')}</Text>
                </Space>
              }
              name="efaCount"
              rules={[{ required: true, message: t('training.recipe.validation.efaCountRequired') }]}
            >
              <InputNumber min={0} max={32} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
        </Row>

        {/* Script配置 - 核心部分 */}
        <Row gutter={16}>
          <Col span={16}>
            <Form.Item
              label={
                <Space>
                  <FolderOutlined />
                  <Text strong>{t('training.script.projectPath')}</Text>
                </Space>
              }
              name="projectPath"
              rules={[
                { required: true, message: t('training.script.projectPathRequired') },
                { pattern: /^\//, message: t('training.script.projectPathInvalid') }
              ]}
              extra={t('training.script.projectPathExtra')}
            >
              <Input placeholder="/s3/training_code/my-training-project/" />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item
              label={
                <Space>
                  <FileOutlined />
                  <Text strong>{t('training.script.entryScript')}</Text>
                </Space>
              }
              name="entryPath"
              rules={[
                { required: true, message: t('training.recipe.validation.entryScriptPathRequired') }
              ]}
              extra={t('training.script.entryScriptExtra')}
            >
              <Input placeholder="train.sh" />
            </Form.Item>
          </Col>
        </Row>

        {/* MLFlow配置 */}
        <Form.Item
          label={
            <Space>
              <CloudServerOutlined />
              <Text strong>{t('training.recipe.field.mlflowArn')}</Text>
            </Space>
          }
          name="mlflowTrackingUri"
          rules={[
            { 
              pattern: /^(arn:aws:sagemaker:|$)/, 
              message: t('training.recipe.validation.mlflowArnInvalid') 
            }
          ]}
          extra={t('training.recipe.field.mlflowArnExtra')}
        >
          <Input placeholder="" />
        </Form.Item>

        {/* 高级配置 - 可折叠。forceRender：折叠着的字段也要注册，否则提交和保存时会丢掉它的值 */}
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
                  <SettingOutlined />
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
    logPattern: ".*Training started.*"
    expectedStartCutOffInSeconds: 120
  - name: "HighLossDetection"
    logPattern: ".*Loss: (\\d+\\.\\d+).*"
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
            {t('training.script.launch')}
          </Button>
        </Form.Item>
      </Form>
    </div>
  );
};

export default ScriptRecipePanel;
