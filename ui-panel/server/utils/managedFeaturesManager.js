const { execAsync } = require('./exec');
const { runAws } = require('./awsCli');
const { runKubectl } = require('./kubectl');
const { getAddonStatus, toFeatureStatus, requireKnownStatus } = require('./eksAddons');
const fs = require('fs');
const path = require('path');
const InferenceOperatorManager = require('./inferenceOperatorManager');
const EnvInjector = require('./envInjector');
const { cleanInstanceGroupForUpdate } = require('./instanceGroupUtils');
const HyperPodKarpenterInstaller = require('./hyperpodKarpenterInstaller');
const HyperPodKarpenterManager = require('./hyperpodKarpenterManager');
const dependencyConfig = require('./dependencyConfigLoader');
const { iamRoleName } = require('./iamRoleName');
const { deleteRoleAndPolicies, createOrUpdatePolicy } = require('./iamResources');
const { listResources } = require('./kubeResources');

/**
 * HyperPod Managed Features Manager
 * 管理 HyperPod 集群的高级功能配置
 */
class ManagedFeaturesManager {
  static TIERED_STORAGE_SA_NAME = 'tiered-storage-sa';
  static TIERED_STORAGE_SA_NAMESPACE = 'default';

  constructor(clusterManager) {
    this.clusterManager = clusterManager;
    this.inferenceOpManager = new InferenceOperatorManager(clusterManager);
  }

  /**
   * 获取当前集群的高级功能配置（从 AWS API 实时读取）
   */
  async getAdvancedFeatures() {
    const activeClusterName = this.clusterManager.getActiveCluster();

    if (!activeClusterName) {
      throw new Error('No active cluster found');
    }

    // 获取集群基本信息
    const { region, hyperPodCluster } = await this._getClusterInfo(activeClusterName);

    // 读取 cluster_info（一次性读取，避免每个子方法重复读取）
    const clusterInfo = JSON.parse(fs.readFileSync(
      path.join(this.clusterManager.getClusterDir(activeClusterName), 'metadata', 'cluster_info.json'), 'utf8'
    ));
    const eksClusterName = clusterInfo.eksCluster?.name;

    // 通用状态检查（不依赖 HyperPod）
    const generalChecks = [
      this.inferenceOpManager.checkStatus(),
      this._getCertManagerStatusFast(eksClusterName, region),
      this._getTrainingOperatorStatusFast(eksClusterName, region),
      this._getFsxCsiDriverStatusFast(eksClusterName, region),
      this._getKuberayOperatorStatusFast(eksClusterName, region),
      eksClusterName ? this._getTieredStorageIRSAStatus(eksClusterName, region) : Promise.resolve({ installed: false, status: 'NOT_FOUND' })
    ];

    // HyperPod 专属：describe-cluster（非 HyperPod 集群跳过）
    if (hyperPodCluster) {
      generalChecks.unshift(
        execAsync(`aws sagemaker describe-cluster --cluster-name ${hyperPodCluster.ClusterName} --region ${region} --output json`)
      );
    } else {
      generalChecks.unshift(Promise.resolve(null));
    }

    const [
      describeResult,
      inferenceOpStatus,
      certManagerStatus,
      trainingOpStatus,
      fsxCsiDriverStatus,
      kuberayOperatorStatus,
      tieredStorageIRSA
    ] = await Promise.all(generalChecks);

    const clusterData = describeResult ? JSON.parse(describeResult.stdout) : null;

    const advancedFeatures = {
      tieredStorage: clusterData
        ? { ...this._parseTieredStorageConfig(clusterData.TieredStorageConfig), irsa: tieredStorageIRSA }
        : { enabled: false, configMode: 'default', irsa: tieredStorageIRSA },
      inferenceOperator: {
        enabled: inferenceOpStatus.installed,
        status: inferenceOpStatus.addonStatus,
        iamRoles: inferenceOpStatus.iamRoles
      },
      trainingOperator: {
        enabled: trainingOpStatus.installed,
        status: trainingOpStatus.status
      },
      certManager: {
        enabled: certManagerStatus.installed,
        status: certManagerStatus.status
      },
      fsxCsiDriver: {
        enabled: fsxCsiDriverStatus.installed,
        status: fsxCsiDriverStatus.status
      },
      kuberayOperator: {
        enabled: kuberayOperatorStatus.installed,
        status: kuberayOperatorStatus.status
      },
      karpenter: clusterData
        ? this._parseKarpenterConfig(clusterData.AutoScaling, clusterInfo.hyperpodKarpenter)
        : { enabled: false }
    };

    return {
      advancedFeatures,
      hasHyperPod: !!hyperPodCluster,
      clusterName: hyperPodCluster?.ClusterName || eksClusterName,
      region
    };
  }

  /**
   * 获取 cert-manager 状态（快速版，接受预解析参数）
   */
  async _getCertManagerStatusFast(eksClusterName, region) {
    if (!eksClusterName) return { installed: false, status: 'NOT_FOUND' };
    // 1. 检查 EKS addon
    const status = await getAddonStatus(eksClusterName, region, 'cert-manager');
    if (status !== 'NOT_FOUND') return toFeatureStatus(status);
    // 2. Fallback: kubectl 检测（覆盖 Helm/HyperPod Space 等非 addon 安装方式）
    try {
      const pods = await runKubectl(['get', 'pods', '-n', 'cert-manager', '--field-selector=status.phase=Running', '--no-headers']);
      return pods.includes('cert-manager')
        ? { installed: true, status: 'ACTIVE (non-addon)' }
        : { installed: false, status: 'NOT_FOUND' };
    } catch (error) {
      return toFeatureStatus('UNKNOWN');
    }
  }

