import React, { Suspense } from 'react';
import { Layout, Spin } from 'antd';
import { Outlet } from 'react-router-dom';
import { useSelector } from 'react-redux';
import AppHeader from './AppHeader';
import AppSidebar from './AppSidebar';
import ActiveClusterNotice from './ActiveClusterNotice';
import PageErrorBoundary from './PageErrorBoundary';
import { selectConnectionStatus } from '../store/selectors';

const { Content } = Layout;

export default function NewRoot() {
  const connectionStatus = useSelector(selectConnectionStatus);

  return (
    <Layout className="app-layout">
      <ActiveClusterNotice />
      <AppHeader connectionStatus={connectionStatus} />
      <Layout hasSider style={{ background: 'var(--theme-bg-layout)' }}>
        <AppSidebar />
        {/* 外壳正好占满窗口，标题栏和侧边栏不动，只有这里滚动（App.css .app-page） */}
        <Content className="app-page">
          {/* 页面是 React.lazy 按路由拆的 chunk（见 App.js），首次进入时在这里等它下载 */}
          <PageErrorBoundary>
            <Suspense fallback={<div style={{ padding: 48, textAlign: 'center' }}><Spin /></div>}>
              <Outlet />
            </Suspense>
          </PageErrorBoundary>
        </Content>
      </Layout>
    </Layout>
  );
}
