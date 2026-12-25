import React, { useState, useEffect } from 'react';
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
  Select,
  Tooltip,
  Typography,
  Divider,
  Modal,
  Checkbox
} from 'antd';
import {
  ScissorOutlined,
  RocketOutlined,
  InfoCircleOutlined,
  DatabaseOutlined,
  ClockCircleOutlined,
  LineChartOutlined,
  EyeOutlined,
  SaveOutlined,
  ReloadOutlined
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import LoadErrorAlert from './LoadErrorAlert';

const { Option } = Select;
const { Text, Title } = Typography;
const { TextArea } = Input;

const ScalingPanel = ({ onDeploy }) => {
  const { t } = useTranslation();
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [previewVisible, setPreviewVisible] = useState(false);
  const [generatedYaml, setGeneratedYaml] = useState('');
  const [availableDeployments, setAvailableDeployments] = useState([]);

  // Router Services 相关状态
  const [routerServices, setRouterServices] = useState([]);
  const [routerServicesLoading, setRouterServicesLoading] = useState(false);
  const [routerServicesError, setRouterServicesError] = useState(null);
  const [selectedService, setSelectedService] = useState(null);

  useEffect(() => {
    fetchAvailableDeployments();
    fetchRouterServices();
  }, []);

  const fetchAvailableDeployments = async () => {
    try {
      const response = await fetch('/api/deployments');
      const data = await response.json();
      if (data.success) {
        setAvailableDeployments(data.deployments || []);
      }
    } catch (error) {
      console.error('Error fetching deployments:', error);
    }
  };

  const fetchRouterServices = async () => {
    try {
      setRouterServicesLoading(true);
      const response = await fetch('/api/router-services');
      const data = await response.json();
      if (!data.success) throw new Error(data.error);
      setRouterServices(data.services || []);
      setRouterServicesError(null);
    } catch (error) {
      console.error('Error fetching router services:', error);
      setRouterServicesError(error.message);
    } finally {
      setRouterServicesLoading(false);
    }
  };

  // Router Service 选择处理
  const handleRouterServiceSelect = (serviceName) => {
    const service = routerServices.find(s => s.name === serviceName);
    setSelectedService(service);

    if (service) {
      // 自动填充相关字段
      form.setFieldsValue({
        serviceName: serviceName,
        routerMetricPort: service.metricPort,
        deploymentName: service.modelDeploymentName  // 使用关联的模型deployment
      });

      // 清除 serviceName 字段的验证错误
      form.setFields([
        {
          name: 'serviceName',
          errors: []
        }
      ]);
    }
  };

  const handlePreview = async () => {
    try {
      // 首先验证所有字段
      const values = await form.validateFields();

      // 检查是否选择了 Router Service
      if (!selectedService) {
        console.error('No router service selected');
        return;
      }

      // 构建配置对象（与 handleSubmit 中的逻辑相同）
      const config = {
        serviceName: values.serviceName,
        routerMetricPort: selectedService?.metricPort,
        deploymentName: selectedService?.modelDeploymentName,  // 使用关联的模型deployment
        minReplica: values.minReplica,
        maxReplica: values.maxReplica,
        kedaPollInterval: values.kedaPollInterval,
        kedaCoolDownPeriod: values.kedaCoolDownPeriod,
        scrapeInterval: values.scrapeInterval,
        enabledTriggers: values.enabledTriggers,
        // QPS Trigger 配置
        kedaTrig1ValueThreshold: values.kedaTrig1ValueThreshold,
        kedaTrig1ActThreshold: values.kedaTrig1ActThreshold,
        qpsWindow: values.qpsWindow,
        // Queue Trigger 配置
        kedaTrig2ValueThreshold: values.kedaTrig2ValueThreshold,
        kedaTrig2ActThreshold: values.kedaTrig2ActThreshold
      };

      const response = await fetch('/api/keda/unified/preview', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(config),
      });

      const result = await response.json();

      if (result.success) {
        setGeneratedYaml(result.yaml);
        setPreviewVisible(true);
      } else {
        console.error('Preview failed:', result.error, result.errors);
      }
    } catch (error) {
      // 这里捕获表单验证失败的错误，不做任何处理，让表单自己显示错误
      if (error.errorFields) {
        console.log('Form validation failed:', error.errorFields);
      } else {
        console.error('Error generating preview:', error);
      }
    }
  };

  const handleSubmit = async (values) => {
    setLoading(true);
    try {
      console.log('KEDA Scaling Config:', values);

      // 检查是否选择了 Router Service
      if (!selectedService) {
        console.error('No router service selected');
        setLoading(false);
        return;
      }

      // 构建 trigger 配置
      const triggers = [];

      if (values.enabledTriggers?.includes('qps')) {
        triggers.push({
          type: 'qps',
          valueThreshold: values.kedaTrig1ValueThreshold,
          activationThreshold: values.kedaTrig1ActThreshold,
          window: values.qpsWindow
        });
      }

      if (values.enabledTriggers?.includes('queue')) {
        triggers.push({
          type: 'queue',
          valueThreshold: values.kedaTrig2ValueThreshold,
          activationThreshold: values.kedaTrig2ActThreshold
        });
      }

      const config = {
        type: 'keda-scaling-unified',
        serviceName: values.serviceName,
        routerMetricPort: selectedService?.metricPort,
        deploymentName: selectedService?.modelDeploymentName,  // 使用关联的模型deployment
        minReplica: values.minReplica,
        maxReplica: values.maxReplica,
        kedaPollInterval: values.kedaPollInterval,
        kedaCoolDownPeriod: values.kedaCoolDownPeriod,
        scrapeInterval: values.scrapeInterval,
        triggers: triggers,
        enabledTriggers: values.enabledTriggers,
        // QPS Trigger 配置
        kedaTrig1ValueThreshold: values.kedaTrig1ValueThreshold,
        kedaTrig1ActThreshold: values.kedaTrig1ActThreshold,
        qpsWindow: values.qpsWindow,
        // Queue Trigger 配置
        kedaTrig2ValueThreshold: values.kedaTrig2ValueThreshold,
        kedaTrig2ActThreshold: values.kedaTrig2ActThreshold
      };

      console.log('Processed config:', config);

      if (onDeploy) {
        await onDeploy(config);
      }
    } catch (error) {
      console.error('Error deploying KEDA scaling:', error);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="scaling-panel">
      <Alert
        type="info"
        message={t('inference.scaling.introTitle')}
        description={t('inference.scaling.introDescription')}
        showIcon
        style={{ marginBottom: 24 }}
      />

      <Form
        form={form}
        layout="vertical"
        onFinish={handleSubmit}
        initialValues={{
          // Router Service Configuration
          serviceName: '',

          // Scaling Configuration
          minReplica: 1,
          maxReplica: 10,
          kedaPollInterval: 30,
          kedaCoolDownPeriod: 300,
          scrapeInterval: 30,

          // Trigger Configuration
          enabledTriggers: [],

          // QPS Trigger (Trigger 1)
          kedaTrig1ValueThreshold: 2.0,
          kedaTrig1ActThreshold: 1.0,
          qpsWindow: '1m',

          // Queue Depth Trigger (Trigger 2)
          kedaTrig2ValueThreshold: 10,
          kedaTrig2ActThreshold: 5
        }}
      >
        {/* Router Service Configuration */}
        <Card
          title={
            <Space>
              <DatabaseOutlined />
              <span>{t('inference.scaling.routerServiceConfig')}</span>
            </Space>
          }
          style={{ marginBottom: 16 }}
        >
          <LoadErrorAlert error={routerServicesError} />
          <Form.Item
            label={
              <Space>
                Router Service
                <Tooltip title={t('inference.scaling.routerServiceTooltip')}>
                  <InfoCircleOutlined />
                </Tooltip>
              </Space>
            }
            required
          >
            <Space.Compact style={{ width: '100%' }}>
              <Form.Item
                name="serviceName"
                noStyle
                rules={[{ required: true, message: t('inference.scaling.routerServiceRequired') }]}
              >
                <Select
                  showSearch
                  placeholder={t('inference.scaling.selectRouterService')}
                  loading={routerServicesLoading}
                  onChange={handleRouterServiceSelect}
                  onFocus={fetchRouterServices}
                  style={{ flex: 1 }}
                >
                  {routerServices.map(service => (
                    <Option key={service.name} value={service.name}>
                      {t('inference.scaling.routerServiceOption', { name: service.name, port: service.metricPort })}
                    </Option>
                  ))}
                </Select>
              </Form.Item>
              <Button
                icon={<ReloadOutlined />}
                loading={routerServicesLoading}
                onClick={fetchRouterServices}
                title={t('inference.scaling.refreshRouterServices')}
              />
            </Space.Compact>
          </Form.Item>

          {selectedService && (
            <Alert
              type="info"
              showIcon
              message={
                <div>
                  <p><strong>{t('inference.scaling.selectedRouter')}</strong> {selectedService.deploymentName} | <strong>{t('inference.scaling.selectedTarget')}</strong> {selectedService.modelDeploymentName} | <strong>{t('inference.scaling.selectedMetricPort')}</strong> {selectedService.metricPort}</p>
                </div>
              }
              style={{ marginTop: 12 }}
            />
          )}
        </Card>

        {/* Scaling Configuration */}
        <Card
          title={
            <Space>
              <LineChartOutlined />
              <span>{t('inference.scaling.scalingConfig')}</span>
            </Space>
          }
          style={{ marginBottom: 16 }}
        >
          <Row gutter={16}>
            <Col span={6}>
              <Form.Item
                label={t('inference.scaling.scrapeInterval')}
                name="scrapeInterval"
                rules={[
                  { required: true, message: t('inference.scaling.scrapeIntervalRequired') },
                  { type: 'number', min: 5, max: 300, message: t('inference.scaling.range5to300Seconds') }
                ]}
              >
                <InputNumber
                  min={5}
                  max={300}
                  style={{ width: '100%' }}
                />
              </Form.Item>
            </Col>
            <Col span={6}>
              <Form.Item
                label={t('inference.scaling.pollInterval')}
                name="kedaPollInterval"
                rules={[
                  { required: true, message: t('inference.scaling.pollIntervalRequired') },
                  { type: 'number', min: 5, max: 300, message: t('inference.scaling.range5to300Seconds') }
                ]}
              >
                <InputNumber
                  min={5}
                  max={300}
                  style={{ width: '100%' }}
                />
              </Form.Item>
            </Col>
            <Col span={6}>
              <Form.Item
                label={t('inference.scaling.cooldownPeriod')}
                name="kedaCoolDownPeriod"
                rules={[
                  { required: true, message: t('inference.scaling.cooldownPeriodRequired') },
                  { type: 'number', min: 30, max: 3600, message: t('inference.scaling.range30to3600Seconds') }
                ]}
              >
                <InputNumber
                  min={30}
                  max={3600}
                  style={{ width: '100%' }}
                />
              </Form.Item>
            </Col>
            <Col span={6}>
              <Form.Item
                label={t('inference.scaling.minReplicas')}
                name="minReplica"
                rules={[
                  { required: true, message: t('inference.scaling.minReplicasRequired') },
                  { type: 'number', min: 0, max: 100, message: t('inference.scaling.range0to100') }
                ]}
              >
                <InputNumber
                  min={0}
                  max={100}
                  style={{ width: '100%' }}
                />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item
            label={t('inference.scaling.maxReplicas')}
            name="maxReplica"
            rules={[
              { required: true, message: t('inference.scaling.maxReplicasRequired') },
              { type: 'number', min: 1, max: 100, message: t('inference.scaling.range1to100') }
            ]}
          >
            <InputNumber
              min={1}
              max={100}
              style={{ width: '200px' }}
            />
          </Form.Item>
        </Card>

        {/* Scaling Triggers */}
        <Card
          title={
            <Space>
              <LineChartOutlined />
              <span>{t('inference.scaling.triggers')}</span>
              <Tooltip title={t('inference.scaling.triggersTooltip')}>
                <InfoCircleOutlined />
              </Tooltip>
            </Space>
          }
          style={{ marginBottom: 24 }}
        >
          {/* Trigger Selection Checkboxes */}
          <Form.Item
            label={t('inference.scaling.enableTriggers')}
            name="enabledTriggers"
            rules={[{ required: true, message: t('inference.scaling.triggersRequired') }]}
          >
            <Checkbox.Group>
              <Space direction="vertical" size="large">
                <Checkbox value="qps">{t('inference.scaling.qpsTrigger')}</Checkbox>
                <Checkbox value="queue">{t('inference.scaling.queueTrigger')}</Checkbox>
              </Space>
            </Checkbox.Group>
          </Form.Item>

          <Divider />

          {/* Trigger 1: QPS per Worker Configuration */}
          <Form.Item
            noStyle
            shouldUpdate={(prevValues, currentValues) =>
              prevValues.enabledTriggers !== currentValues.enabledTriggers
            }
          >
            {({ getFieldValue }) => {
              const enabledTriggers = getFieldValue('enabledTriggers') || [];
              return enabledTriggers.includes('qps') ? (
                <Card
                  size="small"
                  title={t('inference.scaling.qpsTrigger')}
                  style={{ marginBottom: 16, backgroundColor: 'var(--theme-bg-subtle)' }}
                >
                  <Row gutter={16}>
                    <Col span={8}>
                      <Form.Item
                        label={t('inference.scaling.valueThreshold')}
                        name="kedaTrig1ValueThreshold"
                        rules={[{ required: true, message: t('inference.scaling.qpsRequired') }]}
                      >
                        <InputNumber
                          min={0}
                          step={0.1}
                          placeholder={2.0}
                          addonAfter="req/s"
                          style={{ width: '100%' }}
                        />
                      </Form.Item>
                    </Col>
                    <Col span={8}>
                      <Form.Item
                        label={t('inference.scaling.activationThreshold')}
                        name="kedaTrig1ActThreshold"
                        rules={[{ required: true, message: t('inference.scaling.qpsRequired') }]}
                      >
                        <InputNumber
                          min={0}
                          step={0.1}
                          placeholder={1.0}
                          addonAfter="req/s"
                          style={{ width: '100%' }}
                        />
                      </Form.Item>
                    </Col>
                    <Col span={8}>
                      <Form.Item
                        label={t('inference.scaling.windowLength')}
                        name="qpsWindow"
                        rules={[{ required: true, message: t('inference.scaling.qpsRequired') }]}
                      >
                        <Select>
                          <Option value="10s">{t('inference.scaling.window10s')}</Option>
                          <Option value="20s">{t('inference.scaling.window20s')}</Option>
                          <Option value="30s">{t('inference.scaling.window30s')}</Option>
                          <Option value="1m">{t('inference.scaling.window1m')}</Option>
                          <Option value="2m">{t('inference.scaling.window2m')}</Option>
                        </Select>
                      </Form.Item>
                    </Col>
                  </Row>
                  <Alert
                    type="info"
                    message={t('inference.scaling.qpsNote')}
                    showIcon
                    style={{ marginTop: 8 }}
                  />
                </Card>
              ) : null;
            }}
          </Form.Item>

          {/* Trigger 2: Queue Depth Configuration */}
          <Form.Item
            noStyle
            shouldUpdate={(prevValues, currentValues) =>
              prevValues.enabledTriggers !== currentValues.enabledTriggers
            }
          >
            {({ getFieldValue }) => {
              const enabledTriggers = getFieldValue('enabledTriggers') || [];
              return enabledTriggers.includes('queue') ? (
                <Card
                  size="small"
                  title={t('inference.scaling.queueTrigger')}
                  style={{ backgroundColor: 'var(--theme-bg-subtle)' }}
                >
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Item
                        label={t('inference.scaling.valueThreshold')}
                        name="kedaTrig2ValueThreshold"
                        rules={[{ required: true, message: t('inference.scaling.queueRequired') }]}
                      >
                        <InputNumber
                          min={0}
                          placeholder={10}
                          addonAfter={t('inference.scaling.requestsUnit')}
                          style={{ width: '100%' }}
                        />
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item
                        label={t('inference.scaling.activationThreshold')}
                        name="kedaTrig2ActThreshold"
                        rules={[{ required: true, message: t('inference.scaling.queueRequired') }]}
                      >
                        <InputNumber
                          min={0}
                          placeholder={5}
                          addonAfter={t('inference.scaling.requestsUnit')}
                          style={{ width: '100%' }}
                        />
                      </Form.Item>
                    </Col>
                  </Row>
                  <Alert
                    type="info"
                    message={t('inference.scaling.queueNote')}
                    showIcon
                    style={{ marginTop: 8 }}
                  />
                </Card>
              ) : null;
            }}
          </Form.Item>

          {/* Validation Message */}
          <Form.Item
            noStyle
            shouldUpdate={(prevValues, currentValues) =>
              prevValues.enabledTriggers !== currentValues.enabledTriggers
            }
          >
            {({ getFieldValue }) => {
              const enabledTriggers = getFieldValue('enabledTriggers') || [];
              return enabledTriggers.length === 0 ? (
                <Alert
                  type="warning"
                  message={t('inference.scaling.selectTriggerWarning')}
                  showIcon
                />
              ) : null;
            }}
          </Form.Item>
        </Card>

        {/* Action Buttons */}
        <div style={{ marginTop: '16px' }}>
          {/* Preview YAML 按钮行 */}
          <div style={{
            display: 'flex',
            justifyContent: 'flex-end',
            marginBottom: '12px',
            height: '32px'
          }}>
            <Button
              type="text"
              size="small"
              icon={<EyeOutlined />}
              onClick={handlePreview}
              style={{
                color: 'var(--theme-text-secondary)',
                fontSize: '12px',
                height: '28px',
                padding: '0 8px'
              }}
              title={t('inference.scaling.previewTooltip')}
            >
              {t('inference.scaling.preview')}
            </Button>
          </div>

          {/* Deploy 按钮 - 全宽度 */}
          <Button
            type="primary"
            htmlType="submit"
            size="large"
            loading={loading}
            icon={<RocketOutlined />}
            block
          >
            {loading ? t('inference.scaling.deploying') : t('inference.scaling.deploy')}
          </Button>
        </div>
      </Form>

      {/* YAML Preview Modal */}
      <Modal
        title={
          <Space>
            <EyeOutlined />
            {t('inference.scaling.previewTitle')}
          </Space>
        }
        open={previewVisible}
        onCancel={() => setPreviewVisible(false)}
        width={800}
        footer={[
          <Button key="close" onClick={() => setPreviewVisible(false)}>
            {t('common.action.close')}
          </Button>,
          <Button
            key="copy"
            type="primary"
            icon={<SaveOutlined />}
            onClick={() => {
              if (navigator.clipboard) {
                navigator.clipboard.writeText(generatedYaml);
              } else {
                const t = document.createElement('textarea');
                t.value = generatedYaml;
                document.body.appendChild(t);
                t.select();
                document.execCommand('copy');
                document.body.removeChild(t);
              }
            }}
          >
            {t('inference.scaling.copyToClipboard')}
          </Button>
        ]}
      >
        <TextArea
          value={generatedYaml}
          rows={20}
          style={{ fontFamily: 'monospace', fontSize: '12px' }}
          readOnly
        />
      </Modal>
    </div>
  );
};

export default ScalingPanel;