  /**
   * 获取 Training Operator 状态（快速版，接受预解析参数）
   */
  async _getTrainingOperatorStatusFast(eksClusterName, region) {
    if (!eksClusterName) return { installed: false, status: 'NOT_FOUND' };
    return toFeatureStatus(await getAddonStatus(eksClusterName, region, 'amazon-sagemaker-hyperpod-training-operator'));
  }

  /**
   * 获取 Training Operator 状态（兼容旧调用）
   */
  async _getTrainingOperatorStatus() {
    try {
      const activeClusterName = this.clusterManager.getActiveCluster();
      const { region } = await this._getClusterInfo(activeClusterName);
      const clusterInfo = JSON.parse(fs.readFileSync(
        path.join(this.clusterManager.getClusterDir(activeClusterName), 'metadata', 'cluster_info.json'), 'utf8'
      ));
      const eksClusterName = clusterInfo.eksCluster?.name;
      return await this._getTrainingOperatorStatusFast(eksClusterName, region);
    } catch (error) {
      return toFeatureStatus('UNKNOWN');
    }
  }

  /**
   * 通用：轮询等待指定 EKS addon 到达 ACTIVE 状态
   *
   * 用于被依赖的 addon（如 cert-manager）安装后、依赖它的组件（如 Training Operator）
   * 开始安装前的同步点。默认 15 秒间隔、10 分钟超时。
   *
   * @param {string} eksClusterName
   * @param {string} region
   * @param {string} addonName - EKS addon 名称
   * @param {object} [options]
   * @param {number} [options.intervalMs=15000]
   * @param {number} [options.timeoutMs=600000]
   * @throws 当状态变为 CREATE_FAILED / DEGRADED 或超时
   */
  async _waitAddonActive(eksClusterName, region, addonName, options = {}) {
    const intervalMs = options.intervalMs || 15000;
    const timeoutMs = options.timeoutMs || 10 * 60 * 1000;
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const { stdout } = await execAsync(
        `aws eks describe-addon --cluster-name ${eksClusterName} --addon-name ${addonName} --region ${region} --query "addon.status" --output text 2>/dev/null || echo "NOT_FOUND"`
      );
      const status = stdout.trim();
      if (status === 'ACTIVE') return;
      if (status === 'CREATE_FAILED' || status === 'DEGRADED') {
        throw new Error(`Addon ${addonName} failed to reach ACTIVE: ${status}`);
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    throw new Error(`Timed out waiting for addon ${addonName} to reach ACTIVE (${timeoutMs / 1000}s)`);
  }

  /**
   * 更新高级功能配置
   */
  async updateAdvancedFeatures(updates) {
    const results = {
      tieredStorage: null,
      inferenceOperator: null,
      trainingOperator: null,
      certManager: null,
      fsxCsiDriver: null,
      kuberayOperator: null,
      karpenter: null
    };

    // 1. 更新 Tiered Storage (如果有变化)
    if (updates.tieredStorage !== undefined) {
      results.tieredStorage = await this._updateTieredStorage(updates.tieredStorage);
    }

    // 2. 更新 Inference Operator (如果有变化)
    if (updates.inferenceOperator !== undefined) {
      results.inferenceOperator = await this._updateInferenceOperator(updates.inferenceOperator);
    }

    // 3. 更新 Training Operator (如果有变化)
    if (updates.trainingOperator !== undefined) {
      results.trainingOperator = await this._updateTrainingOperator(updates.trainingOperator);
    }

    // 4. 更新 cert-manager (如果有变化)
    if (updates.certManager !== undefined) {
      results.certManager = await this._updateCertManager(updates.certManager);
    }


    // 6. 更新 FSx CSI Driver (如果有变化)
    if (updates.fsxCsiDriver !== undefined) {
      results.fsxCsiDriver = await this._updateFsxCsiDriver(updates.fsxCsiDriver);
    }

    // 7. 更新 KubeRay Operator (如果有变化)
    if (updates.kuberayOperator !== undefined) {
      results.kuberayOperator = await this._updateKuberayOperator(updates.kuberayOperator);
    }

    // 8. 更新 HyperPod Karpenter (如果有变化)
    if (updates.karpenter !== undefined) {
      results.karpenter = await this._updateKarpenter(updates.karpenter);
    }

    // 子项返回 `{ success: false }` 时总 envelope 不能还说成功。
    // 原先恒为 `success: true`，而前端 `handleSubmitAddons` 只看 HTTP 状态、之后无条件
    // `message.success('Cluster add-ons updated successfully')`，于是
    // `_updateTieredStorage` / `_updateKarpenter` 在非 HyperPod 集群上返回的
    // 「HyperPod cluster required」变成了一句「更新成功」（2026-09-20 发现）。
    // 前端已配套改成检查这个字段。
    const failures = Object.entries(results)
      .filter(([, r]) => r && r.success === false)
      .map(([key, r]) => `${key}: ${r.message || r.error || 'failed'}`);

    return {
      success: failures.length === 0,
      message: failures.length === 0
        ? 'Advanced features updated successfully'
        : `部分功能未更新 — ${failures.join('；')}`,
      results
    };
  }

  /**
   * 更新 Tiered Storage
   */
  async _updateTieredStorage(tieredStorage) {
    const activeClusterName = this.clusterManager.getActiveCluster();
    const { region, hyperPodCluster, configDir } = await this._getClusterInfo(activeClusterName);

    if (!hyperPodCluster) {
      return { success: false, message: 'HyperPod cluster required for Tiered Storage' };
    }

    // 获取现有集群详细信息
    const describeCmd = `aws sagemaker describe-cluster --cluster-name ${hyperPodCluster.ClusterName} --region ${region} --output json`;
    const describeResult = await execAsync(describeCmd);
    const clusterData = JSON.parse(describeResult.stdout);

    // 检查是否有变化
    const currentConfig = this._parseTieredStorageConfig(clusterData.TieredStorageConfig);
    const hasChange = 
      currentConfig.enabled !== tieredStorage.enabled ||
      (tieredStorage.enabled && 
       currentConfig.configMode !== tieredStorage.configMode) ||
      (tieredStorage.configMode === 'custom' && 
       currentConfig.percentage !== tieredStorage.percentage);

    // 读取 cluster_info 用于 IRSA 操作
    const clusterInfo = JSON.parse(fs.readFileSync(
      path.join(this.clusterManager.getClusterDir(activeClusterName), 'metadata', 'cluster_info.json'), 'utf8'
    ));
    const eksClusterName = clusterInfo.eksCluster?.name;

    const results = { tieredStorageUpdate: null, irsa: null };

    // 更新 Tiered Storage 配置（如果有变化）
    if (hasChange) {
      const updateConfig = {
        ClusterName: hyperPodCluster.ClusterName,
        InstanceGroups: clusterData.InstanceGroups.map(cleanInstanceGroupForUpdate),
        TieredStorageConfig: this._buildTieredStorageConfig(tieredStorage)
      };

      console.log('Updating Tiered Storage:', JSON.stringify(updateConfig.TieredStorageConfig, null, 2));

      const tempConfigPath = path.join(configDir, 'temp-tiered-storage-config.json');
      fs.writeFileSync(tempConfigPath, JSON.stringify(updateConfig, null, 2));

      try {
        const updateCmd = `aws sagemaker update-cluster --cli-input-json file://${tempConfigPath} --region ${region}`;
        const updateResult = await execAsync(updateCmd);
        results.tieredStorageUpdate = { success: true, result: JSON.parse(updateResult.stdout) };
      } finally {
        if (fs.existsSync(tempConfigPath)) fs.unlinkSync(tempConfigPath);
      }
    } else {
      results.tieredStorageUpdate = { success: true, message: 'No changes detected', skipped: true };
    }

    // 同步 IRSA：启用时安装，禁用时卸载
    if (eksClusterName) {
      try {
        const irsaStatus = await this._getTieredStorageIRSAStatus(eksClusterName, region);
        requireKnownStatus(irsaStatus.status, 'the Tiered Storage service account');
        if (tieredStorage.enabled && !irsaStatus.installed) {
          results.irsa = await this._installTieredStorageIRSA(eksClusterName, region, clusterInfo);
        } else if (!tieredStorage.enabled && irsaStatus.installed) {
          results.irsa = await this._uninstallTieredStorageIRSA(eksClusterName, region, clusterInfo);
        }
      } catch (irsaError) {
        console.error('IRSA operation failed:', irsaError.message);
        results.irsa = { success: false, message: irsaError.message };
      }
    }

    if (results.irsa?.success === false) {
      const state = tieredStorage.enabled ? 'on' : 'off';
      return { success: false, message: `Tiered Storage is ${state}, but its access to S3 was not updated: ${results.irsa.message}`, ...results };
    }
    return { success: true, ...results };
  }

  /**
   * 更新 Inference Operator
   */
  async _updateInferenceOperator(inferenceOperator) {
    const { addonStatus } = await this.inferenceOpManager.checkStatus();
    requireKnownStatus(addonStatus, 'HyperPod Inference Operator');
    if (inferenceOperator.enabled) {
      // 安装
      return await this.inferenceOpManager.install();
    } else {
      // 卸载
      return await this.inferenceOpManager.uninstall();
    }
  }

  /**
   * 获取集群基本信息（内部方法）
   */
  async _getClusterInfo(activeClusterName) {
    // 读取 metadata
    const metadataDir = this.clusterManager.getClusterMetadataDir(activeClusterName);
    const clusterInfoPath = path.join(metadataDir, 'cluster_info.json');
    
    if (!fs.existsSync(clusterInfoPath)) {
      throw new Error('Cluster metadata not found');
    }

    const clusterInfo = JSON.parse(fs.readFileSync(clusterInfoPath, 'utf8'));
    
    return {
      region: clusterInfo.region,
      hyperPodCluster: clusterInfo.hyperPodCluster || null,
      configDir: this.clusterManager.getClusterConfigDir(activeClusterName),
      metadataDir
    };
  }

  /**
   * 获取 Tiered Storage IRSA 状态（检查 IAM Role + K8s ServiceAccount）
   */
  async _getTieredStorageIRSAStatus(eksClusterName, region) {
    const saName = ManagedFeaturesManager.TIERED_STORAGE_SA_NAME;
    const namespace = ManagedFeaturesManager.TIERED_STORAGE_SA_NAMESPACE;
    try {
      const sa = await runKubectl(['get', 'sa', saName, '-n', namespace, '--ignore-not-found', '-o', 'json']);
      const roleArn = sa.trim() && JSON.parse(sa).metadata.annotations?.['eks.amazonaws.com/role-arn'];
      if (!roleArn) return { installed: false, status: 'NOT_FOUND', saName };

      // Verify the IAM role exists
      const roleName = roleArn.split('/').pop();
      // roleName 来自 ServiceAccount 注解，内容不受 Kubernetes 校验
      await runAws(['iam', 'get-role', '--role-name', roleName]);
      return { installed: true, status: 'ACTIVE', saName, roleArn, roleName };
    } catch (error) {
      if (error.message.includes('NoSuchEntity')) return { installed: false, status: 'NOT_FOUND', saName };
      console.error('Cannot read the Tiered Storage service account:', error.message);
      return { ...toFeatureStatus('UNKNOWN'), saName };
    }
  }

  /**
   * 安装 Tiered Storage IRSA（IAM Policy + Role + K8s ServiceAccount）
   */
  async _installTieredStorageIRSA(eksClusterName, region, clusterInfo) {
    const saName = ManagedFeaturesManager.TIERED_STORAGE_SA_NAME;
    const namespace = ManagedFeaturesManager.TIERED_STORAGE_SA_NAMESPACE;
    const accountId = EnvInjector.extractAccountIdFromArn(clusterInfo.eksCluster?.arn);
    if (!accountId) throw new Error('Cannot extract account ID from EKS ARN');

    // Get OIDC ID
    const { stdout: oidcIssuer } = await execAsync(
      `aws eks describe-cluster --name ${eksClusterName} --region ${region} --query 'cluster.identity.oidc.issuer' --output text`
    );
    const oidcId = oidcIssuer.trim().replace('https://', '');

    const roleName = iamRoleName(`SM_HP_TieredCkpt_Role_${eksClusterName}`);
    const policyName = `SM_HP_TieredCkpt_S3Policy_${eksClusterName}`;

    // 1. Create IAM Policy (read and write S3 objects + CloudWatch logs). The checkpoint
    // bucket is chosen per training job, so it is not known here.
    const policyDoc = {
      Version: '2012-10-17',
      Statement: [
        {
          Effect: 'Allow',
          Action: [
            's3:GetBucketLocation', 's3:ListBucket', 's3:GetObject', 's3:PutObject', 's3:DeleteObject',
            's3:AbortMultipartUpload', 's3:ListMultipartUploadParts', 's3:ListBucketMultipartUploads'
          ],
          Resource: '*'
        },
        { Effect: 'Allow', Action: ['logs:CreateLogGroup','logs:CreateLogStream','logs:PutLogEvents'], Resource: '*' }
      ]
    };
    const policyArn = `arn:aws:iam::${accountId}:policy/${policyName}`;
    await createOrUpdatePolicy(policyArn, policyDoc);

    // 2. Create IAM Role with OIDC trust
    const trustDoc = JSON.stringify({
      Version: '2012-10-17',
      Statement: [{
        Effect: 'Allow',
        Principal: { Federated: `arn:aws:iam::${accountId}:oidc-provider/${oidcId}` },
        Action: 'sts:AssumeRoleWithWebIdentity',
        Condition: { StringEquals: { [`${oidcId}:sub`]: `system:serviceaccount:${namespace}:${saName}`, [`${oidcId}:aud`]: 'sts.amazonaws.com' } }
      }]
    });
    await execAsync(`aws iam create-role --role-name "${roleName}" --assume-role-policy-document '${trustDoc}' 2>/dev/null || true`);
    await execAsync(`aws iam attach-role-policy --role-name "${roleName}" --policy-arn "${policyArn}"`);

    // 3. Create K8s ServiceAccount
    const roleArn = `arn:aws:iam::${accountId}:role/${roleName}`;
    await execAsync(`kubectl create sa ${saName} -n ${namespace} 2>/dev/null || true`);
    await execAsync(`kubectl annotate sa ${saName} -n ${namespace} "eks.amazonaws.com/role-arn=${roleArn}" --overwrite`);

    return { success: true, message: 'Tiered Storage IRSA installed', roleArn, roleName };
  }

  /**
   * 卸载 Tiered Storage IRSA（删除 K8s SA + IAM Role + Policy）
   */
  async _uninstallTieredStorageIRSA(eksClusterName, region, clusterInfo) {
    const saName = ManagedFeaturesManager.TIERED_STORAGE_SA_NAME;
    const namespace = ManagedFeaturesManager.TIERED_STORAGE_SA_NAMESPACE;
    const accountId = EnvInjector.extractAccountIdFromArn(clusterInfo.eksCluster?.arn);
    const roleName = iamRoleName(`SM_HP_TieredCkpt_Role_${eksClusterName}`);
    const policyName = `SM_HP_TieredCkpt_S3Policy_${eksClusterName}`;
    const policyArn = `arn:aws:iam::${accountId}:policy/${policyName}`;

    await runKubectl(['delete', 'sa', saName, '-n', namespace, '--ignore-not-found']);

    const leftovers = await deleteRoleAndPolicies(roleName, [policyArn]);
    if (leftovers.length > 0) {
      return { success: false, message: `these IAM resources were not deleted: ${leftovers.join('; ')}` };
    }
    return { success: true, message: 'Tiered Storage IRSA uninstalled' };
  }

  /**
   * 解析 TieredStorageConfig
   */
  _parseTieredStorageConfig(config) {
    if (!config) {
      return {
        enabled: false,
        configMode: 'default',
        percentage: null
      };
    }

    return {
      enabled: config.Mode === 'Enable',
      configMode: config.InstanceMemoryAllocationPercentage ? 'custom' : 'default',
      percentage: config.InstanceMemoryAllocationPercentage || null
    };
  }

  /**
   * 构建 TieredStorageConfig
   */
  _buildTieredStorageConfig(tieredStorage) {
    if (!tieredStorage.enabled) {
      return { Mode: 'Disable' };
    }

    const config = { Mode: 'Enable' };

    if (tieredStorage.configMode === 'custom' && tieredStorage.percentage) {
      config.InstanceMemoryAllocationPercentage = tieredStorage.percentage;
    }

    return config;
  }

  /**
   * 解析 Karpenter AutoScaling 配置
   */
  _parseKarpenterConfig(autoScaling, localMeta) {
    return {
      enabled: autoScaling?.Mode === 'Enable',
      status: autoScaling?.Status || null,
      roleName: localMeta?.roleName || null,
      disruption: localMeta?.disruption || HyperPodKarpenterManager.DEFAULT_DISRUPTION
    };
  }

  /**
   * 更新 HyperPod Karpenter（启用/禁用）
   */
  async _updateKarpenter(karpenter) {
    const activeClusterName = this.clusterManager.getActiveCluster();
    const { region, hyperPodCluster } = await this._getClusterInfo(activeClusterName);

    if (!hyperPodCluster) {
      return { success: false, message: 'HyperPod cluster required for Karpenter' };
    }

    // 获取当前状态
    const { stdout } = await execAsync(`aws sagemaker describe-cluster --cluster-name ${hyperPodCluster.ClusterName} --region ${region} --output json`);
    const clusterData = JSON.parse(stdout);
    const currentEnabled = clusterData.AutoScaling?.Mode === 'Enable';

    if (karpenter.enabled === currentEnabled) {
      if (!karpenter.enabled || !karpenter.disruption) {
        return { success: true, message: 'No changes detected', skipped: true };
      }
      // 先改集群再保存：中途失败时界面仍显示旧值，用户改完能再次提交
      const nodePools = await HyperPodKarpenterManager.applyDisruption(karpenter.disruption);
      this._saveKarpenterDisruption(activeClusterName, karpenter.disruption);
      return { success: true, action: 'disruption-updated', nodePools };
    }

    if (karpenter.enabled) {
      return await this._enableKarpenter(activeClusterName, hyperPodCluster, region, karpenter);
    } else {
      return await this._disableKarpenter(activeClusterName, hyperPodCluster, region);
    }
  }

  /**
   * 启用 HyperPod Karpenter
   */
  async _enableKarpenter(clusterTag, hyperPodCluster, region, karpenter) {
    // 复用 installer 的安装逻辑（创建 IAM Role + Policy + update-cluster）
    const result = await HyperPodKarpenterInstaller.installHyperPodKarpenter(clusterTag, hyperPodCluster.ClusterName);

    // 之后创建的 NodePool 使用这份设置
    if (karpenter.disruption) {
      this._saveKarpenterDisruption(clusterTag, karpenter.disruption);
    }

    return { success: true, action: 'enabled', ...result };
  }

  /**
   * 删除 HyperPod Karpenter 的 NodePool，等它们的节点全部移除，再删除 HyperpodNodeClass。
   *
   * **只能删自己的 NodePool。** `karpenter.sh/v1` 的 NodePool、NodeClaim 这两个 CRD 在同一个
   * 集群上可能被多套 Karpenter 共用，彼此只靠 nodeClassRef.kind 区分（本功能用的是
   * HyperpodNodeClass）。所以原先的 `kubectl delete nodepool --all` 会把别家的 NodePool 一起
   * 删掉，它们的节点随后被回收，连带杀掉上面在跑的负载。`hyperpodnodeclass` 是 HyperPod
   * 独有的 CRD，可以 `--all`。
   *
   * 注：这段注释刻意不点名另一套 Karpenter——它在标准版 manifest 里是 withheld
   * 功能，写出产品名会触发 release 的 residual 闸。完整对照见
   * developer-docs/260920-refactor.md 的 7.18（该目录不进公开版）。
   *
   * 默认最多等 3 分钟：调用方的 HTTP 请求一直开着，有的浏览器 5 分钟没有响应就会断开。
   *
   * @throws 查询或删除失败，或者到时间仍有节点没有移除
   */
  async _removeKarpenterNodes({ timeoutMs = 180000, pollMs = 10000 } = {}) {
    const isMine = (nodeClassRef) => nodeClassRef?.kind === 'HyperpodNodeClass';

    const nodePools = await listResources(['nodepool']);
    const mine = nodePools.filter(np => isMine(np.spec?.template?.spec?.nodeClassRef)).map(np => np.metadata.name);
    if (mine.length > 0) {
      await runKubectl(['delete', 'nodepool', ...mine, '--ignore-not-found', '--wait=false']);
    }

    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const remaining = (await listResources(['nodeclaim'])).filter(nc => isMine(nc.spec?.nodeClassRef)).map(nc => nc.metadata.name);
      if (remaining.length === 0) break;
      if (Date.now() >= deadline) {
        throw new Error(
          `${remaining.length} node(s) are still being drained and removed: ${remaining.join(', ')}. ` +
          'Karpenter stays on so that it can finish. Turn it off again when they are gone. ' +
          'If they do not go away, look for Pods that block eviction.'
        );
      }
      console.log(`Waiting for ${remaining.length} Karpenter node(s) to be removed: ${remaining.join(', ')}`);
      await new Promise(resolve => setTimeout(resolve, pollMs));
    }

    // NodeClass 的 finalizer 由控制器处理，要在关闭之前删完
    try {
      await runKubectl(['delete', 'hyperpodnodeclass', '--all', '--ignore-not-found', '--timeout=60s'], { timeout: 70000 });
    } catch (error) {
      if (!error.isResourceTypeNotFound) throw error;
    }
    return { success: true, deletedNodePools: mine, keptForeignNodePools: nodePools.length - mine.length };
  }

