import React, { useState } from 'react';
import { Row, Col, Card, Tabs, Space } from 'antd';
import { useSelector, useDispatch } from 'react-redux';
import { useTranslation } from 'react-i18next';
import {
  RocketOutlined,
  ClusterOutlined,
  ApartmentOutlined,
} from '@ant-design/icons';
import PageHeader from '../components/PageHeader';
import LoadErrorAlert from '../components/LoadErrorAlert';
import HyperPodJobPanel from '../components/HyperPodJobPanel';
import RayJobPanel from '../components/RayJobPanel';
import TrainingMonitorPanel from '../components/TrainingMonitorPanelRedux';
import { selectPageTabs } from '../store/selectors';
import { useHyperPodInstanceTypes } from '../utils/hyperPodInstanceTypes';
import { launchTraining } from '../utils/actions/deployActions';

export default function TrainingJobsPage() {
  const dispatch = useDispatch();
  const { t } = useTranslation();
  const tabs = useSelector(selectPageTabs('training'));
  const isTabVisible = (k) => tabs[k] !== 'off';
  const {
    instanceTypes: hyperPodInstanceTypes,
    loading: instanceTypesLoading,
    error: instanceTypesError,
    refresh: refreshInstanceTypes,
  } = useHyperPodInstanceTypes();
  const [jobTab, setJobTab] = useState('hyperpodrun-job');

  const onLaunch = (config) => launchTraining(config, dispatch);
  const recipeCommon = { onLaunch, hyperPodInstanceTypes, instanceTypesLoading, refreshInstanceTypes };

  const items = [
    isTabVisible('hyperpodrunJob') && {
      key: 'hyperpodrun-job',
      label: <Space><RocketOutlined />{t('training.page.tabHyperpodJob')}</Space>,
      children: <HyperPodJobPanel {...recipeCommon} />,
    },
    isTabVisible('rayJob') && {
      key: 'rayjob',
      label: <Space><ApartmentOutlined />{t('training.page.tabRayJob')}</Space>,
      children: <RayJobPanel {...recipeCommon} />,
    },
  ].filter(Boolean);

  const cardHeight = 'calc((100vh - 170px) / var(--zoom-factor))';
  const cardBodyStyle = { height: 'calc(100% - 57px)', overflow: 'auto' };

  return (
    <>
      <PageHeader title={t('training.page.jobsTitle')} breadcrumb={[t('shell.nav.home'), t('training.page.jobsTitle')]} />
      <div style={{ padding: 16 }}>
        <Row gutter={[16, 16]}>
          <Col xs={24} lg={12}>
            <Card
              title={t('training.page.jobsCard')}
              className="theme-card compute"
              style={{ height: cardHeight, overflow: 'hidden' }}
              styles={{ body: cardBodyStyle }}
            >
              <LoadErrorAlert title={t('common.error.instanceTypesFailed')} error={instanceTypesError?.message} />
              <Tabs activeKey={jobTab} onChange={setJobTab} size="small" items={items} />
            </Card>
          </Col>
          <Col xs={24} lg={12}>
            <Card
              title={t('training.page.monitorCard')}
              className="theme-card analytics"
              style={{ height: cardHeight, overflow: 'hidden' }}
              styles={{ body: cardBodyStyle }}
            >
              <TrainingMonitorPanel />
            </Card>
          </Col>
        </Row>
      </div>
    </>
  );
}
