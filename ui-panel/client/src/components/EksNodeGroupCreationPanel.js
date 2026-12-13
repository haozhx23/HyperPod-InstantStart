import React, { useState, useEffect } from 'react';
import { Card, Form, Input, Select, InputNumber, Button, Switch, message, Space, Typography, AutoComplete } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

const { Text } = Typography;
const { Option } = Select;

const EksNodeGroupCreationPanel = ({ onCreated }) => {
  const { t } = useTranslation();
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [clusterInfo, setClusterInfo] = useState(null);
  const [eksSecurityGroup, setEksSecurityGroup] = useState(null);
  const [availabilityZones, setAvailabilityZones] = useState([]);
  const [azLoading, setAzLoading] = useState(false);
  const [instanceTypeOptions, setInstanceTypeOptions] = useState([]);

  useEffect(() => {
    fetchClusterInfo();
    fetch('/api/config/instance-type-options').then(r => r.json()).then(d => {
      if (d.success) setInstanceTypeOptions(d.instanceTypes.map(t => t.replace(/^ml\./, '')));
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (clusterInfo?.region) {
      fetchAvailabilityZones(clusterInfo.region);
    }
  }, [clusterInfo?.region]);

  const fetchClusterInfo = async () => {
    try {
      const response = await fetch('/api/cluster/subnets');
      const result = await response.json();

      if (result.success) {
        setClusterInfo({
          eksClusterName: result.data.eksClusterName,
          region: result.data.region,
          vpcId: result.data.vpcId
        });
        setEksSecurityGroup(result.data.securityGroupId);
      } else {
        message.error(t('nodeGroups.eksCreate.clusterInfoFailed', { error: result.error }));
      }
    } catch (error) {
      message.error(t('nodeGroups.eksCreate.clusterInfoError', { error: error.message }));
    }
  };

  const fetchAvailabilityZones = async (region) => {
    setAzLoading(true);
    try {
      const response = await fetch(`/api/cluster/availability-zones?region=${region}`);
      const result = await response.json();
      if (result.success) {
        setAvailabilityZones(result.zones || []);
      }
    } catch (error) {
      console.error('Error fetching availability zones:', error);
    } finally {
      setAzLoading(false);
    }
  };

  const handleSubmit = async () => {
    try {
      const values = await form.validateFields();
      setLoading(true);

      const response = await fetch('/api/cluster/create-nodegroup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          userConfig: values
        }),
      });

      const result = await response.json();

      if (result.success) {
        message.success(t('nodeGroups.eksCreate.started'));
        form.resetFields();
        if (onCreated) {
          onCreated();
        }
      } else {
        message.error(t('nodeGroups.eksCreate.failed', { error: result.error }));
      }
    } catch (error) {
      message.error(t('nodeGroups.eksCreate.error', { error: error.message }));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Card title={t('nodeGroups.eksCreate.title')} size="small">
      <Form
        form={form}
        layout="vertical"
        onFinish={handleSubmit}
        initialValues={{
          minSize: 0,
          maxSize: 3,
          desiredCapacity: 1,
          volumeSize: 200,
          useSpotInstances: false
        }}
      >
        {/* 只读集群信息 */}
        <Space direction="vertical" style={{ width: '100%', marginBottom: 16 }}>
          <Text type="secondary">
            <strong>{t('nodeGroups.eksCreate.eksCluster')}</strong> {clusterInfo?.eksClusterName || t('common.state.loading')}
          </Text>
          <Text type="secondary">
            <strong>{t('nodeGroups.eksCreate.region')}</strong> {clusterInfo?.region || t('common.state.loading')}
          </Text>
          <Text type="secondary">
            <strong>{t('nodeGroups.eksCreate.vpc')}</strong> {clusterInfo?.vpcId || t('common.state.loading')}
          </Text>
          <Text type="secondary">
            <strong>{t('nodeGroups.eksCreate.securityGroup')}</strong> {eksSecurityGroup || t('common.state.loading')}
          </Text>
        </Space>

        <Form.Item
          name="nodeGroupName"
          label={t('nodeGroups.columns.nodeGroupName')}
          rules={[{ required: true, message: t('nodeGroups.eksCreate.nodeGroupNameRequired') }]}
        >
          <Input placeholder="gpu-nodegroup-1" />
        </Form.Item>

        <Form.Item
          name="availabilityZone"
          label={t('nodeGroups.form.availabilityZone')}
          rules={[{ required: true, message: t('nodeGroups.eksCreate.azRequired') }]}
        >
          <Select placeholder={t('nodeGroups.form.azPlaceholder')} loading={azLoading}>
            {availabilityZones.map(az => (
              <Option key={az.ZoneName} value={az.ZoneName}>
                {az.ZoneName} ({az.ZoneId})
              </Option>
            ))}
          </Select>
        </Form.Item>

        <Form.Item
          name="instanceType"
          label={t('common.field.instanceType')}
          rules={[{ required: true, message: t('nodeGroups.eksCreate.instanceTypeRequired') }]}
        >
          <AutoComplete
            placeholder={t('nodeGroups.eksCreate.instanceTypePlaceholder')}
            options={instanceTypeOptions.map(type => ({ value: type, label: type }))}
            filterOption={(inputValue, option) =>
              option.value.toLowerCase().indexOf(inputValue.toLowerCase()) !== -1
            }
          />
        </Form.Item>

        <Space style={{ width: '100%' }}>
          <Form.Item
            name="minSize"
            label={t('nodeGroups.eksCreate.minSize')}
            rules={[{ required: true, message: t('nodeGroups.eksCreate.required') }]}
          >
            <InputNumber min={0} max={100} style={{ width: 80 }} />
          </Form.Item>

          <Form.Item
            name="maxSize"
            label={t('nodeGroups.eksCreate.maxSize')}
            rules={[{ required: true, message: t('nodeGroups.eksCreate.required') }]}
          >
            <InputNumber min={1} max={100} style={{ width: 80 }} />
          </Form.Item>

          <Form.Item
            name="desiredCapacity"
            label={t('nodeGroups.eksCreate.desired')}
            rules={[{ required: true, message: t('nodeGroups.eksCreate.required') }]}
          >
            <InputNumber min={0} max={100} style={{ width: 80 }} />
          </Form.Item>

          <Form.Item
            name="volumeSize"
            label={t('nodeGroups.eksCreate.volumeSize')}
            rules={[{ required: true, message: t('nodeGroups.eksCreate.required') }]}
          >
            <InputNumber min={20} max={1000} style={{ width: 120 }} />
          </Form.Item>
        </Space>

        <Form.Item name="useSpotInstances" label={t('nodeGroups.eksCreate.useSpot')} valuePropName="checked">
          <Switch />
        </Form.Item>

        <Form.Item
          name="capacityReservationId"
          label={t('nodeGroups.eksCreate.capacityReservationId')}
          extra={t('nodeGroups.eksCreate.capacityReservationHelp')}
        >
          <Input placeholder="cr-0123456789abcdef0" />
        </Form.Item>

        <Form.Item>
          <Button
            type="primary"
            htmlType="submit"
            loading={loading}
            icon={<PlusOutlined />}
            block
          >
            {t('nodeGroups.eksCreate.submit')}
          </Button>
        </Form.Item>
      </Form>
    </Card>
  );
};

export default EksNodeGroupCreationPanel;