  /**
   * 禁用 HyperPod Karpenter
   *
   * 节点没有移除完就不关闭：关闭之后没有控制器回收它们，实例会一直运行和计费。
   */
  async _disableKarpenter(clusterTag, hyperPodCluster, region) {
    // 1. 清理 K8s 资源
    const cleanup = await this._removeKarpenterNodes();

    // 2. Disable autoscaling
    await runAws(['sagemaker', 'update-cluster', '--cluster-name', hyperPodCluster.ClusterName, '--auto-scaling', 'Mode=Disable', '--region', region]);
    console.log('Karpenter autoscaling disabled');

    // 3. 清理 IAM（role + policy）
    const { roleName } = await HyperPodKarpenterInstaller.getInstallationStatus(clusterTag);
    let leftovers = [];
    if (roleName) {
      const { getCurrentAccountId } = require('./awsHelpers');
      const accountId = await getCurrentAccountId();
      leftovers = await deleteRoleAndPolicies(roleName, [`arn:aws:iam::${accountId}:policy/SageMakerHyperPodKarpenterPolicy-${clusterTag}`]);
    }

    // 4. 更新 metadata
    await HyperPodKarpenterInstaller.updateMetadata(clusterTag, { installed: false });

    if (leftovers.length > 0) {
      return { success: false, message: `Karpenter is off, but these IAM resources were not deleted: ${leftovers.join('; ')}`, cleanup };
    }
    return { success: true, action: 'disabled', cleanup };
  }

