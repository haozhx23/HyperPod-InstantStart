import React from 'react';
import { Form, Input, Button, Space, Typography } from 'antd';
import { MinusCircleOutlined, PlusOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

const { Text } = Typography;

/**
 * Reusable env var list input for generic Job panels.
 * Writes to `name` as [{ name, value }, ...].
 */
const EnvVarListField = ({ name = 'envVars', label }) => {
  const { t } = useTranslation();
  return (
  <Form.Item label={<Text strong>{label === undefined ? t('cluster.envVars.label') : label}</Text>}>
    <Form.List name={name}>
      {(fields, { add, remove }) => (
        <>
          {fields.map((field) => (
            <Space key={field.key} style={{ display: 'flex', marginBottom: 8 }} align="baseline">
              <Form.Item
                {...field}
                name={[field.name, 'name']}
                style={{ marginBottom: 0 }}
              >
                <Input placeholder={t('cluster.envVars.namePlaceholder')} style={{ width: 200 }} />
              </Form.Item>
              <Form.Item
                {...field}
                name={[field.name, 'value']}
                style={{ marginBottom: 0 }}
              >
                <Input placeholder={t('cluster.envVars.valuePlaceholder')} style={{ width: 360 }} />
              </Form.Item>
              <MinusCircleOutlined onClick={() => remove(field.name)} />
            </Space>
          ))}
          <Form.Item style={{ marginBottom: 0 }}>
            <Button type="dashed" onClick={() => add({ name: '', value: '' })} icon={<PlusOutlined />}>
              {t('cluster.envVars.add')}
            </Button>
          </Form.Item>
        </>
      )}
    </Form.List>
  </Form.Item>
  );
};

export default EnvVarListField;
