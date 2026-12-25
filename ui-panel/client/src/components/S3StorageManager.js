import React, { useState, useEffect } from 'react';
import { Card, Form, Input, Button, Table, Space, message, Modal, Typography, Tag, Row, Col, Alert } from 'antd';
import { CloudOutlined, DeleteOutlined, CheckCircleOutlined, ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import LoadErrorAlert from './LoadErrorAlert';
import operationRefreshManager from '../hooks/useOperationRefresh';

const { Text } = Typography;

const S3StorageManager = ({ onStorageChange }) => {
  const { t } = useTranslation();
  const [form] = Form.useForm();
  const [storages, setStorages] = useState([]);
  const [loadError, setLoadError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [createLoading, setCreateLoading] = useState(false);
  const [defaultsLoaded, setDefaultsLoaded] = useState(false);
  // 集群所在 region。region 字段填的是 bucket 的 region，两者可以不同（面板管理别的 region 的集群时）
  const [clusterRegion, setClusterRegion] = useState('');

  // 获取默认值
  const fetchDefaults = async () => {
    try {
      const response = await fetch('/api/s3-storage-defaults');
      const result = await response.json();
      if (result.success && result.defaults) {
        const { clusterRegion: defaultClusterRegion, ...fieldDefaults } = result.defaults;
        form.setFieldsValue(fieldDefaults);
        setClusterRegion(defaultClusterRegion || '');
        setDefaultsLoaded(true);
      }
    } catch (error) {
      console.error('Error fetching S3 storage defaults:', error);
    }
  };

  // 获取S3存储列表
  const fetchStorages = async () => {
    try {
      setLoading(true);
      const response = await fetch('/api/s3-storages');
      const result = await response.json();
      if (result.success) {
        setStorages(result.storages || []);
      }
      setLoadError(result.success ? null : result.error);
    } catch (error) {
      console.error('Error fetching S3 storages:', error);
      setLoadError(error.message);
    } finally {
      setLoading(false);
    }
  };

  // 创建S3存储配置
  const handleCreateStorage = async (values) => {
    try {
      setCreateLoading(true);
      const response = await fetch('/api/s3-storages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values)
      });
      
      const result = await response.json();
      if (result.success) {
        message.success(t('storage.s3.created', { name: values.name }));
        form.resetFields();
        fetchDefaults(); // resetFields 会清空默认值，重新填回
        fetchStorages();
        onStorageChange && onStorageChange(); // 触发父组件刷新
      } else {
        message.error(t('storage.s3.createFailedWithError', { error: result.error }));
      }
    } catch (error) {
      console.error('Error creating S3 storage:', error);
      message.error(t('storage.s3.createFailed'));
    } finally {
      setCreateLoading(false);
    }
  };

  // 删除S3存储配置
  const handleDeleteStorage = async (name) => {
    Modal.confirm({
      title: t('storage.s3.deleteTitle'),
      content: t('storage.s3.deleteConfirm', { name }),
      onOk: async () => {
        try {
          const response = await fetch(`/api/s3-storages/${name}`, {
            method: 'DELETE'
          });
          
          const result = await response.json();
          if (result.success) {
            message.success(t('storage.s3.deleted', { name }));
            fetchStorages();
            onStorageChange && onStorageChange(); // 触发父组件刷新
          } else {
            message.error(t('storage.s3.deleteFailedWithError', { error: result.error }));
          }
        } catch (error) {
          console.error('Error deleting S3 storage:', error);
          message.error(t('storage.s3.deleteFailed'));
        }
      }
    });
  };

  useEffect(() => {
    fetchStorages();
    fetchDefaults(); // 获取默认值（含 region）
    
    // 注册操作刷新监听
    const componentId = 's3-storage-manager';
    const unsubscribe = operationRefreshManager.subscribe(componentId, async () => {
      console.log('🔄 S3 Storage Manager: refresh triggered');
      await fetchStorages();
    });

    return () => {
      unsubscribe();
    };
  }, []);

  const columns = [
    {
      title: t('common.field.name'),
      dataIndex: 'name',
      key: 'name',
      render: (text) => <Text strong>{text}</Text>
    },
    {
      title: t('storage.s3.column.bucket'),
      dataIndex: 'bucketName',
      key: 'bucketName',
      render: (text) => <Text code>{text}</Text>
    },
    {
      title: t('common.field.region'),
      dataIndex: 'region',
      key: 'region'
    },
    {
      title: t('common.field.status'),
      dataIndex: 'status',
      key: 'status',
      render: (status) => (
        <Tag color={status === 'Ready' ? 'green' : 'orange'} icon={<CheckCircleOutlined />}>
          {status}
        </Tag>
      )
    },
    {
      title: t('storage.s3.column.pvcName'),
      dataIndex: 'pvcName',
      key: 'pvcName',
      render: (text) => <Text type="secondary">{text}</Text>
    },
    {
      title: t('common.field.actions'),
      key: 'actions',
      render: (_, record) => (
        <Button
          type="text"
          danger
          icon={<DeleteOutlined />}
          onClick={() => handleDeleteStorage(record.name)}
        >
          {t('common.action.delete')}
        </Button>
      )
    }
  ];

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
        {/* 创建S3存储 */}
        <Card 
          title={
            <Space>
              <CloudOutlined />
              {t('storage.s3.form.title')}
            </Space>
          }
          size="small"
        >
          <Alert
            message={t('storage.s3.form.firstTimeHint')}
            type="info"
            showIcon
            style={{ marginBottom: 16 }}
          />
          <Form
            form={form}
            layout="vertical"
            onFinish={handleCreateStorage}
          >
            <Row gutter={16}>
              <Col span={8}>
                <Form.Item
                  name="name"
                  label={t('storage.s3.form.storageName')}
                  rules={[{ required: true, message: t('storage.s3.form.storageNameRequired') }]}
                >
                  <Input placeholder={t('storage.s3.form.storageNamePlaceholder')} />
                </Form.Item>
              </Col>
              <Col span={8}>
                <Form.Item
                  name="bucketName"
                  label={t('storage.s3.form.bucketName')}
                  rules={[{ required: true, message: t('storage.s3.form.bucketNameRequired') }]}
                >
                  <Input placeholder={t('storage.s3.form.bucketNamePlaceholder')} />
                </Form.Item>
              </Col>
              <Col span={8}>
                <Form.Item
                  name="region"
                  label={t('storage.s3.form.bucketRegion')}
                  tooltip={t('storage.s3.form.bucketRegionTooltip')}
                  rules={[
                    { required: true, message: t('storage.s3.form.bucketRegionRequired') },
                    { pattern: /^[a-z]{2,4}(-[a-z]+)+-\d{1,2}$/, message: t('storage.s3.form.bucketRegionInvalid') }
                  ]}
                >
                  <Input placeholder="us-east-1" />
                </Form.Item>
              </Col>
            </Row>

            <Form.Item noStyle shouldUpdate={(prev, cur) => prev.region !== cur.region}>
              {({ getFieldValue }) => {
                const bucketRegion = getFieldValue('region');
                if (!bucketRegion || !clusterRegion || bucketRegion === clusterRegion) return null;
                return (
                  <Alert
                    type="warning"
                    showIcon
                    style={{ marginBottom: 16 }}
                    message={t('storage.s3.form.crossRegionWarning', { bucketRegion, clusterRegion })}
                    description={t('storage.s3.form.crossRegionDetail')}
                  />
                );
              }}
            </Form.Item>
            
            <Form.Item>
              <Button 
                type="primary" 
                htmlType="submit" 
                loading={createLoading}
              >
                {t('storage.s3.form.submit')}
              </Button>
            </Form.Item>
          </Form>
        </Card>

        {/* S3存储列表 */}
        <Card 
          title={t('storage.s3.listTitle')}
          extra={
            <Button 
              type="text" 
              icon={<ReloadOutlined />}
              onClick={fetchStorages}
              loading={loading}
            >
              {t('common.action.refresh')}
            </Button>
          }
        >
          <LoadErrorAlert error={loadError} />
          <Table
            columns={columns}
            dataSource={storages}
            rowKey="name"
            loading={loading}
            size="small"
            pagination={false}
            scroll={{ y: 200 }}
          />
        </Card>
      </Space>
    
  );
};

export default S3StorageManager;
