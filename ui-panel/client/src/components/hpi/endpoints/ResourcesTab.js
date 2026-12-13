import React from 'react';
import { Card, Table, Tag, Typography, Space } from 'antd';
import { useTranslation } from 'react-i18next';
import { ManagedResources, StatusDot } from '../common';
import { acceleratorUnitKey } from '../../../utils/accelerator';

// unit：Pod 加速器数的单位（endpointInspector 的 acceleratorUnit；一个端点只用一种机型单位）
const podColumns = (t, unit) => [
  { title: 'Pod', dataIndex: 'name', key: 'name', render: (v) => <span className="hpi-mono" style={{ fontSize: 12 }}>{v}</span> },
  { title: t('managedInference.hpi.endpoints.resources.role'), dataIndex: 'role', key: 'role', render: (v) => <Tag>{v}</Tag> },
  { title: t('common.field.node'), key: 'node', render: (_, p) => (p.node ? <span style={{ fontSize: 12 }}>{p.node}<br /><Typography.Text type="secondary" style={{ fontSize: 12 }}>{p.instanceType}</Typography.Text></span> : <Typography.Text type="secondary">{t('managedInference.hpi.endpoints.resources.notScheduled')}</Typography.Text>) },
  // null：还没调度、只请求了 NeuronCore 的 Pod，没有节点无法折算
  { title: t(acceleratorUnitKey(unit)), dataIndex: 'gpus', key: 'gpus', align: 'right', render: (v) => <span className="hpi-num">{v === null ? '—' : v}</span> },
  { title: t('common.field.status'), key: 'status', render: (_, p) => <StatusDot status={p.status} label={p.reason ? `${p.phase} · ${p.reason}` : p.phase} /> },
  { title: t('managedInference.hpi.endpoints.resources.restarts'), dataIndex: 'restarts', key: 'restarts', align: 'right', render: (v) => <span className="hpi-num">{v}</span> },
];

// 托管资源：这一个 CR 背后由 HyperPod 创建并持续维护的 Kubernetes / AWS 资源（带实时状态），排障时按组看。
export default function ResourcesTab({ data }) {
  const { t } = useTranslation();
  const { summary, resources, counts, pods = [] } = data;
  const raw = summary.kind === 'DynamoGraphDeployment';
  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      <Card size="small" title={t('managedInference.hpi.endpoints.resources.pods', { n: pods.length })}>
        <Table size="small" rowKey="name" columns={podColumns(t, (pods.find((p) => p.acceleratorUnit) || {}).acceleratorUnit)} dataSource={pods} pagination={false} />
      </Card>
      <Card
        size="small"
        title={raw ? t('managedInference.hpi.endpoints.resources.runByDynamo') : t('managedInference.hpi.endpoints.resources.managedByHyperpod')}
        extra={counts ? (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t('managedInference.hpi.endpoints.resources.counts', { kind: summary.kind, k8s: counts.k8s, aws: counts.aws })}
          </Typography.Text>
        ) : null}
      >
        <ManagedResources groups={resources} />
      </Card>
    </Space>
  );
}
