import React, { useEffect, useState } from 'react';
import { Alert, Button, Col, Collapse, Form, Input, InputNumber, Modal, Row, Select, Space, Tooltip, Typography, message } from 'antd';
import {
  AmazonOutlined, CloudServerOutlined, CopyOutlined, DatabaseOutlined, EyeOutlined, FileTextOutlined,
  FolderOutlined, PlayCircleOutlined, ReloadOutlined, SettingOutlined, ThunderboltOutlined,
} from '@ant-design/icons';
import { useSelector } from 'react-redux';
import { Trans, useTranslation } from 'react-i18next';
import { selectActiveCluster } from '../store/selectors';

const { Text, Paragraph } = Typography;
const { TextArea } = Input;

const fieldLabel = (icon, text) => <Space>{icon}<Text strong>{text}</Text></Space>;

// Fixed by templates/ergo/job.yaml; shown read-only in the same places as the other recipe tabs.
const fixedResources = [
  { labelKey: 'training.recipe.field.requestNodes', value: 4, icon: <ThunderboltOutlined /> },
  { labelKey: 'training.recipe.field.requestGpusPerNode', value: 8, icon: <SettingOutlined /> },
  { labelKey: 'training.recipe.field.requestEfasPerNode', value: 8, icon: <SettingOutlined /> },
];

function ParameterInputs({ fields }) {
  const { t } = useTranslation();
  return <Row gutter={16}>
    {fields.map(({ key, label, choices, min, max, step, defaultValue }) => (
      <Col span={12} key={key}>
        <Form.Item name={['hyperparameters', key]} label={fieldLabel(<SettingOutlined />, label)} initialValue={defaultValue}
          extra={t('training.ergo.paramDefault', { value: defaultValue })}
          rules={choices ? [{ required: true }] : [{ required: true, type: step === 1 ? 'integer' : 'number', min, max,
            message: step === 1 ? t('training.ergo.paramInteger', { min, max }) : t('training.ergo.paramNumber', { min, max }) }]}>
          {choices
            ? <Select options={choices.map(value => ({ label: String(value), value }))} />
            : <InputNumber min={min} max={max} step={step} style={{ width: '100%' }} />}
        </Form.Item>
      </Col>
    ))}
  </Row>;
}

