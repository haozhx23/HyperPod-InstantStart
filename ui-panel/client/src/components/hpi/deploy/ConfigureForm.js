import React, { useEffect, useRef, useState } from 'react';
import { Form, Row, Col, Input, InputNumber, AutoComplete, Slider, Switch, Collapse, Button, Space, Typography, Tag } from 'antd';
import {
  PlusOutlined, DeleteOutlined, TagOutlined, ThunderboltOutlined, CloudServerOutlined, DockerOutlined, GlobalOutlined, DatabaseOutlined, CodeOutlined,
} from '@ant-design/icons';
import { Trans, useTranslation } from 'react-i18next';
import { Field, ChoiceSegmented, ChoiceCards, InstanceSelect, ToggleCard } from './controls';
import { hpiApi } from '../common';
import { ENGINES, ROUTING_STRATEGIES, DYNAMO_ROUTING, DEFAULT_ENGINE_ARGS, argsToText, textToArgs } from './deployForm';
import { acceleratorUnitKey } from '../../../utils/accelerator';

const num = (v, d) => (v === null || v === undefined || v === '' ? d : v);

function Section({ title, children, extra }) {
  return (
    <div className="hpi-dp-section">
      <div className="hpi-dp-section-title" style={{ display: 'flex', justifyContent: 'space-between' }}>
        <span>{title}</span>
        {extra}
      </div>
      {children}
    </div>
  );
}

// 清空时（v 为 null）保留原值：写回最小值的话，接着输入的数字会拼在它后面。没有再输入就离开时，输入框恢复原值
function IntField({ label, icon, value, onChange, min = 0, max = 64, step = 1, tooltip, error }) {
  return (
    <Field label={label} icon={icon} tooltip={tooltip} error={error}>
      <InputNumber min={min} max={max} step={step} value={num(value, min)} onChange={(v) => v !== null && onChange(v)} style={{ width: '100%' }} />
    </Field>
  );
}

function ArgsField({ label, value, onChange, placeholder }) {
  const { t } = useTranslation();
  // 显示正在编辑的原文：拆成参数再拼回来会丢掉空行，刚按下的 Enter 就没了。
  // 参数在别处改过（换引擎、换模式）时，原文与 value 对不上，这时显示 value
  const [text, setText] = useState('');
  const args = argsToText(value);
  return (
    <Field label={label ?? t('managedInference.hpi.deploy.form.engineArgs')} icon={<CodeOutlined />} tooltip={t('managedInference.hpi.deploy.form.argsTip')}>
      <Input.TextArea
        className="hpi-mono"
        autoSize={{ minRows: 2, maxRows: 8 }}
        value={argsToText(textToArgs(text)) === args ? text : args}
        placeholder={placeholder}
        onChange={(e) => {
          setText(e.target.value);
          onChange(textToArgs(e.target.value));
        }}
      />
    </Field>
  );
}

const ROLE_COLOR = { prefill: 'var(--hpi-s1)', decode: 'var(--hpi-s2)', worker: 'var(--hpi-s1)' };

