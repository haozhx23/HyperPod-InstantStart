import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Space, Tooltip, message } from 'antd';
import { ReloadOutlined, PlusOutlined } from '@ant-design/icons';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { hpiApi, encodeSeg, useHpiRefresh } from '../common';
import EndpointList from './EndpointList';
import DeploymentDrawer from './DeploymentDrawer';
import { FILTERS } from './endpointUtils';

// HyperPod Inference › Deployments：本集群的 InferenceEndpointConfig 与 raw DynamoGraphDeployment。
// ?filter= 筛选；?open=<ns>/<name>[&dtab=] 打开详情抽屉（部署成功后由 Deploy 直接跳到这里）。
export default function DeploymentsTab({ onDeploy, onTest, onOpenGateway }) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const filter = FILTERS.some((f) => f.value === params.get('filter')) ? params.get('filter') : 'all';
  const open = params.get('open');
  const target = open && open.includes('/') ? { ns: open.slice(0, open.indexOf('/')), name: open.slice(open.indexOf('/') + 1) } : null;
  const [items, setItems] = useState([]);
  const [notice, setNotice] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [deleting, setDeleting] = useState(null);

  const load = useCallback(async (query = '') => {
    setLoading(true);
    try {
      const data = await hpiApi.get(`/endpoints${query}`);
      setItems(data.items || []);
      setNotice(data.notice || null);
      setError(null);
      setLoaded(true);
      return data;
    } catch (err) {
      setError(err.message);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);
  // 进入时先显示后端记住的本集群上次列表（?cached=1），命中再后台重新读取（一次约 2 秒）
  useEffect(() => {
    load('?cached=1').then((data) => {
      if (data && data.cached) load();
    });
  }, [load]);
  useHpiRefresh('hpi-deployments', load);

  const update = (changes) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v === null || v === undefined) next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };

  const onDelete = async (e) => {
    const id = `${e.namespace}/${e.name}`;
    setDeleting(id);
    try {
      await hpiApi.del(`/endpoints/${encodeSeg(e.namespace)}/${encodeSeg(e.name)}`);
      message.success(t('managedInference.hpi.endpoints.deleting', { kind: e.kind, id }));
      await load();
    } catch (err) {
      message.error(t('managedInference.hpi.endpoints.deleteFailed', { error: err.message }));
    } finally {
      setDeleting(null);
    }
  };

  return (
    <div>
      {error ? <Alert type="error" showIcon style={{ marginBottom: 12 }} message={t('managedInference.hpi.endpoints.listFailed')} description={error} /> : null}
      {notice ? <Alert type="info" showIcon style={{ marginBottom: 12 }} message={notice} /> : null}
      <EndpointList
        items={items}
        loading={loading && !loaded}
        filter={filter}
        onFilter={(v) => update({ filter: v === 'all' ? null : v })}
        onOpen={(e) => update({ open: `${e.namespace}/${e.name}`, dtab: null })}
        onTest={(e) => onTest(e.namespace, e.name)}
        onDelete={onDelete}
        deleting={deleting}
        onOpenGateway={onOpenGateway}
        extra={(
          <Space size={8}>
            <Tooltip title={t('managedInference.hpi.endpoints.refreshList')}>
              <Button size="small" icon={<ReloadOutlined />} onClick={() => load()} loading={loading} aria-label={t('managedInference.hpi.endpoints.refreshList')}>{t('common.action.refresh')}</Button>
            </Tooltip>
            <Button size="small" type="primary" icon={<PlusOutlined />} onClick={onDeploy}>{t('common.action.deploy')}</Button>
          </Space>
        )}
      />
      <DeploymentDrawer
        target={target}
        tab={params.get('dtab')}
        onTab={(k) => update({ dtab: k === 'overview' ? null : k })}
        onClose={() => update({ open: null, dtab: null })}
        onTest={onTest}
        onDeleted={(ns, name) => {
          message.success(t('managedInference.hpi.endpoints.deletingId', { id: `${ns}/${name}` }));
          update({ open: null, dtab: null });
          load();
        }}
      />
    </div>
  );
}
