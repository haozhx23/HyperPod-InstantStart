import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Card, Collapse, Empty, Radio, Select, Space, Spin, Tag, Tooltip, Typography } from 'antd';
import { ApiOutlined, CloudServerOutlined, GatewayOutlined, GlobalOutlined, ReloadOutlined } from '@ant-design/icons';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import i18n, { localeTag } from '../../../i18n';
import { hpiApi, encodeSeg, ModeBadge, StatusDot, useHpiRefresh } from '../common';
import ChatPanel from './ChatPanel';

// HyperPod Inference 页右侧的 Model Testing：对一个部署、一个 Inference Gateway（+ model）或一个 Global Inference
// Gateway（+ model）发流式请求。左侧 Deployments / Gateways 的 Test 只改 URL 里的目标，这里跟着切换。目标写在 URL：?target=endpoint:<ns>/<name> | gateway:<ns>/<name> | global:<id>，&model=。
const KINDS = [
  { value: 'endpoint', labelKey: 'managedInference.hpi.playground.kind.endpoint', icon: <CloudServerOutlined /> },
  { value: 'gateway', labelKey: 'managedInference.hpi.playground.kind.gateway', icon: <GatewayOutlined /> },
  { value: 'global', labelKey: 'managedInference.hpi.playground.kind.global', icon: <GlobalOutlined /> },
];
const LIST_PATH = { endpoint: '/endpoints', gateway: '/gateways', global: '/global' };

export function parseTarget(raw) {
  const m = /^(endpoint|gateway|global):(.+)$/.exec(raw || '');
  return m ? { kind: m[1], id: m[2] } : null;
}

const itemId = (kind, it) => (kind === 'global' ? it.id : `${it.namespace}/${it.name}`);

function modelsOf(kind, it) {
  if (!it) return [];
  if (kind === 'gateway') return it.schedulers.map((s) => s.modelName);
  if (kind === 'global') return [...new Set(it.members.flatMap((m) => (m.models || []).map((x) => x.modelName)))];
  return [];
}

function chatPath(kind, id) {
  if (kind === 'global') return `/global/${encodeSeg(id)}/chat`;
  const [ns, ...rest] = id.split('/');
  return `/${kind === 'endpoint' ? 'endpoints' : 'gateways'}/${encodeSeg(ns)}/${encodeSeg(rest.join('/'))}/chat`;
}

const sampleBody = (model) => JSON.stringify({ ...(model ? { model } : {}), messages: [{ role: 'user', content: 'Hello' }], max_tokens: 64 });

/** 面板外怎么调用：内网 ALB / 集群内地址 / SigV4。只拼命令，不发请求。 */
export function curlFor(kind, { item, detail, model, region }) {
  const body = `-H 'Content-Type: application/json' \\\n  -d '${sampleBody(model)}'`;
  if (kind === 'endpoint') {
    const inv = (detail && detail.invocation) || {};
    if (inv.alb) return { note: i18n.t('managedInference.hpi.playground.curl.alb'), cmd: `curl -sk ${inv.alb} \\\n  ${body}` };
    if (inv.inCluster) return { note: i18n.t('managedInference.hpi.playground.curl.inCluster'), cmd: `curl -s ${inv.inCluster} \\\n  ${body}` };
    return null;
  }
  if (kind === 'gateway') {
    if (!item || !item.address) return null;
    const auth = item.auth && item.auth.jwt ? "  -H 'Authorization: Bearer <JWT>' \\\n" : '';
    return { note: i18n.t('managedInference.hpi.playground.curl.gateway'), cmd: `curl -sk ${item.address}/v1/chat/completions \\\n${auth}  ${body}` };
  }
  if (!item || !item.endpointUrl) return null;
  return {
    note: i18n.t('managedInference.hpi.playground.curl.global'),
    cmd: `curl -s ${item.endpointUrl}/v1/chat/completions \\\n  --aws-sigv4 "aws:amz:${region}:sagemaker" \\\n  --user "$AWS_ACCESS_KEY_ID:$AWS_SECRET_ACCESS_KEY" \\\n  -H "x-amz-security-token: $AWS_SESSION_TOKEN" \\\n  ${body}`,
  };
}

