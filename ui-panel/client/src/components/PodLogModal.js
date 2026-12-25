import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Modal, Button, Tag, Space, Switch, message } from 'antd';
import { PlayCircleOutlined, StopOutlined, ClearOutlined, DownloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { localeTag } from '../i18n';
import usePodLogStreams from '../hooks/usePodLogStreams';
import { NO_LOGS } from '../utils/podLogs';
import LogLine from './LogLine';

const JOB_NAME_PREFIX = 'app-status'; // pseudo job name for log stream key

const PodLogModal = ({ podName, namespace, visible, onClose }) => {
  const { t } = useTranslation();
  const { status, pods, start, stop, clear } = usePodLogStreams({ enabled: visible && !!podName });
  const connected = status === 'connected';
  const { lines, partial, streaming: started } = pods[podName] || NO_LOGS;
  const streaming = connected && started;
  const [autoScroll, setAutoScroll] = useState(true);
  const containerRef = useRef(null);

  // Auto scroll
  useEffect(() => {
    if (autoScroll && containerRef.current) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight;
    }
  }, [lines, partial, autoScroll]);

  const startStream = useCallback(
    () => start(podName, { jobName: JOB_NAME_PREFIX, namespace }),
    [start, podName, namespace]
  );

  // Auto-start streaming when the modal opens
  useEffect(() => {
    if (!visible || !podName) return undefined;
    startStream();
    return () => stop(podName);
  }, [visible, podName, startStream, stop]);

  const handleStart = () => {
    startStream();
    message.success(t('monitoring.logs.streamStarted', { pod: podName }));
  };

  const handleDownload = () => {
    const text = lines.map(l => `${new Date(l.timestamp).toLocaleTimeString(localeTag())} ${l.text}`).join('\n');
    const blob = new Blob([text], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${podName}.log`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const handleScroll = () => {
    if (containerRef.current) {
      const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
      setAutoScroll(scrollHeight - scrollTop - clientHeight < 50);
    }
  };

  return (
    <Modal
      title={
        <Space>
          <span>{t('monitoring.podLogs.title')}</span>
          <Tag color="blue" style={{ fontFamily: 'monospace' }}>{podName}</Tag>
          {streaming && <Tag color="green">{t('monitoring.podLogs.live')}</Tag>}
          {!connected && <Tag color="red">{t('shell.connection.disconnected')}</Tag>}
        </Space>
      }
      open={visible}
      onCancel={onClose}
      width="85%"
      footer={null}
      destroyOnClose
    >
      {/* Toolbar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
        <Space>
          <Button
            size="small"
            type={streaming ? 'primary' : 'default'}
            danger={streaming}
            icon={streaming ? <StopOutlined /> : <PlayCircleOutlined />}
            onClick={streaming ? () => stop(podName) : handleStart}
            disabled={!connected}
          >
            {streaming ? t('monitoring.podLogs.stop') : t('monitoring.podLogs.start')}
          </Button>
          <Button size="small" icon={<ClearOutlined />} onClick={clear}>{t('monitoring.podLogs.clear')}</Button>
          <Button size="small" icon={<DownloadOutlined />} onClick={handleDownload} disabled={lines.length === 0}>{t('common.action.download')}</Button>
        </Space>
        <Space>
          <span style={{ fontSize: 12, color: 'var(--theme-text-muted)' }}>{t('monitoring.logs.lineCount', { n: lines.length })}</span>
          <span style={{ fontSize: 12, color: 'var(--theme-text-secondary)' }}>{t('monitoring.logs.autoScroll')}</span>
          <Switch size="small" checked={autoScroll} onChange={setAutoScroll} />
        </Space>
      </div>

      {/* Log container */}
      <div
        ref={containerRef}
        onScroll={handleScroll}
        style={{
          height: '55vh',
          overflow: 'auto',
          backgroundColor: 'var(--theme-bg-code)',
          color: 'var(--theme-code-text)',
          padding: '12px',
          fontFamily: 'Monaco, Consolas, "Courier New", monospace',
          fontSize: '12px',
          lineHeight: '1.5',
          borderRadius: 'var(--theme-card-radius)',
          border: '1px solid var(--theme-border)',
        }}
      >
        {lines.length === 0 && !partial ? (
          <div style={{ color: 'var(--theme-text-muted)', textAlign: 'center', padding: 40 }}>
            {streaming ? t('monitoring.podLogs.waiting') : t('monitoring.podLogs.startHint')}
          </div>
        ) : (
          lines.map(line => <LogLine key={line.id} line={line} />)
        )}
        {partial && <LogLine line={partial} />}
      </div>
    </Modal>
  );
};

export default PodLogModal;
