/**
 * Instance Group 工具函数
 *
 * 统一处理 describe-cluster 返回的 InstanceGroup 到 update-cluster 所需格式的转换。
 * 使用白名单方式，只保留 update-cluster API 允许的字段。
 */

const { instanceTypes: efaOnlyInstanceTypes = [] } = require('../../config/efa-only-instance-types.json');

const EFA_ONLY_INSTANCE_TYPES = new Set(efaOnlyInstanceTypes);

const ALLOWED_INSTANCE_GROUP_FIELDS = [
  'InstanceCount', 'MinInstanceCount', 'InstanceGroupName', 'InstanceType', 'LifeCycleConfig',
  'ExecutionRole', 'ThreadsPerCore', 'InstanceStorageConfigs',
  'OnStartDeepHealthChecks', 'TrainingPlanArn', 'OverrideVpcConfig',
  'ScheduledUpdateConfig', 'ImageId', 'ImageReleaseVersion', 'CapacityRequirements',
  // update-cluster 不带 AutoPatchConfig 就等于关闭自动安全补丁，扩缩容时必须原样带上
  'AutoPatchConfig', 'KubernetesConfig', 'InstanceRequirements',
  // 更新已有 IG 时必须保留其 NetworkInterface desired configuration。
  // 修改该字段不会原地转换运行节点的 ENI，实际生效仍需重建节点和 customer ENI。
  'NetworkInterface'
];

// 这三个字段在 describe-cluster 里分 Current / Desired 两份，结构和 update-cluster 接受的不同。
const FROM_DETAILS = {
  AutoPatchConfig: ({ CurrentPatchSchedule, DesiredPatchSchedule, ...config }) => {
    const nextPatchDate = (DesiredPatchSchedule ?? CurrentPatchSchedule)?.NextPatchDate;
    // 用户可能推迟过补丁日期，要带上；已经过去的日期不能再提交
    return new Date(nextPatchDate) > new Date() ? { ...config, PatchSchedule: { NextPatchDate: nextPatchDate } } : config;
  },
  KubernetesConfig: ({ CurrentLabels, DesiredLabels, CurrentTaints, DesiredTaints }) => ({
    Labels: DesiredLabels ?? CurrentLabels,
    Taints: DesiredTaints ?? CurrentTaints,
  }),
  InstanceRequirements: ({ CurrentInstanceTypes, DesiredInstanceTypes }) => ({
    InstanceTypes: DesiredInstanceTypes ?? CurrentInstanceTypes,
  }),
};

/**
 * 将 describe-cluster 返回的 InstanceGroup 清理为 update-cluster 接受的格式
 * - 使用白名单过滤字段
 * - 将 TargetCount 映射为 InstanceCount
 * - 将 FROM_DETAILS 里的字段转换成 update-cluster 的结构
 */
function cleanInstanceGroupForUpdate(instanceGroup) {
  const cleaned = {};

  ALLOWED_INSTANCE_GROUP_FIELDS.forEach(field => {
    if (field === 'InstanceCount') {
      // describe-cluster 返回 TargetCount，update-cluster 需要 InstanceCount
      cleaned.InstanceCount = instanceGroup.TargetCount ?? instanceGroup.InstanceCount;
    } else if (field === 'MinInstanceCount') {
      // describe-cluster 返回 MinCount，update-cluster 需要 MinInstanceCount
      const minInstanceCount = instanceGroup.MinCount ?? instanceGroup.MinInstanceCount;
      if (minInstanceCount !== undefined) {
        cleaned.MinInstanceCount = minInstanceCount;
      }
    } else if (field === 'ImageId') {
      // 扩缩容必须保留 desired AMI；describe-cluster 不返回同名 ImageId 字段
      const imageId = instanceGroup.DesiredImageId ?? instanceGroup.ImageId ?? instanceGroup.CurrentImageId;
      if (imageId !== undefined) {
        cleaned.ImageId = imageId;
      }
    } else if (field === 'ImageReleaseVersion') {
      const imageReleaseVersion =
        instanceGroup.DesiredImageReleaseVersion ?? instanceGroup.ImageReleaseVersion;
      if (imageReleaseVersion !== undefined) {
        cleaned.ImageReleaseVersion = imageReleaseVersion;
      }
    } else if (Object.hasOwn(instanceGroup, field)) {
      cleaned[field] = FROM_DETAILS[field] ? FROM_DETAILS[field](instanceGroup[field]) : instanceGroup[field];
    }
  });

  return cleaned;
}

function isEfaOnlySupportedInstanceType(instanceType) {
  return typeof instanceType === 'string' && EFA_ONLY_INSTANCE_TYPES.has(instanceType);
}

module.exports = {
  cleanInstanceGroupForUpdate,
  isEfaOnlySupportedInstanceType,
  ALLOWED_INSTANCE_GROUP_FIELDS
};
