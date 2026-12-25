import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Collapse, Descriptions, Empty, Space, Spin, Tag, Tooltip, Typography } from 'antd';
import { ReloadOutlined, PlusOutlined, LockOutlined, WarningOutlined, GlobalOutlined, LinkOutlined } from '@ant-design/icons';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { localeTag } from '../../../i18n';
import { hpiApi, encodeSeg, StatusDot, useHpiRefresh } from '../common';
import PodScoreboard from './PodScoreboard';
import GlobalGroup from './GlobalGroup';
import { groupGateways, parseGigArn } from './trafficUtils';
import GatewayRoutes from './GatewayRoutes';
import { AttachModal, SwitchModal } from './GatewayMembership';
import CreateGatewayModal from './CreateGatewayModal';
import './traffic.css';

// pod 负载快照（各 pod 模型服务的 /metrics）：展开时才读，之后手动刷新。
function PodLoad({ gateway }) {
  const { t } = useTranslation();
  const [rows, setRows] = useState(null);
  const [takenAt, setTakenAt] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await hpiApi.get(`/gateways/${encodeSeg(gateway.namespace)}/${encodeSeg(gateway.name)}/scoreboard`);
      setRows(r.items);
      setTakenAt(r.takenAt);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [gateway.namespace, gateway.name]);
  useEffect(() => {
    load();
  }, [load]);
  return (
    <div>
      <div className="hpi-t-row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
        <span className="hpi-t-muted">{takenAt ? t('managedInference.hpi.traffic.podLoadNoteSnapshot', { time: new Date(takenAt).toLocaleTimeString(localeTag()) }) : t('managedInference.hpi.traffic.podLoadNote')}</span>
        <Tooltip title={t('managedInference.hpi.traffic.refreshLoad')}>
          <Button size="small" icon={<ReloadOutlined />} onClick={load} loading={loading} aria-label={t('managedInference.hpi.traffic.refreshLoad')}>{t('common.action.refresh')}</Button>
        </Tooltip>
      </div>
      {error ? <Alert type="error" showIcon message={error} style={{ marginBottom: 8 }} /> : null}
      <PodScoreboard rows={rows} loading={loading && !rows} />
    </div>
  );
}

// elsewhere：未分组的网关指标上报的全局网关不在本页列表里时（例如在别的区域），给出它的 id 和区域
function GatewayCard({ g, focused, elsewhere, onTest, onAttach, onSwitch, onOpenDeployment, onChanged }) {
  const { t } = useTranslation();
  const gr = g.globalRouting;
  // 没有 scheduler 的网关是合法的空闲稳态（CRD：Envoy / BBR 照常运行，请求 404），不显示成“进行中”
  const idle = !g.ready && g.readyReason === 'NoModels';
  return (
    <Card
      size="small"
      id={`hpi-gw-${g.namespace}-${g.name}`}
      className={focused ? 'hpi-t-section hpi-t-focus' : 'hpi-t-section'}
      title={(
        <Space size={8}>
          <span>{g.name}</span>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>{g.namespace}</Typography.Text>
          <Tooltip title={g.readyMessage}><span><StatusDot status={g.ready ? 'ok' : idle ? 'unknown' : 'progressing'} label={g.ready ? t('managedInference.hpi.common.status.ok') : idle ? t('managedInference.hpi.traffic.idleNoModels') : g.readyReason || t('managedInference.hpi.common.notReady')} /></span></Tooltip>
        </Space>
      )}
      extra={<Button size="small" icon={<LinkOutlined />} onClick={() => onAttach(g)}>{t('managedInference.hpi.traffic.attachDeployment')}</Button>}
    >
      <Descriptions size="small" column={{ xs: 1, md: 2 }} colon={false}>
        <Descriptions.Item label={t('managedInference.hpi.traffic.address')}>
          {g.address ? <Typography.Text className="hpi-t-mono" copyable>{g.address}</Typography.Text> : <Typography.Text type="secondary">{t('managedInference.hpi.traffic.notProvisioned')}</Typography.Text>}
        </Descriptions.Item>
        <Descriptions.Item label={t('managedInference.hpi.traffic.security')}>
          <Space size={4} wrap>
            <Tag icon={<LockOutlined />}>{g.tls.enabled ? (g.tls.mode === 'acm' ? t('managedInference.hpi.traffic.tlsAcm') : t('managedInference.hpi.traffic.tlsAuto')) : t('managedInference.hpi.traffic.tlsOff')}</Tag>
            {g.auth.jwt
              ? <Tag color="success">JWT · {g.auth.provider.issuer}</Tag>
              : <Tooltip title={t('managedInference.hpi.traffic.noAuthTip')}><Tag color="warning" icon={<WarningOutlined />}>{t('managedInference.hpi.common.noAuth')}</Tag></Tooltip>}
          </Space>
        </Descriptions.Item>
        <Descriptions.Item label={t('managedInference.hpi.traffic.globalRouting')}>
          <Space size={4} wrap>
            <Tag icon={<GlobalOutlined />} color={gr.ready ? 'success' : 'default'}>{gr.enabled ? gr.state || 'Pending' : t('common.state.off')}</Tag>
            {elsewhere ? <Tag>{t('managedInference.hpi.traffic.reportsElsewhere', { id: elsewhere.id, region: elsewhere.region })}</Tag> : null}
            {gr.metricsPublisher ? <Tooltip title={gr.metricsPublisher.message}><Tag color={gr.metricsPublisher.status === 'True' ? 'success' : 'default'}>{gr.metricsPublisher.status === 'True' ? t('managedInference.hpi.traffic.metricsPublisherReady') : t('managedInference.hpi.traffic.metricsPublisherReason', { reason: gr.metricsPublisher.reason })}</Tag></Tooltip> : null}
          </Space>
        </Descriptions.Item>
        {gr.vpceService ? <Descriptions.Item label={t('managedInference.hpi.traffic.vpceService')}><span className="hpi-t-mono">{gr.vpceService}</span></Descriptions.Item> : null}
      </Descriptions>

      <div style={{ margin: '4px 0 10px' }}>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>{t('managedInference.hpi.traffic.modelsBehind')}</Typography.Text>
        <div style={{ marginTop: 6 }}>
          <GatewayRoutes gateway={g} onTest={onTest} onOpenDeployment={onOpenDeployment} onSwitch={(s) => onSwitch(g, s)} onChanged={onChanged} />
        </div>
      </div>

      <Collapse size="small" items={[{ key: 'load', label: t('managedInference.hpi.traffic.podLoad'), children: <PodLoad gateway={g} /> }]} />
    </Card>
  );
}

