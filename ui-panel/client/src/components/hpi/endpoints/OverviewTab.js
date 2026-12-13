import React from 'react';
import { Card, Steps, Table, Descriptions, Tag, Typography, Space, Tooltip } from 'antd';
import { WarningFilled } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { ModeBadge, StatusDot, KvPathBadge } from '../common';
import { stepStatus, formatTime, gatewayStatus, rolesText } from './endpointUtils';

// 引擎名是产品名，原样显示；custom 在渲染时翻译
const ENGINE_LABEL = { vllm: 'vLLM', sglang: 'SGLang', lmi: 'LMI', tgi: 'TGI' };

// Conditions whose True value is bad news. Warnings (endpoint works, but with a caveat) are shown apart from failures.
const FAILURE = /Fail|Unschedulable|CrashLoop|ImagePull|Timeout|Error/;
const WARNING = /NotEnforced|OverTCP/;
const PHASE_LABEL_KEYS = {
  submitted: 'managedInference.hpi.endpoints.overview.phases.submitted',
  scheduled: 'managedInference.hpi.endpoints.overview.phases.scheduled',
  download: 'managedInference.hpi.endpoints.overview.phases.download',
  ready: 'managedInference.hpi.endpoints.overview.phases.ready',
  registered: 'managedInference.hpi.endpoints.overview.phases.registered',
  gateway: 'managedInference.hpi.endpoints.overview.phases.gateway',
};

function condStatus(c) {
  const text = `${c.type} ${c.reason}`;
  if (WARNING.test(text) && c.status === 'True') return 'warning';
  if (FAILURE.test(text) && c.status === 'True') return 'failed';
  if (c.status === 'True') return /InProgress|Pending/.test(c.type) ? 'progressing' : 'ok';
  if (c.status === 'False') return FAILURE.test(c.reason || '') ? 'failed' : 'progressing';
  return 'unknown';
}

function CondDot({ c }) {
  const { t } = useTranslation();
  const st = condStatus(c);
  const label = `${c.type} = ${c.status}`;
  if (st === 'warning') {
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <WarningFilled style={{ color: 'var(--theme-warning-text)' }} aria-hidden />
        <span>{label}</span>
        <Tag color="warning" style={{ marginInlineEnd: 0 }}>{t('managedInference.hpi.endpoints.overview.warning')}</Tag>
      </span>
    );
  }
  return <StatusDot status={st} label={label} />;
}

const condColumns = (t) => [
  { title: t('managedInference.hpi.endpoints.overview.source'), dataIndex: 'source', key: 'source', width: 150, render: (v) => <Typography.Text type="secondary" style={{ fontSize: 12 }}>{v}</Typography.Text> },
  {
    title: t('managedInference.hpi.endpoints.overview.condition'),
    key: 'type',
    width: 260,
    render: (_, c) => (
      <Space direction="vertical" size={0}>
        <CondDot c={c} />
        {c.reason ? <Typography.Text code style={{ fontSize: 12 }}>{c.reason}</Typography.Text> : null}
      </Space>
    ),
  },
  {
    title: t('managedInference.hpi.endpoints.overview.meaning'),
    key: 'hint',
    render: (_, c) => (
      <div>
        {c.hint ? <div>{c.hint}</div> : null}
        {c.message ? (
          <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: '4px 0 0' }} ellipsis={{ rows: 2, expandable: true, symbol: t('managedInference.hpi.endpoints.overview.more') }}>
            {c.message}
          </Typography.Paragraph>
        ) : null}
      </div>
    ),
  },
  { title: t('managedInference.hpi.endpoints.overview.since'), dataIndex: 'lastTransitionTime', key: 'at', width: 170, render: (v) => <span style={{ fontSize: 12 }}>{formatTime(v)}</span> },
];

function Copyable({ text }) {
  if (!text) return <Typography.Text type="secondary">—</Typography.Text>;
  return <Typography.Text copyable className="hpi-mono" style={{ fontSize: 12, wordBreak: 'break-all' }}>{text}</Typography.Text>;
}

function Note({ text }) {
  return text ? <div style={{ fontSize: 12, color: 'var(--theme-text-muted)' }}>{text}</div> : null;
}

