const { exec } = require('./utils/exec');
const { runKubectl } = require('./utils/kubectl');
const { runAws } = require('./utils/awsCli');
const kubectlContext = require('./utils/kubectlContext');
const ClusterManager = require('./clusterManager');
const { getCurrentIdentity, extractRoleArn } = require('./utils/awsHelpers');
const { collectInvalid, rejectInvalid } = require('./utils/validateInput');
const { PANEL_KUBECONFIG, LOCAL_KUBECONFIG } = require('./utils/kubeconfigPaths');

// 切换会写 kubeconfig 文件、改 current-context，不能并发交错。进程内串行化，失败时也不会
// 让另一个切换把回滚上下文覆盖掉。本文件里写 kubeconfig 的路径都进这条链
// （switch、switch-kubectl、import、redetect-state、test-connection、启动补条目、新集群登记），
// 否则它们会插进 switch 的"切换 → 提交 / 回滚"之间。fn 里不能再调用本函数（会死锁）。
// 不在链里的：依赖安装脚本（utils/clusterDependencyManager.js）里的
// `aws eks update-kubeconfig`。它写的是面板自己的 kubeconfig（继承 KUBECONFIG），
// 面板的 kubectl 都显式带 --context，不受它改 current-context 的影响。
//
// 默认只写面板的 kubeconfig（PANEL_KUBECONFIG）。面板主机上的 ~/.kube/config
// （LOCAL_KUBECONFIG）只在用户明确要求时写：switch 带 syncLocalKubectl: true，或 switch-kubectl。
let clusterSwitchChain = Promise.resolve();
function serializeClusterSwitch(fn) {
  const next = clusterSwitchChain.then(fn, fn);
  clusterSwitchChain = next.catch(() => {});
  return next;
}

// 多集群管理API
class MultiClusterAPIs {
  constructor({ broadcast } = {}) {
    this.clusterManager = new ClusterManager();
    this.broadcast = broadcast;
  }

  // 获取所有集群列表
  async handleGetClusters(req, res) {
    try {
      const clusters = this.clusterManager.getAllClusters();
      const activeCluster = this.clusterManager.getActiveCluster();
      
      res.json({
        success: true,
        clusters,
        activeCluster
      });
    } catch (error) {
      console.error('Error getting clusters:', error);
      res.status(500).json({
        success: false,
        error: error.message
      });
    }
  }

  // 切换活跃集群
  async handleSwitchCluster(req, res) {
    return serializeClusterSwitch(() => this._handleSwitchCluster(req, res));
  }

  async _handleSwitchCluster(req, res) {
    try {
      const { clusterTag, syncLocalKubectl } = req.body;

      // clusterTag 是目录名（`getClusterDir()` 是裸 path.join），也会进
      // `aws eks update-kubeconfig --name`。两条路径都必须在这里挡住。
      if (clusterTag !== undefined) {
        const problems = collectInvalid([['clusterTag', clusterTag, 'token', { maxLength: 100 }]]);
        if (problems.length > 0) return rejectInvalid(res, problems, 'POST /multi-cluster/switch');
      }

      // 不传等于 false：默认不动面板主机上的 kubectl。传了就必须是布尔值，
      // 否则 "false" 这类字符串会被当成要同步。
      if (syncLocalKubectl !== undefined && typeof syncLocalKubectl !== 'boolean') {
        return rejectInvalid(
          res,
          [`syncLocalKubectl 必须是 true 或 false，收到 ${JSON.stringify(syncLocalKubectl)}`],
          'POST /multi-cluster/switch'
        );
      }

      if (!clusterTag) {
        return res.status(400).json({
          success: false,
          error: 'clusterTag is required'
        });
      }

      // 验证集群是否存在
      if (!this.clusterManager.clusterExists(clusterTag)) {
        return res.status(404).json({
          success: false,
          error: 'Cluster not found'
        });
      }

      console.log(`Switching to cluster: ${clusterTag}`);

      const previousCluster = this.clusterManager.getActiveCluster();
      const previousContext = await this.getKubectlCurrentContext().catch(() => null);

      // 先写面板的 kubeconfig，再提交 active_cluster.json。metadata 是面板的
      // 事实来源；kubeconfig 失败时绝不能先把 active cluster 改掉。
      let target;
      try {
        target = await this.switchKubectlConfig(clusterTag);
      } catch (kubectlError) {
        console.error(`Failed to switch kubectl config for ${clusterTag}:`, kubectlError.message);
        const status = kubectlError.code === 'CLUSTER_METADATA_INVALID' ? 400 : 502;
        return res.status(status).json({
          success: false,
          stage: 'kubeconfig',
          activeCluster: previousCluster,
          targetCluster: clusterTag,
          error: kubectlError.message
        });
      }

      try {
        this.clusterManager.setActiveCluster(clusterTag);
      } catch (metadataError) {
        console.error(`Failed to persist active cluster ${clusterTag}:`, metadataError.message);

        // 面板 kubeconfig 已切到目标集群，但 metadata 没写成功。尽力恢复到原
        // context，让解析活跃集群失败时退回的 current-context 仍是旧的活跃集群。
        let rollback = { attempted: false, success: false, error: null };
        if (previousContext) {
          rollback.attempted = true;
          try {
            await this.useKubectlContext(previousContext);
            rollback.success = true;
          } catch (rollbackError) {
            rollback.error = rollbackError.message;
          }
        } else {
          rollback.error = 'Previous kubectl context is unavailable';
        }

        return res.status(500).json({
          success: false,
          stage: 'metadata',
          activeCluster: previousCluster,
          targetCluster: clusterTag,
          error: metadataError.message,
          kubeconfigRollback: rollback
        });
      }

      // 从这一刻起请求都发给新集群，其他已经打开的页面要马上知道
      this.broadcast({ type: 'active_cluster', activeCluster: clusterTag });

      // 恢复该集群的配置到 CLI 目录。这里只复制本地文件，且 active cluster 已经
      // 提交成功；恢复失败不应再返回 500 让前端误以为切换没完成。
      let configRestoreWarning = null;
      try {
        this.clusterManager.restoreClusterConfig(clusterTag);
      } catch (restoreError) {
        console.warn(`Failed to restore CLI config for ${clusterTag}:`, restoreError.message);
        configRestoreWarning = restoreError.message;
      }

      // 面板已切换成功。主机 kubectl 同步失败只算 warning，不能让前端以为切换没完成。
      // null 表示调用方没要求同步。
      let localKubectl = null;
      if (syncLocalKubectl === true) {
        try {
          await this.switchKubectlConfig(clusterTag, LOCAL_KUBECONFIG);
          localKubectl = { synced: true, context: target.context, error: null };
        } catch (localError) {
          console.warn(`Switched to ${clusterTag}, but failed to update ${LOCAL_KUBECONFIG}:`, localError.message);
          localKubectl = { synced: false, context: null, error: localError.message };
        }
      }

      console.log(`Successfully switched to cluster: ${clusterTag}`);
      return res.json({
        success: true,
        activeCluster: clusterTag,
        context: target.context,
        configRestoreWarning,
        localKubectl,
        message: `Successfully switched to cluster: ${clusterTag}`
      });
      
    } catch (error) {
      console.error('Error switching cluster:', error);
      res.status(500).json({
        success: false,
        error: error.message
      });
    }
  }

