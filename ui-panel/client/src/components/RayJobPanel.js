import React, { useState } from 'react';
import { useSelector } from 'react-redux';
import { selectDeploymentStatus } from '../store/selectors';
import useInstanceInfo from '../hooks/useInstanceInfo';
import { useRecipeConfig } from '../utils/useRecipeConfig';
import RecipeConfigActions from './RecipeConfigActions';
import { useTranslation } from 'react-i18next';
import EnvVarListField from './EnvVarListField';
import {
  Form, Input, InputNumber, Button, Space, Row, Col, Alert, Typography, Select, Tooltip, Checkbox
} from 'antd';
import {
  ApartmentOutlined, PlayCircleOutlined, SettingOutlined, ThunderboltOutlined,
  CodeOutlined, DatabaseOutlined, CloudServerOutlined, HddOutlined, TagOutlined
} from '@ant-design/icons';

const { Text } = Typography;

const RayJobPanel = ({ onLaunch, hyperPodInstanceTypes, instanceTypesLoading, refreshInstanceTypes }) => {
  const deploymentStatus = useSelector(selectDeploymentStatus);
  const { t } = useTranslation();
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const { fetchInstanceInfo, infoLoading } = useInstanceInfo(form, { gpu: 'gpuPerNode', efa: 'efaPerNode' });

  const { saving, loadConfig, saveConfig } = useRecipeConfig({
    endpoint: '/api/rayjob-config',
    form,
  });

  const handleSubmit = async (values) => {
    setLoading(true);
    try {
      await saveConfig({ silent: true, values }).catch(() => {});
      await onLaunch({ ...values, recipeType: 'rayjob' });
    } finally {
      setLoading(false);
    }
  };

  const getStatusAlert = () => {
    if (!deploymentStatus) return null;
    const { type, status, message: statusMessage } = deploymentStatus;
    if (type === 'training_launch') {
      return <Alert message={statusMessage} type={status === 'success' ? 'success' : 'error'} showIcon style={{ marginBottom: 16 }} />;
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
          jobName: 'rayjob-1',
          dockerImage: 'rayproject/ray:2.61.0-py312-gpu',
          rayVersion: '2.61.0',
          instanceType: '',
          mounts: ['s3'],
          entryScriptPath: '/s3/my-project/run.sh',
          workerReplicas: 1,
          gpuPerNode: 1,
          efaPerNode: 0,
          maxRunHours: 24,
          envVars: [],
        }}
      >
        <Row gutter={16}>
          <Col span={12}>
            <Form.Item
              label={<Space><ApartmentOutlined /><Text strong>{t('training.recipe.field.jobName')}</Text></Space>}
              name="jobName"
              rules={[
                { required: true, message: t('training.recipe.validation.jobNameRequired') },
                { pattern: /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/, message: t('training.recipe.validation.jobNameInvalid') }
              ]}
            >
              <Input placeholder="rayjob-1" />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item
              label={<Space><CloudServerOutlined /><Text strong>{t('common.field.instanceType')}</Text></Space>}
              name="instanceType"
              rules={[{ required: true, message: t('training.recipe.validation.instanceTypeRequired') }]}
            >
              <Select
                placeholder={t('training.recipe.field.instanceTypePlaceholder')}
                options={hyperPodInstanceTypes}
                loading={instanceTypesLoading}
                showSearch
                filterOption={(input, option) => option.label.toLowerCase().includes(input.toLowerCase())}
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

        <Row gutter={16}>
          <Col span={16}>
            <Form.Item
              label={<Space><DatabaseOutlined /><Text strong>{t('training.recipe.field.dockerImage')}</Text></Space>}
              name="dockerImage"
              rules={[{ required: true, message: t('training.recipe.validation.dockerImageRequired') }]}
            >
              <Input placeholder={t('common.example', { value: 'rayproject/ray:2.61.0-py312-gpu' })} />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item
              label={<Tooltip title={t('training.rayJob.rayVersionTooltip')}><Space><TagOutlined /><Text strong>{t('training.rayJob.rayVersion')}</Text></Space></Tooltip>}
              name="rayVersion"
              rules={[
                { required: true, message: t('training.recipe.validation.required') },
                { pattern: /^\d+\.\d+\.\d+$/, message: t('training.rayJob.rayVersionInvalid') }
              ]}
            >
              <Input placeholder="2.61.0" />
            </Form.Item>
          </Col>
        </Row>

        <Form.Item
          label={<Space><HddOutlined /><Text strong>{t('training.recipe.field.storageMounts')}</Text></Space>}
          name="mounts"
          extra={t('training.recipe.field.storageMountsExtra')}
        >
          <Checkbox.Group
            options={[
              { label: 'S3 (/s3, s3-claim)', value: 's3' },
              { label: 'FSx (/fsx, fsx-claim)', value: 'fsx' },
            ]}
          />
        </Form.Item>

        <Form.Item
          label={
            <Tooltip title={t('training.recipe.field.entryScriptPathTooltip')}>
              <Space><CodeOutlined /><Text strong>{t('training.recipe.field.entryScriptPath')}</Text></Space>
            </Tooltip>
          }
          name="entryScriptPath"
          rules={[{ required: true, message: t('training.recipe.validation.entryScriptPathRequired') }]}
        >
          <Input placeholder="/s3/my-project/run.sh" />
        </Form.Item>

        <Row gutter={16}>
          <Col span={6}>
            <Form.Item
              label={<Tooltip title={t('training.rayJob.workerReplicasTooltip')}><Space><ThunderboltOutlined /><Text strong>{t('training.rayJob.workerReplicas')}</Text></Space></Tooltip>}
              name="workerReplicas"
              rules={[{ required: true, message: t('training.recipe.validation.required') }]}
            >
              <InputNumber min={0} max={64} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col span={6}>
            <Form.Item
              label={<Space><SettingOutlined /><Text strong>{t('training.recipe.field.gpusPerNode')}</Text></Space>}
              name="gpuPerNode"
              rules={[{ required: true, message: t('training.recipe.validation.required') }]}
            >
              <InputNumber min={1} max={8} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col span={6}>
            <Form.Item
              label={<Space><SettingOutlined /><Text strong>{t('training.recipe.field.efasPerNode')}</Text></Space>}
              name="efaPerNode"
              rules={[{ required: true, message: t('training.recipe.validation.required') }]}
            >
              <InputNumber min={0} max={32} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col span={6}>
            <Form.Item
              label={<Space><SettingOutlined /><Text strong>{t('training.recipe.field.maxRuntimeHours')}</Text></Space>}
              name="maxRunHours"
              rules={[{ required: true, message: t('training.recipe.validation.required') }]}
            >
              <InputNumber min={1} max={168} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
        </Row>

        <EnvVarListField />

        <Form.Item style={{ marginTop: 24 }}>
          <Button type="primary" htmlType="submit" icon={<PlayCircleOutlined />} loading={loading} disabled={infoLoading} className="form-submit">
            {t('training.rayJob.launch')}
          </Button>
        </Form.Item>
      </Form>
    </div>
  );
};

export default RayJobPanel;