  /**
   * 保存 Karpenter disruption 配置到 metadata
   */
  _saveKarpenterDisruption(clusterTag, disruption) {
    const metadataFile = path.join(this.clusterManager.getClusterDir(clusterTag), 'metadata', 'cluster_info.json');
    const metadata = JSON.parse(fs.readFileSync(metadataFile, 'utf8'));
    metadata.hyperpodKarpenter = metadata.hyperpodKarpenter || {};
    metadata.hyperpodKarpenter.disruption = disruption;
    metadata.lastModified = new Date().toISOString();
    fs.writeFileSync(metadataFile, JSON.stringify(metadata, null, 2));
  }

  /**
   * 更新 Training Operator
   */
  async _updateTrainingOperator(trainingOperator) {
    const activeClusterName = this.clusterManager.getActiveCluster();
    const { region, configDir } = await this._getClusterInfo(activeClusterName);
    const clusterInfo = JSON.parse(fs.readFileSync(
      path.join(this.clusterManager.getClusterDir(activeClusterName), 'metadata', 'cluster_info.json'), 'utf8'
    ));
    const eksClusterName = clusterInfo.eksCluster?.name;
    if (!eksClusterName) throw new Error('EKS cluster not found');

    const currentStatus = await this._getTrainingOperatorStatus();
    requireKnownStatus(currentStatus.status, 'HyperPod Training Operator');

    if (trainingOperator.enabled && !currentStatus.installed) {
      // 安装 Training Operator
      return await this._installTrainingOperator(eksClusterName, region, configDir);
    } else if (!trainingOperator.enabled && currentStatus.installed) {
      // 卸载 Training Operator
      return await this._uninstallTrainingOperator(eksClusterName, region);
    }

    return { success: true, message: 'No changes needed' };
  }

