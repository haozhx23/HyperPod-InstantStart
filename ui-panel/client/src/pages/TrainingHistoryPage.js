import React from 'react';
import { useTranslation } from 'react-i18next';
import PageHeader from '../components/PageHeader';
import TrainingHistoryPanel from '../components/TrainingHistoryPanel';

export default function TrainingHistoryPage() {
  const { t } = useTranslation();
  return (
    <>
      <PageHeader title={t('trainingHistory.page.title')} breadcrumb={[t('shell.nav.home'), t('trainingHistory.page.title')]} />
      <div style={{ padding: 16 }}>
        <TrainingHistoryPanel />
      </div>
    </>
  );
}