  // 把指定集群写进 kubeconfigPath，并把这份文件的 current-context 设成它。
  // 默认写面板的 kubeconfig；只有同步面板主机时才传 LOCAL_KUBECONFIG。
  async switchKubectlConfig(clusterTag, kubeconfigPath = PANEL_KUBECONFIG) {
    try {
      // 从 cluster_info.json 获取集群信息
      const clusterInfo = await this.clusterManager.getClusterInfo(clusterTag);

      if (!clusterInfo) {
        const error = new Error(`Cluster metadata not found for: ${clusterTag}`);
        error.code = 'CLUSTER_METADATA_INVALID';
        throw error;
      }

      const awsRegion = clusterInfo.region;
      const eksClusterName = clusterInfo.eksCluster?.name;

      if (!awsRegion || !eksClusterName) {
        const error = new Error(
          `Cluster metadata for ${clusterTag} is missing region or EKS cluster name`
        );
        error.code = 'CLUSTER_METADATA_INVALID';
        throw error;
      }

      let context;
      try {
        context = kubectlContext.resolveClusterTarget(clusterTag).context;
      } catch (metadataError) {
        const error = new Error(
          `Cluster metadata for ${clusterTag} has no usable EKS ARN: ${metadataError.message}`
        );
        error.code = 'CLUSTER_METADATA_INVALID';
        throw error;
      }

      console.log(`Updating kubeconfig ${kubeconfigPath} for cluster: ${eksClusterName} in region: ${awsRegion}`);

      // 显式 --kubeconfig：写哪份文件不取决于环境变量
      const command = `aws eks update-kubeconfig --region ${awsRegion} --name ${eksClusterName} --kubeconfig ${kubeconfigPath}`;

      await new Promise((resolve, reject) => {
        exec(command, {
          timeout: 30000,
          env: {
            ...process.env,
            HOME: process.env.HOME || '/home/node',
            KUBECONFIG: PANEL_KUBECONFIG
          }
        }, (error, stdout, stderr) => {
          if (error) {
            console.error(`Failed to update kubectl config: ${error.message}`);
            console.error(`Command: ${command}`);
            console.error(`Stderr: ${stderr}`);
            reject(error);
          } else {
            console.log(`Successfully updated kubectl config for cluster: ${eksClusterName}`);
            console.log(`Stdout: ${stdout}`);
            resolve(stdout);
          }
        });
      });

      return { context };
    } catch (error) {
      console.error(`Error in switchKubectlConfig: ${error.message}`);
      throw error;
    }
  }

