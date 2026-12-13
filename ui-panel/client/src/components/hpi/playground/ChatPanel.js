import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Input, InputNumber, Space, Switch, Tag, Tooltip, Typography } from 'antd';
import { SendOutlined, StopOutlined, FileTextOutlined, ClearOutlined, InfoCircleOutlined } from '@ant-design/icons';
import { Trans, useTranslation } from 'react-i18next';
import { streamSSE } from '../common';
import {
  estimateMessagesTokens, estimateTokens, makeLongDocument, defaultLongDocTokens, thresholdNote, fmtMs, fmtNum,
} from './playgroundUtils';
import '../endpoints/endpoints.css';

const COLLAPSE_AT = 600;
// 生成的长文档是英文（1 字符 = 1 字节，约 4 字符 / token），20000 token ≈ 80 kB，低于服务端
// MAX_PROMPT_BYTES（90000 字节，utils/hpi/chatRequest.js）和 express.json 的 100 kB 上限
const MAX_DOC_TOKENS = 20000;

function Metric({ label, value, tip }) {
  const body = (
    <span>
      {label} <span className="hpi-metric-value">{value}</span>
    </span>
  );
  return tip ? <Tooltip title={tip}>{body}</Tooltip> : body;
}

function MetricsRow({ m }) {
  const { t } = useTranslation();
  return (
    <div className="hpi-ep-metrics" aria-label={t('managedInference.hpi.playground.chat.metricsAria')}>
      <Metric label="TTFT" value={fmtMs(m.ttftMs)} tip={t('managedInference.hpi.playground.chat.ttftTip')} />
      <Metric label="TPOT" value={fmtMs(m.tpotMs)} tip={t('managedInference.hpi.playground.chat.tpotTip')} />
      <Metric label="tokens/s" value={fmtNum(m.tokensPerSec)} tip={t('managedInference.hpi.playground.chat.tpsTip')} />
      <Metric label={t('managedInference.hpi.playground.chat.outputTokens')} value={fmtNum(m.outputTokens, 0)} tip={m.usageReported ? t('managedInference.hpi.playground.chat.usageReported') : t('managedInference.hpi.playground.chat.usageCounted')} />
      <Metric label={t('managedInference.hpi.playground.chat.promptTokens')} value={fmtNum(m.promptTokens, 0)} />
      {m.routingThreshold ? (
        <Tag color={m.exceedsRoutingThreshold ? 'purple' : 'default'} style={{ marginInlineEnd: 0 }}>
          {m.exceedsRoutingThreshold ? t('managedInference.hpi.playground.chat.overThreshold', { n: m.routingThreshold }) : t('managedInference.hpi.playground.chat.underThreshold', { n: m.routingThreshold })}
        </Tag>
      ) : null}
    </div>
  );
}

function UserText({ text }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (text.length <= COLLAPSE_AT || open) return <span>{text}</span>;
  return (
    <span>
      {text.slice(0, 300)}
      <span className="collapsed"> {t('managedInference.hpi.playground.chat.collapsed', { chars: text.length.toLocaleString(), tokens: estimateTokens(text).toLocaleString() })} </span>
      <Button type="link" size="small" onClick={() => setOpen(true)} style={{ padding: 0 }}>{t('managedInference.hpi.playground.chat.showAll')}</Button>
    </span>
  );
}

function Message({ m }) {
  const { t } = useTranslation();
  if (m.role === 'user') return <div className="hpi-ep-msg user"><UserText text={m.content} /></div>;
  return (
    <div className={`hpi-ep-msg ${m.error ? 'error' : 'assistant'}`}>
      {m.reasoning ? <div className="reasoning">{m.reasoning}</div> : null}
      {m.content ? <span>{m.content}</span> : null}
      {m.streaming && !m.content && !m.reasoning ? <Typography.Text type="secondary">{t('managedInference.hpi.playground.chat.waiting')}</Typography.Text> : null}
      {m.stopped ? <Typography.Text type="secondary"> {t('managedInference.hpi.playground.chat.stopped')}</Typography.Text> : null}
      {m.error ? <div><Typography.Text type="danger">{m.error}</Typography.Text></div> : null}
      {m.metrics ? <MetricsRow m={m.metrics} /> : null}
    </div>
  );
}