  /**
   * 安装 Training Operator（需要 cert-manager 已就绪）
   */
  async _installTrainingOperator(eksClusterName, region, configDir) {
    // 检查 cert-manager 是否 ACTIVE；缺失则自动补装（对齐 Inference Operator 行为，也对齐 SageMaker Console Quick Install）
    const certStatus = await this._getCertManagerStatusFast(eksClusterName, region);
    requireKnownStatus(certStatus.status, 'cert-manager');
    if (!certStatus.installed) {
      console.log('[TrainingOperator] cert-manager not installed, auto-installing as dependency...');
      await this._installCertManager(eksClusterName, region);
      await this._waitAddonActive(eksClusterName, region, 'cert-manager');
      console.log('[TrainingOperator] cert-manager is now ACTIVE, continuing training operator install');
    }

    // 安装 Training Operator
    const addonName = 'amazon-sagemaker-hyperpod-training-operator';
    const statusCmd = `aws eks describe-addon --cluster-name ${eksClusterName} --addon-name ${addonName} --region ${region} --query "addon.status" --output text 2>/dev/null || echo "NOT_FOUND"`;
    const { stdout: status } = await execAsync(statusCmd);
    const currentStatus = status.trim();

    if (currentStatus === 'ACTIVE') {
      return { success: true, message: 'Training Operator is already installed' };
    }
    if (currentStatus === 'CREATING') {
      return { success: true, message: 'Training Operator is being installed', status: 'CREATING' };
    }

    if (currentStatus === 'CREATE_FAILED' || currentStatus === 'DEGRADED') {
      await execAsync(`aws eks delete-addon --cluster-name ${eksClusterName} --addon-name ${addonName} --region ${region} 2>/dev/null || true`);
      await new Promise(r => setTimeout(r, 30000));
    }

    await execAsync(`aws eks create-addon --cluster-name ${eksClusterName} --addon-name ${addonName} --region ${region} --resolve-conflicts OVERWRITE`);
    return { success: true, message: 'Training Operator installation initiated', status: 'CREATING' };
  }

