import React, { useState, useEffect } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { selectDeploymentStatus } from '../store/selectors';
import { clearDeploymentStatus } from '../store/slices/webSocketSlice';
import {
  Form,
  Input, 
  Button, 
  Space, 
  Alert,
  Tooltip,
  Typography,
  Radio,
  Select
} from 'antd';
import { 
  RocketOutlined, 
  InfoCircleOutlined,
  CheckCircleOutlined,
  ExclamationCircleOutlined,
  GlobalOutlined,
  ThunderboltOutlined,
  LinkOutlined,
  ReloadOutlined
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

const { Option } = Select;

const ServiceConfigPanel = ({ onDeploy }) => {
  const { t } = useTranslation();
  const deploymentStatus = useSelector(selectDeploymentStatus);
  const dispatch = useDispatch();
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [modelPools, setModelPools] = useState([]);
  const [modelPoolsLoading, setModelPoolsLoading] = useState(false);

  // 获取可用的模型池
  const fetchModelPools = async () => {
    setModelPoolsLoading(true);
    try {
      console.log('🔍 Fetching model pools...');
      const response = await fetch('/api/deployments');
      const data = await response.json();
      
      console.log('📦 All deployments received:', data);
      
      // 过滤出模型池类型的部署
      const pools = data.filter(deployment => 
        deployment.deploymentType === 'model-pool' ||
        (deployment.labels && deployment.labels['deployment-type'] === 'model-pool')
      );
      
      console.log('🎯 Filtered model pools:', pools.length, pools.map(p => ({
        name: p.deploymentName,
        type: p.deploymentType,
        labels: p.labels
      })));
      
      setModelPools(pools);
    } catch (error) {
      console.error('❌ Error fetching model pools:', error);
    } finally {
      setModelPoolsLoading(false);
    }
  };

  useEffect(() => {
    fetchModelPools();
  }, []);

  const handleSubmit = async (values) => {
    setLoading(true);
    try {
      await onDeploy(values);
    } catch (error) {
      console.error('Error in service deployment:', error);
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
          message={t('inference.service.alertSuccess')}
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
          message={t('inference.service.alertFailed')}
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

  return (
    <>
      {getStatusAlert()}
      
      <Form
        form={form}
        layout="vertical"
        onFinish={handleSubmit}
        initialValues={{
          serviceType: 'external'
        }}
      >
        <Form.Item
          label={
            <Space>
              {t('inference.service.serviceName')}
              <Tooltip title={t('inference.service.serviceNameTooltip')}>
                <InfoCircleOutlined />
              </Tooltip>
            </Space>
          }
          name="serviceName"
          rules={[
            { required: true, message: t('inference.service.serviceNameRequired') },
            { pattern: /^[a-z0-9-]+$/, message: t('inference.validation.lowercaseName') }
          ]}
        >
          <Input 
            placeholder={t('common.example', { value: 'production-chat, testing-api' })}
            style={{ fontFamily: 'monospace' }}
          />
        </Form.Item>

        <Form.Item
          label={
            <Space>
              {t('inference.service.modelPool')}
              <Tooltip title={t('inference.service.modelPoolTooltip')}>
                <InfoCircleOutlined />
              </Tooltip>
            </Space>
          }
        >
          <div style={{ display: 'flex', gap: '8px' }}>
            <Form.Item
              name="modelPool"
              rules={[{ required: true, message: t('inference.service.modelPoolRequired') }]}
              style={{ flex: 1, marginBottom: 0 }}
              noStyle={false}
            >
              <Select
                placeholder={modelPools.length === 0 ? t('inference.service.noModelPoolsFound') : t('inference.service.selectModelPool')}
                loading={modelPoolsLoading}
                notFoundContent={modelPoolsLoading ? t('common.state.loading') : t('inference.service.noModelPoolsAvailable')}
                style={{ width: '100%' }}
              >
                {modelPools.map(pool => (
                  <Option key={pool.deploymentName} value={pool.deploymentName}>
                    {pool.deploymentName} ({pool.deploymentType}) - {pool.status}
                  </Option>
                ))}
              </Select>
            </Form.Item>
            <Button
              icon={<ReloadOutlined />}
              loading={modelPoolsLoading}
              onClick={fetchModelPools}
              title={t('inference.service.refreshModelPools')}
            />
          </div>
        </Form.Item>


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
          </Radio.Group>
        </Form.Item>

        <Form.Item>
          <Button 
            type="primary" 
            htmlType="submit" 
            loading={loading}
            icon={<RocketOutlined />}
            size="large"
            block
          >
            {loading ? t('inference.service.deploying') : t('inference.service.deploy')}
          </Button>
        </Form.Item>
      </Form>
    </>
  );
};

export default ServiceConfigPanel;
