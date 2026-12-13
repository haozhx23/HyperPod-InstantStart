import React from 'react';
import { Tag } from 'antd';
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  SyncOutlined,
  MinusCircleOutlined,
  ClockCircleOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

// 状态一律「图标 + 文字」，不只靠颜色。status: ok / progressing / failed / planned / unknown
// 有文字时与 Monitoring 页 InferenceEndpointConfig 的 Status 列同一写法（antd Tag：color + icon）；
// showLabel=false 时只显示着色图标（托管资源清单这类行内列表），文字留给读屏。
const STATUS = {
  ok: { icon: CheckCircleOutlined, tag: 'success', color: 'var(--theme-success)', labelKey: 'managedInference.hpi.common.status.ok' },
  progressing: { icon: SyncOutlined, tag: 'processing', color: 'var(--theme-info)', labelKey: 'managedInference.hpi.common.status.progressing' },
  failed: { icon: CloseCircleOutlined, tag: 'error', color: 'var(--theme-error)', labelKey: 'managedInference.hpi.common.status.failed' },
  planned: { icon: ClockCircleOutlined, tag: 'default', color: 'var(--theme-text-muted)', labelKey: 'managedInference.hpi.common.status.planned' },
  unknown: { icon: MinusCircleOutlined, tag: 'default', color: 'var(--theme-text-muted)', labelKey: 'common.state.unknown' },
};

export default function StatusDot({ status = 'unknown', label, showLabel = true, style }) {
  const { t } = useTranslation();
  const s = STATUS[status] || STATUS.unknown;
  const Icon = s.icon;
  if (showLabel) {
    return <Tag color={s.tag} icon={<Icon />} style={{ marginInlineEnd: 0, ...style }}>{label || t(s.labelKey)}</Tag>;
  }
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', ...style }}>
      <Icon style={{ color: s.color }} aria-hidden />
      <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>{label || t(s.labelKey)}</span>
    </span>
  );
}
