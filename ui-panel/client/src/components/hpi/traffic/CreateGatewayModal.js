import React, { useEffect, useState } from 'react';
import { Alert, Button, Col, Form, Input, Modal, Row, Space, Typography, message } from 'antd';
import { CheckCircleOutlined, PlusOutlined, TagOutlined, LockOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { hpiApi } from '../common';
import { Field, ChoiceSegmented } from '../deploy/controls';

const EMPTY = { name: '', namespace: 'default', tlsMode: 'auto', acmArn: '' };

// 创建一个空网关（直接写 InferenceGatewayConfig，schedulers 为空），之后在卡片上挂载部署。
// 输入检查、保留实例的 podDefaults 在后端（POST /hpi/gateways）；Validate 走 server dry-run。
export default function CreateGatewayModal({ open, onClose, onCreated }) {
  const { t } = useTranslation();
  const [v, setV] = useState(EMPTY);
  const [busy, setBusy] = useState(null);
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (open) {
      setV(EMPTY);
      setResult(null);
    }
  }, [open]);

  const set = (k, value) => {
    setV((prev) => ({ ...prev, [k]: value }));
    setResult(null);
  };
  const body = { name: v.name.trim(), namespace: v.namespace.trim() || 'default', tls: v.tlsMode === 'acm' ? { mode: 'acm', acmArn: v.acmArn.trim() } : { mode: 'auto' } };
  const ready = body.name && (v.tlsMode === 'auto' || body.tls.acmArn);

  const submit = async (dryRun) => {
    setBusy(dryRun ? 'validate' : 'create');
    setResult(null);
    try {
      const r = await hpiApi.post(`/gateways${dryRun ? '?dryRun=1' : ''}`, body);
      if (dryRun) {
        setResult({ ok: true, message: r.message });
      } else {
        message.success(t('managedInference.hpi.traffic.create.done', { id: `${r.namespace}/${r.name}` }));
        onCreated();
      }
    } catch (err) {
      setResult({ ok: false, message: err.message });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal
      open={open}
      title={t('managedInference.hpi.traffic.create.title')}
      onCancel={onClose}
      destroyOnHidden
      footer={(
        <Space>
          <Button onClick={onClose}>{t('common.action.cancel')}</Button>
          <Button icon={<CheckCircleOutlined />} disabled={!ready || !!busy} loading={busy === 'validate'} onClick={() => submit(true)}>{t('managedInference.hpi.common.validateDryRun')}</Button>
          <Button type="primary" icon={<PlusOutlined />} disabled={!ready || !!busy} loading={busy === 'create'} onClick={() => submit(false)}>{t('managedInference.hpi.traffic.create.ok')}</Button>
        </Space>
      )}
    >
      <Typography.Paragraph type="secondary">{t('managedInference.hpi.traffic.create.intro')}</Typography.Paragraph>
      <Form layout="vertical" component="div">
        <Row gutter={16}>
          <Col xs={24} sm={14}>
            <Field label={t('managedInference.hpi.traffic.create.name')} icon={<TagOutlined />} required>
              <Input aria-label={t('managedInference.hpi.traffic.create.name')} value={v.name} onChange={(e) => set('name', e.target.value)} placeholder="team-gateway" style={{ fontFamily: 'monospace' }} />
            </Field>
          </Col>
          <Col xs={24} sm={10}>
            <Field label={t('common.field.namespace')} tooltip={t('managedInference.hpi.traffic.create.namespaceTip')}>
              <Input aria-label={t('common.field.namespace')} value={v.namespace} onChange={(e) => set('namespace', e.target.value)} />
            </Field>
          </Col>
        </Row>
        <Field label="TLS" icon={<LockOutlined />} hint={v.tlsMode === 'auto' ? t('managedInference.hpi.traffic.create.tlsAutoHint') : null}>
          <ChoiceSegmented
            ariaLabel="TLS"
            value={v.tlsMode}
            onChange={(m) => set('tlsMode', m)}
            choices={[{ value: 'auto', label: t('managedInference.hpi.traffic.create.tlsAuto') }, { value: 'acm', label: t('managedInference.hpi.traffic.create.tlsAcm') }]}
          />
        </Field>
        {v.tlsMode === 'acm' ? (
          <Field label={t('managedInference.hpi.traffic.create.acmArn')} required>
            <Input aria-label={t('managedInference.hpi.traffic.create.acmArn')} value={v.acmArn} onChange={(e) => set('acmArn', e.target.value)} placeholder="arn:aws:acm:<region>:<account>:certificate/<id>" style={{ fontFamily: 'monospace' }} />
          </Field>
        ) : null}
      </Form>
      {result ? (
        <Alert
          type={result.ok ? 'success' : 'error'}
          showIcon
          message={result.ok ? t('managedInference.hpi.common.dryRunPassed') : t('managedInference.hpi.traffic.create.failed')}
          description={<pre className="hpi-mono" style={{ whiteSpace: 'pre-wrap', margin: 0, fontSize: 12 }}>{result.message}</pre>}
        />
      ) : null}
    </Modal>
  );
}
