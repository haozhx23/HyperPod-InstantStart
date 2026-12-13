import React, { useState } from 'react';
import { Tabs, Alert, Typography, Button, Space, Spin, Tag, Descriptions, Collapse } from 'antd';
import { CopyOutlined } from '@ant-design/icons';
import { Trans, useTranslation } from 'react-i18next';
import { TopologyView, ManagedResources, KvPathBadge, YamlView } from '../common';
import { acceleratorUnitKey } from '../../../utils/accelerator';

// 规则结论：errors 阻止 Deploy（仍可 Validate），warnings 不阻止。Spot 在实例卡片上已有标记，不重复列。
// showErrors=false（表单还没动过）时不展示 errors，避免一打开就是一片红。
export function IssueList({ errors = [], warnings = [], showErrors = true }) {
  const { t } = useTranslation();
  const warns = warnings.filter((w) => w.code !== 'spot');
  return (
    <Space direction="vertical" style={{ width: '100%' }} size={8}>
      {showErrors && errors.length ? (
        <Alert
          type="error"
          showIcon
          message={t('managedInference.hpi.deploy.preview.fixItems', { count: errors.length })}
          description={<ul className="hpi-dp-issues">{errors.map((e, i) => <li key={i}>{e.message}</li>)}</ul>}
        />
      ) : null}
      {warns.length ? (
        <Alert type="warning" showIcon message={<ul className="hpi-dp-issues">{warns.map((w, i) => <li key={i}>{w.message}</li>)}</ul>} />
      ) : null}
    </Space>
  );
}

function GpuFit({ fit, instanceType }) {
  const { t } = useTranslation();
  if (!fit) return <Typography.Text type="secondary">—</Typography.Text>;
  const unit = t(acceleratorUnitKey(fit.unit));
  const text = instanceType
    ? t('managedInference.hpi.deploy.preview.gpuNeedsOn', { required: fit.required, available: fit.available, type: instanceType, unit })
    : t('managedInference.hpi.deploy.preview.gpuNeeds', { required: fit.required, available: fit.available, unit });
  return fit.fits ? <span>{text}</span> : <Typography.Text type="warning">{t('managedInference.hpi.deploy.preview.gpuPending', { text })}</Typography.Text>;
}

function Summary({ preview, instanceType, onShowManaged }) {
  const { t } = useTranslation();
  const topo = preview.topology || {};
  const counts = preview.counts || { k8s: 0, aws: 0 };
  return (
    <Descriptions size="small" column={1} colon={false} styles={{ label: { width: 110 } }}>
      <Descriptions.Item label={t('managedInference.hpi.deploy.form.routing')}>{topo.entry ? topo.entry.label : '—'}</Descriptions.Item>
      <Descriptions.Item label={t('managedInference.hpi.deploy.preview.gpus')}><GpuFit fit={topo.gpuFit} instanceType={instanceType} /></Descriptions.Item>
      {topo.kvPath ? <Descriptions.Item label={t('managedInference.hpi.deploy.preview.kvTransfer')}><KvPathBadge path={topo.kvPath} /></Descriptions.Item> : null}
      <Descriptions.Item label={t('common.field.image')}><span className="hpi-mono" style={{ fontSize: 12, wordBreak: 'break-all' }}>{preview.image || '—'}</span></Descriptions.Item>
      <Descriptions.Item label={t('managedInference.hpi.deploy.preview.hyperpodRuns')}>
        {/* 包成一个 span：Descriptions 的内容区是 flex，兄弟节点之间的空格会被吞掉 */}
        <span>
          <Trans
            i18nKey="managedInference.hpi.deploy.preview.managedCount"
            values={{ k8s: counts.k8s, aws: counts.aws }}
            components={{ link: <Typography.Link onClick={onShowManaged} />, muted: <Typography.Text type="secondary" /> }}
          />
        </span>
      </Descriptions.Item>
    </Descriptions>
  );
}

// 表单底部的 Review：摘要和问题一直显示；YAML / 托管资源 / GPU 摆放收在可展开的 Preview 里。
export default function DeployPreview({ preview, loading, error, instanceType, showErrors }) {
  const { t } = useTranslation();
  const [tab, setTab] = useState('yaml');
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  if (error) return <Alert type="error" showIcon message={t('managedInference.hpi.deploy.preview.failed')} description={error} />;
  if (!preview) return <Spin />;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(preview.yaml || '');
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const items = [
    {
      key: 'yaml',
      label: <span><Trans i18nKey="managedInference.hpi.deploy.preview.yamlTab" values={{ lines: preview.lines || 0 }} components={{ num: <span className="hpi-num" /> }} /></span>,
      children: (
        <div>
          <Space style={{ marginBottom: 6, justifyContent: 'space-between', width: '100%' }}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>{t('managedInference.hpi.deploy.preview.yamlNote')}</Typography.Text>
            <Button size="small" icon={<CopyOutlined />} onClick={copy}>{copied ? t('common.action.copied') : t('common.action.copy')}</Button>
          </Space>
          <YamlView text={preview.yaml} maxHeight="62vh" label={t('managedInference.hpi.deploy.preview.generatedYaml')} />
        </div>
      ),
    },
    {
      key: 'managed',
      label: t('managedInference.hpi.deploy.preview.managedResources'),
      children: <ManagedResources groups={preview.managedResources || []} />,
    },
    {
      key: 'placement',
      label: t('managedInference.hpi.deploy.preview.gpuPlacement'),
      children: (
        <div>
          <TopologyView topology={preview.topology} />
          {preview.topology && !preview.topology.kvPath && preview.object && preview.object.spec.dynamoSpec && preview.object.spec.dynamoSpec.aggregation ? (
            <div className="hpi-dp-hint" style={{ textAlign: 'center', marginTop: 6 }}>{t('managedInference.hpi.deploy.preview.aggregatedNote')}</div>
          ) : null}
        </div>
      ),
    },
  ];
  return (
    <div>
      {loading ? <Tag style={{ float: 'right' }}>{t('managedInference.hpi.deploy.preview.updating')}</Tag> : null}
      <Summary preview={preview} instanceType={instanceType} onShowManaged={() => { setTab('managed'); setOpen(true); }} />
      <div style={{ margin: '8px 0' }}>
        <IssueList errors={preview.errors} warnings={preview.warnings} showErrors={showErrors} />
      </div>
      <Collapse
        size="small"
        activeKey={open ? ['preview'] : []}
        onChange={(keys) => setOpen(keys.includes('preview'))}
        items={[{
          key: 'preview',
          label: <span><Trans i18nKey="managedInference.hpi.deploy.preview.collapse" values={{ lines: preview.lines || 0 }} components={{ num: <span className="hpi-num" /> }} /></span>,
          children: <Tabs size="small" activeKey={tab} onChange={setTab} items={items} />,
        }]}
      />
    </div>
  );
}
