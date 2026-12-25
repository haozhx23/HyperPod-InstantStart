import React from 'react';
import { Button, Result } from 'antd';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

const MISSING_FILE = /dynamically imported module|importing a module script failed/i; // Chrome, Firefox; Safari
const RELOADED_AT = 'hyperpod_page_reloaded_at';

/** A page file could not be loaded: true when the page has not been reloaded for that in the last minute. */
function mayReload() {
  const last = Number(sessionStorage.getItem(RELOADED_AT));
  sessionStorage.setItem(RELOADED_AT, Date.now());
  return Date.now() - last > 60000;
}

/** 没有出错时不产生任何 DOM，所以不影响 .app-page 的布局。 */
class Boundary extends React.Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error) {
    if (MISSING_FILE.test(error.message) && mayReload()) this.props.onReload();
  }

  componentDidUpdate(previous) {
    if (this.state.error && previous.path !== this.props.path) this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    const { children, t, onReload } = this.props;
    if (!error) return children;
    return (
      <Result
        status="error"
        title={t('shell.pageError.title')}
        subTitle={error.message}
        extra={<Button type="primary" onClick={onReload}>{t('shell.pageError.reload')}</Button>}
      />
    );
  }
}

/**
 * 一个页面渲染出错时，标题栏和侧边栏还在，可以去别的页面；没有它，React 会清空整个界面。
 * 面板升级后，已打开的浏览器再去取旧版本的页面文件会 404：这种错误自动刷新一次就能恢复。
 */
export default function PageErrorBoundary({ children, onReload = () => window.location.reload() }) {
  const { pathname } = useLocation();
  const { t } = useTranslation();
  return <Boundary path={pathname} t={t} onReload={onReload}>{children}</Boundary>;
}
