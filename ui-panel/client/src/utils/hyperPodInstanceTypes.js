/**
 * HyperPod 实例类型统一管理工具
 * 提供获取集群中实际可用的 ml.* 实例类型的功能
 */

import { useState, useEffect, useCallback } from 'react';
import i18n from '../i18n';
import { jsonOrThrow } from './jsonOrThrow';

/**
 * 集群里现有的机型，按来源分组（见 server/routes/availableInstance.js）。查询失败时抛出服务端给出的原因。
 */
export const fetchAvailableInstanceTypes = async () =>
  (await jsonOrThrow(await fetch('/api/cluster/cluster-available-instance'))).data;

/**
 * 获取HyperPod集群中可用的实例类型。查询失败时抛出，不用写死的机型代替：那些机型不一定在集群里。
 * @returns {Promise<Array>} 返回实例类型选项数组，格式：[{ value: 'ml.g5.8xlarge', label: 'ml.g5.8xlarge (group-name) [2 nodes]' }]
 */
const getHyperPodInstanceTypes = async () => {
  // 提取HyperPod实例类型 (ml.*开头的)
  const hyperPodTypes = (await fetchAvailableInstanceTypes()).hyperpod;

  if (hyperPodTypes.length === 0) {
    console.warn('No HyperPod instance types found in cluster');
    return getFallbackInstanceTypes();
  }

  // 转换为选项格式
  const options = hyperPodTypes.map(item => ({
    value: `${item.type}-${item.group}`, // 使用唯一标识作为value
    label: i18n.t('common.instanceTypeOption', { type: item.type, group: item.group, count: item.count }),
    disabled: false, // HyperPod集群中的节点都是可用的
    instanceType: item.type // 保留原始实例类型
  }));

  console.log(`Loaded ${options.length} HyperPod instance types from cluster`);
  return options;
};

/**
 * 集群里还没有 HyperPod 节点时供选择的 ml.* 实例类型
 * 基于常见的HyperPod支持的实例类型
 */
const getFallbackInstanceTypes = () => {
  const fallbackTypes = [
    'ml.g5.8xlarge',
    'ml.g5.12xlarge',
    'ml.g5.24xlarge',
    'ml.g5.48xlarge',
    'ml.g6.8xlarge',
    'ml.g6.12xlarge',
    'ml.g6.24xlarge',
    'ml.g6.48xlarge',
    'ml.g6e.8xlarge',
    'ml.g6e.12xlarge',
    'ml.g6e.24xlarge',
    'ml.g6e.48xlarge',
    'ml.p4d.24xlarge',
    'ml.p5.48xlarge',
    'ml.p5en.48xlarge',
    'ml.p6-b200.48xlarge'
  ];

  return fallbackTypes.map(type => ({
    value: type,
    label: type,  // 移除 (fallback) 标签
    disabled: false,
    instanceType: type // 保持与集群数据一致的格式
  }));
};

/**
 * React Hook - 用于在组件中获取HyperPod实例类型
 * @param {Object} options - 配置选项
 * @param {boolean} options.autoFetch - 是否自动获取，默认true
 * @param {boolean} options.fallbackOnError - 错误时是否使用回退选项，默认true
 * @returns {Object} { instanceTypes, loading, error, refresh }
 */

export const useHyperPodInstanceTypes = (options = {}) => {
  const { autoFetch = true } = options;

  const [instanceTypes, setInstanceTypes] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const fetchInstanceTypes = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const types = await getHyperPodInstanceTypes();
      setInstanceTypes(types);
    } catch (err) {
      console.error('Error in useHyperPodInstanceTypes:', err);
      setError(err);

      // 不再使用 fallback,错误时返回空列表
      // 用户可以通过刷新按钮重新获取
      setInstanceTypes([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (autoFetch) {
      fetchInstanceTypes();
    }
  }, [autoFetch, fetchInstanceTypes]);

  return {
    instanceTypes,
    loading,
    error,
    refresh: fetchInstanceTypes
  };
};
