import React from 'react';
import { Tag, Tooltip } from 'antd';
import { useTranslation } from 'react-i18next';

// KV 传输路径（Dynamo 文档「KV transfer path by instance type」表；DPD 只走 EFA GPUDirect）。
const PATHS = {
  'efa-gpudirect': { color: 'success', labelKey: 'managedInference.hpi.common.kvPath.gpudirect', tipKey: 'managedInference.hpi.common.kvPath.gpudirectTip' },
  'efa-host': { color: 'processing', labelKey: 'managedInference.hpi.common.kvPath.host', tipKey: 'managedInference.hpi.common.kvPath.hostTip' },
  tcp: { color: 'warning', labelKey: 'managedInference.hpi.common.kvPath.tcp', tipKey: 'managedInference.hpi.common.kvPath.tcpTip' },
};

export default function KvPathBadge({ path }) {
  const { t } = useTranslation();
  const p = PATHS[path];
  if (!p) return null;
  return (
    <Tooltip title={t(p.tipKey)}>
      <Tag color={p.color}>{t(p.labelKey)}</Tag>
    </Tooltip>
  );
}
