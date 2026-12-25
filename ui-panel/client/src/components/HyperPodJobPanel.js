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
  RocketOutlined, PlayCircleOutlined, SettingOutlined, ThunderboltOutlined,
  CodeOutlined, DatabaseOutlined, CloudServerOutlined, HddOutlined
} from '@ant-design/icons';

const { Text } = Typography;

const HyperPodJobPanel = ({ onLaunch, hyperPodInstanceTypes, instanceTypesLoading, refreshInstanceTypes }) => {
  const deploymentStatus = useSelector(selectDeploymentStatus);
  const { t } = useTranslation();
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const { fetchInstanceInfo, infoLoading } = useInstanceInfo(form, { gpu: 'nprocPerNode', efa: 'efaPerNode' });

  const { saving, loadConfig, saveConfig } = useRecipeConfig({
    endpoint: '/api/hyperpodrun-job-config',
    form,
  });

  const handleSubmit = async (values) => {
    setLoading(true);
    try {
      await saveConfig({ silent: true, values }).catch(() => {});
      await onLaunch({ ...values, recipeType: 'hyperpodrun-job' });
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

      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message={t('training.hyperpodJob.entryScriptInfo')}
      />

      <Form
        form={form}
        layout="vertical"
        onFinish={handleSubmit}
        initialValues={{
          jobName: 'hyperpodrun-job-1',
          dockerImage: 'public.ecr.aws/t5u4s6i0/hypd-training-op-torch210-pub:v1211',
          instanceType: '',
          mounts: ['s3'],
          entryScriptPath: '/s3/my-project/run.sh',
          replicas: 1,
          nprocPerNode: 1,
          efaPerNode: 0,
          envVars: [],
        }}
      >
        <Row gutter={16}>
          <Col span={12}>
            <Form.Item
              label={<Space><RocketOutlined /><Text strong>{t('training.recipe.field.jobName')}</Text></Space>}
              name="jobName"
              rules={[
                { required: true, message: t('training.recipe.validation.jobNameRequired') },
                { pattern: /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/, message: t('training.recipe.validation.jobNameInvalid') }
              ]}
            >
              <Input placeholder="hyperpodrun-job-1" />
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

        <Form.Item
          label={<Space><DatabaseOutlined /><Text strong>{t('training.recipe.field.dockerImage')}</Text></Space>}
          name="dockerImage"
          rules={[{ required: true, message: t('training.recipe.validation.dockerImageRequired') }]}
        >
          <Input placeholder={t('common.example', { value: '<acct>.dkr.ecr.<region>.amazonaws.com/<repo>:<tag>' })} />
        </Form.Item>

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
          <Col span={8}>
            <Form.Item
              label={<Space><ThunderboltOutlined /><Text strong>{t('training.hyperpodJob.replicasNodes')}</Text></Space>}
              name="replicas"
              rules={[{ required: true, message: t('training.recipe.validation.required') }]}
            >
              <InputNumber min={1} max={64} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item
              label={<Space><SettingOutlined /><Text strong>{t('training.hyperpodJob.gpusPerNodeNproc')}</Text></Space>}
              name="nprocPerNode"
              rules={[{ required: true, message: t('training.recipe.validation.required') }]}
            >
              <InputNumber min={1} max={8} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item
              label={<Space><SettingOutlined /><Text strong>{t('training.recipe.field.efasPerNode')}</Text></Space>}
              name="efaPerNode"
              rules={[{ required: true, message: t('training.recipe.validation.required') }]}
            >
              <InputNumber min={0} max={32} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
        </Row>

        <EnvVarListField />

        <Form.Item style={{ marginTop: 24 }}>
          <Button type="primary" htmlType="submit" icon={<PlayCircleOutlined />} loading={loading} disabled={infoLoading} className="form-submit">
            {t('training.hyperpodJob.launch')}
          </Button>
        </Form.Item>
      </Form>
    </div>
  );
};

export default HyperPodJobPanel;
