import React, { useState } from 'react';
import { Row, Col, Card, Tabs, Space } from 'antd';
import { useSelector, useDispatch } from 'react-redux';
import { useTranslation } from 'react-i18next';
import {
  AmazonOutlined,
  ExperimentOutlined,
  ThunderboltOutlined,
  RocketOutlined,
  FireOutlined,
  CodeOutlined,
} from '@ant-design/icons';
import PageHeader from '../components/PageHeader';
import LoadErrorAlert from '../components/LoadErrorAlert';
import ErgoRecipePanel from '../components/ErgoRecipePanel';
import ScriptRecipePanel from '../components/ScriptRecipePanel';
import TorchRecipePanel from '../components/TorchRecipePanel';
import TrainingConfigPanel from '../components/TrainingConfigPanel';
import MSSwiftRecipePanel from '../components/MSSwiftRecipePanel';
import VerlRecipePanel from '../components/VerlRecipePanel';
import TrainingMonitorPanel from '../components/TrainingMonitorPanelRedux';
import { selectPageTabs } from '../store/selectors';
import { useHyperPodInstanceTypes } from '../utils/hyperPodInstanceTypes';
import { launchTraining } from '../utils/actions/deployActions';

export default function TrainingPage() {
  const dispatch = useDispatch();
  const { t } = useTranslation();
  const tabs = useSelector(selectPageTabs('training-recipes'));
  const isTabVisible = (k) => tabs[k] !== 'off';
  const {
    instanceTypes: hyperPodInstanceTypes,
    loading: instanceTypesLoading,
    error: instanceTypesError,
    refresh: refreshInstanceTypes,
  } = useHyperPodInstanceTypes();
  const [recipeTab, setRecipeTab] = useState('torch');

  const onLaunch = (config) => launchTraining(config, dispatch);
  const recipeCommon = { onLaunch, hyperPodInstanceTypes, instanceTypesLoading, refreshInstanceTypes };

  const items = [
    isTabVisible('ergo') && {
      key: 'ergo',
      label: <Space><AmazonOutlined />Amazon Ergo</Space>,
      children: <ErgoRecipePanel onLaunch={onLaunch} />,
    },
    isTabVisible('script') && {
      key: 'script',
      label: <Space><CodeOutlined />{t('training.page.tabScriptRecipe')}</Space>,
      children: <ScriptRecipePanel {...recipeCommon} />,
    },
    isTabVisible('torch') && {
      key: 'torch',
      label: <Space><FireOutlined />Torch Recipe</Space>,
      children: <TorchRecipePanel {...recipeCommon} />,
    },
    isTabVisible('llamafactory') && {
      key: 'llamafactory',
      label: <Space><ExperimentOutlined />LlamaFactory Recipe</Space>,
      children: <TrainingConfigPanel {...recipeCommon} />,
    },
    isTabVisible('msswift') && {
      key: 'msswift',
      label: <Space><ThunderboltOutlined />MS-Swift Recipe</Space>,
      children: <MSSwiftRecipePanel {...recipeCommon} />,
    },
    isTabVisible('verl') && {
      key: 'verl',
      label: <Space><RocketOutlined />Verl Recipe</Space>,
      children: <VerlRecipePanel {...recipeCommon} />,
    },
  ].filter(Boolean);

  return (
    <>
      <PageHeader title={t('training.page.recipesTitle')} breadcrumb={[t('shell.nav.home'), t('training.page.recipesTitle')]} />
      <div className="page-body page-fill">
        <Row gutter={[16, 16]}>
          <Col xs={24} xl={12}>
            <Card
              title={t('training.page.recipesCard')}
              className="theme-card compute"
            >
              <LoadErrorAlert title={t('common.error.instanceTypesFailed')} error={instanceTypesError?.message} />
              <Tabs activeKey={recipeTab} onChange={setRecipeTab} size="small" items={items} />
            </Card>
          </Col>
          <Col xs={24} xl={12}>
            <Card
              title={t('training.page.monitorCard')}
              className="theme-card analytics"
            >
              <TrainingMonitorPanel />
            </Card>
          </Col>
        </Row>
      </div>
    </>
  );
}
