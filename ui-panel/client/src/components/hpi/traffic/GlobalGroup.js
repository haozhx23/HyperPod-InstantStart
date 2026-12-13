import React from 'react';
import { Alert, Button, Card, Collapse, Descriptions, Space, Tag, Typography } from 'antd';
import { GlobalOutlined, MessageOutlined, ClusterOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { StatusDot } from '../common';
import RoutingWeights from './RoutingWeights';
import './traffic.css';

const GIG_STATUS = { ACTIVE: 'ok', CREATING: 'progressing', UPDATING: 'progressing', DELETING: 'progressing', FAILED: 'failed' };
const MEMBER_STATUS = { ACTIVE: 'ok', ADDING: 'progressing', REMOVING: 'progressing', FAILED: 'failed' };

function MemberLine({ m }) {
  const { t } = useTranslation();
  return (
    <div className="hpi-t-member">
      <Space size={6} wrap>
        <ClusterOutlined />
        <Typography.Text strong>{m.clusterName || m.clusterId}</Typography.Text>
        <span className="hpi-t-muted">{m.region}</span>
        {m.isCurrentCluster ? <Tag color="blue">{t('managedInference.hpi.traffic.thisCluster')}</Tag> : null}
        <span className="hpi-t-muted">{t('managedInference.hpi.traffic.memberGateway', { id: `${m.namespace}/${m.name}` })}</span>
        <StatusDot status={MEMBER_STATUS[m.status] || 'unknown'} label={m.status} />
      </Space>
      {m.failureReason ? <Typography.Text type="danger">{m.failureReason}</Typography.Text> : null}
    </div>
  );
}

// 一个全局网关一组（groupGateways 的 group）：上面是全局网关本身（选集群），下面是成员树。
// 本集群的成员直接嵌入完整的网关卡片（renderGateway），其他集群的成员只能看到成员状态。
export default function GlobalGroup({ group, defaults, region, onTest, onUpdated, renderGateway }) {
  const { t } = useTranslation();
  const { gig, members } = group;
  return (
    <Card
      size="small"
      className="hpi-t-section hpi-t-gig"
      title={(
        <Space size={8} wrap>
          <GlobalOutlined />
          <span className="hpi-t-muted">{t('managedInference.hpi.traffic.globalLabel')}</span>
          <span>{gig.name}</span>
          <StatusDot status={GIG_STATUS[gig.status] || 'unknown'} label={gig.status} />
        </Space>
      )}
      extra={<Button size="small" icon={<MessageOutlined />} disabled={!gig.endpointUrl} onClick={() => onTest('global', gig.id)}>{t('common.action.test')}</Button>}
    >
      <Descriptions size="small" column={{ xs: 1, md: 2 }} colon={false}>
        <Descriptions.Item label="EndpointUrl">
          {gig.endpointUrl ? <Typography.Text className="hpi-t-mono" copyable>{gig.endpointUrl}</Typography.Text> : <Typography.Text type="secondary">{t('managedInference.hpi.traffic.notAssigned')}</Typography.Text>}
        </Descriptions.Item>
        <Descriptions.Item label={t('managedInference.hpi.traffic.auth')}><Tag color="success">SigV4 · sagemaker · {region}</Tag></Descriptions.Item>
        <Descriptions.Item label="Id"><span className="hpi-t-mono">{gig.id}</span></Descriptions.Item>
        <Descriptions.Item label={t('managedInference.hpi.traffic.privateLink')}>{gig.vpcEndpointServiceName ? <span className="hpi-t-mono">{gig.vpcEndpointServiceName}</span> : '—'}</Descriptions.Item>
      </Descriptions>
      {gig.status !== 'ACTIVE' && gig.status !== 'FAILED' ? (
        <Alert type="info" showIcon style={{ marginBottom: 8 }} message={t('managedInference.hpi.traffic.statusTitle', { status: gig.status })} description={t('managedInference.hpi.traffic.creatingNote')} />
      ) : null}
      <Collapse
        size="small"
        style={{ marginBottom: 12 }}
        items={[{ key: 'weights', label: t('managedInference.hpi.traffic.weightsTitle'), children: <RoutingWeights gig={gig} defaults={defaults} onUpdated={onUpdated} /> }]}
      />
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>{t('managedInference.hpi.traffic.members', { n: members.length })}</Typography.Text>
      <div className="hpi-t-tree">
        {members.map(({ member: m, gateway }) => (
          <div key={`${m.clusterArn}/${m.namespace}/${m.name}`} className="hpi-t-tree-item">
            <MemberLine m={m} />
            {m.isCurrentCluster
              ? (gateway ? renderGateway(gateway) : <span className="hpi-t-muted">{t('managedInference.hpi.traffic.memberMissing', { id: `${m.namespace}/${m.name}` })}</span>)
              : <span className="hpi-t-muted">{t('managedInference.hpi.traffic.modelsElsewhere')}</span>}
          </div>
        ))}
        {members.length < 2 ? (
          <div className="hpi-t-tree-item">
            <div className="hpi-t-placeholder">
              <Typography.Text strong>{t('managedInference.hpi.traffic.addMember')}</Typography.Text>
              <div className="hpi-t-muted" style={{ marginTop: 4 }}>{t('managedInference.hpi.traffic.addMemberHint')}</div>
              <div className="hpi-t-mono" style={{ marginTop: 4 }}>aws sagemaker add-inference-gateway --identifier {gig.name} --cluster-arn … --namespace … --name …</div>
            </div>
          </div>
        ) : null}
      </div>
    </Card>
  );
}
