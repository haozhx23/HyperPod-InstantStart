/**
 * AppHeader - 应用头部组件
 *
 * 这个组件被提取出来以支持不同项目的品牌定制:
 * - HyperPod: 使用 CloudServerOutlined 图标
 * - Neuron: 使用 neuron-logo.png 和自定义颜色
 *
 * Neuron 项目通过 overlay 覆盖此文件实现品牌定制
 */
import React from 'react';
import { Layout } from 'antd';
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  CloudServerOutlined,
  LoadingOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';
import GlobalRefreshButtonRedux from './GlobalRefreshButtonRedux';
import ThemeModeToggle from './ThemeModeToggle';
import LanguageToggle from './LanguageToggle';
import { selectActiveCluster } from '../store/selectors';

const { Header } = Layout;

const CONNECTION = {
  connected: { icon: <CheckCircleOutlined />, color: 'var(--theme-success-text)', labelKey: 'shell.connection.connected' },
  connecting: { icon: <LoadingOutlined />, color: 'var(--theme-text-muted)', labelKey: 'shell.connection.connecting' },
  disconnected: { icon: <WarningOutlined />, color: 'var(--theme-warning-text)', labelKey: 'shell.connection.disconnected' },
  error: { icon: <CloseCircleOutlined />, color: 'var(--theme-error-text)', labelKey: 'shell.connection.error' },
};

function AppHeader({ connectionStatus }) {
  const connection = CONNECTION[connectionStatus] || CONNECTION.error;
  const { t } = useTranslation();
  const activeCluster = useSelector(selectActiveCluster);

  return (
    <Header
      className="theme-header"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '0 24px'
      }}
    >
      <h1 className="theme-header-title">
        <CloudServerOutlined style={{ marginRight: '8px' }} />
        HyperPod InstantStart
        <span className="theme-header-subtitle">
          {t('shell.header.subtitle')}
        </span>
        <span style={{
          fontSize: '11px',
          color: 'color-mix(in srgb, var(--theme-header-text) 70%, transparent)',
          marginLeft: '12px',
          fontWeight: 'normal'
        }}>
          {t('shell.header.version', { version: process.env.REACT_APP_VERSION || 'dev' })}
        </span>
      </h1>

      <div style={{ display: 'flex', alignItems: 'center', gap: '16px', minWidth: 0 }}>
        {activeCluster && (
          <span
            title={activeCluster}
            style={{ fontSize: '12px', color: 'var(--theme-header-text)', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
          >
            {t('shell.header.activeCluster', { name: activeCluster })}
          </span>
        )}
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, whiteSpace: 'nowrap', color: connection.color }}>
          {connection.icon}
          {t(connection.labelKey)}
        </span>

        <LanguageToggle size="small" />

        <ThemeModeToggle size="small" />

        {/* 全局刷新按钮：按钮颜色取 --theme-header-text（透明底，字和边框随标题栏深浅变化）。
            Neuron 项目通过 overlay 覆盖本文件定制品牌时，注意保留这一项。 */}
        <GlobalRefreshButtonRedux size="small" />
      </div>
    </Header>
  );
}

export default AppHeader;
