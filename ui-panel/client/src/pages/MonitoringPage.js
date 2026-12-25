import React from 'react';
import { Card, Tabs, Space, Badge } from 'antd';
import { useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import {
  ContainerOutlined,
  ApiOutlined,
  RocketOutlined,
  ExperimentOutlined,
  ThunderboltOutlined,
  FireOutlined,
  CodeOutlined,
} from '@ant-design/icons';
import PageHeader from '../components/PageHeader';
import ClusterStatusV2Redux from '../components/ClusterStatusV2Redux';
import StatusMonitorRedux from '../components/StatusMonitorRedux';
import {
  selectAppPods,
  selectAppServices,
  selectAppTabConfig,
} from '../store/selectors';

const { TabPane } = Tabs;

export default function MonitoringPage() {
  const pods = useSelector(selectAppPods);
  const services = useSelector(selectAppServices);
  const tabConfig = useSelector(selectAppTabConfig);
  const isTabVisible = (k) => tabConfig[k] !== 'off';
  const { t } = useTranslation();

  return (
    <>
      <PageHeader title={t('monitoring.page.title')} breadcrumb={[t('shell.nav.home'), t('monitoring.page.title')]} />
      {/* 够宽时两栏并排、占满剩余高度，否则上下排列，见 App.css .monitoring-page */}
      <div className="page-body page-fill monitoring-page">
        <div className="monitoring-grid">
          <Card
            title={t('monitoring.page.clusterStatusCard')}
            className="theme-card analytics"
          >
            <ClusterStatusV2Redux />
          </Card>
          <Card
            title={t('monitoring.page.appStatusCard')}
            className="theme-card database"
            styles={{ body: { padding: 0 } }}
          >
            <Tabs
              defaultActiveKey="pods"
              size="small"
              className="monitoring-tabs"
              style={{ padding: '0 24px' }}
            >
              {isTabVisible('pods') && (
                <TabPane
                  tab={<Space><ContainerOutlined />Pods<Badge count={pods.length} style={{ backgroundColor: 'var(--theme-info)' }} /></Space>}
                  key="pods"
                >
                  <div className="monitoring-pane"><StatusMonitorRedux activeTab="pods" /></div>
                </TabPane>
              )}
              {isTabVisible('services') && (
                <TabPane
                  tab={<Space><ApiOutlined />Services<Badge count={services.length} style={{ backgroundColor: 'var(--theme-info)' }} /></Space>}
                  key="services"
                >
                  <div className="monitoring-pane"><StatusMonitorRedux activeTab="services" /></div>
                </TabPane>
              )}
              {isTabVisible('deployments') && (
                <TabPane tab={<Space><ContainerOutlined />Deployments</Space>} key="deployments">
                  <div className="monitoring-pane"><StatusMonitorRedux activeTab="deployments" /></div>
                </TabPane>
              )}
              {isTabVisible('inference') && (
                <TabPane tab={<Space><ThunderboltOutlined />InferenceEndpointConfig</Space>} key="inference-endpoints">
                  <div className="monitoring-pane"><StatusMonitorRedux activeTab="inference" /></div>
                </TabPane>
              )}
              {isTabVisible('hyperpodJobs') && (
                <TabPane tab={<Space><ExperimentOutlined />HyperPodPytorchJob</Space>} key="hyperpod-jobs">
                  <div className="monitoring-pane"><StatusMonitorRedux activeTab="jobs" /></div>
                </TabPane>
              )}
              {isTabVisible('rayjobs') && (
                <TabPane tab={<Space><RocketOutlined />RayJobs</Space>} key="rayjobs">
                  <div className="monitoring-pane"><StatusMonitorRedux activeTab="rayjobs" /></div>
                </TabPane>
              )}
              {isTabVisible('jobs') && (
                <TabPane tab={<Space><CodeOutlined />Jobs</Space>} key="k8s-jobs">
                  <div className="monitoring-pane"><StatusMonitorRedux activeTab="k8sjobs" /></div>
                </TabPane>
              )}
            </Tabs>
          </Card>
        </div>
      </div>
    </>
  );
}
