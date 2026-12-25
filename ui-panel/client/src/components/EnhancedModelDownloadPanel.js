import { useState, useEffect, useMemo, useCallback } from 'react';
import { Form, Input, Button, Space, Collapse, message, Select, InputNumber, Row, Col, Segmented, Alert } from 'antd';
import { DownloadOutlined, KeyOutlined, RobotOutlined, SettingOutlined, ReloadOutlined, DatabaseOutlined } from '@ant-design/icons';
import operationRefreshManager from '../hooks/useOperationRefresh';
import resourceEventBus from '../utils/resourceEventBus';
import { fetchAvailableInstanceTypes } from '../utils/hyperPodInstanceTypes';
import { useTranslation } from 'react-i18next';
import LoadErrorAlert from './LoadErrorAlert';

const { Panel } = Collapse;
const { Option, OptGroup } = Select;

const EnhancedModelDownloadPanel = ({ onStorageChange }) => {
  const { t } = useTranslation();
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [storages, setStorages] = useState([]);
  const [storageError, setStorageError] = useState(null);
  const [fsxStorages, setFsxStorages] = useState([]);
  const [fsxError, setFsxError] = useState(null);
  const [instanceTypes, setInstanceTypes] = useState({ hyperpod: [], karpenterHyperPod: [], eksNodeGroup: [], karpenter: [] });
  const [instanceTypesLoading, setInstanceTypesLoading] = useState(false);
  const [instanceTypesError, setInstanceTypesError] = useState(null);
  const [repoType, setRepoType] = useState('model'); // 'model' or 'dataset'
  const selectedStorage = Form.useWatch('s3Storage', form);
  const usesS3Storage = selectedStorage && !fsxStorages.some(storage => storage.pvcName === selectedStorage);

  // 获取可用的S3存储配置
  const fetchStorages = async () => {
    try {
      const result = await (await fetch('/api/s3-storages')).json();
      if (!result.success) throw new Error(result.error);
      setStorages(result.storages || []);
      setStorageError(null);
    } catch (error) {
      console.error('Error fetching S3 storages:', error);
      setStorages([]);
      setStorageError(error.message);
    }
  };

  // 获取可用的FSx存储配置
  const fetchFsxStorages = async () => {
    try {
      const result = await (await fetch('/api/fsx-storages')).json();
      if (!result.success) throw new Error(result.error);
      setFsxStorages(result.storages || []);
      setFsxError(null);
    } catch (error) {
      console.error('Error fetching FSx storages:', error);
      setFsxStorages([]);
      setFsxError(error.message);
    }
  };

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

  // 实例类型选项
  const instanceTypeOptions = useMemo(() => (
    <>
      <OptGroup label="HyperPod (ml.*)">
        {instanceTypes.hyperpod.map(type => (
          <Option key={`hp-${type.type}`} value={type.type}>
            {t('common.instanceTypeOption', { type: type.type, group: type.group, count: type.count })}
          </Option>
        ))}
      </OptGroup>
      <OptGroup label="EC2">
        {instanceTypes.eksNodeGroup.map(type => (
          <Option key={`eks-${type.type}-${type.nodeGroup}`} value={type.type}>
            {t('inference.instanceType.nodeGroupOption', { type: type.type, nodeGroup: type.nodeGroup, count: type.count })}
          </Option>
        ))}
      </OptGroup>
    </>
  ), [instanceTypes, t]);

  useEffect(() => {
    fetchStorages();
    fetchFsxStorages();
    fetchInstanceTypes();
    
    // 暂时注释掉全局刷新监听，避免超时问题
    // const unsubscribe = globalRefreshManager.subscribe(async () => {
    //   console.log('🔄 Enhanced Model Download Panel: Global refresh triggered');
    //   await fetchStorages();
    // });
    
    // return () => {
    //   unsubscribe();
    // };
  }, []);

  // Default storage: FSx first, then s3-claim (the backend and the MCP tool choose the same S3 storage)
  const defaultStorage = (fsxStorages[0] || storages.find(s => s.pvcName === 's3-claim') || storages[0])?.pvcName;
  useEffect(() => {
    if (defaultStorage) form.setFieldValue('s3Storage', defaultStorage);
  }, [defaultStorage, form]);

  const handleDownload = async (values) => {
    try {
      setLoading(true);
      const resourceLabel = repoType === 'dataset' ? 'dataset' : 'model';
      console.log(`🚀 Starting ${resourceLabel} download with values:`, values);

      const response = await fetch('/api/download-model-enhanced', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          modelId: values.modelId,
          repoType: repoType,
          hfToken: values.hfToken || null,
          resources: {
            cpu: values.cpu ?? -1,
            memory: values.memory ?? -1,
          },
          s3Storage: values.s3Storage,
          storageType: fsxStorages.some(s => s.pvcName === values.s3Storage) ? 'fsx' : 's3',
          instanceType: values.instanceType || null,
          maxWorkers: values.maxWorkers
        }),
      });

      const result = await response.json();

      if (result.success) {
        message.success(repoType === 'dataset'
          ? t('inference.modelDownload.jobCreatedDataset', { job: result.jobName })
          : t('inference.modelDownload.jobCreatedModel', { job: result.jobName }));
        
        // 触发操作刷新（旧机制，保留兼容）
        operationRefreshManager.triggerOperationRefresh('model-download', {
          modelId: values.modelId,
          jobName: result.jobName,
          timestamp: new Date().toISOString(),
          source: 'enhanced-model-download-panel'
        });

        // 触发新的事件总线（新机制）
        resourceEventBus.emit('model-download', {
          modelId: values.modelId,
          jobName: result.jobName
        });
        
        console.log('✅ Model download initiated and refresh triggered');
        form.resetFields();
        form.setFieldValue('s3Storage', values.s3Storage); // the next download goes to the same place
      } else {
        message.error(t('inference.modelDownload.downloadFailed', { error: result.error }));
      }
    } catch (error) {
      const resourceLabel = repoType === 'dataset' ? 'dataset' : 'model';
      console.error(`❌ Error downloading ${resourceLabel}:`, error);
      message.error(repoType === 'dataset'
        ? t('inference.modelDownload.initiateFailedDataset')
        : t('inference.modelDownload.initiateFailedModel'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Form
      form={form}
      layout="vertical"
      onFinish={handleDownload}
      initialValues={{
        cpu: -1,
        memory: -1,
        maxWorkers: 8
      }}
    >
      {/* Resource Type 切换 — 全宽 Segmented，醒目 */}
      <Form.Item style={{ marginBottom: 12 }}>
        <Segmented
          block
          value={repoType}
          onChange={setRepoType}
          options={[
            { label: <Space><RobotOutlined />{t('common.field.model')}</Space>, value: 'model' },
            { label: <Space><DatabaseOutlined />{t('inference.modelDownload.dataset')}</Space>, value: 'dataset' },
          ]}
        />
      </Form.Item>

      {/* Model/Dataset ID */}
      <Form.Item
        name="modelId"
        label={repoType === 'dataset' ? t('inference.modelDownload.datasetId') : t('inference.modelDownload.modelId')}
        rules={[{ required: true, message: repoType === 'dataset' ? t('inference.modelDownload.datasetIdRequired') : t('inference.modelDownload.modelIdRequired') }]}
      >
        <Input
          placeholder={repoType === 'dataset'
            ? "e.g., HuggingFaceFW/fineweb, allenai/dolma"
            : "e.g., meta-llama/Llama-2-7b-hf, Qwen/Qwen2-7B"}
          prefix={repoType === 'dataset' ? <DatabaseOutlined /> : <RobotOutlined />}
        />
      </Form.Item>

      <LoadErrorAlert error={storageError || fsxError} />

      {/* 存储选择 — Refresh 按钮在 Select 右侧 */}
      <Form.Item
        name="s3Storage"
        label={t('inference.modelDownload.storage')}
        rules={[{ required: true, message: t('inference.modelDownload.storageRequired') }]}
      >
        <div style={{ display: 'flex', gap: 8 }}>
          <Select
            value={form.getFieldValue('s3Storage')}
            onChange={(value) => {
              form.setFieldValue('s3Storage', value);
              onStorageChange && onStorageChange(value);
            }}
            placeholder={t('inference.modelDownload.selectStorage')}
            style={{ flex: 1 }}
          >
            <OptGroup label={t('inference.modelDownload.s3StorageGroup')}>
              {storages.map(storage => (
                <Option key={storage.pvcName} value={storage.pvcName}>
                  {storage.name} ({storage.bucketName})
                </Option>
              ))}
            </OptGroup>
            <OptGroup label={t('inference.fsxLustreConfig.modelDownloadStorageGroup')}>
              {fsxStorages.map(storage => (
                <Option key={storage.pvcName} value={storage.pvcName}>
                  {storage.name} ({storage.fileSystemId})
                </Option>
              ))}
            </OptGroup>
          </Select>
          <Button
            icon={<ReloadOutlined />}
            onClick={() => { fetchStorages(); fetchFsxStorages(); }}
            title={t('inference.modelDownload.refreshStorages')}
          />
        </div>
      </Form.Item>

      {usesS3Storage && (
        <Alert
          type="info"
          showIcon
          message={t('inference.modelDownload.s3StagingTitle')}
          description={t('inference.modelDownload.s3StagingDescription')}
          style={{ marginBottom: 12 }}
        />
      )}

      {/* 高级配置折叠 */}
      <Collapse size="small" style={{ marginBottom: 16 }}>
        <Panel
          header={<Space><SettingOutlined />{t('inference.modelDownload.advanced')}</Space>}
          key="advanced"
        >
          {/* Instance Type */}
          <LoadErrorAlert title={t('common.error.instanceTypesFailed')} error={instanceTypesError} />
          <Form.Item name="instanceType" label={t('common.field.instanceType')}>
            <Select
              placeholder={t('inference.modelDownload.anyInstanceType')}
              loading={instanceTypesLoading}
              allowClear
              style={{ fontFamily: 'monospace' }}
              suffixIcon={
                <ReloadOutlined
                  style={{ cursor: 'pointer' }}
                  onClick={(e) => { e.stopPropagation(); fetchInstanceTypes(); }}
                />
              }
            >
              {instanceTypeOptions}
            </Select>
          </Form.Item>

          {/* 资源配置 */}
          <Row gutter={16}>
            <Col xs={24} sm={8}>
              <Form.Item name="cpu" label={t('inference.modelDownload.cpuCores')}>
                <InputNumber min={-1} max={32} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={8}>
              <Form.Item name="memory" label={t('inference.modelDownload.memoryGb')}>
                <InputNumber min={-1} max={128} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={8}>
              <Form.Item
                name="maxWorkers"
                label={t('inference.modelDownload.parallelFiles')}
                tooltip={t('inference.modelDownload.parallelFilesTooltip')}
                rules={[{ required: true, message: t('inference.modelDownload.parallelFilesRequired') }]}
              >
                <InputNumber min={1} max={32} precision={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>

          {/* HF Token */}
          <Form.Item
            name="hfToken"
            label="HF Token"
            tooltip={t('inference.modelDownload.hfTokenTooltip')}
          >
            <Input.Password
              placeholder="hf_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
              prefix={<KeyOutlined />}
              visibilityToggle
            />
          </Form.Item>
        </Panel>
      </Collapse>

      <Form.Item style={{ marginBottom: 0 }}>
        <Button
          type="primary"
          htmlType="submit"
          loading={loading}
          icon={<DownloadOutlined />}
          className="form-submit"
        >
          {repoType === 'dataset' ? t('inference.modelDownload.downloadDataset') : t('inference.modelDownload.downloadModel')}
        </Button>
      </Form.Item>
    </Form>
  );
};

export default EnhancedModelDownloadPanel;