  /**
   * 给非活跃集群写入面板 kubeconfig 条目（import / redetect 用）。
   *
   * 之后的 kubectl 调用都显式带 --context，需要 kubeconfig 里有这个集群的条目；但
   * `aws eks update-kubeconfig` 会顺带把 current-context 改成它。目标不是 active cluster
   * 时把 current-context 恢复原样，否则面板显示 A，而解析活跃集群失败时 kubectl 会退回到 B。
   * 调用方负责放进 serializeClusterSwitch。
   *
   * @returns {Promise<{context: string, warning: string|null}>} warning 非空表示条目已写入、但 current-context 没能恢复
   */
  async addKubeconfigEntry(clusterTag) {
    const previousContext = await this.getKubectlCurrentContext().catch(() => null);
    const target = await this.switchKubectlConfig(clusterTag);
    if (clusterTag === this.clusterManager.getActiveCluster() || !previousContext || previousContext === target.context) {
      return { context: target.context, warning: null };
    }
    try {
      await this.useKubectlContext(previousContext);
      return { context: target.context, warning: null };
    } catch (error) {
      console.warn(`Failed to restore kubectl current-context to ${previousContext}:`, error.message);
      return {
        context: target.context,
        warning: `kubeconfig entry for ${clusterTag} was added, but kubectl current-context could not be restored to ${previousContext}: ${error.message}`
      };
    }
  }