// 流式对话面板（SSE）。path 是 /hpi/... 下的 chat 接口：部署、Inference Gateway、Global Inference Gateway
// 三种目标共用；model 是请求里的 model 字段（Gateway / Global 按它路由）。
// routingThreshold 只对 DPD 部署有意义：发送前估算 prompt token，回复后标出是否走了 prefill 池。
export default function ChatPanel({ path, model, routingThreshold, warning, disabledReason }) {
  const { t } = useTranslation();
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [maxTokens, setMaxTokens] = useState(256);
  // 默认关：chat_template_kwargs.enable_thinking=false 对不支持它的模板没有影响
  const [thinking, setThinking] = useState(false);
  const [docTokens, setDocTokens] = useState(() => defaultLongDocTokens(routingThreshold));
  const [busy, setBusy] = useState(false);
  const [meta, setMeta] = useState(null);
  const abortRef = useRef(null);
  const chatRef = useRef(null);

  useEffect(() => () => abortRef.current && abortRef.current.abort(), []);
  useEffect(() => {
    if (chatRef.current) chatRef.current.scrollTop = chatRef.current.scrollHeight;
  }, [messages]);

  const history = useMemo(() => messages.filter((m) => !m.error && m.content).map(({ role, content }) => ({ role, content })), [messages]);
  const pendingTokens = estimateMessagesTokens(history.concat(input ? [{ role: 'user', content: input }] : []));
  const preNote = routingThreshold && input ? thresholdNote(routingThreshold, pendingTokens, { estimated: true }) : null;

  const updateLast = (fn) => setMessages((prev) => {
    const next = prev.slice();
    next[next.length - 1] = fn(next[next.length - 1]);
    return next;
  });

  const send = async () => {
    const text = input.trim();
    if (!text || busy || disabledReason) return;
    const body = { model, messages: history.concat([{ role: 'user', content: text }]), max_tokens: maxTokens, thinking };
    setMessages((prev) => prev.concat([{ role: 'user', content: text }, { role: 'assistant', content: '', reasoning: '', streaming: true }]));
    setInput('');
    const ac = new AbortController();
    abortRef.current = ac;
    setBusy(true);
    try {
      await streamSSE(path, body, {
        signal: ac.signal,
        onEvent: (type, d) => {
          if (type === 'meta') setMeta(d);
          else if (type === 'token') updateLast((m) => (d.reasoning ? { ...m, reasoning: m.reasoning + d.text } : { ...m, content: m.content + d.text }));
          else if (type === 'metrics') updateLast((m) => ({ ...m, metrics: d }));
          else if (type === 'error') updateLast((m) => ({ ...m, error: d.message, streaming: false }));
          else if (type === 'done') updateLast((m) => ({ ...m, streaming: false }));
        },
      });
    } catch (err) {
      if (err.name === 'AbortError') updateLast((m) => ({ ...m, streaming: false, stopped: true }));
      else updateLast((m) => ({ ...m, streaming: false, error: err.message }));
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  };

  return (
    <div>
      {warning ? <Alert type="warning" showIcon style={{ marginBottom: 8 }} message={warning} /> : null}
      {meta && meta.route ? <Typography.Text type="secondary" style={{ fontSize: 12 }}><Trans i18nKey="managedInference.hpi.playground.chat.route" values={{ route: meta.route }} components={{ mono: <span className="hpi-mono" /> }} /></Typography.Text> : null}

      <div className="hpi-ep-chat" ref={chatRef} aria-live="polite" style={{ marginTop: 6 }}>
        {messages.length ? messages.map((m, i) => <Message key={i} m={m} />) : (
          <Typography.Text type="secondary">{t('managedInference.hpi.playground.chat.empty')}</Typography.Text>
        )}
      </div>

      <Space wrap size={[16, 8]} style={{ margin: '10px 0' }}>
        <span>
          <Switch size="small" checked={thinking} onChange={setThinking} /> {t('managedInference.hpi.playground.chat.thinking')}
          <Tooltip title={t('managedInference.hpi.playground.chat.thinkingTip')}>
            <InfoCircleOutlined style={{ marginLeft: 4, color: 'var(--theme-text-muted)', cursor: 'help' }} />
          </Tooltip>
        </span>
        <span>{t('managedInference.hpi.playground.chat.maxTokens')} <InputNumber size="small" min={1} max={8192} value={maxTokens} onChange={(v) => setMaxTokens(v || 1)} /></span>
        <Space.Compact size="small">
          <InputNumber size="small" min={100} max={MAX_DOC_TOKENS} step={500} value={docTokens} onChange={(v) => setDocTokens(Math.min(v || 100, MAX_DOC_TOKENS))} addonAfter={t('managedInference.hpi.playground.chat.tokens')} style={{ width: 150 }} />
          <Tooltip title={routingThreshold ? t('managedInference.hpi.playground.chat.longDocTipThreshold') : t('managedInference.hpi.playground.chat.longDocTip')}>
            <Button size="small" icon={<FileTextOutlined />} onClick={() => setInput((v) => `${makeLongDocument(docTokens)}${v ? `\n\n${v}` : ''}`)}>{t('managedInference.hpi.playground.chat.insertLongDoc')}</Button>
          </Tooltip>
        </Space.Compact>
        <Button size="small" icon={<ClearOutlined />} onClick={() => { setMessages([]); setMeta(null); }} disabled={busy || !messages.length}>{t('managedInference.hpi.playground.chat.clear')}</Button>
      </Space>

      <Input.TextArea
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onPressEnter={(e) => {
          // Enter 发送，Shift+Enter 换行（输入法组字时不发送）
          if (!e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
        autoSize={{ minRows: 2, maxRows: 8 }}
        placeholder={disabledReason || t('managedInference.hpi.playground.chat.placeholder')}
        disabled={!!disabledReason}
        aria-label={t('managedInference.hpi.playground.chat.messageAria')}
      />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8, gap: 8, flexWrap: 'wrap' }}>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          <Trans i18nKey="managedInference.hpi.playground.chat.nextRequest" values={{ n: pendingTokens.toLocaleString() }} components={{ num: <span className="hpi-num" /> }} />
          {preNote ? <> · <Typography.Text type={preNote.exceeds ? 'warning' : 'secondary'} style={{ fontSize: 12 }}>{preNote.text}</Typography.Text></> : null}
        </Typography.Text>
        {busy ? (
          <Button danger icon={<StopOutlined />} onClick={() => abortRef.current && abortRef.current.abort()}>{t('managedInference.hpi.playground.chat.stop')}</Button>
        ) : (
          <Button type="primary" icon={<SendOutlined />} onClick={send} disabled={!input.trim() || !!disabledReason}>{t('managedInference.hpi.playground.chat.send')}</Button>
        )}
      </div>
    </div>
  );
}