function TargetInfo({ kind, item, detail }) {
  const { t } = useTranslation();
  if (kind === 'endpoint') {
    if (!detail) return null;
    const s = detail.summary;
    return (
      <Space size={8} wrap>
        <StatusDot status={s.health} label={s.state} />
        <ModeBadge mode={s.mode} />
        {s.mode === 'dpd' && s.routingThreshold ? <Tag>routingThreshold {s.routingThreshold}</Tag> : null}
        {detail.invocation && detail.invocation.gateway ? <Tag>{t('managedInference.hpi.playground.alsoBehind', { name: detail.invocation.gateway.name })}</Tag> : null}
      </Space>
    );
  }
  if (kind === 'gateway') {
    return (
      <Space size={8} wrap>
        <StatusDot status={item.ready ? 'ok' : 'progressing'} label={item.ready ? t('managedInference.hpi.common.status.ok') : item.readyReason || t('managedInference.hpi.common.notReady')} />
        {item.auth.jwt ? <Tag color="success">{t('managedInference.hpi.playground.jwtAuth')}</Tag> : <Tag color="warning">{t('managedInference.hpi.common.noAuth')}</Tag>}
      </Space>
    );
  }
  return (
    <Space size={8} wrap>
      <StatusDot status={item.status === 'ACTIVE' ? 'ok' : item.status === 'FAILED' ? 'failed' : 'progressing'} label={item.status} />
      <Tag>{t('managedInference.hpi.playground.members', { count: item.members.length })}</Tag>
    </Space>
  );
}

