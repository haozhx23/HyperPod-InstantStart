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
  Typography,
  Select,
  Checkbox
} from 'antd';
import {
  RocketOutlined,
  PlayCircleOutlined,
  SettingOutlined,
  ThunderboltOutlined,
  CodeOutlined,
  DatabaseOutlined,
  CloudServerOutlined
} from '@ant-design/icons';

const { Text } = Typography;

const VerlRecipePanel = ({ onLaunch, hyperPodInstanceTypes, instanceTypesLoading, refreshInstanceTypes }) => {
  const deploymentStatus = useSelector(selectDeploymentStatus);
  const { t } = useTranslation();
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const { fetchInstanceInfo, infoLoading } = useInstanceInfo(form, { gpu: 'gpuPerNode', efa: 'efaPerNode' });

  const { saving, loadConfig, saveConfig } = useRecipeConfig({
    endpoint: '/api/verl-config',
    form,
  });

  const handleSubmit = async (values) => {
    setLoading(true);
    try {
      await saveConfig({ silent: true, values }).catch(() => {});
      await onLaunch({ ...values, recipeType: 'verl' });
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
          jobName: 'verl-training-a1',
          instanceType: '',
          entryPointPath: '/s3/train-recipes/verl-v061-project/qwen-06b-grpo-kuberay.sh',
          dockerImage: 'public.ecr.aws/t5u4s6i0/hypd-verl-torch210-pub:v1118',
          workerReplicas: 1,
          gpuPerNode: 4,
          efaPerNode: 1,
          mounts: ['s3']
        }}
      >
        {/* 基础配置 */}
        <Row gutter={16}>
          <Col span={12}>
            <Form.Item
              label={
                <Space>
                  <RocketOutlined />
                  <Text strong>{t('training.recipe.field.jobName')}</Text>
                </Space>
              }
              name="jobName"
              rules={[
                { required: true, message: t('training.recipe.validation.jobNameRequired') },
                { pattern: /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/, message: t('training.recipe.validation.jobNameInvalid') }
              ]}
            >
              <Input placeholder="verl-training-a1" />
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
                  // 如果选择的是从集群获取的选项，提取实例类型；否则使用原值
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
              <DatabaseOutlined />
              <Text strong>{t('training.recipe.field.dockerImage')}</Text>
            </Space>
          }
          name="dockerImage"
          rules={[{ required: true, message: t('training.recipe.validation.dockerImageRequired') }]}
        >
          <Input placeholder="public.ecr.aws/t5u4s6i0/hypd-verl-torch210-pub:v1118" />
        </Form.Item>

        {/* 挂载选择：S3 默认勾选，FSx 可选；勾选项会注入到 RayJob YAML 的 volumes/volumeMounts */}
        <Form.Item
          label={
            <Space>
              <DatabaseOutlined />
              <Text strong>{t('verl.field.storageMounts')}</Text>
            </Space>
          }
          name="mounts"
          extra={t('verl.field.storageMountsExtra')}
        >
          <Checkbox.Group
            options={[
              { label: 'S3 (/s3, s3-claim)', value: 's3' },
              { label: 'FSx (/fsx, fsx-claim)', value: 'fsx' },
            ]}
          />
        </Form.Item>

        {/* Entry Point配置 */}
        <Form.Item
          label={
            <Space>
              <CodeOutlined />
              <Text strong>{t('verl.field.entryPointPath')}</Text>
            </Space>
          }
          name="entryPointPath"
          rules={[{ required: true, message: t('verl.validation.entryPointPathRequired') }]}
        >
          <Input placeholder="/s3/train-recipes/verl-v061-project/qwen-06b-grpo-kuberay.sh" />
        </Form.Item>

        {/* 资源配置 */}
        <Row gutter={16}>
          <Col span={6}>
            <Form.Item
              label={
                <Space>
                  <ThunderboltOutlined />
                  <Text strong>{t('verl.field.headNodes')}</Text>
                </Space>
              }
              extra={t('verl.field.headNodesExtra')}
            >
              <InputNumber value={1} disabled style={{ width: '100%', color: 'var(--theme-text-muted)' }} />
            </Form.Item>
          </Col>
          <Col span={6}>
            <Form.Item
              label={
                <Space>
                  <ThunderboltOutlined />
                  <Text strong>{t('verl.field.workerNodes')}</Text>
                </Space>
              }
              name="workerReplicas"
              rules={[{ required: true, message: t('verl.validation.workerReplicasRequired') }]}
              extra={t('verl.field.workerNodesExtra')}
            >
              <InputNumber min={0} max={100} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col span={6}>
            <Form.Item
              label={
                <Space>
                  <SettingOutlined />
                  <Text strong>{t('training.recipe.field.requestGpusPerNode')}</Text>
                </Space>
              }
              name="gpuPerNode"
              rules={[{ required: true, message: t('verl.validation.gpuCountRequired') }]}
            >
              <InputNumber min={1} max={8} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col span={6}>
            <Form.Item
              label={
                <Space>
                  <SettingOutlined />
                  <Text strong>{t('training.recipe.field.requestEfasPerNode')}</Text>
                </Space>
              }
              name="efaPerNode"
              rules={[{ required: true, message: t('training.recipe.validation.efaCountRequired') }]}
            >
              <InputNumber min={0} max={32} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
        </Row>

        {/* 部署按钮 */}
        <Form.Item style={{ marginTop: 24 }}>
          <Button
            type="primary"
            htmlType="submit"
            icon={<PlayCircleOutlined />}
            loading={loading}
            disabled={infoLoading}
            size="large"
            block
          >
            {t('verl.launch')}
          </Button>
        </Form.Item>
      </Form>
    </div>
  );
};

export default VerlRecipePanel;
