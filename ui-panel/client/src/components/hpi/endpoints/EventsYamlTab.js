import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Segmented, Space, Table, Tag, Tooltip, Typography } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { hpiApi, encodeSeg, YamlView } from '../common';
import { formatAge, formatTime } from './endpointUtils';

const columns = (t) => [
  { title: t('managedInference.hpi.endpoints.events.lastSeen'), dataIndex: 'lastTimestamp', key: 'last', width: 110, render: (v) => <Tooltip title={formatTime(v)}>{t('managedInference.hpi.endpoints.events.ago', { age: formatAge(v) })}</Tooltip> },
  { title: t('common.field.type'), dataIndex: 'type', key: 'type', width: 90, render: (v) => <Tag color={v === 'Warning' ? 'warning' : 'default'}>{v}</Tag> },
  { title: t('managedInference.hpi.endpoints.events.reason'), dataIndex: 'reason', key: 'reason', width: 170, render: (v, e) => (e.hint ? <Tooltip title={e.hint}><Typography.Text code>{v}</Typography.Text></Tooltip> : <Typography.Text code>{v}</Typography.Text>) },
  { title: t('managedInference.hpi.endpoints.events.object'), dataIndex: 'object', key: 'object', width: 260, render: (v) => <span className="hpi-mono" style={{ fontSize: 12, wordBreak: 'break-all' }}>{v}</span> },
  { title: t('managedInference.hpi.endpoints.events.message'), dataIndex: 'message', key: 'message', render: (v) => <span style={{ fontSize: 13 }}>{v}</span> },
  { title: t('common.field.count'), dataIndex: 'count', key: 'count', width: 70, align: 'right' },
];

export default function EventsYamlTab({ ns, name, data }) {
  const { t } = useTranslation();
  const [events, setEvents] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [only, setOnly] = useState('all');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const d = await hpiApi.get(`/endpoints/${encodeSeg(ns)}/${encodeSeg(name)}/events`);
      setEvents(d.events || []);
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [ns, name]);

  useEffect(() => {
    load();
  }, [load]);

  const rows = (events || []).filter((e) => only === 'all' || e.type === 'Warning');
  const warnings = (events || []).filter((e) => e.type === 'Warning').length;
  const fullLines = String(data.fullYaml || '').trimEnd().split('\n').length;

  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      <Card
        size="small"
        title={events ? t('managedInference.hpi.endpoints.events.titleCount', { n: events.length }) : t('managedInference.hpi.endpoints.events.title')}
        extra={(
          <Space>
            <Segmented size="small" value={only} onChange={setOnly} options={[{ value: 'all', label: t('managedInference.hpi.endpoints.filter.all') }, { value: 'warning', label: t('managedInference.hpi.endpoints.events.warnings', { n: warnings }) }]} />
            <Button size="small" icon={<ReloadOutlined />} onClick={load} loading={loading}>{t('common.action.refresh')}</Button>
          </Space>
        )}
      >
        {error ? <Alert type="error" showIcon message={error} style={{ marginBottom: 8 }} /> : null}
        <Table size="small" rowKey={(e, i) => `${e.object}-${e.reason}-${e.lastTimestamp}-${i}`} columns={columns(t)} dataSource={rows} loading={loading && !events} pagination={rows.length > 50 ? { pageSize: 50 } : false} scroll={{ x: 900 }} />
      </Card>
      <Card
        size="small"
        title={<span>{t('managedInference.hpi.endpoints.events.fullTitle', { kind: data.summary.kind })} <Typography.Text type="secondary" style={{ fontSize: 12 }}>{t('managedInference.hpi.endpoints.events.fullNote', { n: fullLines })}</Typography.Text></span>}
        extra={<Typography.Text copyable={{ text: data.fullYaml }}>{t('common.action.copy')}</Typography.Text>}
      >
        <YamlView text={data.fullYaml} maxHeight={640} label={t('managedInference.hpi.endpoints.events.fullYamlAria')} />
      </Card>
    </Space>
  );
}
