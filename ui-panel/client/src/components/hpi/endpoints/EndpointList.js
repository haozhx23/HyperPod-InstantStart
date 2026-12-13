import React from 'react';
import { Card, List, Segmented, Space, Button, Popconfirm, Tag, Tooltip, Typography, Empty } from 'antd';
import { DeleteOutlined, MessageOutlined, ProfileOutlined, ThunderboltOutlined, ApartmentOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import ResourceListToolbar from '../../common/ResourceListToolbar';
import useResourceFilter from '../../../hooks/useResourceFilter';
import { ModeBadge, StatusDot } from '../common';
import { FILTERS, countByFilter, filterEndpoints, rolesText, rolesHealthy, gatewayStatus, entryOf, formatAge, formatTime } from './endpointUtils';
import './endpoints.css';

// 引擎名是产品名，原样显示；只有 custom 是界面自己的词
export const ENGINE_LABEL = { vllm: 'vLLM', sglang: 'SGLang', lmi: 'LMI', tgi: 'TGI' };
export const engineLabel = (engine, t) => (engine === 'custom' ? t('managedInference.hpi.endpoints.engineCustom') : ENGINE_LABEL[engine]);

export function deleteText(e, t) {
  return e.kind === 'DynamoGraphDeployment'
    ? t('managedInference.hpi.endpoints.deleteDgd', { id: `${e.namespace}/${e.name}` })
    : t('managedInference.hpi.endpoints.deleteIec', { id: `${e.namespace}/${e.name}` });
}

function StateCell({ e }) {
  const tip = [e.reason, e.hint].filter(Boolean).join(' — ');
  const dot = <StatusDot status={e.health} label={e.state} />;
  return tip ? <Tooltip title={tip}>{dot}</Tooltip> : dot;
}

const ENTRY_KEYS = {
  alb: 'managedInference.hpi.endpoints.entry.alb',
  router: 'managedInference.hpi.endpoints.entry.router',
  dpd: 'managedInference.hpi.endpoints.entry.dpd',
  dynamo: 'managedInference.hpi.endpoints.entry.dynamo',
};

// 入口一行：部署和网关的关系在这里写明，网关名可以点到 Gateways tab 里的那张卡片
function EntryLine({ e, onOpenGateway }) {
  const { t } = useTranslation();
  const entry = entryOf(e);
  return (
    <div className="hpi-ep-card-line">
      <span className="hpi-ep-card-label">{t('managedInference.hpi.endpoints.entry.label')}</span>
      {entry.kind === 'gateway' ? (
        <Space size={6} wrap>
          <ApartmentOutlined />
          <Typography.Link onClick={() => onOpenGateway(e.namespace, entry.gateway)}>{entry.gateway}</Typography.Link>
          <span className="hpi-ep-card-muted">{t('managedInference.hpi.endpoints.entry.asModel', { model: entry.modelName })}</span>
          <StatusDot status={gatewayStatus(entry.state)} label={entry.state || 'Pending'} />
        </Space>
      ) : (
        <span>{t(ENTRY_KEYS[entry.kind])}</span>
      )}
    </div>
  );
}

function EndpointCard({ e, onOpen, onTest, onDelete, deleting, onOpenGateway }) {
  const { t } = useTranslation();
  const engine = engineLabel(e.engine, t);
  return (
    <Card
      size="small"
      className="hpi-ep-card"
      title={(
        <Space size={8} wrap>
          <ThunderboltOutlined style={{ color: 'var(--theme-info-text)' }} />
          <Typography.Link strong onClick={() => onOpen(e)}>{e.name}</Typography.Link>
          <Tag color="blue">{e.namespace}</Tag>
        </Space>
      )}
      extra={<StateCell e={e} />}
    >
      <div className="hpi-ep-card-line">
        <Space size={4} wrap>
          <ModeBadge mode={e.mode} />
          {engine ? <Tag>{engine}</Tag> : null}
          {e.mode === 'dpd' && e.routingThreshold ? <Tag>{t('managedInference.hpi.endpoints.threshold', { value: e.routingThreshold })}</Tag> : null}
          {e.instanceType ? <Tag color="green">{e.instanceType}</Tag> : null}
        </Space>
        <span className="hpi-num" style={{ color: rolesHealthy(e.roles) ? undefined : 'var(--theme-warning-text)' }}>{rolesText(e.roles)}</span>
        <Tooltip title={formatTime(e.createdAt)}><span className="hpi-ep-card-muted">{formatAge(e.createdAt)}</span></Tooltip>
      </div>
      <EntryLine e={e} onOpenGateway={onOpenGateway} />
      <Space size={4} wrap className="hpi-ep-card-actions">
        <Button size="small" icon={<ProfileOutlined />} onClick={() => onOpen(e)}>{t('common.action.details')}</Button>
        <Button size="small" icon={<MessageOutlined />} onClick={() => onTest(e)}>{t('common.action.test')}</Button>
        <Popconfirm title={deleteText(e, t)} okText={t('common.action.delete')} okButtonProps={{ danger: true }} onConfirm={() => onDelete(e)}>
          <Button danger size="small" icon={<DeleteOutlined />} loading={deleting === `${e.namespace}/${e.name}`}>{t('common.action.delete')}</Button>
        </Popconfirm>
      </Space>
    </Card>
  );
}

// 半宽卡片里放不下宽表格，所以一行一张紧凑卡片：名称、状态、形态 / 实例 / 副本、入口、操作。
// 搜索 / namespace / 状态筛选与分页沿用 Monitoring 页的 ResourceListToolbar + useResourceFilter；
// 上方的形态筛选（Colocated / DPD / Dynamo / Gateway-attached）是本页特有的。namespace 默认 All。
export default function EndpointList({ items, loading, filter, onFilter, onOpen, onTest, onDelete, deleting, onOpenGateway, extra }) {
  const { t } = useTranslation();
  const counts = countByFilter(items);
  const byMode = filterEndpoints(items, filter);
  const rf = useResourceFilter(byMode, { getStatus: (e) => e.state, defaultNamespace: '__all__' });

  return (
    <div>
      <div className="hpi-ep-toolbar">
        <Segmented
          value={filter}
          onChange={onFilter}
          options={FILTERS.map((f) => ({ value: f.value, label: `${t(f.labelKey)} (${counts[f.value]})` }))}
          aria-label={t('managedInference.hpi.endpoints.filterAria')}
        />
        {extra}
      </div>
      <div className="hpi-ep-filters">
        <ResourceListToolbar {...rf.toolbarProps} onPageSizeChange={undefined} />
      </div>
      <List
        loading={loading}
        dataSource={rf.filtered}
        rowKey={(e) => `${e.namespace}/${e.name}`}
        pagination={rf.filtered.length ? {
          ...rf.paginationProps,
          showSizeChanger: true,
          pageSizeOptions: [10, 20, 50, 100, 200],
          onShowSizeChange: (_, size) => rf.toolbarProps.onPageSizeChange(size),
        } : false}
        locale={{ emptyText: <Empty description={items.length ? t('managedInference.hpi.endpoints.emptyFiltered') : t('managedInference.hpi.endpoints.empty')} /> }}
        renderItem={(e) => (
          <List.Item style={{ padding: '0 0 8px', borderBlockEnd: 'none' }}>
            <EndpointCard e={e} onOpen={onOpen} onTest={onTest} onDelete={onDelete} deleting={deleting} onOpenGateway={onOpenGateway} />
          </List.Item>
        )}
      />
    </div>
  );
}
