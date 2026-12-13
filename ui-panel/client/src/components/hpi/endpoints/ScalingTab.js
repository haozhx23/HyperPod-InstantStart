import React, { useEffect, useState } from 'react';
import { Alert, Button, Card, InputNumber, Popconfirm, Space, Table, Tag, Typography, message } from 'antd';
import { CheckOutlined, CheckCircleOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { hpiApi, encodeSeg } from '../common';

function asText(a, t) {
  if (!a) return <Typography.Text type="secondary">{t('managedInference.hpi.endpoints.scaling.notConfigured')}</Typography.Text>;
  return (
    <span>
      {t('managedInference.hpi.endpoints.scaling.min')} <span className="hpi-num">{a.min ?? '—'}</span> · {t('managedInference.hpi.endpoints.scaling.max')} <span className="hpi-num">{a.max ?? '—'}</span>
      {' · '}
      {a.triggers && a.triggers.length ? a.triggers.map((trig) => <Tag key={trig}>{trig}</Tag>) : <Typography.Text type="secondary">{t('managedInference.hpi.endpoints.scaling.noTriggers')}</Typography.Text>}
    </span>
  );
}

/** Form state from the scaling summary; only changed fields go into the PATCH body. */
function initialForm(s) {
  if (s.perRole) {
    return { roles: Object.fromEntries(s.roles.map((r) => [r.role, { replicas: r.desired, min: r.autoscaling ? r.autoscaling.min : null, max: r.autoscaling ? r.autoscaling.max : null }])) };
  }
  return { replicas: s.replicas, min: s.autoscaling ? s.autoscaling.min : null, max: s.autoscaling ? s.autoscaling.max : null };
}

export function buildBody(s, form) {
  const init = initialForm(s);
  if (s.perRole) {
    const roles = {};
    for (const [role, v] of Object.entries(form.roles)) {
      const was = init.roles[role] || {};
      const diff = {};
      for (const k of ['replicas', 'min', 'max']) if (v[k] !== null && v[k] !== undefined && v[k] !== was[k]) diff[k] = v[k];
      if (Object.keys(diff).length) roles[role] = diff;
    }
    return Object.keys(roles).length ? { roles } : null;
  }
  const body = {};
  if (form.replicas !== init.replicas && form.replicas !== null) body.replicas = form.replicas;
  const as = {};
  if (form.min !== init.min && form.min !== null) as.min = form.min;
  if (form.max !== init.max && form.max !== null) as.max = form.max;
  if (Object.keys(as).length) body.autoscaling = as;
  return Object.keys(body).length ? body : null;
}

export default function ScalingTab({ ns, name, data, onChanged }) {
  const { t } = useTranslation();
  const s = data.scaling;
  const [form, setForm] = useState(() => initialForm(s));
  const [busy, setBusy] = useState(null);
  const [result, setResult] = useState(null);
  // the details drawer reloads every 60 s (refreshManager); reset the form only when the configured values
  // change (replicas / min / max), not when ready counts move during a rollout — that would drop the user's edits
  const sKey = JSON.stringify(initialForm(s));
  useEffect(() => {
    setForm(JSON.parse(sKey));
  }, [sKey]);

  // 所在实例类型没有空闲 GPU 时提前提示：调大副本只会让新 pod 一直 Pending
  const [instFacts, setInstFacts] = useState(null);
  const instanceType = data.summary && data.summary.instanceType;
  useEffect(() => {
    let alive = true;
    if (!instanceType) return undefined;
    hpiApi.get('/capabilities')
      .then((c) => { if (alive) setInstFacts(((c && c.instances) || []).find((i) => i.type === instanceType) || null); })
      .catch(() => { /* 只是提示，取不到就不显示 */ });
    return () => { alive = false; };
  }, [instanceType]);
  const noFreeGpu = instFacts && instFacts.freeGpus === 0;

  if (!s.editable) {
    return (
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <Alert type="info" showIcon message={s.reason} />
        <Table size="small" rowKey="role" pagination={false} dataSource={s.roles} columns={[{ title: t('managedInference.hpi.endpoints.scaling.role'), dataIndex: 'role' }, { title: t('managedInference.hpi.endpoints.scaling.ready'), dataIndex: 'ready' }, { title: t('managedInference.hpi.endpoints.scaling.desired'), dataIndex: 'desired' }]} />
      </Space>
    );
  }

  const body = buildBody(s, form);
  const min = s.minReplicas || 0;

  const submit = async (dryRun) => {
    setBusy(dryRun ? 'validate' : 'apply');
    setResult(null);
    try {
      const r = await hpiApi.patch(`/endpoints/${encodeSeg(ns)}/${encodeSeg(name)}/scaling${dryRun ? '?dryRun=1' : ''}`, body);
      setResult({ type: 'success', text: dryRun ? t('managedInference.hpi.endpoints.scaling.dryRunAccepted', { spec: JSON.stringify(r.patch.spec) }) : t('managedInference.hpi.endpoints.scaling.applied', { spec: JSON.stringify(r.patch.spec) }) });
      if (!dryRun) {
        message.success(t('managedInference.hpi.endpoints.scaling.updated'));
        onChanged();
      }
    } catch (err) {
      setResult({ type: 'error', text: err.message });
    } finally {
      setBusy(null);
    }
  };

  const setRole = (role, k, v) => setForm((f) => ({ ...f, roles: { ...f.roles, [role]: { ...f.roles[role], [k]: v } } }));

  const columns = [
    { title: t('managedInference.hpi.endpoints.scaling.role'), dataIndex: 'role', key: 'role', render: (v) => <Tag>{v}</Tag> },
    { title: t('managedInference.hpi.endpoints.scaling.readyDesired'), key: 'rd', render: (_, r) => <span className="hpi-num"><span className="hpi-metric-value">{r.ready}</span> / {r.desired}</span> },
    { title: t('managedInference.hpi.endpoints.scaling.autoscaling'), key: 'as', render: (_, r) => (s.perRole ? asText(r.autoscaling, t) : (r.role === 'frontend' ? <Typography.Text type="secondary">{t('managedInference.hpi.endpoints.scaling.frontendNote')}</Typography.Text> : asText(s.autoscaling, t))) },
  ];
  if (s.perRole) {
    columns.push({
      title: t('managedInference.hpi.endpoints.scaling.change'),
      key: 'edit',
      render: (_, r) => (form.roles[r.role] ? (
        <Space size={6} wrap>
          <span>{t('managedInference.hpi.endpoints.scaling.replicas')} <InputNumber size="small" min={min} max={1000} value={form.roles[r.role].replicas} onChange={(v) => setRole(r.role, 'replicas', v)} /></span>
          <span>{t('managedInference.hpi.endpoints.scaling.min')} <InputNumber size="small" min={min} max={1000} value={form.roles[r.role].min} onChange={(v) => setRole(r.role, 'min', v)} /></span>
          <span>{t('managedInference.hpi.endpoints.scaling.max')} <InputNumber size="small" min={min} max={1000} value={form.roles[r.role].max} onChange={(v) => setRole(r.role, 'max', v)} /></span>
        </Space>
      ) : null),
    });
  }

  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>

      <Card size="small" title={t('managedInference.hpi.endpoints.scaling.current')}>
        <Table size="small" rowKey="role" pagination={false} dataSource={s.roles} columns={columns} />
      </Card>

      {!s.perRole ? (
        <Card size="small" title={t('managedInference.hpi.endpoints.scaling.change')}>
          <Space wrap size={[24, 8]}>
            <span>{t('common.field.replicas')} <InputNumber min={min} max={1000} value={form.replicas} onChange={(v) => setForm((f) => ({ ...f, replicas: v }))} /></span>
            <span>{t('managedInference.hpi.endpoints.scaling.autoscalingMin')} <InputNumber min={min} max={1000} value={form.min} onChange={(v) => setForm((f) => ({ ...f, min: v }))} /></span>
            <span>{t('managedInference.hpi.endpoints.scaling.max')} <InputNumber min={min} max={1000} value={form.max} onChange={(v) => setForm((f) => ({ ...f, max: v }))} /></span>
          </Space>
          <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: '8px 0 0' }}>
            {t('managedInference.hpi.endpoints.scaling.help')}
            {s.mode === 'dynamo-agg' ? t('managedInference.hpi.endpoints.scaling.dynamoMinWorker') : ''}
          </Typography.Paragraph>
        </Card>
      ) : null}

      <Space>
        <Button icon={<CheckCircleOutlined />} disabled={!body} loading={busy === 'validate'} onClick={() => submit(true)}>{t('managedInference.hpi.common.validateDryRun')}</Button>
        <Popconfirm title={t('managedInference.hpi.endpoints.scaling.patchConfirm', { id: `${ns}/${name}`, body: body ? JSON.stringify(body) : '' })} disabled={!body} onConfirm={() => submit(false)} okText={t('common.action.apply')}>
          <Button type="primary" icon={<CheckOutlined />} disabled={!body} loading={busy === 'apply'}>{t('common.action.apply')}</Button>
        </Popconfirm>
        {!body ? <Typography.Text type="secondary">{t('managedInference.hpi.endpoints.scaling.changeToEnable')}</Typography.Text> : null}
      </Space>
      {noFreeGpu ? (
        <Alert type="warning" showIcon message={t('managedInference.hpi.endpoints.scaling.noFreeGpu', { type: instanceType })} />
      ) : null}
      {result ? <Alert type={result.type} showIcon message={result.text} /> : null}
    </Space>
  );
}
