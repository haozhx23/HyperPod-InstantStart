import React from 'react';
import { Space, Tag, Typography, Alert } from 'antd';
import { ArrowDownOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import KvPathBadge from './KvPathBadge';
import { acceleratorUnitKey } from '../../../utils/accelerator';
import './hpi.css';

// 拓扑预览：入口（ALB / Gateway / DPD router / Dynamo frontend）→ 节点框 + 加速器格子。
// 节点和 gpuFit 带 unit / lnc（iecBuilder 的部署预览、endpointInspector 的已部署端点），格子按这个单位画。
// 数据结构见 PLAN.md §5.4 topology。Deploy 页预览和端点详情 Topology 共用。
const ROLE = {
  worker: { letter: 'W', labelKey: 'managedInference.hpi.common.role.worker', color: 'var(--hpi-s1)' },
  prefill: { letter: 'P', labelKey: 'managedInference.hpi.common.role.prefill', color: 'var(--hpi-s1)' },
  decode: { letter: 'D', labelKey: 'managedInference.hpi.common.role.decode', color: 'var(--hpi-s2)' },
  other: { letter: '•', labelKey: 'managedInference.hpi.common.role.other', color: 'var(--hpi-s3)' },
  // 被本端点之外的负载占用的 GPU（iecBuilder 的 role: 'in-use'），用中性灰，不占 categorical 色位
  'in-use': { letter: '×', labelKey: 'managedInference.hpi.common.role.inUse', color: 'var(--hpi-axis)' },
};

const roleOf = (r) => ROLE[r] || ROLE.other;

function NodeBox({ node }) {
  const { t } = useTranslation();
  const slots = node.slots && node.slots.length ? node.slots : Array.from({ length: node.gpus || 0 }, () => ({ role: 'free' }));
  const lnc = node.unit === 'neuroncore' ? ` (LNC=${node.lnc})` : '';
  return (
    <div
      style={{
        border: '1px solid var(--theme-border)',
        borderRadius: 'var(--theme-card-radius)',
        padding: 10,
        minWidth: 160,
        background: 'var(--theme-bg-surface)',
      }}
    >
      <div style={{ fontSize: 12, marginBottom: 6 }}>
        <Typography.Text strong className="hpi-mono">{node.instanceType}</Typography.Text>
        <div style={{ color: 'var(--theme-text-muted)' }}>
          {node.gpus || 0} {t(acceleratorUnitKey(node.unit))}{lnc}{node.efa ? ` · ${node.efa} EFA` : ''}{node.az ? ` · ${node.az}` : ''}
        </div>
      </div>
      {/* trn2 一个节点 64 个 logical NeuronCore：格子多时排 8 列，避免节点框拉得很长 */}
      <div className="hpi-gpu-grid" style={slots.length > 16 ? { gridTemplateColumns: 'repeat(8, 28px)' } : undefined} role="img" aria-label={t('managedInference.hpi.common.topology.gpuAllocation', { type: node.instanceType })}>
        {slots.map((s, i) => {
          if (s.role === 'free') return <div key={i} className="hpi-gpu-slot free" title={t('managedInference.hpi.common.topology.freeGpu')}>·</div>;
          const r = roleOf(s.role);
          return (
            <div key={i} className="hpi-gpu-slot" style={{ background: r.color }} title={s.replica !== undefined ? t('managedInference.hpi.common.topology.roleReplica', { role: t(r.labelKey), replica: s.replica }) : t(r.labelKey)}>
              {r.letter}
            </div>
          );
        })}
      </div>
      <Space size={4} wrap style={{ marginTop: 6 }}>
        {node.spot ? <Tag color="warning">Spot</Tag> : null}
        {node.reserved ? <Tag color="error">{t('managedInference.hpi.common.topology.reserved')}</Tag> : null}
        {node.label ? <Tag>{node.label}</Tag> : null}
      </Space>
    </div>
  );
}

export default function TopologyView({ topology }) {
  const { t } = useTranslation();
  if (!topology) return <Typography.Text type="secondary">{t('managedInference.hpi.common.topology.empty')}</Typography.Text>;
  const { entry, nodes = [], kvPath, gpuFit, warnings = [] } = topology;
  const roles = new Set();
  nodes.forEach((n) => (n.slots || []).forEach((s) => s.role !== 'free' && roles.add(s.role)));

  return (
    <div className="hpi-viz">
      {entry ? (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: 8 }}>
          <div
            style={{
              padding: '6px 14px',
              borderRadius: 999,
              border: '1px solid var(--theme-border)',
              background: 'var(--theme-bg-elevated)',
              fontSize: 13,
            }}
          >
            {entry.label}
            {entry.replicas ? <span style={{ color: 'var(--theme-text-muted)' }}> ×{entry.replicas}</span> : null}
            {entry.placement ? <span style={{ color: 'var(--theme-text-muted)' }}> · {entry.placement}</span> : null}
          </div>
          <ArrowDownOutlined style={{ color: 'var(--theme-text-muted)', margin: '4px 0' }} />
        </div>
      ) : null}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, justifyContent: 'center' }}>
        {nodes.length ? nodes.map((n, i) => <NodeBox key={n.id || i} node={n} />) : (
          <Typography.Text type="secondary">{t('managedInference.hpi.common.topology.noNodes')}</Typography.Text>
        )}
      </div>

      {roles.size >= 1 ? (
        <Space size={12} wrap style={{ marginTop: 10, justifyContent: 'center', width: '100%', fontSize: 12 }}>
          {[...roles].map((r) => (
            <span key={r} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span className="hpi-gpu-slot" style={{ width: 14, height: 14, fontSize: 9, background: roleOf(r).color }}>{roleOf(r).letter}</span>
              {t(roleOf(r).labelKey)}
            </span>
          ))}
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span className="hpi-gpu-slot free" style={{ width: 14, height: 14 }} /> {t('managedInference.hpi.common.topology.free')}
          </span>
        </Space>
      ) : null}

      <Space size={8} wrap style={{ marginTop: 10, justifyContent: 'center', width: '100%' }}>
        <KvPathBadge path={kvPath} />
        {gpuFit ? (
          <Tag color={gpuFit.fits ? 'success' : 'error'}>
            {gpuFit.fits
              ? t('managedInference.hpi.common.topology.gpuFits', { required: gpuFit.required, available: gpuFit.available, unit: t(acceleratorUnitKey(gpuFit.unit)) })
              : t('managedInference.hpi.common.topology.gpuNoFit', { required: gpuFit.required, available: gpuFit.available, unit: t(acceleratorUnitKey(gpuFit.unit)) })}
          </Tag>
        ) : null}
      </Space>

      {warnings.length ? (
        <Alert style={{ marginTop: 10 }} type="warning" showIcon message={warnings.length === 1 ? warnings[0] : (
          <ul style={{ margin: 0, paddingInlineStart: 18 }}>{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
        )} />
      ) : null}
    </div>
  );
}
