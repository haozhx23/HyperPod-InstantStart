import React, { useState } from 'react';
import { Layout, Menu, Button } from 'antd';
import {
  RocketOutlined,
  ExperimentOutlined,
  HistoryOutlined,
  DatabaseOutlined,
  DashboardOutlined,
  SettingOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  ReadOutlined,
  CloudServerOutlined,
} from '@ant-design/icons';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';
import { selectPagesConfig } from '../store/selectors';

const { Sider } = Layout;

// Menu key = route path so location → highlight is direct.
// pageKey (for config lookup) 对应 ui-component-config.json pages.{pageKey}
// 顺序与原顶部 Tab 一致：Cluster Mgmt → Storage → Inference → Training → History，
// Monitoring 为新增项放在末尾。
const MENU_ITEMS = [
  { key: '/cluster-management', pageKey: 'cluster-management', icon: <SettingOutlined />, labelKey: 'shell.nav.clusterManagement' },
  { key: '/storage', pageKey: 'storage', icon: <DatabaseOutlined />, labelKey: 'shell.nav.storage' },
  { key: '/inference', pageKey: 'inference', icon: <RocketOutlined />, labelKey: 'shell.nav.inference' },
  // 原 Managed Inference 入口换成 HyperPod Inference（一个页面，页内 tab）；/managed-inference 路由保留，
  // 从 Deploy tab 的 Classic form 链接进入。
  { key: '/hyperpod-inference', pageKey: 'hyperpod-inference', icon: <CloudServerOutlined />, labelKey: 'shell.managedInference.navHyperpodInference' },
  { key: '/training', pageKey: 'training', icon: <ExperimentOutlined />, labelKey: 'shell.nav.training' },
  { key: '/training-recipes', pageKey: 'training-recipes', icon: <ReadOutlined />, labelKey: 'shell.nav.trainingRecipes' },
  { key: '/training-history', pageKey: 'training-history', icon: <HistoryOutlined />, labelKey: 'shell.nav.trainingHistory' },
  { key: '/monitoring', pageKey: 'monitoring', icon: <DashboardOutlined />, labelKey: 'shell.nav.monitoring' },
];

// R2 note: we deliberately do NOT pass `breakpoint` / `onBreakpoint` to Sider.
// Doing so would make Sider read window.innerWidth via matchMedia, which is not
// affected by body-level `zoom: 0.75` and would cause visual/hit-test drift.
// Collapsed state is fully user-controlled via the toggle button below.
export default function AppSidebar() {
  const [collapsed, setCollapsed] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const pagesConfig = useSelector(selectPagesConfig);
  const { t } = useTranslation();

  // pages config 未加载前或未声明该 page 时默认放行;仅 explicit 'off' 时隐藏。
  // Menu items 上挂的 pageKey / labelKey 会被扔掉,给 antd Menu 干净的 {key,icon,label}。
  const visibleItems = MENU_ITEMS
    .filter((m) => pagesConfig[m.pageKey]?.enabled !== 'off')
    .map(({ pageKey, labelKey, ...rest }) => ({ ...rest, label: t(labelKey) }));

  // Match longest prefix so nested routes (future Phase 2) also highlight correctly.
  const selectedKey =
    visibleItems.map((m) => m.key)
      .filter((k) => location.pathname === k || location.pathname.startsWith(k + '/'))
      .sort((a, b) => b.length - a.length)[0] || '';

  return (
    <Sider
      width={220}
      collapsedWidth={64}
      collapsed={collapsed}
      trigger={null}
      theme="light"
      className="app-sidebar"
      style={{
        borderRight: '1px solid var(--theme-border)',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: collapsed ? 'center' : 'flex-end',
          padding: '8px 12px',
          borderBottom: '1px solid var(--theme-border)',
        }}
      >
        <Button
          type="text"
          size="small"
          icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
          onClick={() => setCollapsed((c) => !c)}
          aria-label={collapsed ? t('shell.nav.expandSidebar') : t('shell.nav.collapseSidebar')}
        />
      </div>
      <Menu
        mode="inline"
        selectedKeys={selectedKey ? [selectedKey] : []}
        items={visibleItems}
        onClick={({ key }) => navigate(key)}
        style={{ borderRight: 0 }}
      />
    </Sider>
  );
}
