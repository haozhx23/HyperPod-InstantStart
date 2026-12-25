import React, { useState } from 'react';
import { Button, Popconfirm, Space, Tag, Tooltip, Typography, message } from 'antd';
import { ArrowRightOutlined, MessageOutlined, SwapOutlined, DisconnectOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { hpiApi, encodeSeg } from '../common';
import { shortInstance, selectorText } from './trafficUtils';

// 网关后面的每个模型是一条路由：对外模型名 → 后端。
// operator 维护的条目（部署上开了 spec.inferenceGateway）指向一个部署，可以切换、摘除；刚摘除的条目
// 要等 operator 删掉，这段时间标成“移出中”；
// 直接写在 InferenceGatewayConfig 里的条目只显示 selector，这里不改（routes/hpiTraffic.js 头注释）。
export default function GatewayRoutes({ gateway, onTest, onOpenDeployment, onSwitch, onChanged }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(null);

  const detach = async (s) => {
    setBusy(s.name);
    try {
      await hpiApi.post(`/gateways/${encodeSeg(gateway.namespace)}/${encodeSeg(gateway.name)}/detach`, { deployment: s.deployment });
      message.success(t('managedInference.hpi.traffic.routes.detached', { deployment: s.deployment, gateway: gateway.name }));
      onChanged();
    } catch (err) {
      message.error(t('managedInference.hpi.traffic.routes.detachFailed', { error: err.message }));
    } finally {
      setBusy(null);
    }
  };

  if (!gateway.schedulers.length) return <span className="hpi-t-muted">{t('managedInference.hpi.traffic.noModelAttached')}</span>;
  return (
    <div className="hpi-t-routes">
      {gateway.schedulers.map((s) => (
        <div key={s.name} className="hpi-t-route">
          <div className="hpi-t-route-main">
            <Typography.Text strong className="hpi-t-mono">{s.modelName}</Typography.Text>
            <ArrowRightOutlined className="hpi-t-muted" aria-label={t('managedInference.hpi.traffic.routes.servedBy')} />
            {s.deployment ? (
              <Space size={4} wrap>
                <Typography.Link onClick={() => onOpenDeployment(gateway.namespace, s.deployment)}>{s.deployment}</Typography.Link>
                {s.managedBy === 'detaching' ? <Tooltip title={t('managedInference.hpi.traffic.routes.detachingTip')}><Tag color="processing">{t('managedInference.hpi.traffic.routes.detaching')}</Tag></Tooltip> : null}
              </Space>
            ) : (
              <Space size={4} wrap>
                <Tooltip title={t('managedInference.hpi.traffic.routes.directTip')}><Tag>{t('managedInference.hpi.traffic.routes.direct')}</Tag></Tooltip>
                <span className="hpi-t-mono">{selectorText(s.selector)}</span>
              </Space>
            )}
          </div>
          <div className="hpi-t-muted">
            {t('managedInference.hpi.traffic.schedulerLine', { scheduler: s.scheduler, ready: s.podsReady, total: s.pods.length })}
            {` · ${s.engineType}`}
            {s.instanceTypes.length ? ` · ${s.instanceTypes.map(shortInstance).join(', ')}` : ''}
            {s.rolloutState ? ` · ${s.rolloutState}` : ''}
          </div>
          <Space size={4} wrap>
            <Button size="small" icon={<MessageOutlined />} onClick={() => onTest('gateway', `${gateway.namespace}/${gateway.name}`, s.modelName)}>{t('common.action.test')}</Button>
            {s.managedBy === 'operator' ? (
              <>
                <Button size="small" icon={<SwapOutlined />} onClick={() => onSwitch(s)}>{t('managedInference.hpi.traffic.routes.switch')}</Button>
                <Popconfirm
                  title={t('managedInference.hpi.traffic.routes.detachConfirm', { deployment: s.deployment, gateway: gateway.name })}
                  description={t('managedInference.hpi.traffic.routes.detachConsequence', { model: s.modelName })}
                  okText={t('managedInference.hpi.traffic.routes.detach')}
                  okButtonProps={{ danger: true }}
                  onConfirm={() => detach(s)}
                >
                  <Button size="small" danger icon={<DisconnectOutlined />} loading={busy === s.name}>{t('managedInference.hpi.traffic.routes.detach')}</Button>
                </Popconfirm>
              </>
            ) : null}
          </Space>
        </div>
      ))}
    </div>
  );
}