export default function PlaygroundPanel() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const parsed = parseTarget(params.get('target'));
  // URL 里有目标时以它为准（从 Deployments / Gateways 点 Test 过来），否则用本地选择
  const [pickedKind, setPickedKind] = useState('endpoint');
  const kind = parsed ? parsed.kind : pickedKind;
  const [lists, setLists] = useState({});
  const [errors, setErrors] = useState({});
  const [loading, setLoading] = useState({});
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailUpdatedAt, setDetailUpdatedAt] = useState(null);
  const listSeq = useRef({});

  const loadList = useCallback(async (k) => {
    const mine = (listSeq.current[k] || 0) + 1;
    listSeq.current[k] = mine;
    setLoading((prev) => ({ ...prev, [k]: true }));
    try {
      const data = await hpiApi.get(LIST_PATH[k]);
      if (mine !== listSeq.current[k]) return;
      setLists((prev) => ({ ...prev, [k]: { items: data.items || [], region: data.region, updatedAt: Date.now() } }));
      setErrors((prev) => ({ ...prev, [k]: null }));
    } catch (err) {
      if (mine === listSeq.current[k]) setErrors((prev) => ({ ...prev, [k]: err.message }));
    } finally {
      if (mine === listSeq.current[k]) setLoading((prev) => ({ ...prev, [k]: false }));
    }
  }, []);
  useEffect(() => {
    if (!lists[kind] && !errors[kind]) loadList(kind);
  }, [kind, lists, errors, loadList]);

  const list = lists[kind];
  const items = useMemo(() => (list ? list.items : []), [list]);
  // 刚部署的目标可能不在已缓存的列表里：重读一次
  const reloadedFor = useRef(null);
  useEffect(() => {
    if (list && parsed && !items.some((it) => itemId(kind, it) === parsed.id) && reloadedFor.current !== parsed.id) {
      reloadedFor.current = parsed.id;
      loadList(kind);
    }
  }, [list, parsed, items, kind, loadList]);
  const id = parsed ? parsed.id : null;
  const item = items.find((it) => itemId(kind, it) === id) || null;
  const missingTarget = !!params.get('target') && !!list && !item;
  const selectedId = item ? id : null;
  const models = modelsOf(kind, item);
  const model = kind === 'endpoint'
    ? (detail && detail.invocation && detail.invocation.model) || undefined
    : params.get('model') || models[0];
  const missingModel = kind !== 'endpoint' && !!item && !!params.get('model') && !models.includes(params.get('model'));

  const select = (next) => {
    const p = new URLSearchParams(params);
    if (next.id) p.set('target', `${next.kind}:${next.id}`);
    else p.delete('target');
    if (next.model) p.set('model', next.model);
    else p.delete('model');
    setParams(p, { replace: true });
  };

  // 部署目标要读详情：model 名、健康状态、DPD 阈值、调用地址。跟随全局刷新重读：刚部署完就点 Test 时
  // 状态还是 In progress，就绪后警告要消失、curl 里要出现 ALB。只采用最近一次请求的结果。
  const detailSeq = useRef(0);
  const loadDetail = useCallback(async () => {
    if (kind !== 'endpoint' || !selectedId) return;
    detailSeq.current += 1;
    const mine = detailSeq.current;
    setDetailLoading(true);
    const [ns, ...rest] = selectedId.split('/');
    try {
      const d = await hpiApi.get(`/endpoints/${encodeSeg(ns)}/${encodeSeg(rest.join('/'))}`);
      if (mine !== detailSeq.current) return;
      setDetail(d);
      setDetailUpdatedAt(Date.now());
      setErrors((prev) => ({ ...prev, detail: null }));
    } catch (err) {
      if (mine === detailSeq.current) setErrors((prev) => ({ ...prev, detail: err.message }));
    } finally {
      if (mine === detailSeq.current) setDetailLoading(false);
    }
  }, [kind, selectedId]);
  useEffect(() => {
    // 换了目标：清掉上一个目标的详情，并让它还没返回的请求作废
    detailSeq.current += 1;
    setDetail(null);
    setDetailUpdatedAt(null);
    setDetailLoading(false);
    setErrors((prev) => ({ ...prev, detail: null }));
    loadDetail();
  }, [loadDetail]);
  const refresh = useCallback(() => Promise.all([loadList(kind), loadDetail()]), [kind, loadList, loadDetail]);
  useHpiRefresh('hpi-playground', refresh);

  const warning = kind === 'endpoint' && detail && detail.summary.health !== 'ok' ? t('managedInference.hpi.playground.notReadyWarning', { state: detail.summary.state }) : null;
  const disabledReason = missingModel
    ? t('managedInference.hpi.playground.missingModel', { model })
    : kind !== 'endpoint' && item && !model
      ? t('managedInference.hpi.traffic.noModelAttached')
      : kind === 'global' && item && !item.endpointUrl ? t('managedInference.hpi.playground.noEndpointUrl', { status: item.status }) : null;
  const snippet = item && !disabledReason ? curlFor(kind, { item, detail, model, region: list && list.region }) : null;
  const lastUpdated = kind === 'endpoint' ? detailUpdatedAt : list && list.updatedAt;

  return (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      {/* 两张卡片与 Inference 页 Model Testing（TestPanel）的 Access Mode / Select Model Service 同一写法 */}
      <Card size="small">
        <Space direction="vertical" style={{ width: '100%' }}>
          <Typography.Text strong>{t('managedInference.hpi.playground.targetType')}</Typography.Text>
          <Radio.Group
            value={kind}
            onChange={(e) => { setPickedKind(e.target.value); select({ kind: e.target.value }); }}
            buttonStyle="solid"
            style={{ width: '100%' }}
            aria-label={t('managedInference.hpi.playground.targetTypeAria')}
          >
            {KINDS.map((k) => (
              <Radio.Button key={k.value} value={k.value} style={{ width: `${100 / KINDS.length}%`, textAlign: 'center' }}>
                {k.icon} {t(k.labelKey)}
              </Radio.Button>
            ))}
          </Radio.Group>
        </Space>
      </Card>
      <Card size="small">
        <Space direction="vertical" style={{ width: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <Typography.Text strong><ApiOutlined /> {t('managedInference.hpi.playground.selectTarget')}</Typography.Text>
            <Tooltip title={t('managedInference.hpi.playground.refreshTargets')}>
              <Button size="small" icon={<ReloadOutlined />} onClick={refresh} loading={!!loading[kind] || detailLoading} aria-label={t('managedInference.hpi.playground.refreshTargets')}>{t('common.action.refresh')}</Button>
            </Tooltip>
          </div>
          {list ? (
            <Select
              style={{ width: '100%' }}
              value={item ? id : undefined}
              placeholder={t('managedInference.hpi.playground.selectTarget')}
              loading={!!loading[kind]}
              onChange={(v) => select({ kind, id: v })}
              options={items.map((it) => ({ value: itemId(kind, it), label: kind === 'global' ? `${it.name} (${it.id})` : `${it.name} · ${it.namespace}` }))}
              aria-label={t('managedInference.hpi.playground.targetAria')}
            />
          ) : (!errors[kind] ? <Spin size="small" /> : null)}
          {errors[kind] ? <Alert type={list ? 'warning' : 'error'} showIcon message={list ? t('managedInference.hpi.playground.refreshFailed') : errors[kind]} description={list ? errors[kind] : undefined} /> : null}
          {missingTarget ? <Alert type="warning" showIcon message={t('managedInference.hpi.playground.missingTarget', { target: params.get('target') })} /> : null}
          {missingModel ? <Alert type="warning" showIcon message={disabledReason} /> : null}
          {list && !items.length ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={kind === 'endpoint' ? t('managedInference.hpi.playground.noDeployment') : kind === 'gateway' ? t('managedInference.hpi.common.noGatewayYet') : t('managedInference.hpi.playground.noGlobal', { region: list.region })}
            />
          ) : null}
          {item && models.length ? (
            <Space wrap size={6}>
              <Typography.Text type="secondary">{t('common.field.model')}</Typography.Text>
              {models.map((m) => <Tag.CheckableTag key={m} checked={model === m} onChange={() => select({ kind, id, model: m })}>{m}</Tag.CheckableTag>)}
            </Space>
          ) : null}
          {item ? <TargetInfo kind={kind} item={item} detail={detail} /> : null}
          {kind === 'endpoint' && errors.detail ? <Alert type={detail ? 'warning' : 'error'} showIcon message={detail ? t('managedInference.hpi.playground.refreshFailed') : errors.detail} description={detail ? errors.detail : undefined} /> : null}
          {lastUpdated ? <Typography.Text type="secondary" style={{ fontSize: 14 }}>{t('managedInference.hpi.playground.lastUpdated', { time: new Date(lastUpdated).toLocaleTimeString(localeTag()) })}</Typography.Text> : null}
        </Space>
      </Card>

      {item && (kind !== 'endpoint' || detail) ? (
        <div>
          <ChatPanel
            key={`${kind}:${id}:${model || ''}`}
            path={chatPath(kind, id)}
            model={model}
            routingThreshold={kind === 'endpoint' && detail.summary.mode === 'dpd' ? detail.summary.routingThreshold : null}
            warning={warning}
            disabledReason={disabledReason}
          />
          <Typography.Paragraph type="secondary" style={{ fontSize: 14, margin: '8px 0 0' }}>
            {t('managedInference.hpi.playground.measuredNote')}
          </Typography.Paragraph>
        </div>
      ) : null}

      {snippet ? (
        <Collapse
          size="small"
          items={[{
            key: 'curl',
            label: t('managedInference.hpi.playground.callYourself'),
            children: (
              <div>
                <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>{snippet.note}</Typography.Paragraph>
                <Typography.Paragraph copyable={{ text: snippet.cmd }} style={{ marginBottom: 0 }}>
                  <pre className="hpi-mono" style={{ fontSize: 12, whiteSpace: 'pre-wrap', margin: 0 }}>{snippet.cmd}</pre>
                </Typography.Paragraph>
              </div>
            ),
          }]}
        />
      ) : null}
    </Space>
  );
}
