import React from 'react';
import { Progress, Table, Tooltip, Typography } from 'antd';
import { WarningOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

// 每个 pod 的 KV cache %、waiting、running、累计请求数（pod /metrics 快照）。
// highlightModel 对应 "Models behind one URL" 里选中的模型，其余行淡化但不隐藏。
export default function PodScoreboard({ rows, highlightModel, loading }) {
  const { t } = useTranslation();
  const columns = [
    {
      title: 'Pod',
      dataIndex: 'pod',
      key: 'pod',
      render: (v, r) => (
        <span className="hpi-t-mono">
          {v}
          {r.error ? (
            <Tooltip title={t('managedInference.hpi.traffic.scoreboard.metricsFailed', { error: r.error })}>
              <WarningOutlined style={{ color: 'var(--theme-warning)', marginLeft: 6 }} aria-label={t('managedInference.hpi.traffic.scoreboard.metricsAria')} />
            </Tooltip>
          ) : null}
        </span>
      ),
    },
    { title: t('common.field.model'), dataIndex: 'modelName', key: 'modelName' },
    {
      title: t('managedInference.hpi.traffic.scoreboard.kvCache'),
      dataIndex: 'kvCachePct',
      key: 'kv',
      width: 150,
      render: (v) => (typeof v === 'number'
        ? <Progress percent={Math.round(v)} size="small" status="normal" format={(p) => `${p}%`} />
        : <Typography.Text type="secondary">{t('managedInference.hpi.traffic.scoreboard.na')}</Typography.Text>),
    },
    { title: t('managedInference.hpi.traffic.scoreboard.queue'), dataIndex: 'waiting', key: 'waiting', align: 'right', render: (v) => num(v, t) },
    { title: t('managedInference.hpi.traffic.scoreboard.running'), dataIndex: 'running', key: 'running', align: 'right', render: (v) => num(v, t) },
    { title: t('managedInference.hpi.traffic.scoreboard.requests'), dataIndex: 'requestsTotal', key: 'requestsTotal', align: 'right', render: (v) => num(v, t) },
  ];
  return (
    <Table
      size="small"
      rowKey="pod"
      loading={loading}
      pagination={false}
      columns={columns}
      dataSource={rows || []}
      onRow={(r) => ({ style: highlightModel && r.modelName !== highlightModel ? { opacity: 0.55 } : undefined })}
      locale={{ emptyText: t('managedInference.hpi.traffic.scoreboard.empty') }}
    />
  );
}

function num(v, t) {
  return typeof v === 'number' ? <span className="hpi-num">{Math.round(v).toLocaleString()}</span> : <Typography.Text type="secondary">{t('managedInference.hpi.traffic.scoreboard.na')}</Typography.Text>;
}