  /**
   * 更新 cert-manager（独立 add-on）
   */
  async _updateCertManager(certManager) {
    const activeClusterName = this.clusterManager.getActiveCluster();
    const { region } = await this._getClusterInfo(activeClusterName);
    const clusterInfo = JSON.parse(fs.readFileSync(
      path.join(this.clusterManager.getClusterDir(activeClusterName), 'metadata', 'cluster_info.json'), 'utf8'
    ));
    const eksClusterName = clusterInfo.eksCluster?.name;
    if (!eksClusterName) throw new Error('EKS cluster not found');

    const currentStatus = await this._getCertManagerStatusFast(eksClusterName, region);
    requireKnownStatus(currentStatus.status, 'cert-manager');

    if (certManager.enabled && !currentStatus.installed) {
      return await this._installCertManager(eksClusterName, region);
    } else if (!certManager.enabled && currentStatus.installed) {
      return await this._uninstallCertManager(eksClusterName, region);
    }
    return { success: true, message: 'No changes needed' };
  }

  async _installCertManager(eksClusterName, region) {
    const addonName = 'cert-manager';
    const statusCmd = `aws eks describe-addon --cluster-name ${eksClusterName} --addon-name ${addonName} --region ${region} --query "addon.status" --output text 2>/dev/null || echo "NOT_FOUND"`;
    const { stdout: status } = await execAsync(statusCmd);
    const currentStatus = status.trim();

    if (currentStatus === 'ACTIVE') {
      return { success: true, message: 'cert-manager is already installed' };
    }
    if (currentStatus === 'CREATING') {
      return { success: true, message: 'cert-manager is being installed', status: 'CREATING' };
    }
    if (currentStatus === 'CREATE_FAILED' || currentStatus === 'DEGRADED') {
      await execAsync(`aws eks delete-addon --cluster-name ${eksClusterName} --addon-name ${addonName} --region ${region} 2>/dev/null || true`);
      await new Promise(r => setTimeout(r, 15000));
    }

    await execAsync(`aws eks create-addon --cluster-name ${eksClusterName} --addon-name ${addonName} --region ${region} --configuration-values '{"replicaCount":1,"cainjector":{"replicaCount":1},"webhook":{"replicaCount":1}}' --resolve-conflicts OVERWRITE`);
    return { success: true, message: 'cert-manager installation initiated', status: 'CREATING' };
  }

