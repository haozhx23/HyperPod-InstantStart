import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Space, Tooltip, Alert, Spin, Popconfirm, Switch, Typography, message } from 'antd';
import { ReloadOutlined, CheckCircleOutlined, RocketOutlined } from '@ant-design/icons';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { hpiApi, useHpiRefresh } from '../common';
import ConfigureForm from './ConfigureForm';
import DeployPreview from './DeployPreview';
import DgdImport from './DgdImport';
import { ChoiceCards } from './controls';
import { MODES, normalizeMode, initialForm, setIn, actionState } from './deployForm';
import './deploy.css';

// HyperPod Inference › Deploy。模式写在 URL 的 ?mode=（standard / dpd / dynamo / dgd），
// 表单 + 底部 Review（摘要、问题、可展开的 YAML 预览）；表单变化 300ms 后调一次纯计算的 render（不碰集群）。
// 规则还取决于采集到的集群信息（空闲 GPU、保留标记等），重新采集后也要再算一次。
function useDebouncedRender(form, collectedAt) {
  const [state, setState] = useState({ preview: null, form: null, loading: false, error: null });
  const seq = useRef(0);
  useEffect(() => {
    if (!form) return undefined;
    seq.current += 1;
    const mine = seq.current;
    setState((s) => ({ ...s, loading: true }));
    const timer = setTimeout(async () => {
      try {
        const data = await hpiApi.post('/endpoints/render', form);
        if (mine === seq.current) setState({ preview: data, form, loading: false, error: null });
      } catch (e) {
        if (mine === seq.current) setState((s) => ({ ...s, form, loading: false, error: e.message }));
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [form, collectedAt]);
  const current = state.form === form;
  return { ...state, current, loading: !!form && (!current || state.loading), error: current ? state.error : null };
}

function modeChoices(caps, t) {
  const byKey = Object.fromEntries(MODES.map((m) => [m.key, m]));
  const noDpd = caps && !(caps.instances || []).some((i) => i.dpdCapable);
  return ['standard', 'dpd', 'dynamo'].map((k) => ({
    value: k,
    label: t(byKey[k].labelKey),
    description: k === 'dpd' && noDpd ? t('managedInference.hpi.deploy.modes.dpdNone', { description: t(byKey[k].summaryKey) }) : t(byKey[k].summaryKey),
  }));
}

// active：Deploy tab 当前是否显示（切走后组件保持挂载，表单不丢）。
export default function DeployTab({ onDeployed, active = true }) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const mode = normalizeMode(params.get('mode'));

  const [caps, setCaps] = useState(null);
  const [capsError, setCapsError] = useState(null);
  const [capsLoading, setCapsLoading] = useState(false);
  const [forms, setForms] = useState({});
  const [touched, setTouched] = useState({});
  // 校验、部署的结果和发出请求的那份表单绑在一起：切换模式或改了表单之后不显示，切回来还在
  const [lastResult, setLastResult] = useState(null);
  const [busy, setBusy] = useState(null);
  const [dgdText, setDgdText] = useState('');

  // 机型列表：与 Inference 页、Classic form 同一个接口（HyperPod 实例组 / HyperPod Karpenter / EKS node group 等）
  const [available, setAvailable] = useState({ data: null, error: null, loading: false });
  const loadAvailable = useCallback(async () => {
    setAvailable((a) => ({ ...a, loading: true }));
    try {
      const res = await fetch('/api/cluster/cluster-available-instance');
      const body = await res.json();
      if (!res.ok || !body.success) throw new Error(body.error || `HTTP ${res.status}`);
      setAvailable({ data: body.data, error: null, loading: false });
    } catch (e) {
      setAvailable({ data: null, error: e.message, loading: false });
    }
  }, []);

  const loadCaps = useCallback(async (query = '') => {
    setCapsLoading(true);
    try {
      const data = await hpiApi.get(`/capabilities${query}`);
      setCaps(data);
      setCapsError(null);
      return data;
    } catch (e) {
      setCapsError(e.message);
      return null;
    } finally {
      setCapsLoading(false);
    }
  }, []);
  const refreshFacts = useCallback(() => Promise.all([loadCaps(), loadAvailable()]), [loadCaps, loadAvailable]);
  // 首次显示和每次切回 Deploy 时读取，显示期间跟随顶栏刷新（定时与手动）。
  // 机型、空闲 GPU、模型目录、已有网关都来自这次读取，集群里的变化在这里就能看到。
  // 采集一次约数秒，进入时先取后端记住的本集群上次结果（?cached=1）直接显示，命中再后台重新采集。
  const enterFacts = useCallback(() => {
    loadAvailable();
    loadCaps('?cached=1').then((data) => {
      if (data && data.cached) loadCaps();
    });
  }, [loadCaps, loadAvailable]);
  const wasActive = useRef(false);
  useEffect(() => {
    if (active && !wasActive.current) enterFacts();
    wasActive.current = active;
  }, [active, enterFacts]);
  useHpiRefresh('hpi-deploy-facts', refreshFacts, { enabled: active });

  // 首次拿到 capabilities 后给每个模式填一份初始表单（已有的不动）
  useEffect(() => {
    if (!caps) return;
    setForms((prev) => {
      const next = { ...prev };
      for (const m of ['standard', 'dpd', 'dynamo']) if (!next[m]) next[m] = initialForm(m, caps);
      return next;
    });
  }, [caps]);

  // ?gateway=<name>&ns=<ns>：Gateways 里 “Attach a model” 的深链，预填 Standard 的 Routing
  useEffect(() => {
    const gw = params.get('gateway');
    if (!caps || !gw) return;
    const ns = params.get('ns');
    setForms((prev) => {
      const base = prev.standard || initialForm('standard', caps);
      return { ...prev, standard: { ...base, ...(ns ? { namespace: ns } : {}), entry: { ...(base.entry || {}), type: 'gateway', gatewayName: gw } } };
    });
    const next = new URLSearchParams(params);
    next.delete('gateway');
    next.delete('ns');
    next.set('mode', 'standard');
    setParams(next, { replace: true });
  }, [caps, params, setParams]);

  // ?served=<model>&ns=<ns>：Gateways 里 Switch 对话框的 “Deploy a replacement”，预填 Colocated 的对外模型名。
  // 入口保持 Direct：新部署就绪后在 Gateways 里切换（同名部署不能同时挂在一个网关上）
  useEffect(() => {
    const served = params.get('served');
    if (!caps || !served) return;
    const ns = params.get('ns');
    setForms((prev) => {
      const base = prev.standard || initialForm('standard', caps);
      return { ...prev, standard: { ...base, ...(ns ? { namespace: ns } : {}), servedModelName: served, entry: { ...(base.entry || {}), type: 'direct' } } };
    });
    const next = new URLSearchParams(params);
    next.delete('served');
    next.delete('ns');
    next.set('mode', 'standard');
    setParams(next, { replace: true });
  }, [caps, params, setParams]);

  const setMode = (m) => {
    const next = new URLSearchParams(params);
    if (m === 'standard') next.delete('mode');
    else next.set('mode', m);
    setParams(next, { replace: true });
  };

  const form = mode === 'dgd' ? null : forms[mode] || null;
  const result = lastResult && lastResult.form === form ? lastResult : null;
  const { preview: shown, loading, error, current } = useDebouncedRender(form, caps && caps.collectedAt);

  const onChange = (path, value) => {
    setForms((prev) => ({ ...prev, [mode]: setIn(prev[mode], path, value) }));
    setTouched((prev) => ({ ...prev, [mode]: true }));
  };

  const validate = async () => {
    setBusy('validate');
    setLastResult(null);
    setTouched((prev) => ({ ...prev, [mode]: true }));
    try {
      const r = await hpiApi.post('/endpoints/validate', form);
      setLastResult({ form, kind: 'validate', ok: r.ok, message: r.message });
    } catch (e) {
      setLastResult({ form, kind: 'validate', ok: false, message: e.message });
    } finally {
      setBusy(null);
    }
  };
  const deploy = async () => {
    setBusy('deploy');
    setLastResult(null);
    try {
      const r = await hpiApi.post('/endpoints', form);
      message.success(t('managedInference.hpi.deploy.tab.created', { id: `${r.namespace}/${r.name}` }));
      onDeployed(r.namespace, r.name);
    } catch (e) {
      setLastResult({ form, kind: 'deploy', ok: false, message: e.message });
    } finally {
      setBusy(null);
    }
  };

  const act = actionState(shown, { busy: !!busy || loading || !!error });
  // 规则错误按字段显示在表单里（与 Review 里的汇总同一来源）；表单没动过时不显示
  const fieldErrors = {};
  if (touched[mode] && shown && current) {
    for (const e of shown.errors || []) {
      if (e.field) fieldErrors[e.field] = fieldErrors[e.field] ? `${fieldErrors[e.field]} · ${e.message}` : e.message;
    }
  }
  const comps = (caps && caps.addon && caps.addon.components) || {};
  const isDynamo = mode === 'dynamo' || mode === 'dgd';

  return (
    <div className="hpi-deploy">
      <div className="hpi-deploy-content">
        <div className="hpi-deploy-meta">
          <Typography.Text type="secondary">
            {caps ? `${caps.cluster.name} · ${caps.cluster.region}${caps.addon ? ` · ${t('managedInference.hpi.deploy.tab.addonVersion', { version: caps.addon.version })}` : ''}${caps.addon && caps.addon.operatorVersion ? ` · ${t('managedInference.hpi.deploy.tab.operatorVersion', { version: caps.addon.operatorVersion })}` : ''}` : ''}
          </Typography.Text>
          <Space size={8}>
            <Tooltip title={t('managedInference.hpi.deploy.tab.refreshFacts')}>
              <Button size="small" icon={<ReloadOutlined />} loading={capsLoading || available.loading} onClick={refreshFacts} aria-label={t('managedInference.hpi.deploy.tab.refreshFacts')}>{t('common.action.refresh')}</Button>
            </Tooltip>
            <Link to="/managed-inference" style={{ fontSize: 14 }}>{t('managedInference.hpi.deploy.tab.classicForm')}</Link>
          </Space>
        </div>

        <ChoiceCards value={isDynamo ? 'dynamo' : mode} onChange={setMode} choices={modeChoices(caps, t)} template="repeat(3, minmax(0, 1fr))" />
        {isDynamo ? (
          <div style={{ margin: '8px 0 0' }}>
            <Space size={8}>
              <Switch checked={mode === 'dgd'} onChange={(v) => setMode(v ? 'dgd' : 'dynamo')} aria-label={t('managedInference.hpi.deploy.tab.byoAria')} />
              <span>{t('managedInference.hpi.deploy.tab.byo')}</span>
              <Typography.Text type="secondary" style={{ fontSize: 14 }}>
                {mode === 'dgd' ? t('managedInference.hpi.deploy.tab.byoOn') : t('managedInference.hpi.deploy.tab.byoOff')}
              </Typography.Text>
            </Space>
          </div>
        ) : null}

        <div style={{ marginTop: 12 }}>
          {capsError ? (
            <Alert type="error" showIcon style={{ marginBottom: 12 }} message={t('managedInference.hpi.deploy.tab.capsFailed')} description={capsError} action={<Button size="small" onClick={() => loadCaps()}>{t('common.action.retry')}</Button>} />
          ) : null}
          {caps && (caps.notices || []).length ? (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 12 }}
              message={t('managedInference.hpi.deploy.tab.notices')}
              description={<ul className="hpi-dp-issues">{caps.notices.map((n, i) => <li key={i}><strong>{n.source}</strong>: {n.message}</li>)}</ul>}
            />
          ) : null}
          {caps && isDynamo && comps.dynamo === false ? (
            <Alert type="warning" showIcon style={{ marginBottom: 12 }} message={t('managedInference.hpi.deploy.tab.dynamoOff')} />
          ) : null}

          {mode === 'dgd' ? (
            <DgdImport caps={caps} text={dgdText} onText={setDgdText} onCreated={onDeployed} />
          ) : !caps && !capsError ? (
            <Spin tip={t('managedInference.hpi.deploy.tab.readingCaps')}><div style={{ height: 200 }} /></Spin>
          ) : form ? (
            <div>
              <ConfigureForm form={form} onChange={onChange} caps={caps} available={{ ...available, loading: available.loading || capsLoading, refresh: refreshFacts }} options={shown && shown.options} preview={shown} fieldErrors={fieldErrors} />
              <div className="hpi-dp-section">
                <div className="hpi-dp-section-title">{t('managedInference.hpi.deploy.tab.review')}</div>
                <DeployPreview preview={shown} loading={loading} error={error} instanceType={form.instanceType} showErrors={!!touched[mode] && current} />
                {result ? (
                  <Alert
                    style={{ marginTop: 12 }}
                    type={result.ok ? 'success' : 'error'}
                    showIcon
                    message={result.kind === 'validate' ? (result.ok ? t('managedInference.hpi.common.dryRunPassed') : t('managedInference.hpi.common.dryRunFailed')) : t('managedInference.hpi.common.deployFailed')}
                    description={<pre className="hpi-mono" style={{ whiteSpace: 'pre-wrap', margin: 0, fontSize: 12 }}>{result.message}</pre>}
                  />
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </div>
      {form ? (
        <div className="hpi-dp-actions">
          <Button icon={<CheckCircleOutlined />} loading={busy === 'validate'} disabled={!act.canValidate} onClick={validate}>
            {t('managedInference.hpi.common.validateDryRun')}
          </Button>
          <Tooltip title={act.canDeploy ? t('managedInference.hpi.deploy.tab.deployTip') : act.deployReason}>
            <span>
              <Popconfirm
                title={caps
                  ? t('managedInference.hpi.deploy.tab.createConfirmOn', { id: `${form.namespace || 'default'}/${form.name || '…'}`, cluster: caps.cluster.name })
                  : t('managedInference.hpi.deploy.tab.createConfirm', { id: `${form.namespace || 'default'}/${form.name || '…'}` })}
                okText={t('common.action.deploy')}
                onConfirm={deploy}
                disabled={!act.canDeploy}
              >
                <Button type="primary" icon={<RocketOutlined />} loading={busy === 'deploy'} disabled={!act.canDeploy}>{t('common.action.deploy')}</Button>
              </Popconfirm>
            </span>
          </Tooltip>
        </div>
      ) : null}
    </div>
  );
}
