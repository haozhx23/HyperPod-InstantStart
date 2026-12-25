import React, { useEffect, useState } from 'react';
import { Modal, Space, Tag, Alert, Spin, Button } from 'antd';
import { ReloadOutlined, CopyOutlined } from '@ant-design/icons';
import { message } from 'antd';
import { useTranslation } from 'react-i18next';

// One-shot `kubectl describe pod` viewer. 不同于 PodLogModal（WS 流式），
// 这里是一次性 HTTP 拉取，适合看 Pending/Failed pod 的 Events 和资源状态。
export default function PodDescribeModal({ podName, namespace, visible, onClose }) {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [output, setOutput] = useState('');
  const [error, setError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (!visible || !podName || !namespace) return;
    let cancelled = false;
    setLoading(true);
    setOutput('');
    setError('');
    fetch(
      `/api/pods/${encodeURIComponent(namespace)}/${encodeURIComponent(podName)}/describe`
    )
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        if (data.success) setOutput(data.output || '');
        else setError(data.error || t('common.error.unknown'));
      })
      .catch((err) => {
        if (!cancelled) setError(err?.message || String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [visible, podName, namespace, reloadTick]);

  const copyToClipboard = () => {
    if (!output) return;
    try {
      navigator.clipboard.writeText(output);
      message.success(t('monitoring.podDescribe.copied'));
    } catch (_) {
      message.error(t('monitoring.podDescribe.clipboardUnavailable'));
    }
  };

  return (
    <Modal
      title={
        <Space>
          <span>Pod Describe</span>
          <Tag color="blue" style={{ fontFamily: 'monospace' }}>{podName}</Tag>
          <Tag>{namespace}</Tag>
        </Space>
      }
      open={visible}
      onCancel={onClose}
      width="85%"
      footer={null}
      destroyOnClose
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
        <Space>
          <Button
            size="small"
            icon={<ReloadOutlined />}
            onClick={() => setReloadTick((t) => t + 1)}
            loading={loading}
          >
            {t('monitoring.podDescribe.reload')}
          </Button>
          <Button
            size="small"
            icon={<CopyOutlined />}
            onClick={copyToClipboard}
            disabled={!output}
          >
            {t('common.action.copy')}
          </Button>
        </Space>
        {output && (
          <span style={{ fontSize: 12, color: 'var(--theme-text-muted)' }}>
            {t('monitoring.logs.lineCount', { n: output.split('\n').length })}
          </span>
        )}
      </div>

      <div
        style={{
          height: '60vh',
          overflow: 'auto',
          background: 'var(--theme-bg-code)',
          color: 'var(--theme-code-text)',
          padding: 12,
          fontFamily: 'Monaco, Consolas, "Courier New", monospace',
          fontSize: 12,
          lineHeight: 1.5,
          borderRadius: 'var(--theme-card-radius)',
          border: '1px solid var(--theme-border)',
          whiteSpace: 'pre',
        }}
      >
        {loading && (
          <div style={{ color: 'var(--theme-text-muted)', textAlign: 'center', padding: 40 }}>
            <Spin /> <div style={{ marginTop: 12 }}>{t('common.state.loading')}</div>
          </div>
        )}
        {!loading && error && (
          <Alert type="error" message={t('monitoring.podDescribe.failed')} description={error} showIcon />
        )}
        {!loading && !error && output}
      </div>
    </Modal>
  );
}
