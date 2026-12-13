import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { App as AntdApp, ConfigProvider, theme as antdTheme } from 'antd';
import enUS from 'antd/locale/en_US';
import zhCN from 'antd/locale/zh_CN';
import { useLang } from '../i18n';
import {
  getActiveTheme,
  COLOR_SCHEME_MODE,
  THEME_MODES,
  THEME_STORAGE_KEY,
} from '../config/themeConfig';

const ThemeModeContext = createContext(null);

function readStoredMode() {
  if (typeof window === 'undefined') return COLOR_SCHEME_MODE;
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (THEME_MODES.includes(stored)) return stored;
  } catch (_) {
    // localStorage can be unavailable in private mode; use the default.
  }
  return COLOR_SCHEME_MODE;
}

function getSystemDark() {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function useThemeMode() {
  const ctx = useContext(ThemeModeContext);
  if (!ctx) throw new Error('useThemeMode must be used inside ThemeProvider');
  return ctx;
}

const darkGrayPalette = {
  gray50: '#141414',
  gray100: '#1f1f1f',
  gray200: '#2a2a2a',
  gray300: '#3a3a3a',
  gray400: '#5a5a5a',
  gray500: '#7a7a7a',
  gray600: '#9a9a9a',
  gray700: '#bfbfbf',
  gray800: '#d9d9d9',
  gray900: '#f0f0f0',
};

// Semantic tokens for business surfaces. AntD's darkAlgorithm cannot reach
// inline styles, so components use these variables (directly or through the
// .theme-* classes in dynamic-theme.css) instead of hardcoded light colors.
const lightSemantic = {
  'bg-layout': '#f0f2f5',
  'bg-surface': '#ffffff',
  'bg-elevated': '#ffffff',
  'bg-subtle': '#fafafa',
  'bg-code': '#f6f8fa',
  'bg-stat': '#f5f5f5',
  'border-secondary': '#d9d9d9',
  'text-primary': 'rgba(0, 0, 0, 0.88)',
  'text-secondary': 'rgba(0, 0, 0, 0.65)',
  'text-muted': 'rgba(0, 0, 0, 0.45)',
  'code-text': '#1f2328',
  'hover-bg': 'rgba(0, 0, 0, 0.04)',
  'info-text': '#0369a1',
  'success-text': '#389e0d',
  'warning-text': '#d48806',
  'error-text': '#cf1322',
  'shadow-card': '0 1px 3px rgba(0, 0, 0, 0.08)',
  'info-bg': '#e6f7ff',
  'info-border': '#91d5ff',
  'success-bg': '#f6ffed',
  'success-border': '#b7eb8f',
  'warning-bg': '#fff7e6',
  'warning-border': '#ffd591',
  'error-bg': '#fff2e8',
  'error-border': '#ffbb96',
  'scrollbar-thumb': '#c1c1c1',
  'scrollbar-track': '#f1f1f1',
};

const darkSemantic = {
  'bg-layout': '#141414',
  'bg-surface': '#1f1f1f',
  'bg-elevated': '#262626',
  'bg-subtle': '#191919',
  'bg-code': '#171717',
  'bg-stat': '#1a1a1a',
  'border-secondary': '#424242',
  'text-primary': 'rgba(255, 255, 255, 0.88)',
  'text-secondary': 'rgba(255, 255, 255, 0.65)',
  'text-muted': 'rgba(255, 255, 255, 0.45)',
  'code-text': '#e6edf3',
  'hover-bg': 'rgba(255, 255, 255, 0.06)',
  'info-text': '#69b7ff',
  'success-text': '#73d13d',
  'warning-text': '#ffc53d',
  'error-text': '#ff7875',
  'shadow-card': '0 2px 8px rgba(0, 0, 0, 0.4)',
  'info-bg': 'rgba(0, 115, 187, 0.16)',
  'info-border': 'rgba(64, 169, 255, 0.45)',
  'success-bg': 'rgba(29, 129, 2, 0.18)',
  'success-border': 'rgba(82, 196, 26, 0.45)',
  'warning-bg': 'rgba(250, 173, 20, 0.14)',
  'warning-border': 'rgba(250, 173, 20, 0.45)',
  'error-bg': 'rgba(209, 50, 18, 0.17)',
  'error-border': 'rgba(255, 122, 92, 0.45)',
  'scrollbar-thumb': '#4a4a4a',
  'scrollbar-track': '#1f1f1f',
};

const ThemeProvider = ({ children }) => {
  const theme = getActiveTheme();
  const [mode, setModeState] = useState(readStoredMode);
  const [systemDark, setSystemDark] = useState(getSystemDark);

  const isDark = mode === 'dark' || (mode === 'auto' && systemDark);
  // antd's own text (pagination, Modal OK/Cancel, Empty, Popconfirm) follows the interface language.
  const antdLocale = useLang() === 'zh' ? zhCN : enUS;

  const setMode = useCallback((next) => {
    if (!THEME_MODES.includes(next)) return;
    setModeState(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch (_) {
      // Keep the in-memory choice even when storage is blocked.
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e) => setSystemDark(e.matches);
    setSystemDark(mq.matches);
    if (mq.addEventListener) {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  // Write tokens before paint. Using useEffect here would show one frame of
  // the default light surfaces on every load, even when "dark" was persisted.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const effectiveColors = isDark
      ? { ...theme.colors, ...darkGrayPalette }
      : theme.colors;
    const semantic = isDark ? darkSemantic : lightSemantic;

    Object.entries(effectiveColors).forEach(([key, value]) => {
      root.style.setProperty(`--theme-${key}`, value);
    });
    Object.entries(semantic).forEach(([key, value]) => {
      root.style.setProperty(`--theme-${key}`, value);
    });

    root.style.setProperty('--theme-surface', isDark ? '#1f1f1f' : '#ffffff');
    root.style.setProperty('--theme-surface-elevated', isDark ? '#262626' : '#ffffff');
    root.style.setProperty('--theme-border', isDark ? '#303030' : effectiveColors.gray200);

    root.style.setProperty('--theme-font-family', theme.typography.fontFamily);
    root.style.setProperty('--theme-header-size', theme.typography.headerSize);
    root.style.setProperty('--theme-header-weight', theme.typography.headerWeight);

    root.style.setProperty('--theme-header-gradient', theme.layout.headerGradient);
    root.style.setProperty('--theme-header-border', theme.layout.headerBorder);
    root.style.setProperty('--theme-card-radius', theme.layout.cardRadius);
    root.style.setProperty('--theme-button-radius', theme.layout.buttonRadius);

    root.style.setProperty('--theme-show-service-icons', theme.branding.showServiceIcons ? '1' : '0');
    root.style.setProperty('--theme-show-gradients', theme.branding.showGradients ? '1' : '0');
    root.style.setProperty('--theme-emphasize-status', theme.branding.emphasizeStatus ? '1' : '0');

    root.setAttribute('data-theme-mode', isDark ? 'dark' : 'light');
    root.style.colorScheme = isDark ? 'dark' : 'light';

    document.body.className = document.body.className.replace(/theme-\w+/g, '');
    document.body.classList.add(`theme-${theme.name}`);
    document.body.classList.toggle('theme-dark', isDark);
  }, [theme, isDark]);

  const contextValue = useMemo(() => ({ mode, isDark, setMode }), [mode, isDark, setMode]);

  const effectiveColors = isDark
    ? { ...theme.colors, ...darkGrayPalette }
    : theme.colors;

  const antdThemeConfig = {
    algorithm: isDark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      colorPrimary: theme.colors.primary,
      colorSuccess: theme.colors.success,
      colorWarning: theme.colors.warning,
      colorError: theme.colors.error,
      colorInfo: theme.colors.info,
      fontFamily: theme.typography.fontFamily,
      borderRadius: parseInt(theme.layout.cardRadius),
    },
    components: {
      Layout: {
        headerBg: 'transparent',
        headerHeight: 64,
        headerPadding: '0 24px',
      },
      Card: {
        borderRadius: parseInt(theme.layout.cardRadius),
        headerBg: isDark ? '#1f1f1f' : theme.colors.gray50,
      },
      Button: {
        borderRadius: parseInt(theme.layout.buttonRadius),
        primaryShadow: `0 2px 4px ${theme.colors.primary}20`,
      },
      Table: {
        headerBg: isDark ? '#262626' : theme.colors.gray100,
        headerColor: isDark ? effectiveColors.gray800 : theme.colors.gray800,
        borderColor: isDark ? '#303030' : theme.colors.gray200,
      },
      Tabs: {
        inkBarColor: theme.colors.primary,
        itemActiveColor: theme.colors.primary,
        itemHoverColor: theme.colors.primaryLight,
      },
    },
  };

    // Static message/notification/Modal.confirm do not inherit ConfigProvider
  // from the React tree. holderRender wraps those imperative popups with the
  // same theme so they do not stay white after switching to dark mode.
  useEffect(() => {
    ConfigProvider.config({
      holderRender: (node) => (
        <ConfigProvider theme={antdThemeConfig} locale={antdLocale}>{node}</ConfigProvider>
      ),
    });
  }, [isDark, antdLocale]);

  return (
    <ThemeModeContext.Provider value={contextValue}>
      <ConfigProvider theme={antdThemeConfig} locale={antdLocale}>
        <AntdApp component={false}>{children}</AntdApp>
      </ConfigProvider>
    </ThemeModeContext.Provider>
  );
};

export default ThemeProvider;
