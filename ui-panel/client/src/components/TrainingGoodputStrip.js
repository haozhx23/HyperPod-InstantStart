import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Popover, Spin, Tag, Tooltip, Typography } from 'antd';
import {
  CheckCircleFilled,
  CloseCircleFilled,
  ExclamationCircleFilled,
  InfoCircleOutlined,
  WarningOutlined
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import i18n, { localeTag } from '../i18n';
import useAutoRefresh from '../hooks/useAutoRefresh';

const { Text } = Typography;

// Default for the exported helpers below when no t is passed; resolves in the current language.
const currentT = (...args) => i18n.t(...args);

// Goodput 由 HyperPod Observability add-on 计算；本组件只展示 GET /api/training-jobs/:jobName/goodput
// 的结果。显示口径（阈值、分段、文案）集中在下面几个常量里，客户定制时只改这里。

// 状态阈值（Goodput %，从高到低匹配）
export const GOODPUT_LEVELS = [
  { min: 90, labelKey: 'monitoring.goodput.levelGood', color: 'success', icon: <CheckCircleFilled /> },
  { min: 70, labelKey: 'monitoring.goodput.levelFair', color: 'warning', icon: <ExclamationCircleFilled /> },
  { min: 0, labelKey: 'monitoring.goodput.levelLow', color: 'error', icon: <CloseCircleFilled /> }
];

// 分段顺序固定，颜色取分类色板的前四个槽位（已对白色背景跑过 CVD / 对比度校验）
export const GOODPUT_SEGMENTS = [
  { key: 'training', labelKey: 'monitoring.goodput.segTraining', color: '#2a78d6', ms: t => t.trainingMs },
  { key: 'downtime', labelKey: 'monitoring.goodput.segDowntime', color: '#eb6834', ms: t => t.autoRestartDowntimeMs + t.manualDowntimeMs },
  { key: 'detection', labelKey: 'monitoring.goodput.segDetection', color: '#1baf7a', ms: t => t.faultDetectionMs },
  { key: 'recovery', labelKey: 'monitoring.goodput.segRecovery', color: '#eda100', ms: t => t.systemRestartMs + t.reprocessingMs }
];

const INK = {
  primary: 'var(--theme-text-primary)',
  secondary: 'var(--theme-text-secondary)',
  muted: 'var(--theme-text-muted)',
};

export function formatDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  if (ms === 0) return '0s';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const totalSeconds = Math.round(seconds);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  return `${minutes}m ${String(secs).padStart(2, '0')}s`;
}

function formatCount(value) {
  return value === null || value === undefined ? '—' : Math.round(value).toLocaleString();
}

function formatShare(part, total) {
  if (!(total > 0)) return '';
  const share = (part / total) * 100;
  return share > 0 && share < 0.1 ? '<0.1%' : `${share.toFixed(1)}%`;
}

export function goodputLevel(percent, t = currentT) {
  const level = GOODPUT_LEVELS.find(level => percent >= level.min) || GOODPUT_LEVELS[GOODPUT_LEVELS.length - 1];
  return { ...level, label: t(level.labelKey) };
}

/** 数值覆盖的时间范围，由后端按任务状态决定（见 utils/trainingGoodput.js 的 resolveJobGoodput）。 */
export function scopeCaption(data, t = currentT) {
  if (data.scope === 'whole_job') return t('monitoring.goodput.scopeWholeJob');
  if (data.scope === 'since_job_start') return t('monitoring.goodput.scopeSinceStart');
  return t('monitoring.goodput.scopeLast', { window: data.window?.label || '24h' });
}

function scopeTooltip(data, t) {
  if (data.source === 'amp') {
    return t('monitoring.goodput.tooltipAmp', { time: new Date(data.evaluatedAt).toLocaleString(localeTag()), window: data.window.label });
  }
  if (data.scope === 'whole_job') {
    return t('monitoring.goodput.tooltipWholeJob', { window: data.window.label });
  }
  return t('monitoring.goodput.tooltipRolling', { window: data.window.label });
}