  async getKubectlCurrentContext(kubeconfigPath = PANEL_KUBECONFIG) {
    return new Promise((resolve, reject) => {
      exec('kubectl config current-context', {
        timeout: 10000,
        env: {
          ...process.env,
          HOME: process.env.HOME || '/home/node',
          KUBECONFIG: kubeconfigPath
        }
      }, (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr || error.message));
          return;
        }
        const context = String(stdout || '').trim();
        if (!context) {
          reject(new Error('kubectl current-context is empty'));
          return;
        }
        resolve(context);
      });
    });
  }

  async useKubectlContext(context) {
    if (!kubectlContext.isValidContextName(context)) {
      throw new Error('Invalid kubectl context');
    }
    return new Promise((resolve, reject) => {
      exec(`kubectl config use-context ${context}`, {
        timeout: 10000,
        env: {
          ...process.env,
          HOME: process.env.HOME || '/home/node',
          KUBECONFIG: PANEL_KUBECONFIG
        }
      }, (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr || error.message));
          return;
        }
        resolve(stdout);
      });
    });
  }

  // DEPRECATED: handleSaveConfig - depends on cli/ directory
  async handleSaveConfig(req, res) {
    return res.status(410).json({
      success: false,
      error: 'This API endpoint is deprecated.'
    });
  }

  // DEPRECATED: autoInitializeFromCLI
  async autoInitializeFromCLI() {
    return { success: false, error: 'This method is deprecated.' };
  }

  // DEPRECATED: handleLaunch
  async handleLaunch(req, res) {
    return res.status(410).json({ success: false, error: 'This API endpoint is deprecated.' });
  }

  // DEPRECATED: handleConfigure
  async handleConfigure(req, res) {
    return res.status(410).json({ success: false, error: 'This API endpoint is deprecated.' });
  }

  // 把面板主机上的 kubectl（~/.kube/config）指向当前活跃集群
  // 读 active cluster 和写 kubeconfig 之间不能插进别的切换，否则会把 kubeconfig 写回旧集群
  async handleSwitchKubectlConfig(req, res) {
    return serializeClusterSwitch(() => this._handleSwitchKubectlConfig(req, res));
  }

  async _handleSwitchKubectlConfig(req, res) {
    try {
      const activeCluster = this.clusterManager.getActiveCluster();
      
      if (!activeCluster) {
        return res.status(400).json({
          success: false,
          error: 'No active cluster'
        });
      }

      console.log(`Pointing ${LOCAL_KUBECONFIG} to cluster: ${activeCluster}`);

      const target = await this.switchKubectlConfig(activeCluster, LOCAL_KUBECONFIG);

      res.json({
        success: true,
        message: `Kubectl config updated for cluster: ${activeCluster}`,
        clusterTag: activeCluster,
        context: target.context
      });

    } catch (error) {
      console.error('Error switching kubectl config:', error);
      res.status(500).json({
        success: false,
        error: error.message
      });
    }
  }

  // 读面板主机上 kubectl 的 current-context，供切换确认框显示。只读，不进串行链。
  async handleGetLocalKubectl(req, res) {
    let currentContext;
    try {
      currentContext = await this.getKubectlCurrentContext(LOCAL_KUBECONFIG);
    } catch (error) {
      // 文件不存在和没设 current-context，kubectl 报的都是这一句。这是正常状态，不是故障。
      if (!/current-context is not set|current-context is empty/.test(error.message)) {
        console.error(`Failed to read current-context from ${LOCAL_KUBECONFIG}:`, error.message);
        return res.status(500).json({ success: false, error: error.message });
      }
      currentContext = null;
    }

    // context 名是面板管理的某个集群的 ARN 时，返回它的 clusterTag，方便前端显示集群名
    let clusterTag = null;
    if (currentContext) {
      for (const cluster of this.clusterManager.getAllClusters()) {
        try {
          if (kubectlContext.resolveClusterTarget(cluster.clusterTag).context === currentContext) {
            clusterTag = cluster.clusterTag;
            break;
          }
        } catch {
          // metadata 里没有 ARN 的集群不可能匹配，跳过
        }
      }
    }

    return res.json({ success: true, currentContext, clusterTag });
  }

  /**
   * 启动时把所有已登记的集群写进面板 kubeconfig。
   *
   * 面板 kubectl 都带 --context，需要面板 kubeconfig 里有目标集群的条目；MCP 工具可以直接操作
   * 任何一个集群，不会先切换过去，所以不能只写活跃集群。先写活跃集群，页面马上要用；写其他集群时
   * 不改 current-context。失败只打日志，不影响其他集群，也不阻止面板启动。
   */
  async ensurePanelKubeconfig() {
    const activeCluster = this.clusterManager.getActiveCluster();
    const others = this.clusterManager.getAllClusters().map(c => c.clusterTag).filter(tag => tag !== activeCluster);
    for (const clusterTag of activeCluster ? [activeCluster, ...others] : others) {
      try {
        const { context } = await this.registerKubeconfigEntry(clusterTag);
        console.log(`Panel kubeconfig ${PANEL_KUBECONFIG} is ready for ${clusterTag} (${context})`);
      } catch (error) {
        console.error(
          `Failed to write ${clusterTag} into panel kubeconfig ${PANEL_KUBECONFIG}; ` +
          `kubectl calls for this cluster fail until the entry is written ` +
          `(restart the panel, or switch to another cluster and back): ${error.message}`
        );
      }
    }
  }

  /** 给一个集群写入面板 kubeconfig 条目；它不是活跃集群时不改 current-context。 */
  registerKubeconfigEntry(clusterTag) {
    return serializeClusterSwitch(() => this.addKubeconfigEntry(clusterTag));
  }

  /**
   * 根据 `describe-cluster` 的 resourcesVpcConfig 判断面板能否经公网访问 EKS API。
   *
   * 面板的所有 kubectl 调用都走 EKS API endpoint。集群与面板主机在不同 region（或不同 VPC）时，
   * 只开私有 endpoint 的集群从面板访问不到，除非网络另行打通；公网 endpoint 限制了来源 CIDR 时，
   * 主机出口 IP 也必须在列表里。这里只给出提示、不阻断：主机就在集群 VPC 内时私有 endpoint 也能用。
   *
   * @param {object} vpcConfig cluster.resourcesVpcConfig
   * @returns {string|null}
   */
  static endpointAccessWarning(vpcConfig) {
    if (!vpcConfig) return null;
    if (vpcConfig.endpointPublicAccess === false) {
      return 'The EKS API endpoint has public access disabled. The panel can reach it only if its host ' +
        'is inside the cluster VPC or has a private network path to it (for example through Transit Gateway or a VPN).';
    }
    const cidrs = Array.isArray(vpcConfig.publicAccessCidrs) ? vpcConfig.publicAccessCidrs : [];
    if (vpcConfig.endpointPublicAccess === true && cidrs.length > 0 && !cidrs.includes('0.0.0.0/0')) {
      return `The EKS API public endpoint only accepts ${cidrs.join(', ')}. ` +
        "Make sure the panel host's public egress IP is in this list.";
    }
    return null;
  }

  // 导入现有集群
  async handleImportCluster(req, res) {
    // 声明在 try 外：endpoint 不可达时失败发生在后面的 kubectl 步骤，报错里要带上这条提示
    let endpointWarning = null;
    try {
      const { eksClusterName, awsRegion, computeSecurityGroup } = req.body;
      const hyperPodName = String(req.body.hyperPodClusters || '').trim();

      // 这里是**整个系统里名字的源头**：eksClusterName 之后会
      //   1. 进 `aws eks describe-cluster --name ${eksClusterName}`（shell）；
      //   2. 作为 clusterTag 进 `createClusterDirs()` → `mkdirSync(path.join(...))`（建目录）；
      //   3. 写进 metadata，成为后续几乎所有 kubectl/aws 命令的插值来源（二阶注入）。
      // 一处没挡住，后面 121 处插值都跟着不安全，所以这个端点优先级最高。
      // EKS 集群名上限 100 字符。
      const importProblems = collectInvalid([
        ['eksClusterName', eksClusterName, 'token', { maxLength: 100 }],
        ['awsRegion', awsRegion, 'region'],
      ]);
      if (hyperPodName) {
        importProblems.push(...collectInvalid([['hyperPodClusters', hyperPodName, 'token', { maxLength: 63 }]]));
      }
      if (computeSecurityGroup && String(computeSecurityGroup).trim()) {
        importProblems.push(...collectInvalid([['computeSecurityGroup', String(computeSecurityGroup).trim(), 'token', { maxLength: 64 }]]));
      }
      if (importProblems.length > 0) return rejectInvalid(res, importProblems, 'POST /cluster/import');

      if (!eksClusterName || !awsRegion) {
        return res.status(400).json({
          success: false,
          error: 'eksClusterName and awsRegion are required'
        });
      }

      console.log(`Importing existing cluster: ${eksClusterName} in ${awsRegion}`);
      if (hyperPodName) {
        console.log(`User specified HyperPod cluster: ${hyperPodName}`);
      }
      if (computeSecurityGroup) {
        console.log(`User specified Compute Security Group: ${computeSecurityGroup}`);
      }

      // 1. 验证集群存在
      const clusterExists = await this.verifyClusterExists(eksClusterName, awsRegion);
      if (!clusterExists.success) {
        return res.status(400).json({
          success: false,
          error: `Cluster verification failed: ${clusterExists.error}`
        });
      }
      endpointWarning = clusterExists.endpointWarning || null;
      if (endpointWarning) console.warn(`Import ${eksClusterName}: ${endpointWarning}`);

      // 面板用 EKS 名字标识集群：另一个区域或账号的同名集群不能覆盖已有的记录
      const recorded = await this.clusterManager.getClusterInfo(eksClusterName);
      const recordedArn = recorded?.eksCluster?.arn;
      if (recorded && (recordedArn ? recordedArn !== clusterExists.context : recorded.region !== awsRegion)) {
        return res.status(409).json({
          success: false,
          error: `The panel already has another cluster named ${eksClusterName} (${recordedArn || recorded.region}) and identifies clusters by their EKS name. ` +
            `To import ${clusterExists.context} instead, first remove managed_clusters_info/${eksClusterName} on the panel host.`
        });
      }

      // 关联的 HyperPod 集群。undefined 表示没能查到结果，null 表示没有
      let hyperPodCluster;
      let hyperPodWarning = null;
      try {
        hyperPodCluster = await this.findHyperPodCluster(clusterExists.context, awsRegion, hyperPodName);
      } catch (error) {
        if (hyperPodName) return res.status(400).json({ success: false, error: error.message });
        hyperPodWarning = `Could not look for the HyperPod cluster of ${eksClusterName}: ${error.message}. If it has one, import again with the HyperPod cluster name.`;
        console.warn(hyperPodWarning);
      }

      // 2. 确保当前EC2 role有集群访问权限
      const accessResult = await this.ensureClusterAccess(eksClusterName, awsRegion);
      
      // 3. 创建集群目录结构
      this.clusterManager.createClusterDirs(eksClusterName);
      
      // 4. 生成导入配置（先保存配置文件）
      const importConfig = {
        CLUSTER_TYPE: 'imported',
        EKS_CLUSTER_NAME: eksClusterName,
        EKS_CLUSTER_ARN: clusterExists.context,
        AWS_REGION: awsRegion,
        SKIP_CLUSTER_CREATION: 'true',
        SKIP_CLOUDFORMATION: 'true'
      };
      
      // 5. 先保存基础配置（不包含检测状态）
      await this.clusterManager.saveImportConfigBasic(eksClusterName, importConfig, accessResult, Boolean(hyperPodCluster));

      // 6. 写入 kubeconfig 条目（不改 current-context，导入不切换活跃集群）
      const kubeconfig = await serializeClusterSwitch(() => this.addKubeconfigEntry(eksClusterName));

      // 7. 检测集群实际状态
      const detectedState = await this.detectClusterState(eksClusterName, awsRegion, hyperPodCluster || null, clusterExists.context);
      
      // 8. 获取并保存集群资源信息（与创建集群格式对齐）
      try {
        const MetadataUtils = require('./utils/metadataUtils');
        await MetadataUtils.saveImportedClusterResources(
          eksClusterName, eksClusterName, awsRegion, hyperPodCluster, null, computeSecurityGroup
        );
        console.log(`Successfully saved imported cluster resources for: ${eksClusterName}`);
      } catch (error) {
        console.warn(`Failed to save imported cluster resources: ${error.message}`);
        // 不阻断导入流程，但记录警告
      }
      
      // 不自动切换 active cluster，让用户在 Cluster Information 页面手动选择
      // 与创建集群的流程保持一致

      // 导入不切换活跃集群，查询必须使用 describe-cluster 返回的目标 ARN。
      const nodeCount = await this.getNodeCount(clusterExists.context);
      
      res.json({
        success: true,
        message: `Successfully imported cluster: ${eksClusterName}. Please select it in Cluster Information to use.`,
        clusterTag: eksClusterName,
        nodeCount,
        accessInfo: accessResult,
        detectedState: detectedState,
        warnings: [endpointWarning, hyperPodWarning, kubeconfig.warning].filter(Boolean)
      });

    } catch (error) {
      console.error('Error importing cluster:', error);
      res.status(500).json({
        success: false,
        error: endpointWarning ? `${error.message} (${endpointWarning})` : error.message
      });
    }
  }

  // 测试集群连接
  async handleTestConnection(req, res) {
    try {
      const { eksClusterName, awsRegion } = req.body;

      // 与 import 同一条 `aws eks describe-cluster` 路径
      const problems = collectInvalid([
        ['eksClusterName', eksClusterName, 'token', { maxLength: 100 }],
        ['awsRegion', awsRegion, 'region'],
      ]);
      if (problems.length > 0) return rejectInvalid(res, problems, 'POST /cluster/test-connection');

      if (!eksClusterName || !awsRegion) {
        return res.status(400).json({
          success: false,
          error: 'eksClusterName and awsRegion are required'
        });
      }

      // testConnection 临时改 current-context 再恢复，整段都要串行
      const result = await serializeClusterSwitch(() => this.testConnection(eksClusterName, awsRegion));
      res.json(result);

    } catch (error) {
      console.error('Error testing connection:', error);
      res.status(500).json({
        success: false,
        error: error.message
      });
    }
  }

  // 验证集群存在（不测试连接）
  async verifyClusterExists(eksClusterName, awsRegion) {
    return new Promise((resolve) => {
      exec(`aws eks describe-cluster --region ${awsRegion} --name ${eksClusterName} --output json`, (error, stdout) => {
        if (error) {
          resolve({
            success: false,
            error: `EKS cluster not found or access denied: ${error.message}`
          });
        } else {
          try {
            const cluster = JSON.parse(stdout).cluster;
            const context = cluster?.arn;
            if (!kubectlContext.isValidContextName(context)) throw new Error('EKS response is missing a valid cluster ARN');
            resolve({
              success: true,
              context,
              endpointWarning: MultiClusterAPIs.endpointAccessWarning(cluster?.resourcesVpcConfig),
              message: `Cluster ${eksClusterName} exists and is accessible`
            });
          } catch (parseError) {
            resolve({ success: false, error: parseError.message });
          }
        }
      });
    });
  }

  // 获取节点数量（在权限配置完成后）
  async getNodeCount(context) {
    if (!kubectlContext.isValidContextName(context)) throw new Error('A target EKS context is required');
    const output = await runKubectl('get nodes -o json', { context });
    return JSON.parse(output).items.length;
  }

  // 检测集群实际状态。hyperPodCluster 是已经查到的 HyperPod 集群，不传时在这里查
  async detectClusterState(eksClusterName, awsRegion, hyperPodCluster,
    context = kubectlContext.resolveClusterTarget(eksClusterName).context) {
    if (!kubectlContext.isValidContextName(context)) throw new Error('A target EKS context is required');
    console.log(`Detecting state for cluster: ${eksClusterName}`);
    
    const hyperPod = hyperPodCluster === undefined ? await this.findHyperPodCluster(context, awsRegion) : hyperPodCluster;
    const state = {
      hyperPodClusters: hyperPod ? [{
        name: hyperPod.ClusterName,
        arn: hyperPod.ClusterArn,
        status: hyperPod.ClusterStatus,
        creationTime: hyperPod.CreationTime
      }] : [],
      nodeGroups: await this.detectNodeGroups(context),
      detectedAt: new Date().toISOString()
    };
    
    console.log('Detected cluster state:', JSON.stringify(state, null, 2));
    return state;
  }

  /**
   * 使用这个 EKS 的 HyperPod 集群（两者一对一）。给了名字时核对它，没给时在同一个区域里查找。
   * @returns {Promise<object|null>} describe-cluster 的结果，没有时是 null
   */
  async findHyperPodCluster(eksArn, awsRegion, name) {
    const describe = async (clusterName) => JSON.parse(await runAws([
      'sagemaker', 'describe-cluster', '--cluster-name', clusterName, '--region', awsRegion, '--output', 'json',
    ]));
    const eksOf = (cluster) => cluster.Orchestrator?.Eks?.ClusterArn;

    if (name) {
      const cluster = await describe(name);
      if (eksOf(cluster) !== eksArn) {
        throw new Error(`HyperPod cluster ${name} runs on ${eksOf(cluster) || 'Slurm'}, not on ${eksArn}`);
      }
      return cluster;
    }

    const { ClusterSummaries } = JSON.parse(await runAws(['sagemaker', 'list-clusters', '--region', awsRegion, '--output', 'json']));
    const clusters = await Promise.all(ClusterSummaries.map(({ ClusterName }) => describe(ClusterName)));
    return clusters.find(cluster => eksOf(cluster) === eksArn) || null;
  }

  // 检测节点组
  async detectNodeGroups(context) {
    try {
      const result = await this.execCommand('kubectl get nodes -o json 2>/dev/null', context);
      if (result.success) {
        const nodes = JSON.parse(result.output);
        const nodeGroups = {};
        
        nodes.items?.forEach(node => {
          const nodeGroup = node.metadata?.labels?.['eks.amazonaws.com/nodegroup'] || 'unknown';
          const instanceType = node.metadata?.labels?.['node.kubernetes.io/instance-type'] || 'unknown';
          
          if (!nodeGroups[nodeGroup]) {
            nodeGroups[nodeGroup] = {
              name: nodeGroup,
              instanceType,
              nodeCount: 0,
              nodes: []
            };
          }
          nodeGroups[nodeGroup].nodeCount++;
          nodeGroups[nodeGroup].nodes.push(node.metadata.name);
        });
        
        return Object.values(nodeGroups);
      }
    } catch (error) {
      console.warn('Error detecting node groups:', error.message);
    }
    return [];
  }

  // 重新检测集群状态
  async handleRedetectClusterState(req, res) {
    try {
      const { clusterTag } = req.params;

      // 进 `getClusterDir()`（裸 path.join）与下游 kubectl
      const problems = collectInvalid([['clusterTag', clusterTag, 'token', { maxLength: 100 }]]);
      if (problems.length > 0) return rejectInvalid(res, problems, 'POST /cluster/:clusterTag/redetect-state');

      if (!clusterTag) {
        return res.status(400).json({
          success: false,
          error: 'clusterTag is required'
        });
      }

      console.log(`Re-detecting state for cluster: ${clusterTag}`);

      // 获取集群信息
      const clusterInfo = await this.clusterManager.getClusterInfo(clusterTag);
      if (!clusterInfo) {
        return res.status(404).json({
          success: false,
          error: 'Cluster not found'
        });
      }

      // 写入 / 刷新目标集群的 kubeconfig 条目；不是活跃集群时 current-context 保持原样
      const kubeconfig = await serializeClusterSwitch(() => this.addKubeconfigEntry(clusterTag));

      // 重新检测状态
      const detectedState = await this.detectClusterState(
        clusterInfo.eksCluster.name, clusterInfo.region, undefined,
        kubectlContext.resolveClusterTarget(clusterTag).context
      );
      
      // 更新集群信息
      await this.clusterManager.updateClusterDetectedState(clusterTag, detectedState);
      
      res.json({
        success: true,
        message: `Successfully re-detected state for cluster: ${clusterTag}`,
        detectedState: detectedState,
        warnings: kubeconfig.warning ? [kubeconfig.warning] : []
      });

    } catch (error) {
      console.error('Error re-detecting cluster state:', error);
      res.status(500).json({
        success: false,
        error: error.message
      });
    }
  }

  // 执行命令的辅助方法
  async execCommand(command, context) {
    if (context !== undefined) {
      if (!kubectlContext.isValidContextName(context)) throw new Error('A target EKS context is required');
      command = kubectlContext.injectContextIntoCommand(command, context);
    }
    return new Promise((resolve) => {
      exec(command, (error, stdout, stderr) => {
        resolve({
          success: !error,
          output: stdout.trim(),
          error: error?.message || stderr
        });
      });
    });
  }
  async ensureClusterAccess(eksClusterName, awsRegion) {
    try {
      // 1. 获取当前EC2的IAM role
      const identity = await getCurrentIdentity();
      const roleArn = extractRoleArn(identity.Arn);
      
      console.log(`Current EC2 role: ${roleArn}`);
      
      // 2. 检查是否已有access entry
      const hasAccess = await this.checkExistingAccess(eksClusterName, roleArn, awsRegion);
      
      if (hasAccess.exists) {
        console.log(`Access entry already exists for role: ${roleArn}`);
        return {
          action: 'existing',
          message: 'Role already has cluster access',
          roleArn,
          policies: hasAccess.policies
        };
      }
      
      // 3. 创建access entry
      await this.createAccessEntry(eksClusterName, roleArn, awsRegion);
      
      // 4. 关联cluster admin policy
      await this.associateClusterAdminPolicy(eksClusterName, roleArn, awsRegion);
      
      console.log(`Successfully granted cluster admin access to role: ${roleArn}`);
      
      return {
        action: 'created',
        message: 'Successfully granted cluster admin access',
        roleArn,
        policies: ['AmazonEKSClusterAdminPolicy']
      };
      
    } catch (error) {
      console.warn(`Failed to ensure cluster access: ${error.message}`);
      return {
        action: 'failed',
        message: `Access management failed: ${error.message}`,
        warning: 'Cluster import will continue, but you may need to manually add access permissions'
      };
    }
  }

  // 检查现有访问权限
  async checkExistingAccess(eksClusterName, roleArn, awsRegion) {
    try {
      // 检查access entry是否存在
      const result = await new Promise((resolve, reject) => {
        exec(`aws eks describe-access-entry --cluster-name ${eksClusterName} --principal-arn "${roleArn}" --region ${awsRegion}`, 
          (error, stdout) => {
            if (error) {
              if (error.message.includes('ResourceNotFoundException')) {
                resolve({ exists: false });
              } else {
                reject(error);
              }
            } else {
              resolve({ exists: true, entry: JSON.parse(stdout) });
            }
          });
      });

      if (!result.exists) {
        return { exists: false };
      }

      // 获取关联的policies
      const policies = await new Promise((resolve, reject) => {
        exec(`aws eks list-associated-access-policies --cluster-name ${eksClusterName} --principal-arn "${roleArn}" --region ${awsRegion}`, 
          (error, stdout) => {
            if (error) {
              resolve([]);
            } else {
              const data = JSON.parse(stdout);
              resolve(data.associatedAccessPolicies || []);
            }
          });
      });

      return { 
        exists: true, 
        policies: policies.map(p => p.policyArn.split('/').pop()) 
      };

    } catch (error) {
      console.warn(`Error checking existing access: ${error.message}`);
      return { exists: false };
    }
  }

  // 创建access entry
  async createAccessEntry(eksClusterName, roleArn, awsRegion) {
    return new Promise((resolve, reject) => {
      const command = `aws eks create-access-entry --cluster-name ${eksClusterName} --principal-arn "${roleArn}" --region ${awsRegion}`;
      exec(command, (error, stdout) => {
        if (error) {
          reject(new Error(`Failed to create access entry: ${error.message}`));
        } else {
          console.log(`Created access entry for role: ${roleArn}`);
          resolve(JSON.parse(stdout));
        }
      });
    });
  }

  // 关联cluster admin policy
  async associateClusterAdminPolicy(eksClusterName, roleArn, awsRegion) {
    return new Promise((resolve, reject) => {
      const policyArn = 'arn:aws:eks::aws:cluster-access-policy/AmazonEKSClusterAdminPolicy';
      const command = `aws eks associate-access-policy --cluster-name ${eksClusterName} --principal-arn "${roleArn}" --policy-arn ${policyArn} --access-scope type=cluster --region ${awsRegion}`;
      
      exec(command, (error, stdout) => {
        if (error) {
          reject(new Error(`Failed to associate cluster admin policy: ${error.message}`));
        } else {
          console.log(`Associated cluster admin policy for role: ${roleArn}`);
          resolve(JSON.parse(stdout));
        }
      });
    });
  }
  async testConnection(eksClusterName, awsRegion) {
    return new Promise((resolve) => {
      // 1. 测试EKS集群是否存在
      exec(`aws eks describe-cluster --region ${awsRegion} --name ${eksClusterName} --output json`, { timeout: 30000 }, (error, stdout) => {
        if (error) {
          resolve({
            success: false,
            error: `EKS cluster not found or access denied: ${error.message}`
          });
          return;
        }

        let targetContext;
        let endpointWarning = null;
        try {
          const cluster = JSON.parse(stdout).cluster;
          targetContext = cluster?.arn;
          endpointWarning = MultiClusterAPIs.endpointAccessWarning(cluster?.resourcesVpcConfig);
          if (!kubectlContext.isValidContextName(targetContext)) throw new Error('EKS response is missing a valid cluster ARN');
        } catch (parseError) {
          resolve({ success: false, error: parseError.message });
          return;
        }

        // 2. 保存当前kubectl配置
        exec('kubectl config current-context', { timeout: 10000 }, (contextError, currentContext) => {
          const originalContext = currentContext ? currentContext.trim() : null;
          
          // 3. 临时更新kubectl配置进行测试
          exec(`aws eks update-kubeconfig --region ${awsRegion} --name ${eksClusterName}`, {
            timeout: 30000,
            env: { 
              ...process.env, 
              HOME: process.env.HOME || '/home/node',
              KUBECONFIG: PANEL_KUBECONFIG
            }
          }, (kubectlError) => {
            if (kubectlError) {
              resolve({
                success: false,
                error: `Failed to update kubectl config: ${kubectlError.message}`
              });
              return;
            }

            // 4. 测试连接沿用统一 kubectl 层的超时和大输出限制。
            // 5. 先恢复原来的 kubectl context 再返回：调用方在串行链里，返回早了下一个切换会和恢复交错
            const restoreContext = (done) => {
              if (!originalContext || originalContext === 'error') return done();
              exec(`kubectl config use-context ${originalContext}`, { timeout: 10000 }, (restoreError) => {
                if (restoreError) {
                  console.warn('Failed to restore original kubectl context:', restoreError.message);
                }
                done();
              });
            };
            const finishTest = (nodeError, nodeCount) => restoreContext(() => {
              if (nodeError) {
                const hint = endpointWarning ? ` (${endpointWarning})` : '';
                resolve({
                  success: false,
                  error: `Failed to connect to cluster: ${nodeError.message}${hint}`
                });
              } else {
                resolve({
                  success: true,
                  nodeCount,
                  message: `Successfully connected to cluster with ${nodeCount} nodes`,
                  warning: originalContext ? 'Kubectl context restored to original' : 'No original context to restore',
                  endpointWarning
                });
              }
            });
            this.getNodeCount(targetContext).then(
              nodeCount => finishTest(null, nodeCount),
              nodeError => finishTest(nodeError, 0)
            );
          });
        });
      });
    });
  }

  // 清除状态缓存 - 支持多集群
  async handleClearStatusCache(req, res) {
    try {
      const activeCluster = this.clusterManager.getActiveCluster();
      
      if (!activeCluster) {
        return res.json({
          success: true,
          message: 'No active cluster'
        });
      }

      this.clusterManager.clearClusterCache(activeCluster);
      
      res.json({
        success: true,
        message: `Status cache cleared for cluster: ${activeCluster}`,
        clusterTag: activeCluster
      });

    } catch (error) {
      console.error('Error clearing status cache:', error);
      res.status(500).json({
        success: false,
        error: error.message
      });
    }
  }
}

module.exports = MultiClusterAPIs;
