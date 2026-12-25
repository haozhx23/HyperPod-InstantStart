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
  gray50: '#161513',
  gray100: '#292824',
  gray200: '#36342F',
  gray300: '#43403A',
  gray400: '#646058',
  gray500: '#89857D',
  gray600: '#A19D94',
  gray700: '#C4C2BB',
  gray800: '#DFDDD9',
  gray900: '#EBEAE8',
};

// Semantic tokens for business surfaces. AntD's darkAlgorithm cannot reach
// inline styles, so components use these variables (directly or through the
// .theme-* classes in dynamic-theme.css) instead of hardcoded light colors.
// The antd tokens below read the same values, so both stay in step.
const lightSemantic = {
  'bg-layout': '#F8F8F8',
  'bg-surface': '#FFFFFF',
  'bg-elevated': '#FFFFFF',
  'bg-subtle': '#F8F8F8',
  'bg-code': '#F8F8F8',
  'bg-stat': '#F8F8F8',
  'border': '#DFDDD9',
  'border-secondary': '#C4C2BB',
  'border-control': '#89857D',
  'text-primary': '#161513',
  'text-secondary': '#43403A',
  'text-muted': '#646058',
  'text-disabled': '#89857D',
  'code-text': '#22211D',
  'hover-bg': 'rgba(22, 21, 19, 0.05)',
  'info-text': '#2553FF',
  'success-text': '#00752A',
  'warning-text': '#855900',
  'error-text': '#D60000',
  'shadow-card': 'none',
  'info-bg': '#E7ECFC',
  'info-border': '#B9C7FB',
  'success-bg': '#ECFFEF',
  'success-border': '#9FE0AE',
  'warning-bg': '#FFF8E0',
  'warning-border': '#EBD08A',
  'error-bg': '#FFF0F0',
  'error-border': '#F5B5B5',
  'scrollbar-thumb': '#BABABA',
  'scrollbar-track': '#F1F1F1',
};

const darkSemantic = {
  'bg-layout': '#161513',
  'bg-surface': '#1F1E1B',
  'bg-elevated': '#292824',
  'bg-subtle': '#1A1917',
  'bg-code': '#1A1917',
  'bg-stat': '#292824',
  'border': '#36342F',
  'border-secondary': '#43403A',
  'border-control': '#7A766E',
  'text-primary': '#EBEAE8',
  'text-secondary': '#C4C2BB',
  'text-muted': '#A19D94',
  'text-disabled': '#7A766E',
  'code-text': '#EBEAE8',
  'hover-bg': 'rgba(255, 255, 255, 0.06)',
  'info-text': '#7A95FF',
  'success-text': '#2BB534',
  'warning-text': '#FBD332',
  'error-text': '#FF7A7A',
  'shadow-card': 'none',
  'info-bg': 'rgba(82, 116, 255, 0.18)',
  'info-border': 'rgba(122, 149, 255, 0.45)',
  'success-bg': 'rgba(43, 181, 52, 0.16)',
  'success-border': 'rgba(43, 181, 52, 0.45)',
  'warning-bg': 'rgba(251, 211, 50, 0.13)',
  'warning-border': 'rgba(251, 211, 50, 0.4)',
  'error-bg': 'rgba(255, 122, 122, 0.15)',
  'error-border': 'rgba(255, 122, 122, 0.45)',
  'scrollbar-thumb': '#646058',
  'scrollbar-track': '#1F1E1B',
};

