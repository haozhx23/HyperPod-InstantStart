import React, { useState, useCallback } from 'react';
import { Row, Col, Card, Tabs } from 'antd';
import { useDispatch, useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import PageHeader from '../components/PageHeader';
import { selectPageTabs } from '../store/selectors';
import ConfigPanel from '../components/ConfigPanel';
import ServiceConfigPanel from '../components/ServiceConfigPanel';
import AdvancedScalingPanelV2 from '../components/AdvancedScalingPanelV2';
import ScalingPanel from '../components/ScalingPanel';
import TestPanel from '../components/TestPanel';
import {
  deployService,
  deployAdvancedScaling,
  deployScaling,
} from '../utils/actions/deployActions';
import { fetchAppStatusV2 } from '../store/slices/appStatusSlice';

export default function InferencePage() {
  const dispatch = useDispatch();
  const { t } = useTranslation();
  const [configTab, setConfigTab] = useState('model-config');
  const tabs = useSelector(selectPageTabs('inference'));
  const isTabVisible = (k) => tabs[k] !== 'off';

  const onServicesRefresh = useCallback(() => {
    dispatch(fetchAppStatusV2());
  }, [dispatch]);

  // Card 视口满高 + body 内部滚动。和 MonitoringPage 同样的 B 方案。
  const cardHeight = 'calc((100vh - 170px) / var(--zoom-factor))';
  const cardBodyStyle = { height: 'calc(100% - 57px)', overflow: 'auto' };

  return (
    <>
      <PageHeader title={t('shell.nav.inference')} breadcrumb={[t('shell.nav.home'), t('shell.nav.inference')]} />
      <div style={{ padding: 16 }}>
        <Row gutter={[16, 16]}>
          <Col xs={24} lg={12}>
            <Card
              title={t('inference.page.configCard')}
              className="theme-card compute"
              style={{ height: cardHeight, overflow: 'hidden' }}
              styles={{ body: cardBodyStyle }}
            >
              <Tabs
                activeKey={configTab}
                onChange={setConfigTab}
                size="small"
                items={[
                  isTabVisible('modelConfig') && { key: 'model-config', label: t('inference.page.tabModelDeployment'), children: <ConfigPanel /> },
                  isTabVisible('serviceConfig') && { key: 'service-config', label: t('inference.page.tabServiceBinding'), children: <ServiceConfigPanel onDeploy={deployService} /> },
                  isTabVisible('sglRouting') && { key: 'advanced-scaling-preview', label: t('inference.page.tabSglRouting'), children: <AdvancedScalingPanelV2 onDeploy={deployAdvancedScaling} /> },
                  isTabVisible('kedaScaling') && { key: 'keda-scaling-preview', label: t('inference.page.tabUnifiedScaling'), children: <ScalingPanel onDeploy={deployScaling} /> },
                ].filter(Boolean)}
              />
            </Card>
          </Col>
          <Col xs={24} lg={12}>
            <Card
              title={t('inference.page.testCard')}
              className="theme-card ml"
              style={{ height: cardHeight, overflow: 'hidden' }}
              styles={{ body: cardBodyStyle }}
            >
              <TestPanel onRefresh={onServicesRefresh} />
            </Card>
          </Col>
        </Row>
      </div>
    </>
  );
}
