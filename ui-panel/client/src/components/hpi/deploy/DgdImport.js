import React, { useState } from 'react';
import { Input, Button, Alert, Space, Typography, Popconfirm } from 'antd';
import { CheckCircleOutlined, RocketOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { hpiApi } from '../common';

// 已在集群上 server dry-run 通过（nvidia.com/v1beta1；v1alpha1 的 services 写法已 deprecated）
// 示例按当前集群生成（CLUSTER_SETUP.md C4 实际跑通的写法）：frontend 用 nodeAffinity 避开保留实例
// （dynamoSpec 做不到这一点，所以有保留实例的集群上 Dynamo 走 raw DGD），worker 固定到一种非保留的
// GPU 实例，模型权重从集群的 S3 存储 PVC 挂载。这是给编辑器的可编辑样例，提交时后端会重新解析校验。
function buildSample(caps) {
  const reserved = Object.keys((caps && caps.reserved) || {});
  // 机型与 PVC 取自本集群（capabilities）；取不到时留占位符，不猜具体值
  const gpuType = ((caps && caps.instances) || []).find((i) => i.acceleratorUnit === 'gpu' && !i.reserved && i.type.startsWith('ml.'))?.type || '<ml.gpu-instance-type>';
  const pvc = (caps && caps.bucket && caps.bucket.pvc) || '<s3-pvc-name>';
  const avoid = reserved.length
    ? `
          affinity:
            nodeAffinity:
              requiredDuringSchedulingIgnoredDuringExecution:
                nodeSelectorTerms:
                  - matchExpressions:
                      - key: node.kubernetes.io/instance-type
                        operator: NotIn
                        values: [${reserved.map((r) => JSON.stringify(r)).join(', ')}]   # reserved on this cluster`
    : '';
  return `apiVersion: nvidia.com/v1beta1
kind: DynamoGraphDeployment
metadata:
  name: my-dgd
  namespace: default
spec:
  backendFramework: vllm
  components:
    - name: frontend
      type: frontend
      replicas: 1
      podTemplate:
        spec:${avoid}
          containers:
            - name: main
              image: public.ecr.aws/deep-learning-containers/dynamo:1.6.2-vllm-runtime-v1
              command: ["python3", "-m", "dynamo.frontend"]
              args: ["--router-mode", "kv", "--migration-limit", "3"]
              env:
                - name: NVIDIA_VISIBLE_DEVICES
                  value: void
    - name: worker
      type: worker
      replicas: 1
      sharedMemorySize: 64Gi
      podTemplate:
        spec:
          nodeSelector:
            node.kubernetes.io/instance-type: ${gpuType}
          containers:
            - name: main
              image: public.ecr.aws/deep-learning-containers/dynamo:1.6.2-vllm-runtime-v1
              command: ["python3", "-m", "dynamo.vllm"]
              args:
                - --model
                - /opt/ml/model/<path-to-model-in-the-bucket>
                - --served-model-name
                - my-dgd
                - --kv-events-config
                - '{"enable_kv_cache_events":true,"publisher":"zmq","endpoint":"tcp://*:5557"}'
              resources:
                limits:
                  nvidia.com/gpu: "1"
              volumeMounts:
                - name: model-weights
                  mountPath: /opt/ml/model
                  readOnly: true
          volumes:
            - name: model-weights
              persistentVolumeClaim:
                claimName: ${pvc}   # S3 CSI PVC that holds the weights
                readOnly: true
`;
}

// Import DGD：粘贴已有 DynamoGraphDeployment，后端解析、校验 kind、重新序列化后 dry-run / create。
// text 由 DeployTab 保存，关掉再打开时还在。
export default function DgdImport({ caps, text, onText, onCreated }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(null);
  const [result, setResult] = useState(null);
  const edit = (next) => {
    onText(next);
    setResult(null);
  };

  const run = async (kind) => {
    setBusy(kind);
    setResult(null);
    try {
      const data = await hpiApi.post(kind === 'apply' ? '/dgd' : '/dgd/validate', { yaml: text });
      setResult({ kind, ...data });
      if (kind === 'apply' && data.ok) onCreated(data.namespace, data.name);
    } catch (e) {
      setResult({ kind, ok: false, message: e.message });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="hpi-dgd-import">
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 12 }}
        message={t('managedInference.hpi.deploy.dgd.rawTitle')}
        description={t('managedInference.hpi.deploy.dgd.rawDesc')}
      />
      <Space style={{ marginBottom: 6 }}>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>{t('managedInference.hpi.deploy.dgd.paste')}</Typography.Text>
        <Button size="small" type="link" onClick={() => edit(buildSample(caps))}>{t('managedInference.hpi.deploy.dgd.insertExample')}</Button>
      </Space>
      <Input.TextArea
        className="hpi-dp-yaml-input"
        aria-label="DynamoGraphDeployment YAML"
        autoSize={{ minRows: 16, maxRows: 32 }}
        value={text}
        onChange={(e) => edit(e.target.value)}
        placeholder={'apiVersion: nvidia.com/v1beta1\nkind: DynamoGraphDeployment\n…'}
        spellCheck={false}
      />
      {result ? (
        <Space direction="vertical" style={{ width: '100%', marginTop: 12 }}>
          <Alert
            type={result.ok ? 'success' : 'error'}
            showIcon
            message={result.ok ? (result.kind === 'apply' ? t('managedInference.hpi.deploy.dgd.created') : t('managedInference.hpi.common.dryRunPassed')) : (result.kind === 'apply' ? t('managedInference.hpi.common.deployFailed') : t('managedInference.hpi.common.dryRunFailed'))}
            description={<pre className="hpi-mono" style={{ whiteSpace: 'pre-wrap', margin: 0, fontSize: 12 }}>{result.message}</pre>}
          />
          {(result.warnings || []).length ? <Alert type="warning" showIcon message={<ul className="hpi-dp-issues">{result.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>} /> : null}
          {(result.reservedUse || []).map(({ type, components }) => (
            <Alert key={type} type="error" showIcon message={t('managedInference.hpi.deploy.dgd.reservedUse', { type, components: components.join(', ') })} />
          ))}
        </Space>
      ) : null}
      <div className="hpi-dp-actions" style={{ marginTop: 12 }}>
        <Button icon={<CheckCircleOutlined />} loading={busy === 'validate'} disabled={!text.trim() || !!busy} onClick={() => run('validate')}>{t('managedInference.hpi.common.validateDryRun')}</Button>
        {/* 后端执行的是 kubectl create（不会改已有的同名对象），按钮与 IEC 的 Deploy 同名同图标 */}
        <span>
          <Popconfirm title={t('managedInference.hpi.deploy.dgd.createConfirm')} okText={t('common.action.deploy')} onConfirm={() => run('apply')} disabled={!text.trim() || !!busy}>
            <Button type="primary" icon={<RocketOutlined />} loading={busy === 'apply'} disabled={!text.trim() || !!busy || (result && (result.reservedUse || []).length > 0)}>{t('common.action.deploy')}</Button>
          </Popconfirm>
        </span>
      </div>
    </div>
  );
}
