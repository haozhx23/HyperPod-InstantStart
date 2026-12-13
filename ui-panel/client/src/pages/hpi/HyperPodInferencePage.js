import React, { useState } from 'react';
import { Button, Card, Col, Row, Tabs } from 'antd';
import { EyeInvisibleOutlined, EyeOutlined } from '@ant-design/icons';
import { useSelector } from 'react-redux';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import PageHeader from '../../components/PageHeader';
import { selectPageTabs } from '../../store/selectors';
import DeployTab from '../../components/hpi/deploy/DeployTab';
import DeploymentsTab from '../../components/hpi/endpoints/DeploymentsTab';
import GatewaysTab from '../../components/hpi/traffic/GatewaysTab';
import PlaygroundPanel from '../../components/hpi/playground/PlaygroundPanel';
import '../../components/hpi/common/hpi.css';

const TABS = [
  { key: 'deploy', labelKey: 'managedInference.hpi.page.tabDeploy' },
  { key: 'deployments', labelKey: 'managedInference.hpi.page.tabDeployments' },
  { key: 'gateways', labelKey: 'managedInference.hpi.page.tabGateways' },
];
// 切 tab 时保留测试目标和部署模式，Deploy 的表单本身保持挂载。
const KEEP = ['target', 'model', 'mode'];

// HyperPod Inference：与 Inference 页同样的左右布局与写法（左卡片标题 + 卡片内 small Tabs，右 Model Testing，
// Deploy 的左侧更宽，测试区可收起）。左边 Deploy / Deployments / Gateways（tab 写在路由 /hyperpod-inference/:tab），
// 左边点 Test 只改 URL 里的目标，右边跟着切换。
export default function HyperPodInferencePage() {
  const { t } = useTranslation();
  const { tab } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const config = useSelector(selectPageTabs('hyperpod-inference'));
  const [testingOpen, setTestingOpen] = useState(true);
  const visible = TABS.filter((t) => config[t.key] !== 'off');
  const showTesting = config.playground !== 'off';
  const active = visible.find((t) => t.key === tab);
  if (!visible.length) return null;
  if (!active) return <Navigate to={`/hyperpod-inference/${visible[0].key}${window.location.search}`} replace />;

  const go = (key, query) => {
    const next = new URLSearchParams(query || {});
    for (const k of KEEP) if (params.get(k) && !next.has(k)) next.set(k, params.get(k));
    const qs = next.toString();
    navigate(`/hyperpod-inference/${key}${qs ? `?${qs}` : ''}`);
  };
  const onTest = (kind, id, model) => {
    setTestingOpen(true);
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('target', `${kind}:${id}`);
      if (model) next.set('model', model);
      else next.delete('model');
      next.delete('open'); // 从详情抽屉点 Test 时关掉抽屉，露出右侧对话
      next.delete('dtab');
      return next;
    }, { replace: true });
  };

  // 与 InferencePage 相同：卡片视口满高 + body 内部滚动
  const cardHeight = 'calc((100vh - 170px) / var(--zoom-factor))';
  const cardBodyStyle = { height: 'calc(100% - 57px)', overflow: 'auto' };
  const panes = {
    // Deploy 首次打开后保持挂载（antd Tabs 默认保留已打开的 pane），切走后半填的表单不丢
    deploy: <DeployTab active={active.key === 'deploy'} onDeployed={(ns, name) => go('deployments', { open: `${ns}/${name}` })} />,
    // 其余 tab 只在显示时挂载，避免后台刷新
    deployments: active.key === 'deployments' ? (
      <DeploymentsTab
        onDeploy={() => go('deploy')}
        onTest={(ns, name) => onTest('endpoint', `${ns}/${name}`)}
        onOpenGateway={(ns, name) => go('gateways', { gw: `${ns}/${name}` })}
      />
    ) : null,
    gateways: active.key === 'gateways' ? (
      <GatewaysTab
        onTest={onTest}
        onOpenDeployment={(ns, name) => go('deployments', { open: `${ns}/${name}` })}
        onDeployNew={(g) => go('deploy', { gateway: g.name, ns: g.namespace })}
        onDeployReplacement={(ns, model) => go('deploy', { served: model, ns })}
      />
    ) : null,
  };

  return (
    <>
      <PageHeader title={t('managedInference.hpi.page.title')} breadcrumb={[t('shell.nav.home'), t('managedInference.hpi.page.title')]} />
      <div className="hpi-page" style={{ padding: 16 }}>
        <Row gutter={[16, 16]}>
          <Col xs={24} lg={showTesting && testingOpen ? (active.key === 'deploy' ? 14 : 12) : 24}>
            <Card
              title={t('managedInference.hpi.page.management')}
              extra={showTesting ? (
                <Button
                  size="small"
                  type="text"
                  icon={testingOpen ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                  onClick={() => setTestingOpen((open) => !open)}
                  aria-expanded={testingOpen}
                  aria-controls="hpi-model-testing"
                >
                  {testingOpen ? t('managedInference.hpi.page.hideTesting') : t('managedInference.hpi.page.showTesting')}
                </Button>
              ) : null}
              className="theme-card compute hpi-management"
              style={{ height: cardHeight, overflow: 'hidden' }}
              styles={{ body: { ...cardBodyStyle, display: 'flex', flexDirection: 'column', overflow: 'hidden' } }}
            >
              <Tabs
                activeKey={active.key}
                onChange={(k) => go(k)}
                size="small"
                className="hpi-management-tabs"
                items={visible.map((x) => ({ key: x.key, label: t(x.labelKey), children: panes[x.key] }))}
              />
            </Card>
          </Col>
          {showTesting ? (
            <Col xs={24} lg={active.key === 'deploy' ? 10 : 12} style={{ display: testingOpen ? undefined : 'none' }}>
              <Card
                id="hpi-model-testing"
                title={t('managedInference.hpi.page.testing')}
                className="theme-card ml"
                style={{ height: cardHeight, overflow: 'hidden' }}
                styles={{ body: cardBodyStyle }}
              >
                <PlaygroundPanel />
              </Card>
            </Col>
          ) : null}
        </Row>
      </div>
    </>
  );
}
