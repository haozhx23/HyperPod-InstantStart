// Deployments 前端纯函数：列表筛选、副本文字、阶段映射、时间格式。
import { localeTag } from '../../../i18n';

export const FILTERS = [
  { value: 'all', labelKey: 'managedInference.hpi.endpoints.filter.all' },
  { value: 'standard', labelKey: 'managedInference.hpi.common.mode.standard' },
  { value: 'dpd', labelKey: 'managedInference.hpi.common.mode.dpd' },
  { value: 'dynamo', labelKey: 'managedInference.hpi.endpoints.filter.dynamo' },
  { value: 'gateway', labelKey: 'managedInference.hpi.endpoints.filter.gateway' },
];

const MATCH = {
  all: () => true,
  standard: (e) => e.mode === 'standard',
  dpd: (e) => e.mode === 'dpd',
  dynamo: (e) => e.mode === 'dynamo-agg' || e.mode === 'dynamo-disagg' || e.mode === 'dgd',
  gateway: (e) => !!(e.gateway && e.gateway.enabled),
};

export function filterEndpoints(items, filter) {
  const fn = MATCH[filter] || MATCH.all;
  return (items || []).filter(fn);
}

export function countByFilter(items) {
  return Object.fromEntries(FILTERS.map((f) => [f.value, filterEndpoints(items, f.value).length]));
}

// 详情抽屉的子 tab
export const TABS = [
  { key: 'overview', labelKey: 'managedInference.hpi.endpoints.tab.overview' },
  { key: 'resources', labelKey: 'managedInference.hpi.endpoints.tab.resources' },
  { key: 'scaling', labelKey: 'managedInference.hpi.endpoints.tab.scaling' },
  { key: 'events', labelKey: 'managedInference.hpi.endpoints.tab.events' },
];

export function normalizeTab(tab) {
  return TABS.some((t) => t.key === tab) ? tab : 'overview';
}

const ROLE_LABEL = { frontend: 'frontend', prefill: 'prefill', decode: 'decode', worker: 'worker' };

/** "worker 2/2" or "frontend 1/1 · prefill 1/1 · decode 0/2" */
export function rolesText(roles) {
  if (!roles || !roles.length) return '—';
  return roles.map((r) => `${ROLE_LABEL[r.role] || r.role} ${r.ready}/${r.desired}`).join(' · ');
}

export function rolesHealthy(roles) {
  return (roles || []).every((r) => r.ready >= r.desired);
}

/**
 * 请求怎么到达这个部署（列表的“入口”一行）。Dynamo / DPD 的路由器是部署形态的一部分；
 * 挂了网关的部署自己的 ALB 仍然在，这里突出网关，因为它是共享入口。
 */
export function entryOf(e) {
  if (e.mode === 'dgd' || e.mode === 'dynamo-agg' || e.mode === 'dynamo-disagg') return { kind: 'dynamo' };
  if (e.mode === 'dpd') return { kind: 'dpd' };
  if (e.intelligentRouting) return { kind: 'router' };
  if (e.gateway && e.gateway.enabled) return { kind: 'gateway', gateway: e.gateway.name, state: e.gateway.state, modelName: e.modelName };
  return { kind: 'alb' };
}

/** health (ok / progressing / failed) is already a StatusDot status; gateway state needs mapping. */
export function gatewayStatus(state) {
  if (state === 'Ready') return 'ok';
  if (state === 'Failed') return 'failed';
  if (state === 'Pending') return 'progressing';
  return 'unknown';
}

// phase.state → antd Steps status
export function stepStatus(state) {
  return { done: 'finish', active: 'process', failed: 'error' }[state] || 'wait';
}

export function formatAge(ts, now = Date.now()) {
  if (!ts) return '—';
  const s = Math.max(0, Math.round((now - new Date(ts).getTime()) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h${m % 60 ? ` ${m % 60}m` : ''}`;
  return `${Math.floor(h / 24)}d`;
}

export function formatTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? String(ts) : d.toLocaleString(localeTag());
}
