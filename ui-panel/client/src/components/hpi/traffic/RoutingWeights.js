import React, { useEffect, useState } from 'react';
import { Alert, Button, Popconfirm, Segmented, Slider, Tooltip } from 'antd';
import { CheckOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { hpiApi, encodeSeg } from '../common';
import Stat from './Stat';
import { WEIGHT_KEYS, WEIGHT_HELP_KEYS, ROUTING_OPTIONS, weightsProblem, weightsSum, routingRequest } from './trafficUtils';
import './traffic.css';

// GIG 路由权重：服务默认值，或自定义四个权重（和为 1.00）。
// 应用 = UpdateGlobalInferenceGateway（异步：GIG 进入 UPDATING，几分钟后回到 ACTIVE，期间照常服务）。
// defaults：服务默认权重（/hpi/global 返回），用于在 Custom 状态下预览切回默认的效果。
export default function RoutingWeights({ gig, defaults, onUpdated }) {
  const { t } = useTranslation();
  const current = gig.routing.isDefault ? 'default' : 'custom';
  const [choice, setChoice] = useState(current);
  const [custom, setCustom] = useState(gig.routing.weights);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  // Gateways 每次全局刷新都会换一个新的 weights 对象；按值比较，只有服务端的权重真的变了才重置编辑
  const weightsKey = JSON.stringify(gig.routing.weights);
  useEffect(() => {
    setChoice(gig.routing.isDefault ? 'default' : 'custom');
    setCustom(JSON.parse(weightsKey));
  }, [gig.id, gig.routing.isDefault, weightsKey]);

  const problem = choice === 'custom' ? weightsProblem(custom) : null;
  const unchanged = choice === current && (choice === 'default' || WEIGHT_KEYS.every((k) => custom[k] === gig.routing.weights[k]));
  const notActive = gig.status !== 'ACTIVE' ? t('managedInference.hpi.traffic.weights.notActive', { status: gig.status }) : null;
  const blocked = notActive || problem || (unchanged ? t('managedInference.hpi.traffic.weights.alreadyInEffect') : null);
  const shownDefaults = gig.routing.isDefault ? gig.routing.weights : defaults;

  async function apply() {
    setBusy(true);
    setError(null);
    try {
      const r = await hpiApi.put(`/global/${encodeSeg(gig.id)}/routing`, routingRequest(choice, custom));
      onUpdated(r.gateway);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="hpi-t-row" style={{ marginBottom: 8 }}>
        <Segmented size="small" value={choice} onChange={setChoice} options={ROUTING_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))} aria-label={t('managedInference.hpi.traffic.weights.aria')} />
      </div>
      {choice === 'default' ? (
        <div className="hpi-t-row">
          {WEIGHT_KEYS.map((k) => (
            <Tooltip key={k} title={t(WEIGHT_HELP_KEYS[k])}>
              <span><Stat label={k} value={shownDefaults && shownDefaults[k] !== undefined ? Number(shownDefaults[k]).toFixed(2) : null} /></span>
            </Tooltip>
          ))}
        </div>
      ) : (
        <div style={{ maxWidth: 560 }}>
          {WEIGHT_KEYS.map((k) => (
            <div key={k} style={{ display: 'grid', gridTemplateColumns: '130px 1fr 48px', alignItems: 'center', gap: 8 }}>
              <Tooltip title={t(WEIGHT_HELP_KEYS[k])}><span>{k}</span></Tooltip>
              <Slider min={0} max={1} step={0.05} value={custom[k]} onChange={(v) => setCustom((c) => ({ ...c, [k]: v }))} aria-label={k} />
              <span className="hpi-num">{Number(custom[k]).toFixed(2)}</span>
            </div>
          ))}
          <div className="hpi-t-muted" style={{ color: problem ? 'var(--theme-error)' : undefined }}>
            {t('managedInference.hpi.traffic.weights.sum', { sum: weightsSum(custom).toFixed(2) })} {problem ? `— ${problem}` : '✓'}
          </div>
        </div>
      )}
      <div className="hpi-t-row" style={{ marginTop: 8 }}>
        <Popconfirm
          title={t('managedInference.hpi.traffic.weights.confirm')}
          description={t('managedInference.hpi.traffic.weights.confirmNote')}
          onConfirm={apply}
          disabled={!!blocked}
        >
          <Tooltip title={blocked}>
            <Button size="small" icon={<CheckOutlined />} disabled={!!blocked} loading={busy}>{t('common.action.apply')}</Button>
          </Tooltip>
        </Popconfirm>
        <span className="hpi-t-muted">{gig.routing.isDefault ? t('managedInference.hpi.traffic.weights.inEffectDefaults') : t('managedInference.hpi.traffic.weights.inEffectCustom')}</span>
      </div>
      {gig.failureReason ? <Alert style={{ marginTop: 8 }} type="warning" showIcon message={t('managedInference.hpi.traffic.weights.lastFailed')} description={gig.failureReason} /> : null}
      {error ? <Alert style={{ marginTop: 8 }} type="error" showIcon message={error} /> : null}
    </div>
  );
}