export default function ErgoRecipePanel({ onLaunch }) {
  const [form] = Form.useForm();
  const { t } = useTranslation();
  const cluster = useSelector(selectActiveCluster);
  const [readyNodes, setReadyNodes] = useState(null);
  const [options, setOptions] = useState(null);
  const [optionsError, setOptionsError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [defaults, setDefaults] = useState(null);
  const [defaultsError, setDefaultsError] = useState('');
  const [preview, setPreview] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [initialName] = useState(() => `ergo-sft-${Date.now().toString(36)}`);

  // Recipe defaults also work while the cluster is disconnected or storage discovery is pending.
  useEffect(() => {
    const controller = new AbortController();
    setDefaultsError('');
    async function loadDefaults() {
      try {
        const response = await fetch('/api/ergo-recipe/defaults', { signal: controller.signal });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.error || t('training.ergo.defaultsLoadFailed'));
        if (!controller.signal.aborted) setDefaults(data);
      } catch (err) {
        if (!controller.signal.aborted) setDefaultsError(err.message);
      }
    }
    loadDefaults();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setReadyNodes(null);
    fetch('/api/ergo-recipe/capacity', { signal: controller.signal })
      .then(async response => {
        if (response.ok) {
          const data = await response.json();
          if (!controller.signal.aborted) setReadyNodes(data.readyNodes);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setReadyNodes(null);
      });
    return () => controller.abort();
  }, [cluster, refresh]);

  useEffect(() => {
    if (!defaults) return;
    const controller = new AbortController();
    setOptions(null);
    setOptionsError('');
    const previous = form.getFieldValue('pvcUid');
    form.setFieldValue('pvcUid', undefined);
    async function load() {
      try {
        const response = await fetch('/api/ergo-recipe/options', { signal: controller.signal });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.error || t('training.ergo.optionsLoadFailed'));
        if (controller.signal.aborted) return;
        const volume = data.volumes.find(v => v.uid === previous) || (data.volumes.length === 1 && data.volumes[0]);
        if (volume) form.setFieldValue('pvcUid', volume.uid);
        setOptions(data);
      } catch (err) {
        if (!controller.signal.aborted) setOptionsError(err.message);
      }
    }
    load();
    return () => controller.abort();
  }, [cluster, defaults, form, refresh]);

  async function run(action, values) {
    const volume = options?.volumes.find(v => v.uid === values.pvcUid);
    if (!volume) return;
    const inputs = { ...values, pvcName: volume.pvcName, clusterTag: options.clusterTag };
    setError('');
    setBusy(action);
    try {
      if (action === 'launch') {
        await onLaunch({ ...inputs, recipeType: 'ergo' });
      } else {
        const response = await fetch('/api/ergo-recipe/preview', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(inputs),
        });
        const result = await response.json();
        if (!response.ok || !result.success) throw new Error(result.error || t('training.ergo.previewFailed'));
        setPreview(result.manifest);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function copyPreview() {
    try {
      await navigator.clipboard.writeText(preview);
      message.success(t('training.ergo.copied'));
    } catch {
      message.error(t('training.ergo.clipboardUnavailable'));
    }
  }

  const capacity = readyNodes === null ? t('training.ergo.capacityUnavailable') :
    t('training.ergo.capacity', { count: readyNodes });
  const loadingOptions = !options && !optionsError;
  const canRun = !busy && options?.volumes.length > 0;

  if (!defaults) return <Alert type={defaultsError ? 'error' : 'info'} showIcon message={defaultsError || t('training.ergo.defaultsLoading')} />;
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>
        <Tooltip title={t('training.ergo.refreshTooltip')}>
          <Button icon={<ReloadOutlined />} size="small" loading={loadingOptions} onClick={() => setRefresh(n => n + 1)} />
        </Tooltip>
      </div>

      <Form form={form} layout="vertical" initialValues={{
        jobName: initialName, dockerImage: defaults.dockerImage, modelPath: '', outputRoot: '/fsx/ergo/runs',
        trainFile: defaults.trainFile, validationFile: defaults.validationFile,
      }} onFinish={values => run('launch', values)}>
        <Alert style={{ marginBottom: 16 }} showIcon
          type={readyNodes !== null && readyNodes < 4 ? 'warning' : 'info'}
          message={t('training.ergo.overviewTitle')}
          description={t('training.ergo.overviewDescription', { stack: 'AWS HyperPod Recipes 2.0.12 · verl 0.9 / FSDP2', capacity })} />

        <Row gutter={16}>
          <Col span={12}>
            <Form.Item name="jobName" label={fieldLabel(<AmazonOutlined />, t('training.recipe.field.jobName'))}
              rules={[{ required: true, pattern: /^[a-z0-9](?:[-a-z0-9]{0,38}[a-z0-9])?$/,
                message: t('training.ergo.jobNameInvalid') }]}>
              <Input />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item label={fieldLabel(<CloudServerOutlined />, t('common.field.instanceType'))} extra={t('training.ergo.instanceTypeExtra')}>
              <Input value="ml.p6-b200.48xlarge" disabled />
            </Form.Item>
          </Col>
        </Row>

        <Form.Item name="dockerImage" label={fieldLabel(<DatabaseOutlined />, t('training.recipe.field.dockerImage'))}
          extra={t('training.ergo.dockerImageExtra')}
          rules={[{ required: true }, { warningOnly: true, validator: (_, value) => value && value !== defaults.dockerImage
            ? Promise.reject(new Error(t('training.ergo.dockerImageWarning')))
            : Promise.resolve() }]}>
          <Input />
        </Form.Item>

        <Row gutter={16}>
          {fixedResources.map(({ labelKey, value, icon }) => (
            <Col span={8} key={labelKey}>
              <Form.Item label={fieldLabel(icon, t(labelKey))}>
                <InputNumber value={value} disabled style={{ width: '100%', color: 'var(--theme-text-muted)' }} />
              </Form.Item>
            </Col>
          ))}
        </Row>

        <Form.Item name="pvcUid" label={fieldLabel(<DatabaseOutlined />, t('training.ergo.volume'))}
          extra={optionsError || (options?.volumes.length === 0
            ? t('training.ergo.volumeNone')
            : t('training.ergo.volumeExtra'))}
          rules={[{ required: true, message: t('training.ergo.volumeRequired') }]}>
          <Select loading={loadingOptions} disabled={!options?.volumes.length} placeholder={t('training.ergo.volumePlaceholder')}
            options={options?.volumes.map(v => ({ value: v.uid, label: `${v.namespace}/${v.pvcName} → ${v.pvName}` }))} />
        </Form.Item>
        <Form.Item name="modelPath" label={fieldLabel(<FolderOutlined />, t('training.ergo.model'))}
          extra={t('training.ergo.modelExtra')}
          rules={[{ required: true }, { warningOnly: true, validator: (_, value) => value && !/^\/(fsx|s3)\//.test(value)
            ? Promise.reject(new Error(t('training.ergo.modelWarning')))
            : Promise.resolve() }]}>
          <Input placeholder="/s3/amazon-fmr-ergo-bf16" />
        </Form.Item>
        <Form.Item name="trainFile" label={fieldLabel(<FileTextOutlined />, t('training.ergo.trainFile'))} extra={<>
          <div>{t('training.ergo.trainFileExtra')}</div>
          <Space wrap>
            <a href="https://github.com/aws/sagemaker-hyperpod-recipes/blob/8a62ef579305f357c664329bdb370873ed5a5daf/recipes_collection/recipes/fine-tuning/ergo-0_9_0/verl-sft-ergo-1-dot-0-p6-b200-48xl-16k-tt-lora.yaml" target="_blank" rel="noreferrer">{t('training.ergo.linkRecipe')}</a>
            <a href="https://docs.aws.amazon.com/sagemaker/latest/dg/model-customize-open-weight-samples.html#model-customize-open-weight-samples-sft" target="_blank" rel="noreferrer">{t('training.ergo.linkSftFormat')}</a>
            <a href="https://huggingface.co/datasets/next-tat/TAT-QA/tree/c96247f5077eac447f63527fd3dcfdc58bb56d6a" target="_blank" rel="noreferrer">{t('training.ergo.linkTatQa')}</a>
          </Space>
        </>} rules={[{ required: true }]}>
          <Input placeholder="/fsx/datasets/my-task/train.jsonl" />
        </Form.Item>
        <Form.Item name="validationFile" label={fieldLabel(<FileTextOutlined />, t('training.ergo.validationFile'))} rules={[{ required: true }]}>
          <Input placeholder="/fsx/datasets/my-task/validation.jsonl" />
        </Form.Item>
        <Collapse ghost style={{ marginBottom: 16 }} items={[{
          key: 'format',
          label: fieldLabel(<FileTextOutlined />, t('training.ergo.formatTitle')),
          children: <>
            <Paragraph><Trans t={t} i18nKey="training.ergo.formatJsonl" components={{ code: <Text code /> }} /></Paragraph>
            <Paragraph style={{ marginBottom: 0 }}>{t('training.ergo.formatTatQa')}</Paragraph>
          </>,
        }]} />
        <Form.Item name="outputRoot" label={fieldLabel(<FolderOutlined />, t('training.ergo.outputRoot'))}
          extra={t('training.ergo.outputRootExtra')} rules={[{ required: true }]}>
          <Input />
        </Form.Item>

        <ParameterInputs fields={defaults.parameters.filter(field => !field.advanced)} />
        {/* forceRender keeps the collapsed fields registered, so their values are always submitted. */}
        <Collapse ghost items={[{
          key: 'advanced',
          forceRender: true,
          label: fieldLabel(<SettingOutlined />, t('training.ergo.advancedParams')),
          children: <ParameterInputs fields={defaults.parameters.filter(field => field.advanced)} />,
        }]} />

        {error && <Alert type="error" showIcon message={error} style={{ marginTop: 12 }} />}
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 24, marginBottom: 12 }}>
          <Button type="text" size="small" icon={<EyeOutlined />} loading={busy === 'preview'} disabled={!canRun}
            onClick={() => form.validateFields().then(values => run('preview', values), () => {})}>
            {t('training.ergo.previewYaml')}
          </Button>
        </div>
        <Form.Item>
          <Button type="primary" htmlType="submit" icon={<PlayCircleOutlined />} loading={busy === 'launch'} disabled={!canRun}
            size="large" className="training-btn" block>
            {t('training.recipe.launch.hyperpodTraining')}
          </Button>
        </Form.Item>
      </Form>

      <Modal open={!!preview} width={800} onCancel={() => setPreview('')}
        title={<Space><EyeOutlined />{t('training.ergo.previewTitle')}</Space>}
        footer={[
          <Button key="close" onClick={() => setPreview('')}>{t('common.action.close')}</Button>,
          <Button key="copy" type="primary" icon={<CopyOutlined />} onClick={copyPreview}>{t('training.ergo.copyToClipboard')}</Button>,
        ]}>
        <TextArea value={preview} rows={20} readOnly style={{ fontFamily: 'monospace', fontSize: 12 }} />
      </Modal>
    </div>
  );
}
