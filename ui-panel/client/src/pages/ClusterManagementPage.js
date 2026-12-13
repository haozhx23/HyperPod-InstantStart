import React from 'react';
import { useTranslation } from 'react-i18next';
import PageHeader from '../components/PageHeader';
import ClusterManagement from '../components/ClusterManagementRedux';

export default function ClusterManagementPage() {
  const { t } = useTranslation();
  return (
    <>
      <PageHeader title={t('cluster.page.title')} breadcrumb={[t('shell.nav.home'), t('cluster.page.title')]} />
      <div style={{ padding: 16 }}>
        <ClusterManagement />
      </div>
    </>
  );
}
