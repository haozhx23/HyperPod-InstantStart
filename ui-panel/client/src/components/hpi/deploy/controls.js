import React from 'react';
import { Form, Segmented, Select, Space, Switch, Button, Tooltip, Tag, Typography } from 'antd';
import { InfoCircleOutlined, CheckCircleFilled, ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import i18n from '../../../i18n';
import { acceleratorUnitKey } from '../../../utils/accelerator';
import { withReasons } from './deployForm';
import './deploy.css';

// 一个表单项，写法与 Inference / Managed Inference 页的表单一致：竖排 label（可带图标），固定说明放在
// label 后的 InfoCircle 提示里（tooltip），随状态变化的说明放在控件下方（hint → Form.Item extra），
// 规则错误显示在控件下方并标红控件（error，来自 render 的 errors[].field）。外层需要 <Form layout="vertical">。
export function Field({ label, icon, tooltip, hint, error, required, children }) {
  return (
    <Form.Item
      label={label ? (
        <Space size={6}>
          {icon}
          {label}
          {tooltip ? <Tooltip title={tooltip}><InfoCircleOutlined /></Tooltip> : null}
        </Space>
      ) : undefined}
      required={required}
      extra={hint}
      validateStatus={error ? 'error' : undefined}
      help={error || undefined}
    >
      {children}
    </Form.Item>
  );
}

// 禁用的选项照样显示，原因写在 Tooltip 里，并在控件下方以小字列出（演示截图里也能看到）。
function DisabledReasons({ items }) {
  const off = items.filter((c) => c.disabled && c.reason);
  if (!off.length) return null;
  return (
    <div className="hpi-dp-reasons">
      {off.map((c) => (
        <div key={c.value}>
          <InfoCircleOutlined /> <strong>{c.label}</strong>: {c.reason}
        </div>
      ))}
    </div>
  );
}

export function ChoiceSegmented({ value, onChange, choices, reasons, size, ariaLabel }) {
  const items = withReasons(choices, reasons);
  return (
    <div>
      <Segmented
        size={size}
        aria-label={ariaLabel}
        value={value}
        onChange={onChange}
        options={items.map((c) => ({
          value: c.value,
          disabled: c.disabled,
          label: c.disabled ? <Tooltip title={c.reason}><span data-testid={`opt-${c.value}`}>{c.label}</span></Tooltip> : <span data-testid={`opt-${c.value}`}>{c.label}</span>,
        }))}
      />
      <DisabledReasons items={items} />
    </div>
  );
}

// 卡片式单选（Entry / Routing、Dynamo 模式说明等）。禁用的卡片显示原因。
// template：可选，覆盖默认的 auto-fill 网格（例如 Deploy 顶部的模式卡片固定三列）。
export function ChoiceCards({ value, onChange, choices, reasons, columns = 3, template }) {
  const items = withReasons(choices, reasons);
  return (
    <div className="hpi-dp-cards" role="radiogroup" style={{ gridTemplateColumns: template || `repeat(auto-fill, minmax(${columns >= 3 ? 170 : 220}px, 1fr))` }}>
      {items.map((c) => {
        const selected = value === c.value;
        return (
          <button
            key={c.value}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-disabled={c.disabled}
            className={`hpi-dp-card${selected ? ' selected' : ''}${c.disabled ? ' disabled' : ''}`}
            onClick={() => !c.disabled && onChange(c.value)}
          >
            <div className="hpi-dp-card-title">
              {selected ? <CheckCircleFilled className="hpi-dp-card-check" /> : null}
              {c.label}
            </div>
            {c.description ? <div className="hpi-dp-card-desc">{c.description}</div> : null}
            {c.disabled ? <div className="hpi-dp-card-reason"><InfoCircleOutlined /> {c.reason}</div> : null}
          </button>
        );
      })}
    </div>
  );
}

// 机型下拉。列表来自 /api/cluster/cluster-available-instance（与 Inference 页、Classic form 同一来源，
// 自动识别 HyperPod 实例组、HyperPod Karpenter NodePool、EKS node group 等），
// 加速器 / EFA / 空闲量等来自 capabilities（加速器按机型单位计：GPU 卡数或 logical NeuronCore 数）。InferenceEndpointConfig.instanceType 只接受 ml.*
// （CRD pattern ^ml\.），所以 EC2 机型照样列出、置灰并写原因。

export function instanceOptionGroups(available, options) {
  const a = available || {};
  const why = (type) => (options && options.instances && options.instances[type] && options.instances[type].select) || null;
  const label = (text, reason) => (
    <span>{text}{reason ? <Typography.Text type="secondary" style={{ fontSize: 12 }}> — {reason}</Typography.Text> : null}</span>
  );
  // 同一机型可能同时来自多个实例组和 NodePool：IEC 只认机型，合成一个选项
  const hp = new Map();
  for (const x of a.hyperpod || []) {
    const cur = hp.get(x.type) || { groups: [], count: 0, pools: [] };
    cur.groups.push(x.group);
    cur.count += x.count;
    hp.set(x.type, cur);
  }
  const kar = new Map();
  for (const x of a.karpenterHyperPod || []) {
    if (hp.has(x.type)) hp.get(x.type).pools.push(x.nodePool);
    else kar.set(x.type, [...(kar.get(x.type) || []), x.nodePool]);
  }
  const groups = [];
  if (hp.size) {
    groups.push({
      label: 'HyperPod (ml.*)',
      options: [...hp.entries()].map(([type, v]) => ({
        value: type,
        disabled: !!why(type),
        label: label(`${i18n.t('common.instanceTypeOption', { type, group: v.groups.join(', '), count: v.count })}${v.pools.length ? ` · Karpenter: ${v.pools.join(', ')}` : ''}`, why(type)),
      })),
    });
  }
  if (kar.size) {
    groups.push({
      label: 'HyperPod Karpenter (ml.*)',
      options: [...kar.entries()].map(([type, pools]) => ({ value: type, disabled: !!why(type), label: label(`${type} (Karpenter: ${pools.join(', ')})`, why(type)) })),
    });
  }
  const ec2 = [
    ...(a.eksNodeGroup || []).map((x) => ({ value: `ec2:${x.type}:${x.nodeGroup}`, disabled: true, label: label(i18n.t('common.instanceTypeOption', { type: x.type, group: `NodeGroup: ${x.nodeGroup}`, count: x.count })) })),
  ];
  if (ec2.length) groups.push({ label: <Tooltip title={i18n.t('managedInference.hpi.deploy.instance.ec2Reason')}><span>{i18n.t('managedInference.hpi.deploy.instance.ec2Group')} <InfoCircleOutlined /></span></Tooltip>, options: ec2 });
  return groups;
}

function InstanceFacts({ inst }) {
  const { t } = useTranslation();
  if (!inst) return null;
  const lnc = inst.acceleratorUnit === 'neuroncore' ? ` (LNC=${inst.lnc})` : '';
  const parts = [`${inst.gpus} ${t(acceleratorUnitKey(inst.acceleratorUnit))}${lnc}`, `${inst.efa} EFA`, inst.count ? t('managedInference.hpi.deploy.instance.freeNow', { n: inst.freeGpus }) : t('managedInference.hpi.deploy.instance.noNodes'), inst.az || null].filter(Boolean);
  return (
    <div className="hpi-dp-hint">
      {parts.join(' · ')}
      {inst.gpuDirectRdma ? <Tag color="green" style={{ marginInlineStart: 8 }}>GPUDirect RDMA</Tag> : null}
      {inst.capacityType === 'spot' ? <Tag color="warning">Spot</Tag> : null}
      {inst.capacityType === 'training-plan' ? <Tag color="blue">Training plan</Tag> : null}
      {(inst.karpenterNodePools || []).length ? <Tag>Karpenter: {inst.karpenterNodePools.join(', ')}</Tag> : null}
      {inst.reserved ? <Tooltip title={inst.reservedReason}><Tag color="error">{t('managedInference.hpi.deploy.instance.reservedDryRun')}</Tag></Tooltip> : null}
    </div>
  );
}

export function InstanceSelect({ available, availableError, loading, onRefresh, instances, value, onChange, options }) {
  const { t } = useTranslation();
  const groups = instanceOptionGroups(available, options);
  const inst = (instances || []).find((i) => i.type === value);
  return (
    <div>
      <Space.Compact style={{ width: '100%' }}>
        <Select
          style={{ width: '100%' }}
          value={value || undefined}
          onChange={onChange}
          options={groups}
          loading={loading}
          placeholder={t('managedInference.hpi.deploy.instance.placeholder')}
          notFoundContent={loading ? t('managedInference.hpi.deploy.instance.detecting') : t('managedInference.hpi.deploy.instance.none')}
          aria-label={t('managedInference.hpi.deploy.instance.aria')}
          showSearch
          optionFilterProp="value"
        />
        <Tooltip title={t('managedInference.hpi.deploy.instance.refreshAria')}><Button icon={<ReloadOutlined />} onClick={onRefresh} loading={loading} aria-label={t('managedInference.hpi.deploy.instance.refreshAria')} /></Tooltip>
      </Space.Compact>
      {availableError ? <Typography.Text type="danger" style={{ fontSize: 12 }}>{t('managedInference.hpi.deploy.instance.listFailed', { error: availableError })}</Typography.Text> : null}
      <InstanceFacts inst={inst} />
    </div>
  );
}

// 开关卡片（KV cache L1 / L2、模型缓存）。开关用 antd Switch（与页面其他开关同一控件）；
// 外层是 <label>，点卡片任意位置等同于点开关。
// reason 是不能打开的原因。已经打开的（例如开着 KV cache 又换了引擎）仍然可以关掉。
export function ToggleCard({ checked, onChange, title, description, reason }) {
  const disabled = !!reason && !checked;
  return (
    <label className={`hpi-dp-card${checked ? ' selected' : ''}${disabled ? ' disabled' : ''}`}>
      <div className="hpi-dp-card-title">
        <Switch checked={!!checked} disabled={disabled} onChange={onChange} />
        {title}
      </div>
      {description ? <div className="hpi-dp-card-desc">{description}</div> : null}
      {reason ? <div className="hpi-dp-card-reason"><InfoCircleOutlined /> {reason}</div> : null}
    </label>
  );
}