export default function OverviewTab({ data }) {
  const { t } = useTranslation();
  const { summary, phases = [], conditions = [], topology, invocation = {}, dgd } = data;
  const current = Math.max(0, phases.findIndex((p) => p.state !== 'done' && p.state !== 'skipped'));
  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>

      <Card size="small" title={t('managedInference.hpi.endpoints.overview.progress')}>
        <Steps
          size="small"
          current={phases.every((p) => p.state === 'done' || p.state === 'skipped') ? phases.length : current}
          items={phases.map((p) => ({
            title: PHASE_LABEL_KEYS[p.key] ? t(PHASE_LABEL_KEYS[p.key]) : p.label,
            status: stepStatus(p.state),
            description: (
              <div style={{ fontSize: 12 }}>
                {p.state === 'skipped' ? <Tag style={{ marginInlineEnd: 0 }}>{t('managedInference.hpi.endpoints.overview.skipped')}</Tag> : null}
                {p.at ? <div>{formatTime(p.at)}</div> : null}
                {p.detail ? <Tooltip title={p.detail}><div style={{ color: 'var(--theme-text-muted)', maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.detail}</div></Tooltip> : null}
              </div>
            ),
          }))}
        />
      </Card>

      <Card size="small" title={t('managedInference.hpi.endpoints.overview.keyFacts')}>
        <Descriptions size="small" column={{ xs: 1, md: 2, xl: 3 }} bordered>
          <Descriptions.Item label={t('managedInference.hpi.endpoints.overview.mode')}><ModeBadge mode={summary.mode} />{summary.intelligentRouting ? <Tag>{t('managedInference.hpi.common.intelligentRouting')}</Tag> : null}</Descriptions.Item>
          <Descriptions.Item label={t('managedInference.hpi.endpoints.overview.engine')}>{summary.engine === 'custom' ? t('managedInference.hpi.endpoints.engineCustom') : ENGINE_LABEL[summary.engine] || summary.engine}</Descriptions.Item>
          <Descriptions.Item label={t('managedInference.hpi.endpoints.overview.instance')}><span className="hpi-mono">{summary.instanceType || '—'}</span></Descriptions.Item>
          <Descriptions.Item label={t('managedInference.hpi.endpoints.replicasReadyDesired')}><span className="hpi-num">{rolesText(summary.roles)}</span></Descriptions.Item>
          <Descriptions.Item label={t('managedInference.hpi.endpoints.overview.state')}><StatusDot status={summary.health} label={summary.state} /></Descriptions.Item>
          <Descriptions.Item label={t('managedInference.hpi.endpoints.overview.selfHeal')}><span className="hpi-num">{summary.selfHealCount ?? '—'}</span></Descriptions.Item>
          <Descriptions.Item label={t('managedInference.hpi.endpoints.overview.kvPath')}>{topology && topology.kvPath ? <KvPathBadge path={topology.kvPath} /> : <Typography.Text type="secondary">{['dpd', 'dynamo-disagg'].includes(summary.mode) ? t('managedInference.hpi.endpoints.overview.kvPathUnknown') : t('managedInference.hpi.endpoints.overview.kvPathNa')}</Typography.Text>}</Descriptions.Item>
          <Descriptions.Item label={t('managedInference.hpi.endpoints.gateway')}>
            {invocation.gateway ? <StatusDot status={gatewayStatus(invocation.gateway.state)} label={`${invocation.gateway.name} · ${invocation.gateway.state}`} /> : <Typography.Text type="secondary">{t('managedInference.hpi.endpoints.overview.notAttached')}</Typography.Text>}
          </Descriptions.Item>
          <Descriptions.Item label={t('managedInference.hpi.endpoints.overview.servedModel')}><span className="hpi-mono">{invocation.model || '—'}</span></Descriptions.Item>
          {summary.mode === 'dpd' ? <Descriptions.Item label="routingThreshold"><span className="hpi-num">{summary.routingThreshold ?? t('managedInference.hpi.endpoints.overview.thresholdDefault')}</span> {t('managedInference.hpi.endpoints.overview.tokens')}</Descriptions.Item> : null}
          {dgd ? <Descriptions.Item label="DynamoGraphDeployment"><span className="hpi-mono">{dgd.name}</span> · {dgd.state}</Descriptions.Item> : null}
          {invocation.sagemakerEndpoint ? <Descriptions.Item label={t('managedInference.hpi.endpoints.overview.sagemakerEndpoint')}><span className="hpi-mono">{invocation.sagemakerEndpoint}</span></Descriptions.Item> : null}
        </Descriptions>
      </Card>

      <Card size="small" title={t('managedInference.hpi.endpoints.overview.howToCall')}>
        <Descriptions size="small" column={1} bordered>
          <Descriptions.Item label={t('managedInference.hpi.endpoints.overview.alb')}><Copyable text={invocation.alb} /><Note text={invocation.albNote} /></Descriptions.Item>
          <Descriptions.Item label={t('managedInference.hpi.endpoints.overview.inCluster')}><Copyable text={invocation.inCluster} /><Note text={invocation.inClusterNote} /></Descriptions.Item>
          <Descriptions.Item label={t('managedInference.hpi.endpoints.overview.panelRoute')}><Copyable text={invocation.panelRoute} /></Descriptions.Item>
        </Descriptions>
        {invocation.note ? <Typography.Paragraph type="warning" style={{ margin: '8px 0 0' }}>{invocation.note}</Typography.Paragraph> : null}
        {invocation.error ? <Typography.Paragraph type="secondary" style={{ margin: '8px 0 0' }}>{invocation.error}</Typography.Paragraph> : null}
      </Card>

      <Card size="small" title={t('managedInference.hpi.endpoints.overview.conditions', { n: conditions.length })}>
        <Table size="small" rowKey={(c, i) => `${c.source}-${c.type}-${i}`} columns={condColumns(t)} dataSource={conditions} pagination={false} />
      </Card>
    </Space>
  );
}
