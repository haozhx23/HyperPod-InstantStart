import React, { useEffect, useState } from 'react';
import { Alert, Button, Empty, Modal, Radio, Space, Spin, Typography, message } from 'antd';
import { PlusOutlined, StopOutlined, WarningOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { hpiApi, encodeSeg, ModeBadge, StatusDot } from '../common';
import { ruleText } from './trafficUtils';

// Attach / Switch 两个对话框。候选部署与每个候选能否挂上、能否切换都由后端按 servingRules 判断
// （GET /hpi/gateways/:ns/:name/candidates），这里只显示和置灰。

const gwPath = (g) => `/gateways/${encodeSeg(g.namespace)}/${encodeSeg(g.name)}`;

// 按网关名取，不按对象：Gateways 跟随全局刷新时网关对象会换新，对话框打开期间不重新加载
function useCandidates(gateway, open) {
  const [state, setState] = useState({ loading: false, error: null, items: [] });
  const path = gateway ? `${gwPath(gateway)}/candidates` : null;
  useEffect(() => {
    if (!open || !path) return undefined;
    let live = true;
    setState({ loading: true, error: null, items: [] });
    hpiApi.get(path)
      .then((r) => live && setState({ loading: false, error: null, items: r.items || [] }))
      .catch((err) => live && setState({ loading: false, error: err.message, items: [] }));
    return () => { live = false; };
  }, [path, open]);
  return state;
}

// blockedKey：不可选时原因前的说明（“不可接入：…” / “不可切换：…”），字面 key 由对话框传入
function CandidateRow({ c, check, blockedKey }) {
  const { t } = useTranslation();
  return (
    <div className="hpi-t-candidate">
      <Space size={6} wrap>
        <Typography.Text strong>{c.name}</Typography.Text>
        <span className="hpi-t-muted">{t('managedInference.hpi.traffic.candidate.model', { model: c.modelName })}</span>
        <ModeBadge mode={c.mode} />
        <StatusDot status={c.health} label={c.state} />
      </Space>
      {check.reason ? (
        <div className="hpi-t-blocked"><StopOutlined /> {t(blockedKey, { reason: ruleText(t, check.code, check.params, check.reason) })}</div>
      ) : null}
      {(check.warnings || []).map((w) => <div key={w.code} className="hpi-t-warn"><WarningOutlined /> {ruleText(t, w.code, w.params, w.message)}</div>)}
    </div>
  );
}

function CandidateList({ state, value, onChange, checkOf, blockedKey, empty }) {
  if (state.loading) return <Spin />;
  if (state.error) return <Alert type="error" showIcon message={state.error} />;
  if (!state.items.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={empty} />;
  return (
    <Radio.Group value={value} onChange={(e) => onChange(e.target.value)} style={{ width: '100%' }}>
      <Space direction="vertical" style={{ width: '100%' }}>
        {state.items.map((c) => (
          <Radio key={c.name} value={c.name} disabled={!!checkOf(c).reason}>
            <CandidateRow c={c} check={checkOf(c)} blockedKey={blockedKey} />
          </Radio>
        ))}
      </Space>
    </Radio.Group>
  );
}

/** 把同 namespace 里已有的部署挂到网关上（PATCH 部署的 spec.inferenceGateway）。 */
export function AttachModal({ gateway, open, onClose, onAttached, onDeployNew }) {
  const { t } = useTranslation();
  const state = useCandidates(gateway, open);
  const [pick, setPick] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (open) {
      setPick(null);
      setError(null);
    }
  }, [open]);

  const attach = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await hpiApi.post(`${gwPath(gateway)}/attach`, { deployment: pick });
      message.success(t('managedInference.hpi.traffic.attach.done', { deployment: pick, gateway: gateway.name }));
      for (const w of r.warnings || []) message.warning(ruleText(t, w.code, w.params, w.message));
      onAttached();
    } catch (err) {
      // 打开对话框之后状态变了时，服务端复核给出 409 + code
      setError(err.data && err.data.code ? ruleText(t, err.data.code, err.data.params, err.message) : err.message);
    } finally {
      setBusy(false);
    }
  };

  if (!gateway) return null;
  return (
    <Modal
      open={open}
      title={t('managedInference.hpi.traffic.attach.title', { gateway: gateway.name })}
      onCancel={onClose}
      onOk={attach}
      okText={t('managedInference.hpi.traffic.attach.ok')}
      okButtonProps={{ disabled: !pick, loading: busy }}
      destroyOnHidden
    >
      <Typography.Paragraph type="secondary">{t('managedInference.hpi.traffic.attach.intro', { namespace: gateway.namespace })}</Typography.Paragraph>
      <CandidateList
        state={state}
        value={pick}
        onChange={setPick}
        checkOf={(c) => c.attach}
        blockedKey="managedInference.hpi.traffic.candidate.cannotAttach"
        empty={t('managedInference.hpi.traffic.attach.none', { namespace: gateway.namespace })}
      />
      {error ? <Alert type="error" showIcon style={{ marginTop: 12 }} message={t('managedInference.hpi.traffic.attach.failed')} description={error} /> : null}
      <Button type="link" icon={<PlusOutlined />} style={{ paddingInline: 0, marginTop: 8 }} onClick={() => onDeployNew(gateway)}>
        {t('managedInference.hpi.traffic.attach.deployNew')}
      </Button>
    </Modal>
  );
}

