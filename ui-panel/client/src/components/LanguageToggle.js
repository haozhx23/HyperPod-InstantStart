import React from 'react';
import { Button, Dropdown } from 'antd';
import { GlobalOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { LANGS, useLang } from '../i18n';

// Title-bar language switch: English / 简体中文. i18n/index.js keeps the choice in
// localStorage; the first visit follows the browser's language.
export default function LanguageToggle({ size = 'small' }) {
  const { t, i18n } = useTranslation();
  const lang = useLang();
  const current = LANGS.find((l) => l.value === lang);

  return (
    <Dropdown
      trigger={['click']}
      menu={{
        selectable: true,
        selectedKeys: [lang],
        items: LANGS.map((l) => ({
          key: l.value,
          label: <span lang={l.value === 'zh' ? 'zh-CN' : 'en'}>{l.label}</span>,
        })),
        onClick: ({ key }) => { i18n.changeLanguage(key); },
      }}
    >
      <Button
        size={size}
        type="text"
        icon={<GlobalOutlined />}
        aria-label={`${t('shell.language.label')}: ${current.label}`}
        style={{
          color: 'rgba(255, 255, 255, 0.9)',
          backgroundColor: 'transparent',
          display: 'inline-flex',
          alignItems: 'center',
        }}
      >
        {lang === 'zh' ? '中文' : 'EN'}
      </Button>
    </Dropdown>
  );
}
