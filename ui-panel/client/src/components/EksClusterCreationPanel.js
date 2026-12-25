import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import operationRefreshManager from '../hooks/useOperationRefresh';
import AwsRegionInput, { AWS_REGION_PATTERN, awsRegionRules } from './AwsRegionInput';
import {
  Card,
  Form,
  Input,
  Button,
  Alert,
  Space,
  Typography,
  message,
  Steps,
  Row,
  Col,
  Collapse,
  Spin,
  Modal
} from 'antd';
import {
  CloudServerOutlined,
  PlayCircleOutlined,
  InfoCircleOutlined,
  ReloadOutlined
} from '@ant-design/icons';

const { Text } = Typography;

const EksClusterCreationPanel = () => {
  const { t } = useTranslation();
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [creationStatus, setCreationStatus] = useState(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [cidrLoading, setCidrLoading] = useState(false);
  const [cidrConfig, setCidrConfig] = useState(null);
  const [metadataLoading, setMetadataLoading] = useState(false);

  // 恢复创建状态
  const restoreCreationStatus = async () => {
    try {
      console.log('🔄 Restoring creation status...');
      const response = await fetch('/api/cluster/creating-clusters');
      const result = await response.json();
      
      console.log('📊 Creating clusters response:', result);
      
      if (result.success && result.clusters) {
        // 查找EKS类型的创建中集群
        const creatingEksClusters = Object.entries(result.clusters).filter(
          ([tag, info]) => info.type === 'eks'
        );
        
        console.log('🔍 Found EKS clusters:', creatingEksClusters);
        
        if (creatingEksClusters.length > 0) {
          // 通常只有一个；失败的记录会保留到用户清理，所以优先取正在创建的
          const [clusterTag, clusterInfo] = creatingEksClusters.find(([, info]) => info.status !== 'FAILED') || creatingEksClusters[0];
          
          console.log('✅ Restoring cluster:', clusterTag, clusterInfo);
          
          const restoredStatus = {
            status: clusterInfo.status || 'IN_PROGRESS', // 使用实际状态
            clusterTag: clusterTag,
            stackName: clusterInfo.stackName,
            stackId: clusterInfo.stackId,
            region: clusterInfo.region,
            currentStackStatus: clusterInfo.currentStackStatus,
            error: clusterInfo.error,
            registrationError: clusterInfo.registrationError,
            logs: t('cluster.create.logRestored')
          };
          
          setCreationStatus(restoredStatus);
          console.log('📝 Set creation status:', restoredStatus);
          
          // 立即检查最新状态并更新metadata
          await checkCreationStatus(clusterTag);
        } else {
          console.log('ℹ️ No creating EKS clusters found');
          // 如果没有创建中的集群，清理UI状态
          if (creationStatus) {
            console.log('🧹 Clearing completed creation status');
            setCreationStatus(null);
          }
        }
      } else {
        console.log('❌ Failed to get creating clusters or no clusters');
        // 清理UI状态
        if (creationStatus) {
          console.log('🧹 Clearing creation status due to API failure');
          setCreationStatus(null);
        }
      }
    } catch (error) {
      console.error('❌ Failed to restore creation status:', error);
      // 清理UI状态
      if (creationStatus) {
        console.log('🧹 Clearing creation status due to error');
        setCreationStatus(null);
      }
    }
  };

  // 检查创建状态
  const checkCreationStatus = async (clusterTag) => {
    if (!clusterTag) return;

    console.log('🔍 Checking creation status for:', clusterTag);
    setStatusLoading(true);

    try {
      // 检查creating-clusters状态（这是权威状态源）
      const creatingResponse = await fetch('/api/cluster/creating-clusters');
      const creatingResult = await creatingResponse.json();
      console.log('📊 Creating clusters check result:', creatingResult);

      if (creatingResult.success && creatingResult.clusters[clusterTag]) {
        // 仍在创建中
        const clusterInfo = creatingResult.clusters[clusterTag];
        console.log('📊 Cluster info from creating-clusters:', clusterInfo);

        // 更新UI状态显示当前阶段
        setCreationStatus(prev => ({
          ...prev,
          status: clusterInfo.status,
          error: clusterInfo.error,
          registrationError: clusterInfo.registrationError,
          phase: clusterInfo.phase || clusterInfo.currentStackStatus,
          currentStackStatus: clusterInfo.currentStackStatus,
          lastChecked: new Date().toISOString()
        }));

        console.log('🔄 Still creating, current phase:', clusterInfo.phase);

      } else if (creatingResult.success) {
        // 记录不在了：登记成功，或者在别的页面里取消了。以集群列表为准
        const { clusters = [] } = await (await fetch('/api/multi-cluster/list')).json();
        if (clusters.some(c => c.clusterTag === clusterTag)) {
          setCreationStatus(prev => ({ ...prev, status: 'COMPLETED' }));
          message.success(t('cluster.create.createdSuccess', { name: clusterTag }));
        } else {
          setCreationStatus(null);
          message.warning(t('cluster.create.notTracked', { name: clusterTag }));
        }
      }

    } catch (error) {
      console.error('❌ Failed to check creation status:', error);
    } finally {
      setStatusLoading(false);
    }
  };

  // 手动刷新逻辑（与手动刷新按钮保持一致）
  const handleManualRefresh = async () => {
    console.log('🔄 Manual refresh triggered', {
      hasCreationStatus: !!creationStatus,
      clusterTag: creationStatus?.clusterTag
    });

    if (creationStatus?.clusterTag) {
      await checkCreationStatus(creationStatus.clusterTag);
    } else {
      // 没有创建中的集群时，检查是否有遗留的创建状态
      await restoreCreationStatus();
    }
  };

  // 取消创建
  const confirmCancelCreation = () => {
    Modal.confirm({
      title: creationStatus.status === 'FAILED'
        ? t('cluster.create.deleteFailedTitle', { name: creationStatus.clusterTag })
        : t('cluster.create.cancelTitle', { name: creationStatus.clusterTag }),
      content: t('cluster.create.cancelContent'),
      okText: creationStatus.status === 'FAILED' ? t('cluster.create.deleteFailed') : t('cluster.create.cancelCreation'),
      okType: 'danger',
      cancelText: creationStatus.status === 'FAILED' ? t('common.action.cancel') : t('cluster.create.keepCreating'),
      onOk: cancelCreation,
    });
  };

  const cancelCreation = async () => {
    try {
      const response = await fetch(`/api/cluster/cancel-creation/${creationStatus.clusterTag}`, {
        method: 'POST'
      });
      
      const result = await response.json();
      if (result.success) {
        message.success(t('cluster.create.cancelSuccess'));
        setCreationStatus(null); // 清理UI状态
      } else {
        message.error(result.error || t('cluster.create.cancelFailed'));
      }
    } catch (error) {
      message.error(t('cluster.create.cancelFailed'));
    }
  };

  // 获取有效CIDR（同步调用）
  const getValidCidr = async (region) => {
    try {
      const response = await fetch(`/api/cluster/generate-cidr?region=${region}`);
      const result = await response.json();
      if (result.success) {
        return result.cidr;
      } else {
        throw new Error(result.error);
      }
    } catch (error) {
      console.error('Failed to generate CIDR:', error.message);
      throw error;
    }
  };

  // 生成完整的 CIDR 配置
  const generateCidrConfig = async (region) => {
    if (!region) return;
    
    setCidrLoading(true);
    try {
      const response = await fetch('/api/cluster/generate-cidr-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ region })
      });
      
      const result = await response.json();
      
      if (result.success) {
        setCidrConfig(result);
        // 自动填充表单
        form.setFieldsValue({
          vpcCidr: result.vpcCidr,
          publicSubnet1Cidr: result.publicSubnet1Cidr,
          publicSubnet2Cidr: result.publicSubnet2Cidr,
          eksPrivateSubnet1Cidr: result.eksPrivateSubnet1Cidr,
          eksPrivateSubnet2Cidr: result.eksPrivateSubnet2Cidr
        });
        message.success(t('cluster.create.cidrGenerated'));
      } else {
        throw new Error(result.error);
      }
    } catch (error) {
      console.error('Failed to generate CIDR config:', error);
      message.error(t('cluster.create.cidrFailed', { error: error.message }));
    } finally {
      setCidrLoading(false);
    }
  };

  // 创建集群
  const handleCreateCluster = async () => {
    try {
      // 验证表单
      const values = await form.validateFields();
      
      setLoading(true);
      console.log('Creating cluster with values:', values);
      
      // 构建 CIDR 配置对象（从表单获取）
      const cidrConfigPayload = {
        vpcCidr: values.vpcCidr,
        publicSubnet1Cidr: values.publicSubnet1Cidr,
        publicSubnet2Cidr: values.publicSubnet2Cidr,
        eksPrivateSubnet1Cidr: values.eksPrivateSubnet1Cidr,
        eksPrivateSubnet2Cidr: values.eksPrivateSubnet2Cidr
      };
      
      console.log('Using CIDR config:', cidrConfigPayload);
      
      const response = await fetch('/api/cluster/create-eks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clusterTag: values.clusterTag,
          awsRegion: values.awsRegion,
          cidrConfig: cidrConfigPayload  // 传递完整的 CIDR 配置
        })
      });
      
      const result = await response.json();
      
      if (result.success) {
        message.success(t('cluster.create.started'));
        setCreationStatus({
          status: 'IN_PROGRESS',
          clusterTag: values.clusterTag,
          stackName: result.stackName,
          stackId: result.stackId,
          region: values.awsRegion,
          logs: t('cluster.create.logStackInitiated')
        });
      } else {
        throw new Error(result.error);
      }
    } catch (error) {
      console.error('Failed to create cluster:', error);
      message.error(t('cluster.create.failed', { error: error.message }));
      setLoading(false);
    }
  };



  // 获取当前AWS region作为默认值
  const fetchCurrentRegion = async () => {
    setMetadataLoading(true);
    try {
      const response = await fetch('/api/aws/current-region');
      const result = await response.json();
      if (result.success && result.region) {
        form.setFieldsValue({
          awsRegion: result.region
        });
        // 自动生成 CIDR 配置
        await generateCidrConfig(result.region);
      } else {
        message.error(t('cluster.create.regionFailed', { error: result.error || t('common.error.unknown') }));
      }
    } catch (error) {
      console.error('Failed to fetch current region:', error);
      message.error(t('cluster.create.regionFetchFailed'));
    } finally {
      setMetadataLoading(false);
    }
  };

  // 生成默认集群标签
  const generateClusterTag = () => {
    const now = new Date();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    
    // 兼容性UUID生成 - 支持不同浏览器环境
    let uuid4;
    if (crypto && crypto.randomUUID) {
      uuid4 = crypto.randomUUID().substring(0, 4);
    } else {
      // 降级方案：生成4位随机字符串
      uuid4 = Math.random().toString(36).substring(2, 6);
    }
    
    return `hypd-${month}${day}-${uuid4}`;
  };

  // 初始化默认值并恢复创建状态
  useEffect(() => {
    // 设置默认集群标签
    form.setFieldsValue({
      clusterTag: generateClusterTag()
    });
    
    // 获取当前region作为默认值
    fetchCurrentRegion();
    
    // 恢复创建状态（如果有的话）
    restoreCreationStatus();
  }, []);

  // 集成操作刷新系统
  useEffect(() => {
    const componentId = 'eks-cluster-creation';

    // 自动刷新使用与手动刷新完全相同的逻辑
    return operationRefreshManager.subscribe(componentId, handleManualRefresh);
  }, []);

  // 获取当前步骤（简化版）
  const getCurrentStep = () => {
    if (!creationStatus) return 0;
    if (creationStatus.status === 'IN_PROGRESS' || creationStatus.status === 'FAILED') return 1;
    if (creationStatus.status === 'COMPLETED') return 2;
    return 0;
  };

  return (
    <Row gutter={16}>
      {/* 左侧：创建表单 */}
      <Col span={10}>
        <Form
              form={form}
              layout="vertical"
              disabled={loading || creationStatus?.status === 'IN_PROGRESS'}
            >
              {/* 基本配置 */}
              <Row gutter={16}>
                <Col span={12}>
                  <Form.Item
                    name="clusterTag"
                    label={t('cluster.create.clusterTag')}
                    rules={[{ required: true, message: t('cluster.create.clusterTagRequired') }]}
                  >
                    <Input placeholder="hypd-instrt-0914" />
                  </Form.Item>
                </Col>
                <Col span={12}>
                  <Form.Item
                    name="awsRegion"
                    label={<span>{t('cluster.region.label')} {metadataLoading ? <Spin size="small" /> : null}</span>}
                    rules={awsRegionRules(t)}
                    extra={t('cluster.create.awsRegionExtra')}
                  >
                    <AwsRegionInput
                      placeholder={metadataLoading ? t('cluster.create.loadingMetadata') : t('cluster.region.placeholder')}
                      // region 改变后需按新 region 重新生成 CIDR(避开该 region 已用网段)；
                      // 从下拉里选中时不一定触发 blur，所以 onSelect 也要处理
                      onSelect={(r) => { if (AWS_REGION_PATTERN.test(r)) generateCidrConfig(r); }}
                      onBlur={(e) => {
                        const r = e.target.value && e.target.value.trim();
                        if (r && AWS_REGION_PATTERN.test(r)) generateCidrConfig(r);
                      }}
                    />
                  </Form.Item>
                </Col>
              </Row>

              {/* CIDR 配置面板（折叠） */}
              <Collapse
                style={{ marginTop: 16 }}
                items={[{
                  key: 'cidr',
                  label: t('cluster.create.cidrConfig'),
                  children: (
                    <Spin spinning={cidrLoading} tip={t('cluster.create.cidrGenerating')}>
                      <Space direction="vertical" style={{ width: '100%' }} size="middle">
                        <Form.Item 
                          label="VPC CIDR" 
                          name="vpcCidr"
                          rules={[{ required: true, message: t('cluster.create.vpcCidrRequired') }]}
                        >
                          <Input placeholder="10.90.0.0/16" />
                        </Form.Item>
                        
                        <Row gutter={16}>
                          <Col span={12}>
                            <Form.Item 
                              label={t('cluster.create.publicSubnet1')} 
                              name="publicSubnet1Cidr"
                              rules={[{ required: true, message: t('cluster.create.required') }]}
                            >
                              <Input placeholder="10.90.10.0/24" />
                            </Form.Item>
                          </Col>
                          <Col span={12}>
                            <Form.Item 
                              label={t('cluster.create.publicSubnet2')} 
                              name="publicSubnet2Cidr"
                              rules={[{ required: true, message: t('cluster.create.required') }]}
                            >
                              <Input placeholder="10.90.11.0/24" />
                            </Form.Item>
                          </Col>
                        </Row>
                        
                        <Row gutter={16}>
                          <Col span={12}>
                            <Form.Item 
                              label={t('cluster.create.eksPrivateSubnet1')} 
                              name="eksPrivateSubnet1Cidr"
                              rules={[{ required: true, message: t('cluster.create.required') }]}
                            >
                              <Input placeholder="10.90.7.0/24" />
                            </Form.Item>
                          </Col>
                          <Col span={12}>
                            <Form.Item 
                              label={t('cluster.create.eksPrivateSubnet2')} 
                              name="eksPrivateSubnet2Cidr"
                              rules={[{ required: true, message: t('cluster.create.required') }]}
                            >
                              <Input placeholder="10.90.8.0/24" />
                            </Form.Item>
                          </Col>
                        </Row>
                      </Space>
                    </Spin>
                  )
                }]}
              />


              {/* 创建按钮 */}
              <Form.Item style={{ marginTop: 24, marginBottom: 0 }}>
                <Row gutter={8}>
                  <Col flex="auto">
                    <Button
                      type="primary"
                      onClick={handleCreateCluster}
                      loading={loading}
                      icon={<PlayCircleOutlined />}
                      block
                    >
                      {!creationStatus ? t('cluster.create.createWithEstimate') : t('cluster.create.createButton')}
                    </Button>
                  </Col>
                  <Col>
                    <Button onClick={() => {
                      form.resetFields();
                      form.setFieldsValue({
                        clusterTag: generateClusterTag()
                      });
                      fetchCurrentRegion();
                    }}>
                      {t('common.action.reset')}
                    </Button>
                  </Col>
                </Row>
              </Form.Item>
        </Form>
      </Col>

      {/* 右侧：创建进度 */}
      <Col span={14}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <Text strong>{t('cluster.create.progress')}</Text>
          <Space>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={statusLoading}
              onClick={handleManualRefresh}
              title={t('cluster.refresh.button')}
            >
              {t('common.action.refresh')}
            </Button>
            {creationStatus && creationStatus.status !== 'COMPLETED' && (
              <Button
                size="small"
                danger
                onClick={confirmCancelCreation}
              >
                {creationStatus.status === 'FAILED' ? t('cluster.create.deleteFailed') : t('cluster.create.cancelCreation')}
              </Button>
            )}
          </Space>
        </div>
            {creationStatus ? (
              // 有创建状态时显示进度
              <>
                {creationStatus.status === 'FAILED' && (
                  <Alert
                    type="error"
                    showIcon
                    style={{ marginBottom: 16 }}
                    message={t('cluster.create.failedTitle', { name: creationStatus.clusterTag })}
                    description={
                      <>
                        <div style={{ overflowWrap: 'anywhere' }}>{creationStatus.error}</div>
                        <div>{t('cluster.create.failedHint')}</div>
                      </>
                    }
                  />
                )}
                {creationStatus.registrationError && (
                  <Alert
                    type="warning"
                    showIcon
                    style={{ marginBottom: 16 }}
                    message={t('cluster.create.registrationError')}
                    description={creationStatus.registrationError}
                  />
                )}
                <Steps
                  direction="vertical"
                  size="small"
                  current={getCurrentStep()}
                  items={[
                    {
                      title: t('cluster.create.stepValidate'),
                      status: 'finish',
                      description: t('cluster.create.stepValidateDone')
                    },
                    {
                      title: t('cluster.create.stepStack'),
                      status: { IN_PROGRESS: 'process', FAILED: 'error' }[creationStatus.status] ||
                             (getCurrentStep() > 1 ? 'finish' : 'wait'),
                      description: t('cluster.create.stepStackDesc', { name: creationStatus.stackName })
                    },
                    {
                      title: t('cluster.create.stepCreated'),
                      status: creationStatus.status === 'COMPLETED' ? 'finish' : 'wait',
                      description: t('cluster.create.stepCreatedDesc')
                    }
                  ]}
                />

                {creationStatus.logs && (
                  <div style={{ marginTop: 16 }}>
                    <Text strong>{t('cluster.create.cfnEvents')}</Text>
                    <div style={{ 
                      background: 'var(--theme-bg-stat)',
                      padding: 12, 
                      marginTop: 8, 
                      borderRadius: 4,
                      maxHeight: 200,
                      overflowY: 'auto',
                      fontFamily: 'monospace',
                      fontSize: '12px'
                    }}>
                      {creationStatus.logs.split('\n').map((line, index) => (
                        <div key={index}>{line}</div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : (
              // 没有创建状态时显示灰色步骤
              <>
                <Steps
                  direction="vertical"
                  size="small"
                  current={-1}
                  status="wait"
                  items={[
                    {
                      title: t('cluster.create.stepValidate'),
                      status: 'wait',
                      description: t('cluster.create.stepValidateWait')
                    },
                    {
                      title: t('cluster.create.stepStack'),
                      status: 'wait',
                      description: t('cluster.create.stepStackWait')
                    },
                    {
                      title: t('cluster.create.stepCreated'),
                      status: 'wait',
                      description: t('cluster.create.stepCreatedWait')
                    }
                  ]}
                />
                
                <div style={{ marginTop: 24, textAlign: 'center', color: 'var(--theme-text-muted)' }}>
                  <Text type="secondary">{t('cluster.create.ready')}</Text>
                </div>
              </>
            )}
      </Col>
    </Row>
  );
};

export default EksClusterCreationPanel;