/**
 * 换掉某个模型名背后的部署：后端先摘掉当前部署、等 operator 删掉它的条目，再挂上新部署。
 * 中间这段时间该模型名的请求返回 404。候选只列出同一个模型名的部署。
 */
export function SwitchModal({ gateway, route, open, onClose, onChanged, onDeployReplacement }) {
  const { t } = useTranslation();
  const state = useCandidates(gateway, open);
  const [pick, setPick] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (open) {
      setPick(null);
      setError(null);
    }
  }, [open]);

  if (!gateway || !route) return null;
  const items = state.items.filter((c) => c.switch && c.switch.from === route.deployment);
  const doSwitch = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await hpiApi.post(`${gwPath(gateway)}/switch`, { from: route.deployment, to: pick });
      message.success(t('managedInference.hpi.traffic.switch.done', { model: route.modelName, to: pick, seconds: Math.round((r.waitedMs || 0) / 1000) }));
      onChanged();
      onClose();
    } catch (err) {
      setError(err.data && err.data.code ? ruleText(t, err.data.code, err.data.params, err.message) : err.message);
      // 504 / 500 时旧部署可能已经摘掉：刷新网关，让列表反映实际状态
      if (err.data && err.data.detached) onChanged();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title={t('managedInference.hpi.traffic.switch.title', { model: route.modelName })}
      onCancel={busy ? undefined : onClose}
      closable={!busy}
      maskClosable={!busy}
      onOk={doSwitch}
      okText={t('managedInference.hpi.traffic.switch.ok')}
      okButtonProps={{ disabled: !pick, loading: busy }}
      cancelButtonProps={{ disabled: busy }}
      destroyOnHidden
    >
      <Alert
        type="warning"
        showIcon
        style={{ marginBottom: 12 }}
        message={t('managedInference.hpi.traffic.switch.gapTitle', { model: route.modelName })}
        description={t('managedInference.hpi.traffic.switch.gapBody', { from: route.deployment, model: route.modelName })}
      />
      <CandidateList
        state={{ ...state, items }}
        value={pick}
        onChange={setPick}
        checkOf={(c) => c.switch}
        blockedKey="managedInference.hpi.traffic.candidate.cannotSwitch"
        empty={t('managedInference.hpi.traffic.switch.none', { model: route.modelName, namespace: gateway.namespace })}
      />
      {error ? <Alert type="error" showIcon style={{ marginTop: 12 }} message={t('managedInference.hpi.traffic.switch.failed')} description={error} /> : null}
      <Button type="link" icon={<PlusOutlined />} style={{ paddingInline: 0, marginTop: 8 }} onClick={() => onDeployReplacement(gateway.namespace, route.modelName)}>
        {t('managedInference.hpi.traffic.switch.deployReplacement', { model: route.modelName })}
      </Button>
    </Modal>
  );
}
