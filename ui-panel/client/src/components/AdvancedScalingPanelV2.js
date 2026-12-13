import React, { useState, useEffect } from 'react';
import {
  Card,
  Form,
  Row,
  Col,
  Input,
  InputNumber,
  Select,
  Button,
  Space,
  Alert,
  Radio,
  Tooltip,
  Collapse,
  message,
  Spin
} from 'antd';
import {
  ShareAltOutlined,
  RocketOutlined,
  GlobalOutlined,
  LinkOutlined,
  InfoCircleOutlined,
  SettingOutlined,
  ReloadOutlined
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import './AdvancedScalingPanelV2.css';

const { Option } = Select;
const { Panel } = Collapse;

const AdvancedScalingPanelV2 = ({ onDeploy }) => {
  const { t } = useTranslation();
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [routingPolicy, setRoutingPolicy] = useState('cache_aware');
  const [selectedDeployment, setSelectedDeployment] = useState('');
  const [availableDeployments, setAvailableDeployments] = useState([]);

  // 获取SGLang部署列表
  const fetchDeployments = async () => {
    setRefreshing(true);
    try {
      const response = await fetch('/api/sglang-deployments');
      const data = await response.json();

      if (data.success) {
        setAvailableDeployments(data.deployments);

        // 如果当前没有选择或选择的部署不在列表中，自动选择第一个
        if (!selectedDeployment || !data.deployments.find(d => d.deploymentTag === selectedDeployment)) {
          if (data.deployments.length > 0) {
            const firstDeployment = data.deployments[0].deploymentTag;
            setSelectedDeployment(firstDeployment);
            form.setFieldsValue({ targetDeployment: firstDeployment });
          }
        }

        message.success(t('inference.routing.foundDeployments', { n: data.deployments.length }));
      } else {
        message.error(t('inference.routing.fetchFailed', { error: data.error }));
        setAvailableDeployments([]);
      }
    } catch (error) {
      console.error('Error fetching deployments:', error);
      message.error(t('inference.routing.fetchRequestFailed'));
      setAvailableDeployments([]);
    } finally {
      setRefreshing(false);
    }
  };

  // 组件加载时获取部署列表
  useEffect(() => {
    fetchDeployments();
  }, []);



  const handleSubmit = async (values) => {
    setLoading(true);
    try {
      console.log('Routing Config:', values);

      // 自动生成 router deployment 名称：{targetDeployment}-sglgw
      const routerDeploymentName = `${values.targetDeployment}-sglgw`;

      // 构建配置对象
      const config = {
        type: 'advanced-scaling',
        sglangRouter: {
          deploymentName: routerDeploymentName,
          routingPolicy: values.routingPolicy || 'cache_aware',
          routerPort: values.routerPort || 30000,

          // 使用用户选择的serviceType
          serviceType: values.serviceType,

          // 服务发现配置 - 固定针对sglang类型的deployment（worker 端口由 router 从 EndpointSlice 读取）
          targetDeployment: values.targetDeployment,

          // Cache-Aware策略参数（sgl-router 的 --cache-affinity-*）
          cacheMinMatchedTokens: values.cacheMinMatchedTokens,
          cacheMinMatchRatio: values.cacheMinMatchRatio
        }
      };

      if (onDeploy) {
        await onDeploy(config);
      }
    } catch (error) {
      console.error('Error deploying routing:', error);
    } finally {
      setLoading(false);
    }
  };


  return (
    <div className="advanced-scaling-v2">
      <Alert
        type="info"
        message={t('inference.routing.introTitle')}
        description={t('inference.routing.introDescription')}
        showIcon
        style={{ marginBottom: 24 }}
      />

      <Form
        form={form}
        layout="vertical"
        onFinish={handleSubmit}
        initialValues={{
          routingPolicy: 'cache_aware',
          routerPort: 30000,
          serviceType: 'clusterip', // 默认为Cluster IP
          targetDeployment: '', // 将通过fetchDeployments动态设置
          // 与 sgl-router 0.1.0 的默认值一致：命中比例 0 等同于不设比例要求
          cacheMinMatchedTokens: 1024,
          cacheMinMatchRatio: 0
        }}
      >
        {/* SGLang Router Basic Configuration */}
        <Card
          title={
            <Space>
              <ShareAltOutlined />
              <span>{t('inference.routing.routerConfig')}</span>
            </Space>
          }
          className="section-card"
          style={{ marginBottom: 24 }}
        >
          <Row gutter={16}>
            <Col span={24}>
              <Form.Item
                label={
                  <Space>
                    {t('inference.routing.targetDeployment')}
                    <Tooltip title={t('inference.routing.targetDeploymentTooltip')}>
                      <InfoCircleOutlined />
                    </Tooltip>
                  </Space>
                }
                required
              >
                <Space.Compact style={{ width: '100%' }}>
                  <Form.Item
                    name="targetDeployment"
                    noStyle
                    rules={[{ required: true, message: t('inference.routing.targetDeploymentRequired') }]}
                  >
                    <Select
                      placeholder={refreshing ? t('inference.routing.loadingDeployments') : t('inference.routing.selectDeployment')}
                      onChange={(value) => setSelectedDeployment(value)}
                      loading={refreshing}
                      notFoundContent={refreshing ? <Spin size="small" /> : t('inference.routing.noDeployments')}
                      style={{ flex: 1 }}
                    >
                      {availableDeployments.map(deployment => (
                        <Option key={deployment.deploymentTag} value={deployment.deploymentTag}>
                          <Space>
                            <span>{deployment.deploymentTag}</span>
                            <span style={{ color: 'var(--theme-text-secondary)' }}>
                              {t('inference.routing.deploymentOption', { port: deployment.port, status: deployment.status })}
                            </span>
                          </Space>
                        </Option>
                      ))}
                    </Select>
                  </Form.Item>
                  <Button
                    icon={<ReloadOutlined />}
                    loading={refreshing}
                    onClick={fetchDeployments}
                    title={t('inference.routing.refreshDeployments')}
                  />
                </Space.Compact>
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={16}>
            <Col span={12}>
              <Form.Item
                label={t('inference.routing.routingPolicy')}
                name="routingPolicy"
                rules={[{ required: true, message: t('inference.routing.routingPolicyRequired') }]}
              >
                <Select onChange={setRoutingPolicy}>
                  <Option value="cache_aware">{t('inference.routing.policyCacheAware')}</Option>
                  <Option value="round_robin">{t('inference.routing.policyRoundRobin')}</Option>
                  <Option value="random">{t('inference.routing.policyRandom')}</Option>
                </Select>
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                label={t('inference.routing.routerPort')}
                name="routerPort"
                rules={[{ required: true, message: t('inference.routing.routerPortRequired') }]}
              >
                <InputNumber
                  min={8000}
                  max={65535}
                  style={{ width: '100%' }}
                />
              </Form.Item>
            </Col>
          </Row>

          {/* Service Type配置 */}
          <Row gutter={16}>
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
                </Radio.Group>
              </Form.Item>
            </Col>
            <Col span={12}>
              {/* 预留空间用于将来的配置选项 */}
            </Col>
          </Row>


          <Alert
            type="info"
            message={t('inference.routing.serviceNoteTitle')}
            description={t('inference.routing.serviceNoteDescription')}
            style={{ marginTop: 16 }}
          />
        </Card>


        {/* Advanced Configuration - Only show for cache_aware policy */}
        {routingPolicy === 'cache_aware' && (
          <Collapse style={{ marginBottom: 24 }}>
            <Panel
              header={
                <Space>
                  <SettingOutlined />
                  <span>{t('inference.routing.cacheAwareSettings')}</span>
                </Space>
              }
              key="cache-aware-settings"
            >
              <Row gutter={16}>
                <Col span={12}>
                  <Form.Item
                    label={
                      <Space>
                        {t('inference.routing.cacheMinMatchedTokens')}
                        <Tooltip title={t('inference.routing.cacheMinMatchedTokensTooltip')}>
                          <InfoCircleOutlined />
                        </Tooltip>
                      </Space>
                    }
                    name="cacheMinMatchedTokens"
                  >
                    <InputNumber
                      min={0}
                      precision={0}
                      step={128}
                      style={{ width: '100%' }}
                    />
                  </Form.Item>
                </Col>
                <Col span={12}>
                  <Form.Item
                    label={
                      <Space>
                        {t('inference.routing.cacheMinMatchRatio')}
                        <Tooltip title={t('inference.routing.cacheMinMatchRatioTooltip')}>
                          <InfoCircleOutlined />
                        </Tooltip>
                      </Space>
                    }
                    name="cacheMinMatchRatio"
                  >
                    <InputNumber
                      min={0}
                      max={1}
                      step={0.1}
                      style={{ width: '100%' }}
                    />
                  </Form.Item>
                </Col>
              </Row>
            </Panel>
          </Collapse>
        )}

        <Form.Item>
          <Button
            type="primary"
            htmlType="submit"
            loading={loading}
            icon={<RocketOutlined />}
            size="large"
            block
          >
            {loading ? t('inference.routing.deploying') : t('inference.routing.deploy')}
          </Button>
        </Form.Item>
      </Form>
    </div>
  );
};

export default AdvancedScalingPanelV2;