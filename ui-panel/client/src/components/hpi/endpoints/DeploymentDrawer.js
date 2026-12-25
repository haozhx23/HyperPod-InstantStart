import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Drawer, Popconfirm, Result, Space, Spin, Tabs, Tag, Tooltip } from 'antd';
import { ReloadOutlined, DeleteOutlined, MessageOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { ModeBadge, StatusDot, hpiApi, encodeSeg, useHpiRefresh } from '../common';
import { TABS, normalizeTab } from './endpointUtils';
import { engineLabel } from './EndpointList';
import OverviewTab from './OverviewTab';
import ResourcesTab from './ResourcesTab';
import ScalingTab from './ScalingTab';
import EventsYamlTab from './EventsYamlTab';

// Deployments › Details：一个 InferenceEndpointConfig（或 raw DGD）的进度、托管资源、扩缩容、事件与 YAML。
// target = { ns, name }；null 时关闭。数据在打开时读取，之后跟随全局刷新（refreshManager）。
export default function DeploymentDrawer({ target, tab, onTab, onClose, onTest, onDeleted }) {
  const { t } = useTranslation();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const ns = target && target.ns;
  const name = target && target.name;

  // 只采用最近一次请求的结果：打开另一个部署之后，前一个的响应可能才到
  const latestRequest = useRef(0);
  const load = useCallback(async () => {
    if (!ns || !name) return;
    const request = ++latestRequest.current;
    const outdated = () => request !== latestRequest.current;
    setLoading(true);
    try {
      const next = await hpiApi.get(`/endpoints/${encodeSeg(ns)}/${encodeSeg(name)}`);
      if (outdated()) return;
      setData(next);
      setError(null);
    } catch (err) {
      if (!outdated()) setError(err);
    } finally {
      if (!outdated()) setLoading(false);
    }
  }, [ns, name]);

  useEffect(() => {
    setData(null);
    setError(null);
    load();
  }, [load]);
  useHpiRefresh('hpi-deployment-details', load, { enabled: !!target });

  const onDelete = async () => {
    setDeleting(true);
    try {
      await hpiApi.del(`/endpoints/${encodeSeg(ns)}/${encodeSeg(name)}`);
      onDeleted(ns, name);
    } catch (err) {
      setError(err);
    } finally {
      setDeleting(false);
    }
  };

  const s = data && data.summary;
  const engine = s && engineLabel(s.engine, t);
  const active = normalizeTab(tab);

  let body;
  if (error && !data) {
    body = error.status === 404
      ? <Result status="404" title={t('managedInference.hpi.endpoints.notFound')} subTitle={error.message} />
      : <Alert type="error" showIcon message={t('managedInference.hpi.endpoints.loadFailed')} description={error.message} />;
  } else if (!data) {
    body = <div style={{ padding: 48, textAlign: 'center' }}><Spin /></div>;
  } else {
    const panes = {
      overview: <OverviewTab data={data} />,
      resources: <ResourcesTab data={data} />,
      scaling: <ScalingTab ns={ns} name={name} data={data} onChanged={load} />,
      events: <EventsYamlTab ns={ns} name={name} data={data} />,
    };
    body = (
      <>
        {error ? <Alert type="warning" showIcon style={{ marginBottom: 8 }} message={t('managedInference.hpi.endpoints.refreshFailed', { error: error.message })} /> : null}
        <Tabs activeKey={active} onChange={onTab} items={TABS.map((x) => ({ key: x.key, label: t(x.labelKey), children: panes[x.key] }))} />
      </>
    );
  }

  return (
    <Drawer
      open={!!target}
      onClose={onClose}
      width="min(1100px, 92vw)"
      destroyOnHidden
      title={(
        <Space wrap size={8}>
          <span>{name}</span>
          {s ? <StatusDot status={s.health} label={s.state} /> : null}
          {s ? <ModeBadge mode={s.mode} /> : null}
          {engine ? <Tag>{engine}</Tag> : null}
        </Space>
      )}
      extra={(
        <Space>
          <Button size="small" icon={<MessageOutlined />} onClick={() => onTest(ns, name)} disabled={!s}>{t('common.action.test')}</Button>
          <Tooltip title={t('managedInference.hpi.endpoints.refreshDetails')}>
            <Button size="small" icon={<ReloadOutlined />} onClick={load} loading={loading} aria-label={t('managedInference.hpi.endpoints.refreshDetails')}>{t('common.action.refresh')}</Button>
          </Tooltip>
          {s ? (
            <Popconfirm
              title={t('managedInference.hpi.endpoints.deleteConfirm', { kind: s.kind, id: `${ns}/${name}` })}
              description={s.kind === 'DynamoGraphDeployment' ? t('managedInference.hpi.endpoints.deleteDgdNote') : t('managedInference.hpi.endpoints.deleteIecNote')}
              okText={t('common.action.delete')}
              okButtonProps={{ danger: true }}
              onConfirm={onDelete}
            >
              <Button size="small" danger icon={<DeleteOutlined />} loading={deleting}>{t('common.action.delete')}</Button>
            </Popconfirm>
          ) : null}
        </Space>
      )}
    >
      {body}
    </Drawer>
  );
}
