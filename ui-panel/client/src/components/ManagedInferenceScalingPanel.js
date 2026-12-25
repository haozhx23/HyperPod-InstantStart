import React, { useState, useEffect, useCallback } from 'react';
import {
  Card,
  Form,
  Row,
  Col,
  InputNumber,
  Input,
  Button,
  Space,
  Alert,
  Divider,
  Typography,
  message,
  Spin,
  Modal,
  Select,
  Tabs,
  Tooltip,
  Tag
} from 'antd';
import {
  ThunderboltFilled,
  InfoCircleOutlined,
  RocketOutlined,
  CodeOutlined,
  ReloadOutlined,
  EyeOutlined,
  CopyOutlined
} from '@ant-design/icons';
import { useTranslation, Trans } from 'react-i18next';

const { Text, Paragraph } = Typography;
const { TextArea } = Input;

const ManagedInferenceScalingPanel = () => {
  const { t } = useTranslation();
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [ampWorkspaceUrl, setAmpWorkspaceUrl] = useState(null);
  const [ampLoading, setAmpLoading] = useState(false);
  const [yamlPreview, setYamlPreview] = useState('');
  const [previewVisible, setPreviewVisible] = useState(false);
  const [inferenceDeployments, setInferenceDeployments] = useState([]);
  const [deploymentsLoading, setDeploymentsLoading] = useState(false);
  const [selectedDeployment, setSelectedDeployment] = useState(null);
  const [metricsModalVisible, setMetricsModalVisible] = useState(false);
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [availableMetrics, setAvailableMetrics] = useState({ business: [], vllm: [] });
  const [metricsCache, setMetricsCache] = useState({}); // 缓存：{ deploymentName: { business: [], vllm: [] } }

  // 获取 HyperPod Inference Operator 部署列表
  const fetchInferenceDeployments = useCallback(async () => {
    setDeploymentsLoading(true);
    try {
      const response = await fetch('/api/inference-operator/deployments');
      const data = await response.json();
      if (data.success) {
        setInferenceDeployments(data.deployments || []);
      } else {
        setInferenceDeployments([]);
      }
    } catch (error) {
      console.error('Error fetching inference deployments:', error);
      setInferenceDeployments([]);
    } finally {
      setDeploymentsLoading(false);
    }
  }, []);

  // 获取 AMP Workspace URL
  const fetchAmpWorkspace = useCallback(async () => {
    setAmpLoading(true);
    try {
      const response = await fetch('/api/cluster/amp-workspace');
      const data = await response.json();
      if (data.success && data.workspaceUrl) {
        setAmpWorkspaceUrl(data.workspaceUrl);
        form.setFieldValue('promServerAddress', data.workspaceUrl);
      } else {
        setAmpWorkspaceUrl(null);
      }
    } catch (error) {
      console.error('Error fetching AMP workspace:', error);
      setAmpWorkspaceUrl(null);
    } finally {
      setAmpLoading(false);
    }
  }, [form]);

  useEffect(() => {
    fetchAmpWorkspace();
    fetchInferenceDeployments();
  }, [fetchAmpWorkspace, fetchInferenceDeployments]);

  // 选项的值是 "<namespace>/<name>"：不同命名空间里可以有同名的部署
  const toRequest = ({ deploymentName, ...rest }) => {
    const [namespace, name] = deploymentName.split('/');
    return { ...rest, namespace, deploymentName: name };
  };

  const handlePreview = async () => {
    try {
      const values = await form.validateFields();
      const response = await fetch('/api/keda/preview-scaledobject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(toRequest(values))
      });
      const data = await response.json();
      if (data.success) {
        setYamlPreview(data.yaml);
        setPreviewVisible(true);
      }
    } catch (error) {
      console.error('Error generating preview:', error);
    }
  };

  const handleDeploy = async (values) => {
    setLoading(true);
    try {
      const response = await fetch('/api/keda/deploy-scaledobject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(toRequest(values))
      });
      const data = await response.json();
      if (data.success) {
        message.success(t('managedInference.scaling.deployed'));
        form.resetFields();
      } else {
        message.error(data.error || t('managedInference.scaling.deployFailed'));
      }
    } catch (error) {
      console.error('Error deploying scaling:', error);
      message.error(t('managedInference.scaling.deployConfigFailed'));
    } finally {
      setLoading(false);
    }
  };

  // Browse available metrics
  const handleBrowseMetrics = async () => {
    if (!selectedDeployment) {
      message.warning(t('managedInference.scaling.selectDeploymentFirst'));
      return;
    }

    setMetricsModalVisible(true);

    // 检查缓存
    if (metricsCache[selectedDeployment]) {
      setAvailableMetrics(metricsCache[selectedDeployment]);
      return;
    }

    // 无缓存，加载数据
    setMetricsLoading(true);

    try {
      const [namespace, name] = selectedDeployment.split('/');
      const response = await fetch(`/api/inference-operator/deployment/${name}/metrics?namespace=${namespace}`);
      const data = await response.json();
      
      if (data.success) {
        const metrics = {
          business: data.businessMetrics || [],
          vllm: data.vllmMetrics || []
        };
        
        // 更新显示
        setAvailableMetrics(metrics);
        
        // 保存到缓存
        setMetricsCache(prev => ({
          ...prev,
          [selectedDeployment]: metrics
        }));
      } else {
        message.error(t('managedInference.scaling.metricsFetchFailed'));
      }
    } catch (error) {
      console.error('Error fetching metrics:', error);
      message.error(t('managedInference.scaling.metricsFetchFailed'));
    } finally {
      setMetricsLoading(false);
    }
  };

  // Copy metric to clipboard
  const handleCopyMetric = (metric) => {
    const query = `avg(${metric}{resource_name="DEPLOYMENT_NAME"})`;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(query);
    } else {
      const t = document.createElement('textarea');
      t.value = query;
      document.body.appendChild(t);
      t.select();
      document.execCommand('copy');
      document.body.removeChild(t);
    }
    message.success(t('managedInference.scaling.copied'));
  };

  return (
    <div style={{ padding: '24px' }}>
      <Alert
        type="info"
        message={t('managedInference.scaling.intro.title')}
        description={t('managedInference.scaling.intro.description')}
        showIcon
        style={{ marginBottom: 24 }}
      />

      <Card
        title={
          <Space>
            <ThunderboltFilled />
            <Text strong>{t('managedInference.scaling.form.title')}</Text>
          </Space>
        }
      >
        <Form
          form={form}
          layout="vertical"
          onFinish={handleDeploy}
          initialValues={{
            deploymentName: '',
            minReplicaCount: 1,
            maxReplicaCount: 5,
            pollingInterval: 30,
            cooldownPeriod: 120,
            scaleDownStabilizationTime: 60,
            scaleUpStabilizationTime: 0,
            promQuery: 'avg(model_concurrent_requests{resource_name="DEPLOYMENT_NAME"})',
            promTargetValue: 5,
            promActivationTargetValue: 2
          }}
        >
          <Card size="small" style={{ marginBottom: 16, backgroundColor: 'var(--theme-info-bg)' }}>
            <Paragraph style={{ marginBottom: 0, fontSize: '13px' }}>
              <Trans i18nKey="managedInference.scaling.form.note" components={{ b: <strong /> }} />
            </Paragraph>
          </Card>

          {/* Target Configuration */}
          <Divider orientation="left">{t('managedInference.scaling.target.section')}</Divider>
          <Space.Compact style={{ width: '100%' }}>
            <Form.Item
              label={t('managedInference.scaling.target.deploymentName')}
              name="deploymentName"
              rules={[{ required: true, message: t('managedInference.scaling.required') }]}
              tooltip={t('managedInference.scaling.target.deploymentNameTooltip')}
              style={{ flex: 1, marginBottom: 0 }}
            >
              <Select
                placeholder={t('managedInference.scaling.target.deploymentPlaceholder')}
                loading={deploymentsLoading}
                notFoundContent={
                  deploymentsLoading ? <Spin size="small" /> : 
                  <Text type="secondary">{t('managedInference.scaling.target.noDeployments')}</Text>
                }
                showSearch
                filterOption={(input, option) =>
                  (option?.label ?? '').toLowerCase().includes(input.toLowerCase())
                }
                options={inferenceDeployments.map(dep => ({
                  label: dep.namespace === 'default' ? dep.name : `${dep.namespace}/${dep.name}`,
                  value: `${dep.namespace}/${dep.name}`
                }))}
                onChange={(value) => setSelectedDeployment(value)}
              />
            </Form.Item>
            <Button
              icon={<ReloadOutlined />}
              loading={deploymentsLoading}
              onClick={fetchInferenceDeployments}
              title={t('managedInference.scaling.target.refreshDeployments')}
              style={{ marginTop: 30 }}
            />
          </Space.Compact>

          {/* Replica Configuration */}
          <Divider orientation="left">{t('managedInference.scaling.replica.section')}</Divider>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item
                label={t('managedInference.scaling.replica.min')}
                name="minReplicaCount"
                rules={[{ required: true, message: t('managedInference.scaling.required') }]}
                tooltip={t('managedInference.scaling.replica.minTooltip')}
              >
                <InputNumber min={0} max={100} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                label={t('managedInference.scaling.replica.max')}
                name="maxReplicaCount"
                rules={[{ required: true, message: t('managedInference.scaling.required') }]}
                tooltip={t('managedInference.scaling.replica.maxTooltip')}
              >
                <InputNumber min={1} max={100} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>

          {/* Polling Configuration */}
          <Divider orientation="left">{t('managedInference.scaling.polling.section')}</Divider>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item
                label={t('managedInference.scaling.polling.interval')}
                name="pollingInterval"
                tooltip={t('managedInference.scaling.polling.intervalTooltip')}
              >
                <InputNumber min={1} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                label={t('managedInference.scaling.polling.cooldown')}
                name="cooldownPeriod"
                tooltip={t('managedInference.scaling.polling.cooldownTooltip')}
              >
                <InputNumber min={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={16}>
            <Col span={12}>
              <Form.Item
                label={t('managedInference.scaling.polling.scaleDownStabilization')}
                name="scaleDownStabilizationTime"
                tooltip={t('managedInference.scaling.polling.scaleDownStabilizationTooltip')}
              >
                <InputNumber min={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                label={t('managedInference.scaling.polling.scaleUpStabilization')}
                name="scaleUpStabilizationTime"
                tooltip={t('managedInference.scaling.polling.scaleUpStabilizationTooltip')}
              >
                <InputNumber min={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>

          {/* Prometheus Trigger */}
          <Divider orientation="left">{t('managedInference.scaling.prometheus.section')}</Divider>

          {ampLoading ? (
            <Alert
              message={t('managedInference.scaling.prometheus.ampChecking')}
              type="info"
              showIcon
              style={{ marginBottom: 16 }}
            />
          ) : ampWorkspaceUrl ? (
            <Alert
              message={t('managedInference.scaling.prometheus.ampDetected')}
              description={
                <div style={{ fontSize: '12px' }}>
                  <strong>{t('managedInference.scaling.prometheus.ampFromObservability')}</strong>
                  <br />
                  {t('managedInference.scaling.prometheus.ampAutoFilled')}
                </div>
              }
              type="success"
              showIcon
              style={{ marginBottom: 16 }}
            />
          ) : (
            <Alert
              message={t('managedInference.scaling.prometheus.ampNotFound')}
              description={t('managedInference.scaling.prometheus.ampInstallHint')}
              type="warning"
              showIcon
              style={{ marginBottom: 16 }}
            />
          )}

          <Form.Item
            label={t('managedInference.scaling.prometheus.serverAddress')}
            name="promServerAddress"
            rules={[{ required: true, message: t('managedInference.scaling.required') }]}
            tooltip={t('managedInference.scaling.prometheus.serverAddressTooltip')}
          >
            <Input 
              placeholder="https://aps-workspaces.us-west-2.amazonaws.com/workspaces/ws-xxx" 
            />
          </Form.Item>

          <Form.Item
            label={t('managedInference.scaling.prometheus.query')}
            name="promQuery"
            rules={[{ required: true, message: t('managedInference.scaling.required') }]}
            tooltip={t('managedInference.scaling.prometheus.queryTooltip')}
          >
            <TextArea
              rows={3}
              placeholder='avg(model_concurrent_requests{resource_name="DEPLOYMENT_NAME"})'
            />
          </Form.Item>

          {/* Browse Metrics Button */}
          <div style={{ marginTop: -16, marginBottom: 16 }}>
            <Button 
              icon={<EyeOutlined />}
              size="small"
              onClick={handleBrowseMetrics}
              disabled={!selectedDeployment}
            >
              {t('managedInference.scaling.prometheus.browseMetrics')}
            </Button>
            {!selectedDeployment && (
              <Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>
                {t('managedInference.scaling.prometheus.browseNeedsDeployment')}
              </Text>
            )}
            {selectedDeployment && (
              <Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>
                {t('managedInference.scaling.prometheus.browseHint')}
              </Text>
            )}
          </div>

          <Row gutter={16}>
            <Col span={12}>
              <Form.Item
                label={t('managedInference.scaling.prometheus.targetValue')}
                name="promTargetValue"
                rules={[{ required: true, message: t('managedInference.scaling.required') }]}
                tooltip={t('managedInference.scaling.prometheus.targetValueTooltip')}
              >
                <InputNumber min={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                label={t('managedInference.scaling.prometheus.activationTarget')}
                name="promActivationTargetValue"
                tooltip={t('managedInference.scaling.prometheus.activationTargetTooltip')}
              >
                <InputNumber min={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>
        </Form>
      </Card>

      {/* 按钮移到 Card 外面 */}
      <div style={{ marginTop: 16 }}>
        <Button 
          type="primary" 
          icon={<RocketOutlined />} 
          loading={loading}
          size="large"
          block
          onClick={() => form.submit()}
        >
          {t('managedInference.scaling.form.apply')}
        </Button>
      </div>

      <Modal
        title={t('managedInference.scaling.preview.title')}
        open={previewVisible}
        onCancel={() => setPreviewVisible(false)}
        width={800}
        footer={[
          <Button key="close" onClick={() => setPreviewVisible(false)}>
            {t('common.action.close')}
          </Button>
        ]}
      >
        <pre style={{ backgroundColor: 'var(--theme-bg-code)', color: 'var(--theme-code-text)', padding: 16, borderRadius: 4, maxHeight: 600, overflow: 'auto' }}>
          {yamlPreview}
        </pre>
      </Modal>

      {/* Metrics Browser Modal */}
      <Modal
        title={t('managedInference.scaling.metrics.title')}
        open={metricsModalVisible}
        onCancel={() => setMetricsModalVisible(false)}
        width={900}
        footer={[
          <Button key="close" onClick={() => setMetricsModalVisible(false)}>
            {t('common.action.close')}
          </Button>
        ]}
      >
        <Spin spinning={metricsLoading}>
          <Tabs
            items={[
              {
                key: 'business',
                label: (
                  <span>
                    <RocketOutlined /> {t('managedInference.scaling.metrics.operatorTab')}
                    <Tag color="blue" style={{ marginLeft: 8 }}>{availableMetrics.business.length}</Tag>
                  </span>
                ),
                children: (
                  <div>
                    <Paragraph type="secondary" style={{ fontSize: 12 }}>
                      {t('managedInference.scaling.metrics.operatorDescription')}
                    </Paragraph>
                    {availableMetrics.business.length === 0 ? (
                      <Alert type="warning" message={t('managedInference.scaling.metrics.none')} showIcon />
                    ) : (
                      <div style={{ maxHeight: 400, overflowY: 'auto', border: '1px solid var(--theme-border)', borderRadius: 4, padding: 8 }}>
                        {availableMetrics.business.map(metric => (
                          <div
                            key={metric}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              padding: '6px 8px',
                              backgroundColor: 'var(--theme-bg-subtle)',
                              borderRadius: 4,
                              fontSize: 13,
                              marginBottom: 4
                            }}
                          >
                            <code style={{ flex: 1 }}>{metric}</code>
                            <Tooltip title={t('managedInference.scaling.metrics.copyTemplate')}>
                              <Button
                                type="text"
                                size="small"
                                icon={<CopyOutlined />}
                                onClick={() => handleCopyMetric(metric)}
                                style={{ marginLeft: 8, flexShrink: 0 }}
                              />
                            </Tooltip>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )
              },
              {
                key: 'vllm',
                label: (
                  <span style={{ color: 'var(--theme-text-muted)' }}>
                    <CodeOutlined /> {t('managedInference.scaling.metrics.vllmTab')}
                    <Tag color="default" style={{ marginLeft: 8 }}>{availableMetrics.vllm.length}</Tag>
                  </span>
                ),
                children: (
                  <div>
                    <Alert
                      type="warning"
                      message={t('managedInference.scaling.metrics.vllmLocalOnly')}
                      description={t('managedInference.scaling.metrics.vllmLocalOnlyDescription')}
                      showIcon
                      style={{ marginBottom: 12 }}
                    />
                    {availableMetrics.vllm.length === 0 ? (
                      <Alert type="warning" message={t('managedInference.scaling.metrics.none')} showIcon />
                    ) : (
                      <div style={{ maxHeight: 400, overflowY: 'auto', border: '1px solid var(--theme-border)', borderRadius: 4, padding: 8 }}>
                        {availableMetrics.vllm.map(metric => (
                          <div
                            key={metric}
                            style={{
                              padding: '6px 8px',
                              backgroundColor: 'var(--theme-bg-subtle)',
                              borderRadius: 4,
                              fontSize: 13,
                              marginBottom: 4,
                              color: 'var(--theme-text-muted)'
                            }}
                          >
                            <code>{metric}</code>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )
              }
            ]}
          />
        </Spin>
      </Modal>
    </div>
  );
};

export default ManagedInferenceScalingPanel;