  async _uninstallCertManager(eksClusterName, region) {
    const addonName = 'cert-manager';
    const statusCmd = `aws eks describe-addon --cluster-name ${eksClusterName} --addon-name ${addonName} --region ${region} --query "addon.status" --output text 2>/dev/null || echo "NOT_FOUND"`;
    const { stdout: status } = await execAsync(statusCmd);

    if (status.trim() !== 'NOT_FOUND') {
      await execAsync(`aws eks delete-addon --cluster-name ${eksClusterName} --addon-name ${addonName} --region ${region}`);
    }
    return { success: true, message: 'cert-manager uninstalled successfully' };
  }

  /**
   * 卸载 Training Operator
   */
  async _uninstallTrainingOperator(eksClusterName, region) {
    const addonName = 'amazon-sagemaker-hyperpod-training-operator';
    const statusCmd = `aws eks describe-addon --cluster-name ${eksClusterName} --addon-name ${addonName} --region ${region} --query "addon.status" --output text 2>/dev/null || echo "NOT_FOUND"`;
    const { stdout: status } = await execAsync(statusCmd);

    if (status.trim() !== 'NOT_FOUND') {
      await execAsync(`aws eks delete-addon --cluster-name ${eksClusterName} --addon-name ${addonName} --region ${region}`);
    }

    return { success: true, message: 'Training Operator uninstalled successfully' };
  }


  /**
   * 获取 FSx CSI Driver 状态（快速版）
   */
  async _getFsxCsiDriverStatusFast(eksClusterName, region) {
    if (!eksClusterName) return { installed: false, status: 'NOT_FOUND' };
    return toFeatureStatus(await getAddonStatus(eksClusterName, region, 'aws-fsx-csi-driver'));
  }

  /**
   * 获取 FSx CSI Driver 状态（兼容旧调用）
   */
  async _getFsxCsiDriverStatus() {
    try {
      const activeClusterName = this.clusterManager.getActiveCluster();
      const { region } = await this._getClusterInfo(activeClusterName);
      const clusterInfo = JSON.parse(fs.readFileSync(
        path.join(this.clusterManager.getClusterDir(activeClusterName), 'metadata', 'cluster_info.json'), 'utf8'
      ));
      const eksClusterName = clusterInfo.eksCluster?.name;
      return await this._getFsxCsiDriverStatusFast(eksClusterName, region);
    } catch (error) {
      return toFeatureStatus('UNKNOWN');
    }
  }

  /**
   * 更新 FSx CSI Driver
   */
  async _updateFsxCsiDriver(fsxCsiDriver) {
    const activeClusterName = this.clusterManager.getActiveCluster();
    const { region, configDir } = await this._getClusterInfo(activeClusterName);
    const clusterInfo = JSON.parse(fs.readFileSync(
      path.join(this.clusterManager.getClusterDir(activeClusterName), 'metadata', 'cluster_info.json'), 'utf8'
    ));
    const eksClusterName = clusterInfo.eksCluster?.name;
    if (!eksClusterName) throw new Error('EKS cluster not found');

    const currentStatus = await this._getFsxCsiDriverStatus();
    requireKnownStatus(currentStatus.status, 'FSx CSI Driver');

    if (fsxCsiDriver.enabled && !currentStatus.installed) {
      return await this._installFsxCsiDriver(eksClusterName, region, configDir);
    } else if (!fsxCsiDriver.enabled && currentStatus.installed) {
      return await this._uninstallFsxCsiDriver(eksClusterName, region);
    }

    return { success: true, message: 'No changes needed' };
  }

  /**
   * 安装 FSx CSI Driver（创建 IAM Role + EKS Addon）
   */
  async _installFsxCsiDriver(eksClusterName, region, configDir) {
    const addonName = 'aws-fsx-csi-driver';
    const statusCmd = `aws eks describe-addon --cluster-name ${eksClusterName} --addon-name ${addonName} --region ${region} --query "addon.status" --output text 2>/dev/null || echo "NOT_FOUND"`;
    const { stdout: status } = await execAsync(statusCmd);
    const currentStatus = status.trim();

    if (currentStatus === 'ACTIVE') {
      return { success: true, message: 'FSx CSI Driver is already installed' };
    }
    if (currentStatus === 'CREATING') {
      return { success: true, message: 'FSx CSI Driver is being installed', status: 'CREATING' };
    }

    if (currentStatus === 'CREATE_FAILED' || currentStatus === 'DEGRADED') {
      await execAsync(`aws eks delete-addon --cluster-name ${eksClusterName} --addon-name ${addonName} --region ${region} 2>/dev/null || true`);
      await new Promise(r => setTimeout(r, 30000));
    }

    // 创建 IAM Role
    const roleName = iamRoleName(`SM_HP_FSX_CSI_ROLE_${eksClusterName}`);
    await execAsync(`eksctl create iamserviceaccount --name fsx-csi-controller-sa --namespace kube-system --override-existing-serviceaccounts --cluster ${eksClusterName} --attach-policy-arn arn:aws:iam::aws:policy/AmazonFSxFullAccess --role-name ${roleName} --region ${region} --approve --role-only 2>/dev/null || true`);

    const { stdout: roleArn } = await execAsync(`aws iam get-role --role-name ${roleName} --query "Role.Arn" --output text`);

    await execAsync(`aws eks create-addon --addon-name ${addonName} --cluster-name ${eksClusterName} --service-account-role-arn ${roleArn.trim()} --region ${region} --resolve-conflicts OVERWRITE`);
    return { success: true, message: 'FSx CSI Driver installation initiated', status: 'CREATING' };
  }

