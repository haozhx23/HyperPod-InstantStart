import React, { useState, useEffect } from 'react';
import { Input, Button, Card, Layout, message } from 'antd';
import { CloudServerOutlined, LockOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import LanguageToggle from './LanguageToggle';

const { Header, Content } = Layout;
const AUTH_TOKEN_KEY = 'hyperpod_auth_token';

export function getAuthToken() {
  return localStorage.getItem(AUTH_TOKEN_KEY) || '';
}

export default function AuthGate({ children }) {
  const [authed, setAuthed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [token, setToken] = useState('');
  const { t } = useTranslation();

  const verify = async (accessKey) => {
    try {
      const res = await fetch('/api/auth/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: accessKey }),
      });
      const data = await res.json();
      if (data.valid) {
        if (!data.authDisabled) localStorage.setItem(AUTH_TOKEN_KEY, accessKey);
        setAuthed(true);
      }
      return data;
    } catch { return { valid: false }; }
  };

  useEffect(() => {
    const saved = localStorage.getItem(AUTH_TOKEN_KEY);
    const initial = saved || '';
    verify(initial).finally(() => setLoading(false));
  }, []);

  const handleSubmit = async () => {
    if (!token.trim() || submitting) return;
    setSubmitting(true);
    const { valid, misconfigured } = await verify(token.trim());
    setSubmitting(false);
    if (!valid) message.error(t(misconfigured ? 'shell.auth.misconfigured' : 'shell.auth.invalid'));
  };

  if (loading) return null;
  if (authed) return children;

  return (
    <Layout className="app-layout">
      <Header
        className="theme-header"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 24px',
        }}
      >
        <h1 className="theme-header-title">
          <CloudServerOutlined style={{ marginRight: '8px' }} />
          HyperPod InstantStart
          <span className="theme-header-subtitle">{t('shell.header.subtitle')}</span>
        </h1>
        <LanguageToggle size="small" />
      </Header>
      <Content
        style={{
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          minHeight: 'calc(100vh - 64px)',
          background: 'var(--theme-gray50)',
          padding: '16px',
        }}
      >
        <Card
          className="theme-card"
          style={{ width: 400, textAlign: 'center' }}
          bodyStyle={{ padding: '32px 28px' }}
        >
          <LockOutlined
            style={{
              fontSize: 40,
              color: 'var(--theme-primary)',
              marginBottom: 16,
            }}
          />
          <h2
            style={{
              marginBottom: 8,
              color: 'var(--theme-gray900)',
              fontWeight: 600,
            }}
          >
            {t('shell.auth.title')}
          </h2>
          <div
            style={{
              marginBottom: 24,
              color: 'var(--theme-gray600)',
              fontSize: 13,
            }}
          >
            {t('shell.auth.prompt')}
          </div>
          <Input.Password
            size="large"
            placeholder={t('shell.auth.placeholder')}
            value={token}
            onChange={(e) => setToken(e.target.value)}
            onPressEnter={handleSubmit}
            style={{ marginBottom: 16 }}
            autoFocus
          />
          <Button
            type="primary"
            size="large"
            block
            loading={submitting}
            onClick={handleSubmit}
          >
            {t('shell.auth.submit')}
          </Button>
        </Card>
      </Content>
    </Layout>
  );
}