function RoleCard({ role, title, children }) {
  return (
    <div className="hpi-dp-role hpi-viz">
      <div className="hpi-dp-role-title">
        <span className="hpi-dp-role-dot" style={{ background: ROLE_COLOR[role] }} />
        {title}
      </div>
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------
/** s3://bucket/a/b → { bucket, prefix: 'a/' }（浏览到的是 prefix 这一层）；不是 S3 URI 时返回 null。 */
export function browseTarget(uri) {
  const m = /^s3:\/\/([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])\/?(.*)$/.exec(String(uri || ''));
  if (!m) return null;
  const rest = m[2];
  return { bucket: m[1], prefix: rest.includes('/') ? rest.slice(0, rest.lastIndexOf('/') + 1) : '' };
}

// 模型路径：bucket 默认取集群 S3 存储（与 Classic form 相同），按层浏览子目录；选中目录后继续列下一层。
// 不假设模型放在固定前缀下。region 跟随所浏览 bucket 的存储 region 写进表单（IEC s3Storage.region）。
function S3ModelPath({ form, set, caps, err }) {
  const { t } = useTranslation();
  const m = form.model || {};
  const target = browseTarget(m.s3Uri) || (caps && caps.bucket ? { bucket: caps.bucket.name, prefix: '' } : null);
  const key = target ? `${target.bucket}/${target.prefix}` : '';
  const [listing, setListing] = useState({ key: '', folders: [], error: null, loading: false });
  const seq = useRef(0);
  useEffect(() => {
    if (!target) return undefined;
    seq.current += 1;
    const mine = seq.current;
    setListing((l) => ({ ...l, loading: true }));
    const timer = setTimeout(async () => {
      try {
        const q = new URLSearchParams({ bucket: target.bucket, prefix: target.prefix });
        const r = await hpiApi.get(`/s3/folders?${q}`);
        if (mine !== seq.current) return;
        setListing({ key, folders: r.folders, error: null, loading: false });
        if (r.region && r.region !== m.s3Region) set('model.s3Region', r.region);
      } catch (e) {
        if (mine === seq.current) setListing({ key, folders: [], error: e.message, loading: false });
      }
    }, 300);
    return () => clearTimeout(timer);
    // 路径层级变化或集群信息重读（切回 Deploy、顶栏刷新）时重新列；set / m.s3Region 变化不触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, caps && caps.collectedAt]);
  const where = target ? `s3://${target.bucket}/${target.prefix}` : null;
  let hint;
  if (!target) hint = t('managedInference.hpi.deploy.form.s3None');
  else if (listing.error) hint = t('managedInference.hpi.deploy.form.s3ListFailed', { where, error: listing.error });
  else {
    const place = caps && caps.bucket && caps.bucket.name === target.bucket ? t('managedInference.hpi.deploy.form.s3Storage', { where, pvc: caps.bucket.pvc }) : where;
    hint = listing.loading ? t('managedInference.hpi.deploy.form.s3Listing', { where: place }) : t('managedInference.hpi.deploy.form.s3Folders', { count: listing.folders.length, where: place });
  }
  return (
    <Field label={t('managedInference.hpi.deploy.form.modelPath')} icon={<DatabaseOutlined />} required hint={hint} error={err('model.s3Uri')}>
      <AutoComplete
        style={{ width: '100%' }}
        value={m.s3Uri}
        onChange={(v) => set('model.s3Uri', v)}
        options={listing.folders.map((x) => ({ value: `${x.s3Uri}/`, label: <span className="hpi-mono">{x.name}/</span> }))}
        filterOption={(input, opt) => String(opt.value).toLowerCase().startsWith(String(input).toLowerCase()) || String(input).endsWith('/')}
        placeholder="s3://<bucket>/<path-to-model>"
        aria-label={t('managedInference.hpi.deploy.form.s3ModelPathAria')}
      />
    </Field>
  );
}

function ModelSource({ form, set, caps, err }) {
  const { t } = useTranslation();
  const m = form.model || {};
  return (
    <>
      <Field label={t('managedInference.hpi.deploy.form.modelSource')} error={err('model.source')}>
        <ChoiceSegmented
          ariaLabel={t('managedInference.hpi.deploy.form.modelSource')}
          value={m.source || 's3'}
          onChange={(v) => set('model.source', v)}
          choices={[{ value: 's3', label: 'S3' }, { value: 'fsx', label: 'FSx' }, { value: 'huggingface', label: 'Hugging Face' }]}
        />
      </Field>
      {(m.source || 's3') === 's3' ? <S3ModelPath form={form} set={set} caps={caps} err={err} /> : null}
      {m.source === 'fsx' ? (
        <>
          <Field label={t('managedInference.hpi.deploy.form.fsxId')} icon={<DatabaseOutlined />} required error={err('model.fsxFileSystemId')}><Input value={m.fsxFileSystemId} onChange={(e) => set('model.fsxFileSystemId', e.target.value)} placeholder="fs-0123456789abcdef0" /></Field>
          <Field label={t('managedInference.hpi.deploy.form.modelPath')} icon={<DatabaseOutlined />} required error={err('model.fsxLocation')}><Input value={m.fsxLocation} onChange={(e) => set('model.fsxLocation', e.target.value)} placeholder="<path-to-model>" /></Field>
        </>
      ) : null}
      {m.source === 'huggingface' ? (
        <>
          <Field label={t('managedInference.hpi.deploy.form.modelId')} icon={<DatabaseOutlined />} required error={err('model.hfModelId')}><Input value={m.hfModelId} onChange={(e) => set('model.hfModelId', e.target.value)} placeholder="<org>/<model>" /></Field>
          <Field label="Token Secret" tooltip={t('managedInference.hpi.deploy.form.hfTokenTip')}><Input value={m.hfTokenSecret} onChange={(e) => set('model.hfTokenSecret', e.target.value)} placeholder="hf-token" /></Field>
        </>
      ) : null}
    </>
  );
}

function EntrySection({ form, set, options, caps, err }) {
  const { t } = useTranslation();
  const e = form.entry || {};
  const mode = form.mode;
  const reasons = (options && options.entry) || {};
  const choices = [
    { value: 'direct', label: mode === 'dynamo' ? t('managedInference.hpi.deploy.form.directFrontend') : mode === 'dpd' ? t('managedInference.hpi.deploy.form.directDpd') : t('managedInference.hpi.deploy.form.direct'), description: t('managedInference.hpi.deploy.form.directDesc') },
    { value: 'intelligentRouting', label: t('managedInference.hpi.common.intelligentRouting'), description: t('managedInference.hpi.deploy.form.routingDesc') },
    { value: 'gateway', label: 'Inference Gateway', description: t('managedInference.hpi.deploy.form.gatewayDesc') },
  ];
  // spec.inferenceGateway.name 指同一 namespace 里的 InferenceGatewayConfig
  const sameNs = ((caps && caps.gateways) || []).filter((g) => g.namespace === (form.namespace || 'default'));
  return (
    <>
      <Field error={err('entry.type')}>
        <ChoiceCards value={e.type || 'direct'} onChange={(v) => set('entry.type', v)} choices={choices} reasons={reasons} />
      </Field>
      {(mode === 'standard' && e.type === 'intelligentRouting') || mode === 'dpd' ? (
        <div>
          <Field label={mode === 'dpd' ? t('managedInference.hpi.deploy.form.prefillerPick') : t('managedInference.hpi.deploy.form.strategy')} tooltip={mode === 'dpd' ? t('managedInference.hpi.deploy.form.prefillerTip') : null} error={err('entry.routingStrategy')}>
            <ChoiceSegmented ariaLabel={t('managedInference.hpi.deploy.form.routingStrategyAria')} value={e.routingStrategy || 'prefixaware'} onChange={(v) => set('entry.routingStrategy', v)} choices={ROUTING_STRATEGIES} reasons={options && options.routingStrategy} />
          </Field>
        </div>
      ) : null}
      {mode === 'standard' && e.type === 'gateway' ? (
        <div>
          <Field
            label={t('managedInference.hpi.deploy.form.gateway')}
            required
            error={err('entry.gatewayName')}
            hint={sameNs.length
              ? t('managedInference.hpi.deploy.form.gatewayHint', { namespace: form.namespace || 'default', list: sameNs.map((g) => t('managedInference.hpi.deploy.form.gatewayModels', { name: g.name, count: g.models.length })).join(', ') })
              : t('managedInference.hpi.deploy.form.gatewayHintNone', { namespace: form.namespace || 'default' })}
          >
            <AutoComplete
              style={{ width: '100%' }}
              value={e.gatewayName}
              onChange={(v) => set('entry.gatewayName', v)}
              options={sameNs.map((g) => ({ value: g.name }))}
              placeholder={t('managedInference.hpi.deploy.form.gatewayPlaceholder')}
              aria-label={t('managedInference.hpi.deploy.form.gatewayAria')}
            />
          </Field>
        </div>
      ) : null}
    </>
  );
}

function ManagedCaps({ form, set, options, err }) {
  const { t } = useTranslation();
  const kv = form.kvCache || {};
  const mc = form.modelCache || {};
  const r = (options && options.kvCache) || {};
  const mr = (options && options.modelCache) || {};
  return (
    <>
      <div className="hpi-dp-cards" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))' }}>
        <ToggleCard checked={kv.l1} onChange={(v) => set('kvCache.l1', v)} title={t('managedInference.hpi.deploy.form.kvL1')} description={t('managedInference.hpi.deploy.form.kvL1Desc')} reason={r.l1} />
        <ToggleCard checked={kv.l2} onChange={(v) => set('kvCache.l2', v)} title={t('managedInference.hpi.deploy.form.kvL2')} description={t('managedInference.hpi.deploy.form.kvL2Desc')} reason={r.l2} />
        <ToggleCard checked={mc.weights} onChange={(v) => set('modelCache.weights', v)} title={t('managedInference.hpi.deploy.form.weightsCache')} description={t('managedInference.hpi.deploy.form.weightsCacheDesc')} reason={mr.weights} />
        <ToggleCard checked={mc.image} onChange={(v) => set('modelCache.image', v)} title={t('managedInference.hpi.deploy.form.imageCache')} description={t('managedInference.hpi.deploy.form.imageCacheDesc')} reason={mr.image} />
      </div>
      {kv.l2 ? (
        <div style={{ marginTop: 12 }}>
          <Field label={t('managedInference.hpi.deploy.form.l2Backend')}>
            <ChoiceSegmented ariaLabel={t('managedInference.hpi.deploy.form.l2Backend')} value={kv.l2Backend || 'tieredstorage'} onChange={(v) => set('kvCache.l2Backend', v)} choices={[{ value: 'tieredstorage', label: t('managedInference.hpi.deploy.form.tieredStorage') }, { value: 'redis', label: 'Redis' }]} />
          </Field>
          {kv.l2Backend === 'redis' ? <Field label="Redis URL" required error={err('kvCache.l2RedisUrl')}><Input value={kv.l2RedisUrl} onChange={(e) => set('kvCache.l2RedisUrl', e.target.value)} placeholder="redis://host:6379" /></Field> : null}
        </div>
      ) : null}
    </>
  );
}

function Autoscaling({ form, set, perRole, err }) {
  const { t } = useTranslation();
  const a = form.autoscaling || {};
  return (
    <>
      <Field label={t('managedInference.hpi.deploy.form.autoscaling')}>
        <Space>
          <Switch checked={!!a.enabled} onChange={(v) => set('autoscaling.enabled', v)} aria-label={t('managedInference.hpi.deploy.form.enableAutoscaling')} />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>{perRole ? t('managedInference.hpi.deploy.form.kedaNotePerRole') : t('managedInference.hpi.deploy.form.kedaNote')}</Typography.Text>
        </Space>
      </Field>
      {a.enabled ? (
        <>
          <Field label={t('managedInference.hpi.deploy.form.trigger')} error={err('autoscaling.trigger')}>
            <ChoiceSegmented
              ariaLabel={t('managedInference.hpi.deploy.form.triggerAria')}
              value={a.trigger || 'cloudwatch'}
              onChange={(v) => set('autoscaling.trigger', v)}
              choices={[{ value: 'cloudwatch', label: t('managedInference.hpi.deploy.form.cwInvocations') }, { value: 'prometheus', label: t('managedInference.hpi.deploy.form.promConcurrency') }]}
            />
          </Field>
          {perRole ? (
            <div className="hpi-dp-roles">
              {['prefill', 'decode'].map((role) => (
                <RoleCard key={role} role={role} title={role === 'prefill' ? 'Prefill' : 'Decode'}>
                  <Row gutter={12}>
                    <Col span={12}><IntField label={t('managedInference.hpi.deploy.form.min')} min={1} value={a.roles && a.roles[role] && a.roles[role].min} onChange={(v) => set(`autoscaling.roles.${role}.min`, v)} /></Col>
                    <Col span={12}><IntField label={t('managedInference.hpi.deploy.form.max')} min={1} value={a.roles && a.roles[role] && a.roles[role].max} onChange={(v) => set(`autoscaling.roles.${role}.max`, v)} /></Col>
                  </Row>
                </RoleCard>
              ))}
            </div>
          ) : (
            <Row gutter={16}>
              <Col xs={24} sm={12}><IntField label={t('managedInference.hpi.deploy.form.minReplicas')} min={form.mode === 'dynamo' ? 1 : 0} value={a.min} onChange={(v) => set('autoscaling.min', v)} error={err('autoscaling')} /></Col>
              <Col xs={24} sm={12}><IntField label={t('managedInference.hpi.deploy.form.maxReplicas')} min={1} value={a.max} onChange={(v) => set('autoscaling.max', v)} /></Col>
            </Row>
          )}
          <Field label={t('managedInference.hpi.deploy.form.target')} tooltip={a.trigger === 'prometheus' ? t('managedInference.hpi.deploy.form.targetPromTip') : t('managedInference.hpi.deploy.form.targetCwTip')}>
            <InputNumber style={{ width: '100%' }} min={0} value={a.targetValue} placeholder={a.trigger === 'prometheus' ? '4' : '100'} onChange={(v) => set('autoscaling.targetValue', v === null ? undefined : v)} />
          </Field>
          {a.trigger === 'prometheus' ? (
            <Field label={t('managedInference.hpi.deploy.form.ampWorkspace')} required error={err('autoscaling.prometheusServerAddress')}>
              <Input value={a.prometheusServerAddress} onChange={(e) => set('autoscaling.prometheusServerAddress', e.target.value)} placeholder="https://aps-workspaces.<region>.amazonaws.com/workspaces/ws-…" />
            </Field>
          ) : null}
        </>
      ) : null}
    </>
  );
}

function EnvList({ env, onChange }) {
  const { t } = useTranslation();
  const list = Array.isArray(env) ? env : [];
  return (
    <div>
      {list.map((e, i) => (
        <Space.Compact key={i} style={{ width: '100%', marginBottom: 4 }}>
          <Input className="hpi-mono" placeholder="NAME" value={e.name} onChange={(ev) => onChange(list.map((x, j) => (j === i ? { ...x, name: ev.target.value } : x)))} style={{ width: '40%' }} />
          <Input className="hpi-mono" placeholder={t('managedInference.hpi.deploy.form.envValue')} value={e.value} onChange={(ev) => onChange(list.map((x, j) => (j === i ? { ...x, value: ev.target.value } : x)))} />
          <Button icon={<DeleteOutlined />} aria-label={t('managedInference.hpi.deploy.form.removeVar')} onClick={() => onChange(list.filter((_, j) => j !== i))} />
        </Space.Compact>
      ))}
      <Button size="small" icon={<PlusOutlined />} onClick={() => onChange([...list, { name: '', value: '' }])}>{t('managedInference.hpi.deploy.form.addVar')}</Button>
    </div>
  );
}

function Advanced({ form, set, preview, err }) {
  const { t } = useTranslation();
  const adv = form.advanced || {};
  const probe = adv.readinessProbe || {};
  const items = [{
    key: 'adv',
    label: t('managedInference.hpi.deploy.form.advanced'),
    children: (
      <>
        <Field label={t('common.field.image')} icon={<DockerOutlined />} hint={form.image ? t('managedInference.hpi.deploy.form.customImage') : (preview && preview.image ? t('managedInference.hpi.deploy.form.autoImage', { image: preview.image }) : t('managedInference.hpi.deploy.form.autoImagePicked'))}>
          <Input className="hpi-mono" value={form.image} placeholder={(preview && preview.image) || ''} onChange={(e) => set('image', e.target.value)} allowClear />
        </Field>
        <ArgsField value={form.engineArgs} onChange={(v) => set('engineArgs', v)} placeholder={argsToText(DEFAULT_ENGINE_ARGS[form.engine])} />
        <Field label={t('managedInference.hpi.deploy.form.env')}><EnvList env={adv.env} onChange={(v) => set('advanced.env', v)} /></Field>
        <Field label={t('managedInference.hpi.deploy.form.cpuMemory')}>
          <Space.Compact>
            <Input style={{ width: 110 }} placeholder={t('managedInference.hpi.deploy.form.cpuPlaceholder')} value={adv.cpu} onChange={(e) => set('advanced.cpu', e.target.value)} />
            <Input style={{ width: 140 }} placeholder={t('managedInference.hpi.deploy.form.memoryPlaceholder')} value={adv.memory} onChange={(e) => set('advanced.memory', e.target.value)} />
          </Space.Compact>
        </Field>
        <Row gutter={16}>
          <Col xs={24} sm={12}><IntField label={t('managedInference.hpi.deploy.form.maxDeployTime')} min={60} max={86400} value={adv.maxDeployTimeInSeconds} onChange={(v) => set('advanced.maxDeployTimeInSeconds', v)} error={err('advanced.maxDeployTimeInSeconds')} /></Col>
          <Col xs={24} sm={12}><IntField label={t('common.field.port')} icon={<GlobalOutlined />} min={1024} max={65535} value={form.port} onChange={(v) => set('port', v)} error={err('port')} /></Col>
        </Row>
        {form.mode !== 'dynamo' ? (
          <Field label={t('managedInference.hpi.deploy.form.readinessProbe')} hint={probe.enabled ? null : t('managedInference.hpi.deploy.form.probeOff')}>
            <Space wrap>
              <Switch checked={!!probe.enabled} onChange={(v) => set('advanced.readinessProbe.enabled', v)} aria-label={t('managedInference.hpi.deploy.form.readinessProbe')} />
              {probe.enabled ? (
                <>
                  <Input style={{ width: 140 }} value={probe.path} onChange={(e) => set('advanced.readinessProbe.path', e.target.value)} />
                  <InputNumber min={0} value={probe.initialDelaySeconds} addonAfter={t('managedInference.hpi.deploy.form.probeDelay')} onChange={(v) => set('advanced.readinessProbe.initialDelaySeconds', v)} />
                </>
              ) : null}
            </Space>
          </Field>
        ) : (
          <Field label={t('managedInference.hpi.deploy.form.probes')}><Typography.Text type="secondary" style={{ fontSize: 12 }}>{t('managedInference.hpi.deploy.form.dynamoProbes')}</Typography.Text></Field>
        )}
      </>
    ),
  }];
  return <Collapse items={items} />;
}

// ---------------------------------------------------------------------------
// inst：所选机型（capabilities.instances）。每副本加速器数的单位随机型：GPU 卡数 / logical NeuronCore 数。
// Neuron 按整颗设备申请，所以步进是每设备的 logical NeuronCore 数，上限放宽到单节点的数量。
function StandardBlock({ form, set, err, inst }) {
  const { t } = useTranslation();
  const step = (inst && inst.perDevice) || 1;
  const max = Math.max(8, (inst && inst.gpus) || 0);
  return (
    <Row gutter={16}>
      <Col xs={24} sm={12}><IntField label={t('common.field.replicas')} icon={<ThunderboltOutlined />} min={0} value={form.replicas} onChange={(v) => set('replicas', v)} /></Col>
      <Col xs={24} sm={12}><IntField label={inst && inst.acceleratorUnit ? t('managedInference.hpi.deploy.form.gpusPerReplica', { unit: t(acceleratorUnitKey(inst.acceleratorUnit)) }) : t('managedInference.hpi.deploy.form.gpusPerReplicaAny')} min={step} max={max} step={step} value={form.gpusPerReplica} onChange={(v) => set('gpusPerReplica', v)} tooltip={t('managedInference.hpi.deploy.form.tpTip')} error={err('gpusPerReplica')} /></Col>
    </Row>
  );
}

function DpdBlock({ form, set, err }) {
  const { t } = useTranslation();
  const d = form.dpd || {};
  const thr = num(d.routingThreshold, 4096);
  return (
    <>
      <IntField label={t('managedInference.hpi.deploy.form.gpusPerRolePod')} min={1} max={8} value={form.gpusPerReplica} onChange={(v) => set('gpusPerReplica', v)} tooltip={t('managedInference.hpi.deploy.form.sameTpTip')} error={err('gpusPerReplica')} />
      <div className="hpi-dp-roles">
        {[['prefill', 'Prefill'], ['decode', 'Decode']].map(([role, title]) => (
          <RoleCard key={role} role={role} title={title}>
            <IntField label={t('common.field.replicas')} icon={<ThunderboltOutlined />} min={1} value={d[role] && d[role].replicas} onChange={(v) => set(`dpd.${role}.replicas`, v)} />
            <ArgsField label={t('managedInference.hpi.deploy.form.roleArgs')} value={d[role] && d[role].args} onChange={(v) => set(`dpd.${role}.args`, v)} placeholder={role === 'prefill' ? '--max-num-seqs\n16' : '--max-num-seqs\n32'} />
          </RoleCard>
        ))}
      </div>
      <div style={{ marginTop: 12 }}>
        <Field label={t('managedInference.hpi.deploy.form.routingThreshold')} error={err('dpd.routingThreshold')} hint={t('managedInference.hpi.deploy.form.routingThresholdHint', { n: thr })}>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
            <Slider style={{ flex: 1 }} min={0} max={16384} step={256} value={thr} onChange={(v) => set('dpd.routingThreshold', v)} aria-label={t('managedInference.hpi.deploy.form.routingThreshold')} />
            <InputNumber min={0} max={131072} value={thr} onChange={(v) => v !== null && set('dpd.routingThreshold', v)} style={{ width: 96 }} />
          </div>
        </Field>
      </div>
    </>
  );
}

function DynamoBlock({ form, set, options, caps, err }) {
  const { t } = useTranslation();
  const d = form.dynamo || {};
  const disagg = d.serving === 'disaggregated';
  // Dynamo 只跑在 NVIDIA GPU 上
  const gpuTypes = ((caps && caps.instances) || []).filter((i) => i.acceleratorUnit === 'gpu' && i.type.startsWith('ml.')).map((i) => i.type);
  const roleFields = (role) => (
    <>
      {role !== 'worker' ? <IntField label={t('common.field.replicas')} icon={<ThunderboltOutlined />} min={1} value={d[role] && d[role].replicas} onChange={(v) => set(`dynamo.${role}.replicas`, v)} error={err(`${role}.replicas`)} /> : null}
      <Row gutter={12}>
        <Col span={12}><IntField label="TP" min={1} max={64} value={d[role] && d[role].tp} onChange={(v) => set(`dynamo.${role}.tp`, v)} error={err(`dynamo.${role}.tp`)} /></Col>
        <Col span={12}><IntField label={t('managedInference.hpi.deploy.form.nodesPerReplica')} min={1} max={16} value={d[role] && d[role].nodesPerReplica} onChange={(v) => set(`dynamo.${role}.nodesPerReplica`, v)} error={err(`dynamo.${role}.nodesPerReplica`)} /></Col>
      </Row>
      {role !== 'worker' && gpuTypes.length > 1 ? (
        <Field label={t('managedInference.hpi.deploy.form.instance')}>
          <ChoiceSegmented
            ariaLabel={t('managedInference.hpi.deploy.form.roleInstanceAria', { role })}
            value={(d[role] && d[role].instanceType) || ''}
            onChange={(v) => set(`dynamo.${role}.instanceType`, v)}
            choices={[{ value: '', label: t('managedInference.hpi.deploy.form.same') }, ...gpuTypes.filter((t) => t !== form.instanceType).map((t) => ({ value: t, label: t.replace(/^ml\./, '') }))]}
          />
        </Field>
      ) : null}
    </>
  );
  return (
    <>
      <Field label={t('managedInference.hpi.deploy.form.serving')}>
        <ChoiceSegmented ariaLabel={t('managedInference.hpi.deploy.form.servingAria')} value={d.serving || 'aggregated'} onChange={(v) => set('dynamo.serving', v)} choices={[{ value: 'aggregated', label: t('managedInference.hpi.deploy.form.aggregated') }, { value: 'disaggregated', label: t('managedInference.hpi.deploy.form.disaggregated') }]} reasons={options && options.dynamoServing} />
      </Field>
      <Field label="Router" tooltip={t('managedInference.hpi.deploy.form.routerTip')} error={err('dynamo.routingMode')}>
        <ChoiceSegmented ariaLabel="Dynamo router" value={d.routingMode || 'kv-aware'} onChange={(v) => set('dynamo.routingMode', v)} choices={DYNAMO_ROUTING} reasons={options && options.dynamoRouting} />
      </Field>
      <Row gutter={16}>
        <Col xs={24} sm={12}><IntField label={t('managedInference.hpi.deploy.form.frontends')} min={1} value={d.frontendReplicas} onChange={(v) => set('dynamo.frontendReplicas', v)} error={err('dynamo.frontendReplicas')} /></Col>
        {!disagg ? <Col xs={24} sm={12}><IntField label={t('managedInference.hpi.deploy.form.workers')} icon={<ThunderboltOutlined />} min={1} value={d.worker && d.worker.replicas} onChange={(v) => set('dynamo.worker.replicas', v)} tooltip={t('managedInference.hpi.deploy.form.workersTip')} error={err('worker.replicas')} /></Col> : null}
      </Row>
      <div className="hpi-dp-roles">
        {disagg ? (
          <>
            <RoleCard role="prefill" title="Prefill">{roleFields('prefill')}</RoleCard>
            <RoleCard role="decode" title="Decode">{roleFields('decode')}</RoleCard>
          </>
        ) : (
          <RoleCard role="worker" title="Worker">{roleFields('worker')}</RoleCard>
        )}
      </div>
      <div className="hpi-dp-hint" style={{ marginTop: 8 }}>
        <Trans i18nKey="managedInference.hpi.deploy.form.runtimeImage" values={{ efa: 'dynamo:1.6.2-efa-*', plain: 'dynamo:1.6.2-*' }} components={{ code: <span className="hpi-mono" /> }} />
      </div>
    </>
  );
}

/**
 * fieldErrors：{ <字段路径>: <错误文字> }，来自 render 的 errors[].field（表单没动过时为空）。
 */
export default function ConfigureForm({ form, onChange, caps, available, options, preview, fieldErrors = {} }) {
  const { t } = useTranslation();
  const set = (path, value) => onChange(path, value);
  const err = (path) => fieldErrors[path];
  const mode = form.mode;
  const perRole = mode === 'dpd' || (mode === 'dynamo' && form.dynamo && form.dynamo.serving === 'disaggregated');
  const instanceOf = (type) => ((caps && caps.instances) || []).find((i) => i.type === type) || null;
  const inst = instanceOf(form.instanceType);
  // 换到 Neuron 机型时，每副本数要是每设备 logical NeuronCore 数的整数倍，不是就调成一颗设备
  const pickInstance = (type) => {
    set('instanceType', type);
    const step = (instanceOf(type) && instanceOf(type).perDevice) || 1;
    if (num(form.gpusPerReplica, 1) % step !== 0) set('gpusPerReplica', step);
  };
  // 引擎参数还是原引擎的默认值时一起换掉，用户改过的不动
  const pickEngine = (engine) => {
    set('engine', engine);
    if (argsToText(form.engineArgs) === argsToText(DEFAULT_ENGINE_ARGS[form.engine])) set('engineArgs', DEFAULT_ENGINE_ARGS[engine]);
  };
  return (
    <Form layout="vertical" component="div">
      <div className="hpi-dp-section">
        <Row gutter={16}>
          <Col xs={24} sm={16}>
            <Field label={t('managedInference.hpi.deploy.form.deploymentName')} icon={<TagOutlined />} required tooltip={t('managedInference.hpi.deploy.form.deploymentNameTip')} error={err('name')}>
              <Input aria-label={t('managedInference.hpi.deploy.form.deploymentNameAria')} value={form.name} onChange={(e) => set('name', e.target.value)} placeholder={t('managedInference.hpi.deploy.form.namePlaceholder')} style={{ fontFamily: 'monospace' }} />
            </Field>
          </Col>
          <Col xs={24} sm={8}>
            <Field label={t('common.field.namespace')} error={err('namespace')}>
              <Input aria-label={t('common.field.namespace')} value={form.namespace} onChange={(e) => set('namespace', e.target.value)} />
            </Field>
          </Col>
        </Row>
      </div>

      <Section title={t('common.field.model')}>
        <ModelSource form={form} set={set} caps={caps} err={err} />
        {mode === 'standard' ? (
          <Field label={t('managedInference.hpi.deploy.form.servedModelName')} icon={<GlobalOutlined />} tooltip={t('managedInference.hpi.deploy.form.servedModelNameTip')} error={err('servedModelName')}>
            <Input
              aria-label={t('managedInference.hpi.deploy.form.servedModelName')}
              value={form.servedModelName}
              onChange={(e) => set('servedModelName', e.target.value)}
              placeholder={form.name || t('managedInference.hpi.deploy.form.servedModelNamePlaceholder')}
              style={{ fontFamily: 'monospace' }}
            />
          </Field>
        ) : null}
      </Section>

      <Section title={t('managedInference.hpi.deploy.form.engineInstance')} extra={mode === 'dpd' ? <Tag color="purple">{t('managedInference.hpi.deploy.form.dpdTag')}</Tag> : null}>
        <Field label={t('managedInference.hpi.deploy.form.engine')} error={err('engine')}>
          <ChoiceSegmented ariaLabel={t('managedInference.hpi.deploy.form.engine')} value={form.engine} onChange={pickEngine} choices={ENGINES} reasons={options && options.engine} />
        </Field>
        <Field label={t('common.field.instanceType')} icon={<CloudServerOutlined />} required error={err('instanceType')}>
          <InstanceSelect
            available={available && available.data}
            availableError={available && available.error}
            loading={available && available.loading}
            onRefresh={available && available.refresh}
            instances={caps && caps.instances}
            value={form.instanceType}
            onChange={pickInstance}
            options={options}
          />
        </Field>
      </Section>

      <Section title={mode === 'dynamo' ? t('managedInference.hpi.deploy.form.sectionDynamo') : mode === 'dpd' ? t('managedInference.hpi.deploy.form.sectionPrefillDecode') : t('common.field.replicas')}>
        {mode === 'standard' ? <StandardBlock form={form} set={set} err={err} inst={inst} /> : null}
        {mode === 'dpd' ? <DpdBlock form={form} set={set} err={err} /> : null}
        {mode === 'dynamo' ? <DynamoBlock form={form} set={set} options={options} caps={caps} err={err} /> : null}
      </Section>

      <Section title={t('managedInference.hpi.deploy.form.routing')}>
        <EntrySection form={form} set={set} options={options} caps={caps} err={err} />
      </Section>

      {mode === 'standard' ? (
        <Section title={t('managedInference.hpi.deploy.form.managedCaps')}>
          <ManagedCaps form={form} set={set} options={options} err={err} />
        </Section>
      ) : null}

      <Section title={t('managedInference.hpi.deploy.form.scaling')}>
        <Autoscaling form={form} set={set} perRole={perRole} err={err} />
      </Section>

      <div className="hpi-dp-section">
        <Advanced form={form} set={set} preview={preview} err={err} />
      </div>
    </Form>
  );
}