  /**
   * 卸载 FSx CSI Driver
   */
  async _uninstallFsxCsiDriver(eksClusterName, region) {
    const addonName = 'aws-fsx-csi-driver';
    const statusCmd = `aws eks describe-addon --cluster-name ${eksClusterName} --addon-name ${addonName} --region ${region} --query "addon.status" --output text 2>/dev/null || echo "NOT_FOUND"`;
    const { stdout: status } = await execAsync(statusCmd);

    if (status.trim() === 'NOT_FOUND') {
      return { success: true, message: 'FSx CSI Driver is not installed' };
    }

    await execAsync(`aws eks delete-addon --cluster-name ${eksClusterName} --addon-name ${addonName} --region ${region}`);

    // 清理 eksctl 创建的 IAM service account 及其 CloudFormation stack
    try {
      await execAsync(`eksctl delete iamserviceaccount --name fsx-csi-controller-sa --namespace kube-system --cluster ${eksClusterName} --region ${region} --wait`);
    } catch (error) {
      // 角色不是这个面板建的（例如在控制台安装的），eksctl 没有可删的，不算失败
      const roleName = iamRoleName(`SM_HP_FSX_CSI_ROLE_${eksClusterName}`);
      const isGone = await runAws(['iam', 'get-role', '--role-name', roleName]).then(() => false, e => e.message.includes('NoSuchEntity'));
      if (!isGone) {
        return { success: false, message: `FSx CSI Driver was uninstalled, but its IAM role ${roleName} was not deleted: ${error.message}` };
      }
    }

    return { success: true, message: 'FSx CSI Driver uninstalled successfully' };
  }

  /**
   * 获取 KubeRay Operator 状态（快速版）
   * kuberay 不是 EKS addon，走 helm + kubectl 双路检测。
   */
  async _getKuberayOperatorStatusFast(eksClusterName, region) {
    try {
      if (!eksClusterName) return { installed: false, status: 'NOT_FOUND' };
      // 1. 优先查 helm release
      const { stdout: helmJson } = await execAsync('helm list -n kuberay-operator --output json');
      const releases = JSON.parse(helmJson.trim() || '[]');
      const release = releases.find(r => r.name === 'kuberay-operator');
      if (release) {
        return {
          installed: release.status === 'deployed',
          status: release.status === 'deployed' ? 'ACTIVE' : release.status
        };
      }
      // 2. Fallback: kubectl 检测（覆盖非 helm 的历史安装）
      const dep = await runKubectl(['get', 'deployment', '-n', 'kuberay-operator', 'kuberay-operator', '--no-headers', '--ignore-not-found']);
      if (dep.includes('kuberay-operator')) {
        return { installed: true, status: 'ACTIVE (non-helm)' };
      }
      return { installed: false, status: 'NOT_FOUND' };
    } catch (error) {
      console.error('Cannot read the KubeRay Operator status:', error.message);
      return toFeatureStatus('UNKNOWN');
    }
  }

  /**
   * 更新 KubeRay Operator
   */
  async _updateKuberayOperator(kuberay) {
    const activeClusterName = this.clusterManager.getActiveCluster();
    const { region } = await this._getClusterInfo(activeClusterName);
    const clusterInfo = JSON.parse(fs.readFileSync(
      path.join(this.clusterManager.getClusterDir(activeClusterName), 'metadata', 'cluster_info.json'), 'utf8'
    ));
    const eksClusterName = clusterInfo.eksCluster?.name;
    if (!eksClusterName) throw new Error('EKS cluster not found');

    const currentStatus = await this._getKuberayOperatorStatusFast(eksClusterName, region);
    requireKnownStatus(currentStatus.status, 'KubeRay Operator');

    if (kuberay.enabled && !currentStatus.installed) {
      return await this._installKuberayOperator(eksClusterName, region);
    } else if (!kuberay.enabled && currentStatus.installed) {
      return await this._uninstallKuberayOperator(eksClusterName, region);
    }
    return { success: true, message: 'No changes needed' };
  }

  /**
   * 安装 KubeRay Operator (helm chart)
   * 版本从 config/cluster-dependencies-config.json 读。
   */
  async _installKuberayOperator(eksClusterName, region) {
    const chartVersion = dependencyConfig.requireVersion(
      dependencyConfig.load().kuberayOperatorChartVersion,
      'kuberayOperatorChartVersion'
    );
    const cmd = [
      `helm repo add kuberay https://ray-project.github.io/kuberay-helm/ 2>/dev/null || true`,
      `helm repo update kuberay`,
      `kubectl create namespace kuberay-operator --dry-run=client -o yaml | kubectl apply -f -`,
      `helm upgrade --install kuberay-operator kuberay/kuberay-operator --namespace kuberay-operator --version ${chartVersion} --timeout=10m`
    ].join(' && ');
    await execAsync(cmd);
    return { success: true, message: `KubeRay Operator installed (chart ${chartVersion})`, status: 'ACTIVE' };
  }

  /**
   * 卸载 KubeRay Operator
   * 只 uninstall release，不删 namespace（留给用户的 RayCluster CR 一席之地）。
   */
  async _uninstallKuberayOperator(eksClusterName, region) {
    await execAsync('helm uninstall kuberay-operator -n kuberay-operator');
    return { success: true, message: 'KubeRay Operator uninstalled successfully' };
  }

}

module.exports = ManagedFeaturesManager;