// status === 'unavailable' 时的说明；不显示数字，避免把已知偏差的值当成结果
export const UNAVAILABLE_MESSAGES = {
  failed_job: t => t('monitoring.goodput.unavailableFailedJob'),
  longer_than_window: (t, data) => t('monitoring.goodput.unavailableLongerThanWindow', { window: data.window?.label || '24h' }),
  no_history: t => t('monitoring.goodput.unavailableNoHistory'),
  history_not_configured: t => t('monitoring.goodput.unavailableHistoryNotConfigured'),
};

export function unavailableMessage(data, t = currentT) {
  const message = UNAVAILABLE_MESSAGES[data.unavailableReason];
  if (!message) return t('monitoring.goodput.unavailableOther', { reason: data.unavailableReason });
  return message(t, data);
}

const lineStyle = { fontSize: 12, color: INK.secondary };

function StatusLine({ icon, children }) {
  return (
    <div style={{ ...lineStyle, display: 'flex', alignItems: 'center', gap: 6, marginBottom: 12 }}>
      {icon}
      <span>{children}</span>
    </div>
  );
}

function SegmentBar({ segments, total }) {
  const { t } = useTranslation();
  const visible = segments.filter(segment => segment.ms > 0);
  const summary = segments
    .map(segment => `${t(segment.labelKey)} ${formatDuration(segment.ms)} (${formatShare(segment.ms, total) || '0%'})`)
    .join(', ');
  return (
    <div
      role="img"
      aria-label={t('monitoring.goodput.timeBreakdownAria', { summary })}
      style={{ display: 'flex', gap: 2, height: 8, borderRadius: 4, overflow: 'hidden', background: 'var(--theme-border)' }}
    >
      {visible.map(segment => (
        <Tooltip key={segment.key} title={t('monitoring.goodput.segmentTooltip', { label: t(segment.labelKey), duration: formatDuration(segment.ms), share: formatShare(segment.ms, total) })}>
          <div style={{ flex: `${segment.ms} 0 0`, minWidth: 3, background: segment.color }} />
        </Tooltip>
      ))}
    </div>
  );
}

