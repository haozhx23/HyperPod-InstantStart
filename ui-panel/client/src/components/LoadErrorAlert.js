import React from 'react';
import { Alert } from 'antd';
import { useTranslation } from 'react-i18next';

/** 列表没有拉到时显示原因，否则空表格会被当成“没有”。error 为空时不显示。 */
export default function LoadErrorAlert({ title, error }) {
  const { t } = useTranslation();
  if (!error) return null;
  return (
    <Alert
      type="error"
      showIcon
      style={{ marginBottom: 16 }}
      message={title || t('common.error.listFailed')}
      description={<div style={{ overflowWrap: 'anywhere' }}>{error}</div>}
    />
  );
}