// HyperPod Inference › Gateways：按两层路由的层级排列。每个 Global Inference Gateway（选集群）一组，
// 组里嵌套本集群的成员网关（Inference Gateway，选 Pod），网关下面是模型；没被本区域任何全局网关接入的
// 网关放在最后一组。网关是独立对象：先创建（可以不挂模型），
// 再把已有部署挂上、摘下或在同一个模型名下切换（只走 operator 路径，见 routes/hpiTraffic.js）。
// ?gw=<ns>/<name>：从 Deployments 的入口链接过来时滚动到并标出这张卡片。
export default function GatewaysTab({ onTest, onDeployNew, onDeployReplacement, onOpenDeployment }) {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const focus = params.get('gw');
  const [attachFor, setAttachFor] = useState(null);
  const [switchFor, setSwitchFor] = useState(null);
  const [creating, setCreating] = useState(false);
  const [gws, setGws] = useState({ loading: true, loaded: false, error: null, items: [], notice: null });
  const [gig, setGig] = useState({ loading: true, error: null, data: null });

  const loadGateways = useCallback(async (query = '') => {
    setGws((s) => ({ ...s, loading: true, error: null }));
    try {
      const r = await hpiApi.get(`/gateways${query}`);
      setGws({ loading: false, loaded: true, error: null, items: r.items || [], notice: r.notice || null });
      return r;
    } catch (err) {
      setGws((s) => ({ ...s, loading: false, error: err.message })); // 保留上次读到的网关
      return null;
    }
  }, []);
  const loadGlobal = useCallback(async (query = '') => {
    setGig((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await hpiApi.get(`/global${query}`);
      setGig({ loading: false, error: null, data });
      return data;
    } catch (err) {
      setGig((s) => ({ ...s, loading: false, error: err.message }));
      return null;
    }
  }, []);
  const loadAll = useCallback(() => {
    loadGateways();
    loadGlobal();
  }, [loadGateways, loadGlobal]);
  // 进入时先显示后端记住的本集群上次结果（?cached=1），命中的再后台重新读取（网关列表一次约 1 秒）
  useEffect(() => {
    loadGateways('?cached=1').then((r) => {
      if (r && r.cached) loadGateways();
    });
    loadGlobal('?cached=1').then((d) => {
      if (d && d.cached) loadGlobal();
    });
  }, [loadGateways, loadGlobal]);
  useHpiRefresh('hpi-gateways', loadAll);

  // 有 ?gw= 时，第一次拿到网关列表后滚到那张卡片
  const scrolled = useRef(null);
  useEffect(() => {
    if (!focus || scrolled.current === focus) return;
    const [ns, name] = focus.split('/');
    const el = document.getElementById(`hpi-gw-${ns}-${name}`);
    if (!el) return;
    if (el.scrollIntoView) el.scrollIntoView({ block: 'start' });
    scrolled.current = focus;
  }, [focus, gws.items, gig.data]);

  const replaceGig = (g) => setGig((s) => ({ ...s, data: { ...s.data, items: s.data.items.map((x) => (x.id === g.id ? { ...x, ...g, members: x.members } : x)) } }));
  const gigs = gig.data ? gig.data.items : [];
  const region = gig.data ? gig.data.region : t('managedInference.hpi.traffic.thisRegion');
  // 全局网关从没读到过时不分组：所有网关放进最后一组，上面写明原因
  const { groups, standalone } = groupGateways(gws.items, gigs);
  const listedGigs = new Set(gigs.map((x) => x.id));
  const firstLoad = (gws.loading && !gws.loaded) || (gig.loading && !gig.data && !gig.error);

  const renderGateway = (g, { standaloneCard = false } = {}) => {
    const reported = standaloneCard ? parseGigArn(g.globalRouting.gigArn) : null;
    return (
      <GatewayCard
        key={`${g.namespace}/${g.name}`}
        g={g}
        focused={focus === `${g.namespace}/${g.name}`}
        elsewhere={reported && !listedGigs.has(reported.id) ? reported : null}
        onTest={onTest}
        onAttach={setAttachFor}
        onSwitch={(gw, route) => setSwitchFor({ gateway: gw, route })}
        onOpenDeployment={onOpenDeployment}
        onChanged={loadGateways}
      />
    );
  };

  return (
    <div>
      <div className="hpi-t-row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
        <Typography.Text type="secondary" style={{ fontSize: 14, flex: 1 }}>{t('managedInference.hpi.traffic.intro')}</Typography.Text>
        <Space size={8}>
          <Tooltip title={t('managedInference.hpi.traffic.refreshGateways')}>
            <Button size="small" icon={<ReloadOutlined />} onClick={loadAll} loading={gws.loading || gig.loading} aria-label={t('managedInference.hpi.traffic.refreshGateways')}>{t('common.action.refresh')}</Button>
          </Tooltip>
          <Button size="small" type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)}>{t('managedInference.hpi.traffic.createGateway')}</Button>
        </Space>
      </div>
      {gws.error ? <Alert type={gws.loaded ? 'warning' : 'error'} showIcon message={gws.loaded ? t('managedInference.hpi.traffic.refreshFailed', { error: gws.error }) : gws.error} style={{ marginBottom: 12 }} /> : null}
      {gws.notice ? <Alert type="info" showIcon message={gws.notice} style={{ marginBottom: 12 }} /> : null}
      {gig.error ? <Alert type={gig.data ? 'warning' : 'error'} showIcon style={{ marginBottom: 12 }} message={gig.data ? t('managedInference.hpi.traffic.globalRefreshFailed', { error: gig.error }) : t('managedInference.hpi.traffic.globalLoadFailed', { region })} description={gig.data ? null : gig.error} /> : null}
      {firstLoad ? <Spin /> : (
        <>
          {groups.map((gr) => (
            <GlobalGroup key={gr.gig.id} group={gr} defaults={gig.data.presets && gig.data.presets.default} region={gig.data.region} onTest={onTest} onUpdated={replaceGig} renderGateway={renderGateway} />
          ))}
          {gws.items.length ? <Typography.Title level={5} style={{ margin: groups.length ? '20px 0 8px' : '0 0 8px' }}>
            {!gig.data ? t('managedInference.hpi.traffic.ungroupedTitle') : (
              <>
                {t('managedInference.hpi.traffic.standaloneTitle')}{' '}
                <Typography.Text type="secondary" style={{ fontSize: 12, fontWeight: 'normal' }}>{t('managedInference.hpi.traffic.standaloneSubtitle', { region })}</Typography.Text>
              </>
            )}
          </Typography.Title> : null}
          {standalone.length ? standalone.map((g) => renderGateway(g, { standaloneCard: true })) : (
            !gws.error ? <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={gws.items.length ? t('managedInference.hpi.traffic.allInGlobal', { region }) : (
                <Space direction="vertical" size={4}>
                  <span>{t('managedInference.hpi.common.noGatewayYet')}</span>
                  <Typography.Text type="secondary">{t('managedInference.hpi.traffic.emptyHint')}</Typography.Text>
                </Space>
              )}
            /> : null
          )}
        </>
      )}
      <CreateGatewayModal open={creating} onClose={() => setCreating(false)} onCreated={() => { setCreating(false); loadGateways(); }} />
      <AttachModal
        gateway={attachFor}
        open={!!attachFor}
        onClose={() => setAttachFor(null)}
        onAttached={() => { setAttachFor(null); loadGateways(); }}
        onDeployNew={(g) => { setAttachFor(null); onDeployNew(g); }}
      />
      <SwitchModal
        gateway={switchFor && switchFor.gateway}
        route={switchFor && switchFor.route}
        open={!!switchFor}
        onClose={() => setSwitchFor(null)}
        onChanged={loadGateways}
        onDeployReplacement={(ns, model) => { setSwitchFor(null); onDeployReplacement(ns, model); }}
      />

    </div>
  );
}
