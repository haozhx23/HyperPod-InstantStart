import React, { useState, useEffect, useRef, forwardRef, useImperativeHandle } from 'react';
import { List, Space, Typography, Spin, Empty, Tag, message } from 'antd';
import { FolderOutlined, FileOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import LoadErrorAlert from './LoadErrorAlert';
import { localeTag } from '../i18n';

const { Text } = Typography;

const S3StoragePanel = forwardRef(({ selectedStorage = 'default', onLoadingChange }, ref) => {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [s3Data, setS3Data] = useState([]);
  const [bucketInfo, setBucketInfo] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [lastRefresh, setLastRefresh] = useState(null);

  // 只采用最近一次请求的结果：切换存储之后，前一个存储的内容可能才返回
  const latestRequest = useRef(0);

  const fetchS3Data = async () => {
    const request = ++latestRequest.current;
    const outdated = () => request !== latestRequest.current;
    try {
      setLoading(true);
      if (onLoadingChange) onLoadingChange(true);
      console.log(`Fetching S3 storage data for: ${selectedStorage}`);
      
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 120000); // 120秒超时
      
      const response = await fetch(`/api/s3-storage?storage=${selectedStorage}`, {
        signal: controller.signal
      });
      
      clearTimeout(timeoutId);
      
      const result = await response.json();
      if (outdated()) return;
      
      if (result.success) {
        setS3Data(result.data || []);
        setBucketInfo(result.bucketInfo || null);
        setLoadError(null);
        setLastRefresh(new Date().toLocaleTimeString(localeTag()));
        message.success(t('storage.contents.loaded', { n: result.data?.length || 0 }));
      } else {
        setLoadError(result.error);
        setS3Data([]);
        setBucketInfo(null);
      }
    } catch (error) {
      if (outdated()) return;
      if (error.name === 'AbortError') {
        console.warn('S3 data fetch timeout');
        message.warning(t('storage.contents.fetchTimeout'));
        // 保持现有数据，不清空
        return;
      } else {
        console.error('Error fetching S3 data:', error);
        setLoadError(error.message);
        // 只在真正失败时清空数据
        setS3Data([]);
        setBucketInfo(null);
      }
    } finally {
      if (!outdated()) {
        setLoading(false);
        if (onLoadingChange) onLoadingChange(false);
      }
    }
  };

  useImperativeHandle(ref, () => ({
    refresh: fetchS3Data,
  }));

  useEffect(() => {
    fetchS3Data();
    // S3 数据不需要频繁刷新，只在初始加载和手动刷新时获取
  }, [selectedStorage]);

  const formatFileSize = (bytes) => {
    if (!bytes || bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  const formatDate = (dateString) => {
    if (!dateString) return t('common.state.unknown');
    try {
      return new Date(dateString).toLocaleString(localeTag());
    } catch {
      return dateString;
    }
  };

  const getItemIcon = (item) => {
    if (item.type === 'folder' || item.key?.endsWith('/')) {
      return <FolderOutlined style={{ color: 'var(--theme-info-text)' }} />;
    }
    return <FileOutlined style={{ color: 'var(--theme-success-text)' }} />;
  };

  const getItemType = (item) => {
    if (item.type === 'folder' || item.key?.endsWith('/')) {
      return <Tag color="blue">{t('storage.contents.itemType.folder')}</Tag>;
    }
    
    const extension = item.key?.split('.').pop()?.toLowerCase();
    switch (extension) {
      case 'bin':
      case 'safetensors':
        return <Tag color="purple">{t('storage.contents.itemType.model')}</Tag>;
      case 'json':
        return <Tag color="orange">{t('storage.contents.itemType.config')}</Tag>;
      case 'txt':
      case 'md':
        return <Tag color="green">{t('storage.contents.itemType.text')}</Tag>;
      default:
        return <Tag color="default">{t('storage.contents.itemType.file')}</Tag>;
    }
  };

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      {/* Bucket info 信息条（仅在有数据时显示） */}
      {bucketInfo && (
        <div style={{ marginBottom: '16px', flexShrink: 0 }}>
          <div style={{ backgroundColor: 'var(--theme-bg-stat)', borderRadius: 'var(--theme-card-radius)', padding: '8px 12px' }}>
            <Space split={<span style={{ color: 'var(--theme-border-secondary)' }}>|</span>} wrap>
              <Text>
                <strong>{t('storage.contents.bucket')}</strong> {bucketInfo.bucket}
              </Text>
              <Text>
                <strong>{t('storage.contents.region')}</strong> {bucketInfo.region || t('common.state.unknown')}
              </Text>
              <Text>
                <strong>{t('storage.contents.items')}</strong> {s3Data.length}
              </Text>
              {lastRefresh && (
                <Text>
                  <strong>{t('storage.contents.lastRefresh')}</strong> {lastRefresh}
                </Text>
              )}
            </Space>
          </div>
        </div>
      )}

      {/* S3 Contents List */}
      <div style={{ flex: 1, overflow: 'hidden' }}>
        <Spin spinning={loading} style={{ height: '100%' }}>
          {loadError ? (
            <LoadErrorAlert title={t('storage.contents.fetchFailed')} error={loadError} />
          ) : s3Data.length === 0 ? (
            <Empty
              description={
                <Space direction="vertical">
                  <Text>{t('storage.contents.empty')}</Text>
                  <Text type="secondary" style={{ fontSize: '12px' }}>
                    {t('storage.contents.emptyHint')}
                  </Text>
                </Space>
              }
              image={Empty.PRESENTED_IMAGE_SIMPLE}
            />
          ) : (
          <div style={{ flex: 1, overflow: 'auto' }}>
            <div style={{ height: '100%', overflow: 'auto' }}>
              <List
                dataSource={s3Data}
                renderItem={(item) => (
                  <List.Item
                    key={item.key}
                    style={{ 
                      padding: '12px 16px',
                      border: '1px solid var(--theme-border)',
                      borderRadius: 'var(--theme-card-radius)',
                      marginBottom: '8px',
                      backgroundColor: 'var(--theme-bg-surface)'
                    }}
                  >
                    <List.Item.Meta
                      avatar={getItemIcon(item)}
                      title={
                        <Space>
                          <Text strong style={{ fontSize: '14px' }}>
                            {item.key || item.name}
                          </Text>
                          {getItemType(item)}
                        </Space>
                      }
                      description={
                        <Space direction="vertical" size="small">
                          {item.size > 0 && (
                            <Text style={{ fontSize: '12px' }}>
                              <strong>{t('storage.contents.size')}</strong> {formatFileSize(item.size)}
                            </Text>
                          )}
                          {item.lastModified && (
                            <Text style={{ fontSize: '12px' }}>
                              <strong>{t('storage.contents.modified')}</strong> {formatDate(item.lastModified)}
                            </Text>
                          )}
                          {item.storageClass && (
                            <Text style={{ fontSize: '12px' }}>
                              <strong>{t('storage.contents.storageClass')}</strong> {item.storageClass}
                            </Text>
                          )}
                        </Space>
                      }
                    />
                  </List.Item>
                )}
              />
            </div>
          </div>
          )}
        </Spin>
      </div>
    </div>
  );
});

export default S3StoragePanel;