// antd's darkAlgorithm dims the seed colors for dark backgrounds. The seeds passed in dark mode
// are already picked for that, and dimming them again drops tag text below 4.5:1 contrast.
const darkAlgorithm = (seed, map) => {
  const { colorPrimary, colorSuccess, colorWarning, colorError, colorInfo, colorLink } = seed;
  return {
    ...antdTheme.darkAlgorithm(seed, map),
    colorPrimary, colorSuccess, colorWarning, colorError, colorInfo, colorLink,
  };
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

  const effectiveColors = isDark
    ? { ...theme.colors, ...darkGrayPalette, ...theme.darkColors }
    : theme.colors;
  const semantic = isDark ? darkSemantic : lightSemantic;

  // Write tokens before paint. Using useEffect here would show one frame of
  // the default light surfaces on every load, even when "dark" was persisted.
  useLayoutEffect(() => {
    const root = document.documentElement;

    Object.entries(effectiveColors).forEach(([key, value]) => {
      root.style.setProperty(`--theme-${key}`, value);
    });
    Object.entries(semantic).forEach(([key, value]) => {
      root.style.setProperty(`--theme-${key}`, value);
    });

    root.style.setProperty('--theme-surface', semantic['bg-surface']);
    root.style.setProperty('--theme-surface-elevated', semantic['bg-elevated']);

    root.style.setProperty('--theme-font-family', theme.typography.fontFamily);
    root.style.setProperty('--theme-header-size', theme.typography.headerSize);
    root.style.setProperty('--theme-header-weight', theme.typography.headerWeight);

    root.style.setProperty('--theme-header-gradient', theme.layout.headerGradient);
    root.style.setProperty('--theme-header-border', theme.layout.headerBorder);
    root.style.setProperty('--theme-header-text', theme.layout.headerText);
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

  const buttonPrimary = effectiveColors.buttonPrimary || effectiveColors.primary;
  const buttonPrimaryHover = effectiveColors.buttonPrimaryHover || effectiveColors.primaryDark;

  const antdThemeConfig = {
    algorithm: isDark ? darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      colorPrimary: effectiveColors.primary,
      // --theme-success etc. are solid fills with white text, the same in both
      // modes; antd also uses its seeds as text, which must be lighter on dark.
      colorSuccess: isDark ? semantic['success-text'] : theme.colors.success,
      colorWarning: isDark ? semantic['warning-text'] : theme.colors.warning,
      colorError: isDark ? semantic['error-text'] : theme.colors.error,
      colorInfo: isDark ? semantic['info-text'] : theme.colors.info,
      colorLink: effectiveColors.primary,
      fontFamily: theme.typography.fontFamily,
      borderRadius: parseInt(theme.layout.cardRadius),
      controlHeightSM: 28,

      colorText: semantic['text-primary'],
      colorTextSecondary: semantic['text-secondary'],
      colorTextTertiary: semantic['text-muted'],
      colorTextQuaternary: semantic['text-disabled'],
      colorTextPlaceholder: semantic['text-muted'],
      colorBgLayout: semantic['bg-layout'],
      colorBgContainer: semantic['bg-surface'],
      colorBgElevated: semantic['bg-elevated'],
      colorBorder: semantic['border-control'],
      colorBorderSecondary: semantic['border'],
      colorSplit: semantic['border'],

      // antd derives these tints from the seed color; the dark seeds used here
      // would come out muddy, so set them.
      colorInfoBg: semantic['info-bg'],
      colorInfoBorder: semantic['info-border'],
      colorSuccessBg: semantic['success-bg'],
      colorSuccessBorder: semantic['success-border'],
      colorWarningBg: semantic['warning-bg'],
      colorWarningBorder: semantic['warning-border'],
      colorErrorBg: semantic['error-bg'],
      colorErrorBorder: semantic['error-border'],
      // <Tag color="blue|green|orange|red">: background and text
      blue1: semantic['info-bg'],
      blue7: semantic['info-text'],
      green1: semantic['success-bg'],
      green7: semantic['success-text'],
      orange1: semantic['warning-bg'],
      orange7: semantic['warning-text'],
      red1: semantic['error-bg'],
      red7: semantic['error-text'],
      // Other tag colors in use whose default text is below 4.5:1
      cyan7: isDark ? '#5CDBD3' : '#006D75',
      ...(isDark && { purple7: '#B37FEB', magenta7: '#FF85C0', geekblue7: '#85A5FF' }),
    },
    components: {
      Layout: {
        headerBg: 'transparent',
        headerHeight: 64,
        headerPadding: '0 24px',
        lightSiderBg: semantic['bg-layout'],
      },
      Menu: {
        itemBg: 'transparent',
        itemColor: semantic['text-primary'],
        itemHoverBg: semantic['hover-bg'],
        itemActiveBg: semantic['hover-bg'],
        itemSelectedBg: 'transparent',
        itemSelectedColor: effectiveColors.primary,
      },
      Card: {
        headerBg: 'transparent',
      },
      Collapse: {
        colorBorder: semantic['border'],
        headerBg: semantic['bg-subtle'],
      },
      Button: {
        borderRadius: parseInt(theme.layout.buttonRadius),
        fontWeight: 600,
        colorPrimary: buttonPrimary,
        colorPrimaryHover: buttonPrimaryHover,
        colorPrimaryActive: buttonPrimaryHover,
        primaryColor: effectiveColors.buttonPrimaryText || '#ffffff',
        primaryShadow: 'none',
        defaultShadow: 'none',
        dangerShadow: 'none',
        dangerColor: isDark ? effectiveColors.gray50 : '#ffffff',
        defaultBg: semantic['bg-subtle'],
        defaultColor: effectiveColors.gray800,
        defaultHoverBg: semantic['hover-bg'],
        defaultHoverColor: semantic['text-primary'],
        defaultHoverBorderColor: semantic['text-primary'],
        defaultActiveBg: semantic['hover-bg'],
        defaultActiveColor: semantic['text-primary'],
        defaultActiveBorderColor: semantic['text-primary'],
      },
      Table: {
        headerBg: semantic['bg-surface'],
        headerColor: semantic['text-secondary'],
        headerSplitColor: semantic['border-control'],
        borderColor: effectiveColors.gray100,
        colorTextDisabled: semantic['text-muted'], // the empty-table text
        rowHoverBg: semantic['bg-subtle'],
      },
      Tabs: {
        inkBarColor: effectiveColors.primary,
        itemColor: semantic['text-secondary'],
        itemActiveColor: effectiveColors.primary,
        itemSelectedColor: effectiveColors.primary,
        itemHoverColor: effectiveColors.primary,
      },
      Tag: {
        defaultBg: effectiveColors.gray100,
      },
      // White text on a solid fill: same fill in both modes.
      Badge: {
        colorError: theme.colors.error,
      },
      Radio: {
        buttonCheckedBg: semantic['info-bg'],
      },
      Segmented: {
        trackBg: effectiveColors.gray100,
        itemColor: semantic['text-secondary'],
        itemSelectedBg: semantic['bg-surface'],
        itemSelectedColor: effectiveColors.primary,
      },
    },
  };

    // Static message/notification/Modal.confirm do not inherit ConfigProvider
  // from the React tree. holderRender wraps those imperative popups with the
  // same theme so they do not stay white after switching to dark mode.
  useEffect(() => {
    ConfigProvider.config({
      holderRender: (node) => (
        <ConfigProvider theme={antdThemeConfig} locale={antdLocale} button={{ autoInsertSpace: false }}>{node}</ConfigProvider>
      ),
    });
  }, [isDark, antdLocale]);

  return (
    <ThemeModeContext.Provider value={contextValue}>
      <ConfigProvider theme={antdThemeConfig} locale={antdLocale} button={{ autoInsertSpace: false }}>
        <AntdApp component={false}>{children}</AntdApp>
      </ConfigProvider>
    </ThemeModeContext.Provider>
  );
};

export default ThemeProvider;
