import { bilingual } from '../bilingual';

// The frame around every page: header, sidebar, sign-in, global refresh, theme and
// language switches, and the notices the WebSocket handler composes itself.
export default bilingual({
  header: {
    subtitle: 'Unified Platform',
    version: 'Version: {{version}}',
    activeCluster: 'Cluster: {{name}}',
  },
  // components/ActiveClusterNotice.js. {{current}} is the cluster that is active now, {{shown}} the one this page shows.
  clusterChanged: {
    title: 'The active cluster has changed',
    content: 'The panel was switched to {{current}} in another window or by another user. This page still shows {{shown}}, and changes you submit here are refused. Reload the page to continue with {{current}}.',
    reload: 'Reload',
    later: 'Later',
  },
  // components/PageErrorBoundary.js
  pageError: {
    title: 'This page could not be displayed',
    reload: 'Reload page',
  },
  connection: {
    connected: 'Connected',
    connecting: 'Connecting',
    disconnected: 'Disconnected',
    error: 'Error',
  },
  nav: {
    home: 'Home',
    clusterManagement: 'Cluster Management',
    storage: 'Storage',
    inference: 'Self-hosted Inference',
    training: 'Custom Training',
    trainingRecipes: 'Training Recipes',
    trainingHistory: 'Training History',
    monitoring: 'Monitoring',
    expandSidebar: 'Expand sidebar',
    collapseSidebar: 'Collapse sidebar',
  },
  managedInference: {
    navHyperpodInference: 'HyperPod Inference',
  },
  theme: {
    tooltip: 'Theme: {{mode}} (click to switch)',
    aria: 'Theme: {{mode}}',
    light: 'Light',
    dark: 'Dark',
    system: 'System',
  },
  language: {
    label: 'Language',
  },
  auth: {
    title: 'Sign In',
    prompt: 'Enter your access key to continue',
    placeholder: 'Access key',
    submit: 'Sign In',
    invalid: 'Invalid access key',
    misconfigured: 'The server cannot read its access key configuration. Check the server log.',
  },
  refresh: {
    button: 'Refresh all',
    tooltip: 'Refresh all panels',
    lastRefresh: 'Last refresh: {{time}}',
    never: 'never',
    autoEvery: 'Auto: every {{interval}}',
    settingsTitle: 'Auto Refresh',
    autoToggle: 'Auto refresh ({{interval}})',
    interval: 'Interval (seconds):',
    sessionNote: 'Applies to this session only. Defaults come from config/refresh-config.json.',
  },
  ws: {
    hyperpodDeleted: 'HyperPod cluster deleted successfully',
    hyperpodDeleteFailed: 'HyperPod deletion failed',
    karpenterInstalled: 'Karpenter installation completed successfully',
    karpenterInstallFailed: 'Karpenter installation failed: {{error}}',
    karpenterUninstalled: 'Karpenter uninstallation completed successfully',
    karpenterUninstallFailed: 'Karpenter uninstallation failed: {{error}}',
    routerDeleted: 'Router "{{name}}" deleted successfully',
    // {{error}} is the backend's message, shown untranslated.
    routerDeleteFailed: 'Failed to delete Router: {{error}}',
  },
}, {
  // 页面标题的产品副标题和版本号保持英文原文
  header: {
    subtitle: 'Unified Platform',
    version: 'Version: {{version}}',
    activeCluster: '当前集群：{{name}}',
  },
  clusterChanged: {
    title: '当前集群已切换',
    content: '面板已在另一个窗口或由其他用户切换到 {{current}}。本页显示的仍是 {{shown}}，在这里提交的操作会被拒绝。重新加载页面后可继续操作 {{current}}。',
    reload: '重新加载',
    later: '稍后',
  },
  pageError: {
    title: '无法显示此页面',
    reload: '刷新页面',
  },
  connection: {
    connected: '已连接',
    connecting: '连接中',
    disconnected: '已断开',
    error: '连接错误',
  },
  nav: {
    home: '首页',
    clusterManagement: '集群管理',
    storage: '存储',
    inference: 'Self-host 推理',
    training: '自定义训练',
    trainingRecipes: '训练 Recipe',
    trainingHistory: '训练历史',
    monitoring: '监控',
    expandSidebar: '展开侧栏',
    collapseSidebar: '收起侧栏',
  },
  managedInference: {
    navHyperpodInference: 'HyperPod 推理',
  },
  theme: {
    tooltip: '主题：{{mode}}（点击切换）',
    aria: '主题：{{mode}}',
    light: '浅色',
    dark: '深色',
    system: '跟随系统',
  },
  language: {
    label: '语言',
  },
  auth: {
    title: '登录',
    prompt: '请输入访问密钥',
    placeholder: '访问密钥',
    submit: '登录',
    invalid: '访问密钥无效',
    misconfigured: '服务器无法读取访问密钥配置，请查看服务端日志',
  },
  refresh: {
    button: '刷新全部',
    tooltip: '刷新所有面板',
    lastRefresh: '上次刷新：{{time}}',
    never: '尚未刷新',
    autoEvery: '自动刷新：每 {{interval}}',
    settingsTitle: '自动刷新',
    autoToggle: '自动刷新（{{interval}}）',
    interval: '间隔（秒）：',
    sessionNote: '仅对本次会话生效。默认值来自 config/refresh-config.json。',
  },
  ws: {
    hyperpodDeleted: 'HyperPod 集群已删除',
    hyperpodDeleteFailed: 'HyperPod 集群删除失败',
    karpenterInstalled: 'Karpenter 安装完成',
    karpenterInstallFailed: 'Karpenter 安装失败：{{error}}',
    karpenterUninstalled: 'Karpenter 卸载完成',
    karpenterUninstallFailed: 'Karpenter 卸载失败：{{error}}',
    routerDeleted: 'Router {{name}} 已删除',
    routerDeleteFailed: '删除 Router 失败：{{error}}',
  },
});
