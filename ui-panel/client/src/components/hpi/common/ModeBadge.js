import React from 'react';
import { Tag } from 'antd';
import { useTranslation } from 'react-i18next';

// 端点形态徽标。mode 取值与后端 /hpi/endpoints 的 mode 字段一致（PLAN.md §5.2）。
const MODES = {
  standard: { color: 'blue', labelKey: 'managedInference.hpi.common.mode.standard' },
  dpd: { color: 'purple', labelKey: 'managedInference.hpi.common.mode.dpd' },
  'dynamo-agg': { color: 'green', labelKey: 'managedInference.hpi.common.mode.dynamoAgg' },
  'dynamo-disagg': { color: 'cyan', labelKey: 'managedInference.hpi.common.mode.dynamoDisagg' },
  dgd: { color: 'geekblue', labelKey: 'managedInference.hpi.common.mode.dgd' },
  gateway: { color: 'orange', labelKey: 'managedInference.hpi.common.mode.gateway' },
};

export default function ModeBadge({ mode, style }) {
  const { t } = useTranslation();
  const m = MODES[mode];
  return (
    <Tag color={m ? m.color : 'default'} style={{ marginInlineEnd: 4, ...style }}>
      {m ? t(m.labelKey) : mode || t('common.state.unknown')}
    </Tag>
  );
}

export const MODE_LABEL_KEYS = Object.fromEntries(Object.entries(MODES).map(([k, v]) => [k, v.labelKey]));
