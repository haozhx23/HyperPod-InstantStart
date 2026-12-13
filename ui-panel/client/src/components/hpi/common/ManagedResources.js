import React from 'react';
import { Card, Typography, Empty } from 'antd';
import { useTranslation } from 'react-i18next';
import StatusDot from './StatusDot';

// 「HyperPod manages」资源清单，按管理者分组。
// Deploy › Preview › Managed resources（status 多为 planned）和 Deployments › Details › Resources（实时状态）共用。
export default function ManagedResources({ groups = [], footer }) {
  const { t } = useTranslation();
  if (!groups.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('managedInference.hpi.common.noManagedResources')} />;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {groups.map((g) => (
        <Card key={g.manager} size="small" title={<span style={{ fontSize: 13 }}>{g.manager}</span>} styles={{ body: { padding: '6px 12px' } }}>
          {(g.items || []).map((it, i) => (
            <div key={`${it.kind}-${it.name}-${i}`} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0', fontSize: 13 }}>
              <StatusDot status={it.status || 'unknown'} showLabel={false} />
              <Typography.Text strong>{it.kind}</Typography.Text>
              {it.name ? <Typography.Text type="secondary" className="hpi-mono" style={{ fontSize: 12 }}>{it.name}</Typography.Text> : null}
              {it.note ? <Typography.Text type="secondary" style={{ fontSize: 12 }}>· {it.note}</Typography.Text> : null}
            </div>
          ))}
        </Card>
      ))}
      {footer ? <div style={{ textAlign: 'center', color: 'var(--theme-text-secondary)', fontSize: 13 }}>{footer}</div> : null}
    </div>
  );
}
