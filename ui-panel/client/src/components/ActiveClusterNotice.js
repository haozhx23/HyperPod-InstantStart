import React, { useRef } from 'react';
import { Modal } from 'antd';
import { useDispatch, useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import { clusterChangeDismissed } from '../store/slices/clustersSlice';
import { selectActiveCluster, selectClusterChangedTo } from '../store/selectors';

/**
 * The active cluster was switched somewhere else. This page still shows the old one, and its
 * lists begin to fill with data of the new one: ask the user to reload. Not done automatically,
 * because a form may be half filled.
 */
export default function ActiveClusterNotice() {
  const { t } = useTranslation();
  const dispatch = useDispatch();
  const shown = useSelector(selectActiveCluster);
  const changedTo = useSelector(selectClusterChangedTo);
  const current = useRef(null); // keeps the name while the dialog fades out
  if (changedTo) current.current = changedTo;

  return (
    <Modal
      open={!!changedTo}
      title={t('shell.clusterChanged.title')}
      okText={t('shell.clusterChanged.reload')}
      cancelText={t('shell.clusterChanged.later')}
      onOk={() => window.location.reload()}
      onCancel={() => dispatch(clusterChangeDismissed())}
    >
      {t('shell.clusterChanged.content', { current: current.current, shown })}
    </Modal>
  );
}
