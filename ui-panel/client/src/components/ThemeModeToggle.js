import React from 'react';
import { Button, Tooltip } from 'antd';
import { DesktopOutlined, MoonOutlined, SunOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useThemeMode } from './ThemeProvider';

const MODE_META = {
  light: { labelKey: 'shell.theme.light', icon: <SunOutlined /> },
  dark: { labelKey: 'shell.theme.dark', icon: <MoonOutlined /> },
  auto: { labelKey: 'shell.theme.system', icon: <DesktopOutlined /> },
};
const NEXT_MODE = { light: 'dark', dark: 'auto', auto: 'light' };

// Title-bar switch: Light -> Dark -> System -> Light. The user's choice is
// persisted by ThemeProvider; "System" follows prefers-color-scheme.
export default function ThemeModeToggle({ size = 'small' }) {
  const { mode, setMode } = useThemeMode();
  const { t } = useTranslation();
  const meta = MODE_META[mode] || MODE_META.auto;
  const label = t(meta.labelKey);

  return (
    <Tooltip title={t('shell.theme.tooltip', { mode: label })}>
      <Button
        size={size}
        type="text"
        icon={meta.icon}
        aria-label={t('shell.theme.aria', { mode: label })}
        onClick={() => setMode(NEXT_MODE[mode] || 'light')}
        style={{
          color: 'rgba(255, 255, 255, 0.9)',
          backgroundColor: 'transparent',
          display: 'inline-flex',
          alignItems: 'center',
        }}
      />
    </Tooltip>
  );
}