function DetailsTable({ rows }) {
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, marginBottom: 8 }}>
      <tbody>
        {rows.map(([name, value]) => (
          <tr key={name} style={{ borderBottom: '1px solid var(--theme-border)' }}>
            <td style={{ padding: '3px 12px 3px 0', color: INK.secondary }}>{name}</td>
            <td style={{ padding: '3px 0', textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: INK.primary }}>{value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function GoodputDetails({ data }) {
  const { t } = useTranslation();
  const { terms, faults, activity } = data;
  const sectionTitle = title => <Text strong style={{ display: 'block', fontSize: 12, margin: '4px 0' }}>{title}</Text>;
  return (
    <div style={{ width: 360, maxHeight: '60vh', overflow: 'auto' }}>
      {sectionTitle(t('monitoring.goodput.sectionTerms'))}
      <DetailsTable rows={[
        [t('monitoring.goodput.termTraining'), formatDuration(terms.trainingMs)],
        [t('monitoring.goodput.termAutoRestart'), formatDuration(terms.autoRestartDowntimeMs)],
        [t('monitoring.goodput.termManual'), formatDuration(terms.manualDowntimeMs)],
        [t('monitoring.goodput.termDetection'), formatDuration(terms.faultDetectionMs)],
        [t('monitoring.goodput.termSystemRestart'), formatDuration(terms.systemRestartMs)],
        [t('monitoring.goodput.termReprocessing'), formatDuration(terms.reprocessingMs)]
      ]} />
      {faults.byType.length > 0 && (
        <>
          {sectionTitle(t('monitoring.goodput.sectionFaults'))}
          <DetailsTable rows={faults.byType.map(item => [
            item.faultType,
            t('monitoring.goodput.faultRow', { n: formatCount(item.count), duration: formatDuration(item.recoveryMs) })
          ])} />
        </>
      )}
      {sectionTitle(t('monitoring.goodput.sectionActivity'))}
      <DetailsTable rows={[
        [t('monitoring.goodput.activityBatches'), `${formatCount(activity.batchCount)} · ${formatDuration(activity.batchTimeMs)}`],
        [t('monitoring.goodput.activityCheckpoints'), `${formatCount(activity.checkpointCount)} · ${formatDuration(activity.checkpointTimeMs)}`],
        [t('monitoring.goodput.activityCheckpointSyncAsync'), `${formatDuration(activity.checkpointSyncTimeMs)} / ${formatDuration(activity.checkpointAsyncTimeMs)}`],
        [t('monitoring.goodput.activityEvaluations'), `${formatCount(activity.evaluationPasses)} · ${formatDuration(activity.evaluationTimeMs)}`],
        [t('monitoring.goodput.activityLostSteps'), formatCount(faults.lostStepCount)]
      ]} />
      <div style={{ fontSize: 11, color: INK.secondary, lineHeight: 1.5 }}>
        <div>{t('monitoring.goodput.noteFormula')}</div>
        <div>{t('monitoring.goodput.noteExclusions')}</div>
        {data.source === 'amp' ? (
          <div>{t('monitoring.goodput.noteAmp', { workspace: data.historySource?.workspaceId, time: new Date(data.evaluatedAt).toLocaleString(localeTag()), window: data.window.label })}</div>
        ) : (
          <div>{t('monitoring.goodput.noteLive', { window: data.window.label })}</div>
        )}
        <div style={{ color: INK.muted, marginTop: 4 }}>{t('monitoring.goodput.fetchedAt', { time: new Date(data.fetchedAt).toLocaleTimeString(localeTag()) })}</div>
      </div>
    </div>
  );
}

/**
 * HPTO 任务的 Goodput 条：数值来自 HyperPod Observability 的 Training Metrics Agent
 * （已结束的任务读它写入 AMP 的历史结果）。
 * 周期刷新挂在全局 refreshManager 上（useAutoRefresh），不自建定时器。
 */
const TrainingGoodputStrip = ({ jobName, namespace }) => {
  const { t } = useTranslation();
  const [state, setState] = useState({ loading: true, data: null, error: null });
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    if (!jobName) return;
    const seq = ++requestSeq.current;
    const query = namespace ? `?namespace=${encodeURIComponent(namespace)}` : '';
    try {
      const response = await fetch(`/api/training-jobs/${encodeURIComponent(jobName)}/goodput${query}`);
      const body = await response.json().catch(() => ({}));
      if (!response.ok || body.success === false) {
        throw new Error(body.error || `HTTP ${response.status}`);
      }
      if (seq === requestSeq.current) setState({ loading: false, data: body, error: null });
    } catch (error) {
      if (seq === requestSeq.current) setState(prev => ({ loading: false, data: prev.data, error: error.message }));
    }
  }, [jobName, namespace]);

  useEffect(() => {
    setState({ loading: true, data: null, error: null });
    load();
  }, [load]);

  useAutoRefresh('training-goodput', load, { immediate: false });

  const { loading, data, error } = state;

  if (loading && !data) {
    return <StatusLine icon={<Spin size="small" />}>{t('monitoring.goodput.loading')}</StatusLine>;
  }
  if (error && !data) {
    return <StatusLine icon={<WarningOutlined style={{ color: 'var(--theme-error-text)' }} />}>{t('monitoring.goodput.loadFailed', { error })}</StatusLine>;
  }
  if (!data) return null;
  if (data.status === 'not_installed') {
    return (
      <StatusLine icon={<InfoCircleOutlined />}>
        {t('monitoring.goodput.notInstalled')}
      </StatusLine>
    );
  }
  if (data.status === 'no_data') {
    return (
      <StatusLine icon={<InfoCircleOutlined />}>
        {t('monitoring.goodput.noData')}
      </StatusLine>
    );
  }
  if (data.status === 'unavailable') {
    return (
      <StatusLine icon={<InfoCircleOutlined />}>
        <span data-testid="training-goodput-unavailable">{unavailableMessage(data, t)}</span>
      </StatusLine>
    );
  }

  const segments = GOODPUT_SEGMENTS.map(segment => ({ ...segment, ms: segment.ms(data.terms) || 0 }));
  const total = segments.reduce((sum, segment) => sum + segment.ms, 0);
  const hasGoodput = data.goodputPercent !== null && data.goodputPercent !== undefined;
  // 只有生命周期事件时 D/S/R 未被测量，不给出等级，避免给偏高的值背书
  const level = hasGoodput && data.trainingEventsReceived ? goodputLevel(data.goodputPercent, t) : null;
  const unavailableReason = data.goodputUnavailableReason === 'missing_terms'
    ? t('monitoring.goodput.missingSeries', { series: data.missingTerms.join(', ') })
    : t('monitoring.goodput.noTrainingTime');

  return (
    <div
      data-testid="training-goodput-strip"
      style={{ border: '1px solid var(--theme-border)', borderRadius: 'var(--theme-card-radius)', padding: '8px 12px', marginBottom: 12, background: 'var(--theme-bg-surface)' }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
        <Text style={{ fontSize: 12, color: INK.secondary }}>Goodput</Text>
        {hasGoodput ? (
          <Text strong style={{ fontSize: 22, lineHeight: '28px', color: INK.primary }}>
            {data.goodputPercent.toFixed(1)}%
          </Text>
        ) : (
          <Tooltip title={unavailableReason}>
            <Text strong style={{ fontSize: 22, lineHeight: '28px', color: INK.muted }}>{t('common.state.notAvailable')}</Text>
          </Tooltip>
        )}
        {level && <Tag color={level.color} icon={level.icon} style={{ margin: 0 }}>{level.label}</Tag>}
        <Tooltip title={scopeTooltip(data, t)}>
          <Text style={{ fontSize: 12, color: INK.muted }}>{scopeCaption(data, t)}</Text>
        </Tooltip>
        {data.finalizing && (
          <Tooltip title={t('monitoring.goodput.finalizingTooltip')}>
            <Tag style={{ margin: 0 }}>{t('monitoring.goodput.finalizing')}</Tag>
          </Tooltip>
        )}
        {!data.trainingEventsReceived && (
          <Tooltip title={t('monitoring.goodput.lifecycleOnlyTooltip')}>
            <Tag style={{ margin: 0 }}>{t('monitoring.goodput.lifecycleOnly')}</Tag>
          </Tooltip>
        )}
        {error && (
          <Tooltip title={t('monitoring.goodput.refreshFailed', { error })}>
            <WarningOutlined style={{ color: 'var(--theme-error-text)' }} />
          </Tooltip>
        )}
        <div style={{ flex: 1 }} />
        <Popover content={<GoodputDetails data={data} />} title={t('monitoring.goodput.detailsTitle', { job: jobName })} trigger="click" placement="bottomRight">
          <Button size="small" type="text" icon={<InfoCircleOutlined />} aria-label={t('monitoring.goodput.detailsAria')}>{t('common.action.details')}</Button>
        </Popover>
      </div>

      {total > 0 && <SegmentBar segments={segments} total={total} />}

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 16, rowGap: 2, marginTop: 6, fontSize: 12 }}>
        {segments.map(segment => (
          <span key={segment.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span style={{ width: 8, height: 8, borderRadius: 2, background: segment.color, display: 'inline-block' }} />
            <span style={{ color: INK.secondary }}>{t(segment.labelKey)}</span>
            <span style={{ color: INK.primary }}>{formatDuration(segment.ms)}</span>
          </span>
        ))}
        <span style={{ color: INK.secondary, marginLeft: 'auto' }}>
          {t('monitoring.goodput.summaryLine', { faults: formatCount(data.faults.faultCount), recovered: formatCount(data.faults.autoRestartCount), lostSteps: formatCount(data.faults.lostStepCount) })}
        </span>
      </div>
    </div>
  );
};

export default TrainingGoodputStrip;
