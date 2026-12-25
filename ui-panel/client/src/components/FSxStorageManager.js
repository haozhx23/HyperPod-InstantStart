import React, { useState, useEffect } from 'react';
import { Card, Form, Input, Button, Table, Space, message, Modal, Typography, Tag, Row, Col, Alert } from 'antd';
import { CloudOutlined, DeleteOutlined, CheckCircleOutlined, ReloadOutlined, InfoCircleOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import LoadErrorAlert from './LoadErrorAlert';

const { Text } = Typography;

const FSxStorageManager = ({ onStorageChange }) => {
  const { t } = useTranslation();
  const [form] = Form.useForm();
  const [storages, setStorages] = useState([]);
  const [loadError, setLoadError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [createLoading, setCreateLoading] = useState(false);
  const [fsxInfoLoading, setFsxInfoLoading] = useState(false);
  const [fsxInfo, setFsxInfo] = useState(null);

  // 获取活跃集群的 AWS region。FSx Lustre 必须与集群在同一 region（和 VPC），
  // 不能用 /api/aws/current-region（那是面板主机的 region，集群可能在别的 region）。
  const fetchClusterRegion = async () => {
    try {
      const response = await fetch('/api/aws/active-region');
      const result = await response.json();
      if (result.success && result.region) {
        form.setFieldValue('region', result.region);
      }
    } catch (error) {
      console.error('Error fetching active cluster AWS region:', error);
    }
  };

  // 获取FSx存储列表
  const fetchStorages = async () => {
    try {
      setLoading(true);
      const response = await fetch('/api/fsx-storages');
      const result = await response.json();
      if (result.success) {
        setStorages(result.storages || []);
        
        // 如果没有任何 FSx 配置，设置默认 name 为 fsx-claim
        if (result.storages.length === 0) {
          form.setFieldValue('name', 'fsx-claim');
        }
      }
      setLoadError(result.success ? null : result.error);
    } catch (error) {
      console.error('Error fetching FSx storages:', error);
      setLoadError(error.message);
    } finally {
      setLoading(false);
    }
  };

  // 获取FSx文件系统信息
  const handleGetFSxInfo = async () => {
    const fileSystemId = form.getFieldValue('fileSystemId');
    const region = form.getFieldValue('region');

    if (!fileSystemId) {
      message.warning(t('fsxLustreConfig.fileSystemIdRequiredFirst'));
      return;
    }

    try {
      setFsxInfoLoading(true);
      const response = await fetch('/api/fsx-info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileSystemId, region })
      });

      const result = await response.json();
      if (result.success) {
        setFsxInfo(result.fsxInfo);
        message.success(t('fsxLustreConfig.infoRetrieved'));
      } else {
        message.error(t('fsxLustreConfig.infoFailedWithError', { error: result.error }));
        setFsxInfo(null);
      }
    } catch (error) {
      console.error('Error getting FSx info:', error);
      message.error(t('fsxLustreConfig.infoFailed'));
      setFsxInfo(null);
    } finally {
      setFsxInfoLoading(false);
    }
  };

  // 创建FSx存储配置
  const handleCreateStorage = async (values) => {
    try {
      setCreateLoading(true);
      const response = await fetch('/api/fsx-storages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values)
      });

      const result = await response.json();
      if (result.success) {
        message.success(t('fsxLustreConfig.created', { name: values.name }));
        form.resetFields();
        fetchClusterRegion(); // resetFields 会清空 region，而该字段不可编辑
        setFsxInfo(null);
        fetchStorages();
        onStorageChange && onStorageChange();
      } else {
        message.error(t('fsxLustreConfig.createFailedWithError', { error: result.error }));
      }
    } catch (error) {
      console.error('Error creating FSx storage:', error);
      message.error(t('fsxLustreConfig.createFailed'));
    } finally {
      setCreateLoading(false);
    }
  };

  // 删除FSx存储配置
  const handleDeleteStorage = async (name) => {
    Modal.confirm({
      title: t('fsxLustreConfig.deleteTitle'),
      content: t('fsxLustreConfig.deleteConfirm', { name }),
      onOk: async () => {
        try {
          const response = await fetch(`/api/fsx-storages/${name}`, {
            method: 'DELETE'
          });

          const result = await response.json();
          if (result.success) {
            message.success(t('fsxLustreConfig.deleted', { name }));
            fetchStorages();
            onStorageChange && onStorageChange();
          } else {
            message.error(t('fsxLustreConfig.deleteFailedWithError', { error: result.error }));
          }
        } catch (error) {
          console.error('Error deleting FSx storage:', error);
          message.error(t('fsxLustreConfig.deleteFailed'));
        }
      }
    });
  };

  useEffect(() => {
    fetchStorages();
    fetchClusterRegion();
  }, []);

  const columns = [
    {
      title: t('common.field.name'),
      dataIndex: 'name',
      key: 'name',
      width: 120,
      render: (text) => <Text strong>{text}</Text>
    },
    {
      title: t('fsxLustreConfig.column.fileSystemId'),
      dataIndex: 'fileSystemId',
      key: 'fileSystemId',
      width: 180,
      render: (text) => <Text code>{text}</Text>
    },
    {
      title: t('fsxLustreConfig.column.pvcName'),
      dataIndex: 'pvcName',
      key: 'pvcName',
      width: 120,
      render: (text) => <Text type="secondary">{text}</Text>
    },
    {
      title: t('fsxLustreConfig.column.mount'),
      dataIndex: 'mountName',
      key: 'mountName',
      width: 100
    },
    {
      title: t('fsxLustreConfig.column.az'),
      key: 'az',
      width: 100,
      render: (_, record) => {
        const azs = Object.values(record.subnetAZs || {});
        const uniqueAZs = [...new Set(azs)];
        return (
          <Space direction="vertical" size="small">
            {uniqueAZs.map(az => (
              <Text key={az} style={{ fontSize: '11px' }}>{az}</Text>
            ))}
          </Space>
        );
      }
    },
    {
      title: t('fsxLustreConfig.column.subnets'),
      key: 'subnets',
      width: 180,
      render: (_, record) => (
        <Space direction="vertical" size="small">
          {(record.subnetIds || []).map(subnet => (
            <Text key={subnet} code style={{ fontSize: '11px' }}>{subnet}</Text>
          ))}
        </Space>
      )
    },
    {
      title: t('fsxLustreConfig.column.securityGroups'),
      dataIndex: 'securityGroupIds',
      key: 'securityGroupIds',
      width: 150,
      render: (sgs) => (
        <Space direction="vertical" size="small">
          {(sgs || []).map(sg => (
            <Text key={sg} code style={{ fontSize: '11px' }}>{sg}</Text>
          ))}
        </Space>
      )
    },
    {
      title: t('common.field.status'),
      dataIndex: 'status',
      key: 'status',
      width: 100,
      render: (status) => (
        <Tag color={status === 'Ready' ? 'green' : 'orange'} icon={<CheckCircleOutlined />}>
          {status}
        </Tag>
      )
    },
    {
      title: t('common.field.actions'),
      key: 'actions',
      width: 100,
      fixed: 'right',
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
      {/* 创建FSx存储 */}
      <Card
        title={
          <Space>
            <CloudOutlined />
            {t('fsxLustreConfig.form.title')}
          </Space>
        }
        size="small"
      >
        <Alert
          message={t('fsxLustreConfig.form.firstTimeHint')}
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
                label={t('fsxLustreConfig.form.storageName')}
                rules={[{ required: true, message: t('fsxLustreConfig.form.storageNameRequired') }]}
              >
                <Input placeholder="fsx-claim" />
              </Form.Item>
            </Col>
            <Col span={10}>
              <Form.Item
                name="fileSystemId"
                label={t('fsxLustreConfig.form.fileSystemId')}
                rules={[{ required: true, message: t('fsxLustreConfig.form.fileSystemIdRequired') }]}
              >
                <Input placeholder="fs-0123456789abcdef" />
              </Form.Item>
            </Col>
            <Col span={6}>
              <Form.Item
                name="region"
                label={t('fsxLustreConfig.form.region')}
                tooltip={t('fsxLustreConfig.form.regionTooltip')}
                rules={[{ required: true, message: t('fsxLustreConfig.form.regionRequired') }]}
              >
                <Input disabled />
              </Form.Item>
            </Col>
          </Row>

          {/* FSx 信息预览 */}
          {fsxInfo && (
            <Alert
              message={t('fsxLustreConfig.info.title')}
              description={
                <Space direction="vertical" size="small" style={{ width: '100%' }}>
                  <Text><strong>{t('fsxLustreConfig.info.dnsName')}</strong> {fsxInfo.dnsName}</Text>
                  <Text><strong>{t('fsxLustreConfig.info.mountName')}</strong> {fsxInfo.mountName}</Text>
                  <Text><strong>{t('fsxLustreConfig.info.storageCapacity')}</strong> {fsxInfo.storageCapacity} GB</Text>
                  <Text><strong>{t('fsxLustreConfig.info.lifecycle')}</strong> {fsxInfo.lifecycle}</Text>
                  <Text>
                    <strong>{t('fsxLustreConfig.info.subnets')}</strong> {(fsxInfo.subnetIds || []).map(subnet => {
                      const az = fsxInfo.subnetAZs?.[subnet];
                      return az ? `${subnet} (${az})` : subnet;
                    }).join(', ')}
                  </Text>
                  <Text><strong>{t('fsxLustreConfig.info.securityGroups')}</strong> {(fsxInfo.securityGroupIds || []).join(', ')}</Text>
                </Space>
              }
              type="success"
              showIcon
              closable
              onClose={() => setFsxInfo(null)}
              icon={<InfoCircleOutlined />}
              style={{ marginBottom: 16 }}
            />
          )}

          <Form.Item>
            <Space style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button
                icon={<InfoCircleOutlined />}
                onClick={handleGetFSxInfo}
                loading={fsxInfoLoading}
              >
                {t('fsxLustreConfig.form.getInfo')}
              </Button>
              <Button
                type="primary"
                htmlType="submit"
                loading={createLoading}
                disabled={!fsxInfo}
              >
                {t('fsxLustreConfig.form.submit')}
              </Button>
            </Space>
          </Form.Item>
        </Form>
      </Card>

      {/* FSx存储列表 */}
      <Card
        size="small"
        title={t('fsxLustreConfig.listTitle')}
        extra={
          <Button
            size="small"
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
          scroll={{ x: 1200, y: 200 }}
        />
      </Card>
    </Space>
  );
};

export default FSxStorageManager;
