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
import { CloudServerOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';
import { getActiveTheme } from '../config/themeConfig';
import GlobalRefreshButtonRedux from './GlobalRefreshButtonRedux';
import ThemeModeToggle from './ThemeModeToggle';
import LanguageToggle from './LanguageToggle';
import { selectActiveCluster } from '../store/selectors';

const { Header } = Layout;

function AppHeader({ connectionStatus, getConnectionStatusIndicator }) {
  const theme = getActiveTheme();
  const { t } = useTranslation();
  const activeCluster = useSelector(selectActiveCluster);

  return (
    <Header
      className={`theme-header ${theme.name === 'aws' ? 'aws-header' : ''}`}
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
          color: '#d9d9d9',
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
            style={{ fontSize: '12px', color: '#fff', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
          >
            {t('shell.header.activeCluster', { name: activeCluster })}
          </span>
        )}
        <div style={{
          fontSize: '12px',
          lineHeight: '1',
          display: 'flex',
          alignItems: 'center',
          gap: '6px'
        }}>
          <span style={{ color: '#d9d9d9' }}>
            {connectionStatus === 'connected' ? t('shell.connection.connected') :
             connectionStatus === 'connecting' ? t('shell.connection.connecting') :
             connectionStatus === 'disconnected' ? t('shell.connection.disconnected') : t('shell.connection.error')}
          </span>
          {getConnectionStatusIndicator()}
        </div>

        <LanguageToggle size="small" />

        <ThemeModeToggle size="small" />

        {/* 全局刷新按钮：按钮样式是按深色标题栏配的（透明底 + 白字白边）。
            Neuron 项目通过 overlay 覆盖本文件定制品牌时，注意保留这一项。 */}
        <GlobalRefreshButtonRedux size="small" />
      </div>
    </Header>
  );
}

export default AppHeader;
