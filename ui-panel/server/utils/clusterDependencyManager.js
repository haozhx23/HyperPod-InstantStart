const { execSync, spawn } = require('./exec');
const fs = require('fs');
const path = require('path');
const yaml = require('yaml');
const dependencyConfig = require('./dependencyConfigLoader');
const kubectlContext = require('./kubectlContext');

// 与 SageMaker 控制台创建的集群保持一致：控制台通过 CloudFormation 的 HelmChartStack
// 把 HyperPod Helm chart 装成 kube-system 下的 `dependencies` release。
const HYPERPOD_HELM_RELEASE = 'dependencies';
const HYPERPOD_CHART_DIR = './sagemaker-hyperpod-cli/helm_chart/HyperPodHelmChart';
const HYPERPOD_VALUES_FILE = 'hyperpod-dependencies-values.yaml';

// 同一集群的基础组件安装只跑一份：EKS 创建完成时的后台安装和 Create HyperPod
// 可能同时触发，两份 eksctl 并发会在同一个 IAM role / add-on 上互相冲突。
const baseDependencyRuns = new Map();

class ClusterDependencyManager {

  /**
   * 执行非阻塞命令
   */
  static async executeNonBlocking(command, options = {}) {
    return new Promise((resolve, reject) => {
      // 添加日志头部
      const logFile = '/app/tmp/cluster-dependency.log';
      const timestamp = new Date().toISOString();
      const logHeader = `\n=== ${timestamp} ===\nExecuting: ${command.substring(0, 100)}...\n`;

      try {
        fs.appendFileSync(logFile, logHeader);
      } catch (err) {
        console.error('Failed to write log header:', err);
      }

      const child = spawn('bash', ['-c', `${command} >> ${logFile} 2>&1`], {
        stdio: 'pipe',
        ...options
      });

      child.on('close', (code) => {
        const logFooter = `\n--- Command completed with exit code: ${code} ---\n`;
        try {
          fs.appendFileSync(logFile, logFooter);
        } catch (err) {
          console.error('Failed to write log footer:', err);
        }

        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`Command failed with exit code ${code}`));
        }
      });

      child.on('error', (error) => {
        const errorLog = `\n!!! Command execution error: ${error.message} !!!\n`;
        try {
          fs.appendFileSync(logFile, errorLog);
        } catch (err) {
          console.error('Failed to write error log:', err);
        }
        reject(error);
      });
    });
  }

  static getConfigDir(clusterTag, clusterManager) {
    const configDir = path.join(clusterManager.getClusterDir(clusterTag), 'config');
    if (!fs.existsSync(configDir)) {
      throw new Error(`Cluster config directory not found: ${configDir}`);
    }
    return configDir;
  }

  /**
   * 配置kubectl和OIDC provider
   */
  static async configureKubectlAndOIDC(clusterConfigDir) {
    console.log('Configuring kubectl and OIDC...');

    const kubectlCmd = `cd ${clusterConfigDir} && bash -c 'source cluster_envs &&
echo "=== Configuring kubectl for cluster: $EKS_CLUSTER_NAME ===" &&
aws eks update-kubeconfig --name $EKS_CLUSTER_NAME --region $AWS_REGION &&
echo "=== Associating IAM OIDC provider ===" &&
eksctl utils associate-iam-oidc-provider --region $AWS_REGION --cluster $EKS_CLUSTER_NAME --approve &&
echo "=== kubectl and OIDC configuration completed ==="'`;

    await this.executeNonBlocking(kubectlCmd);
  }

  /**
   * 设置Helm仓库
   */
  static async setupHelmRepos(clusterConfigDir) {
    console.log('Setting up helm repositories...');

    const repoCmd = `cd ${clusterConfigDir} &&
echo "=== Setting up Helm repositories ===" &&
helm repo add eks https://aws.github.io/eks-charts --debug &&
helm repo add nvidia https://nvidia.github.io/k8s-device-plugin --debug &&
echo "=== Updating Helm repositories ===" &&
helm repo update --debug &&
echo "=== Helm repositories setup completed ==="`;

    await this.executeNonBlocking(repoCmd);
  }

  /**
   * 把 sagemaker-hyperpod-cli 仓库取到配置锁定的 commit。
   * 锁 commit 而不是 tag：控制台装的是 main 分支，chart 里的部分子 chart
   * （如 hyperpod-kubernetes-resource-monitor）还没有进任何 release tag。
   */
  static async cloneHyperPodCLI(clusterConfigDir) {
    console.log('Fetching SageMaker HyperPod CLI repository...');

    const cliCommit = dependencyConfig.requireVersion(
      dependencyConfig.load().hyperpodHelmChart.cliCommit,
      'hyperpodHelmChart.cliCommit'
    );
    if (!/^[0-9a-f]{40}$/.test(cliCommit)) {
      throw new Error(
        `hyperpodHelmChart.cliCommit must be a full 40-character commit SHA, got "${cliCommit}"`
      );
    }

    const cloneCmd = `cd ${clusterConfigDir} &&
TARGET_COMMIT="${cliCommit}" &&
REPO="./sagemaker-hyperpod-cli" &&
if [ -d "$REPO/.git" ] && [ "$(git -C "$REPO" rev-parse HEAD)" = "$TARGET_COMMIT" ]; then
  echo "SageMaker HyperPod CLI repository is already at $TARGET_COMMIT."
else
  echo "Fetching SageMaker HyperPod CLI repository at $TARGET_COMMIT..." &&
  rm -rf "$REPO" &&
  git init -q "$REPO" &&
  git -C "$REPO" fetch -q --depth 1 https://github.com/aws/sagemaker-hyperpod-cli.git "$TARGET_COMMIT" &&
  git -C "$REPO" checkout -q FETCH_HEAD
fi`;

    await this.executeNonBlocking(cloneCmd);
  }

  /**
   * 集群里是否已经有 HyperPod Helm chart 的 release。
   * 只有 helm 明确报 "release: not found" 才算没有；集群连不上等其他错误直接抛出。
   */
  static hasHyperPodHelmRelease(context) {
    try {
      execSync(`helm status ${HYPERPOD_HELM_RELEASE} --namespace kube-system --kube-context ${context}`, { stdio: 'pipe' });
      return true;
    } catch (error) {
      const stderr = String(error.stderr || '');
      if (stderr.includes('release: not found')) return false;
      throw new Error(`Failed to check helm release ${HYPERPOD_HELM_RELEASE}: ${stderr.trim() || error.message}`);
    }
  }

  /**
   * 安装 HyperPod Helm chart。
   * values 照搬控制台创建的集群（2026-12-07 hypd-26120710 上 `helm get values dependencies`），
   * region 换成目标集群自己的。不加 --wait：创建 HyperPod 之前集群里还没有节点，
   * chart 里的 Deployment 要等节点加入后才能调度，控制台的安装同样不等待。
   */
  static async installHyperPodChart(clusterConfigDir, context, region) {
    console.log('Installing HyperPod helm chart...');

    const values = {
      'aws-efa-k8s-device-plugin': { devicePlugin: { enabled: true } },
      'cluster-role-and-bindings': { enabled: false },
      'deep-health-check': { enabled: true },
      'gpu-operator': { enabled: false },
      'health-monitoring-agent': { enabled: true, region },
      'hyperpod-kubernetes-resource-monitor': { enabled: true, region },
      'hyperpod-patching': { enabled: true },
      'job-auto-restart': { enabled: false },
      mlflow: { enabled: true },
      'mpi-operator': { enabled: true },
      'namespaced-role-and-bindings': { enabled: false },
      'neuron-device-plugin': { devicePlugin: { enabled: true } },
      'nvidia-device-plugin': { devicePlugin: { enabled: true } },
      trainingOperators: { enabled: false },
    };

    const valuesPath = path.join(clusterConfigDir, HYPERPOD_VALUES_FILE);
    fs.writeFileSync(valuesPath, yaml.stringify(values));
    console.log(`Wrote helm values to ${valuesPath}`);

    const installCmd = `cd ${clusterConfigDir} &&
echo "=== Building HyperPod Helm chart dependencies ===" &&
helm dependency build ${HYPERPOD_CHART_DIR} &&
echo "=== Installing HyperPod Helm chart (release ${HYPERPOD_HELM_RELEASE}, context ${context}) ===" &&
cat ${HYPERPOD_VALUES_FILE} &&
helm install ${HYPERPOD_HELM_RELEASE} ${HYPERPOD_CHART_DIR} --kube-context ${context} --namespace kube-system -f ${HYPERPOD_VALUES_FILE} &&
echo "=== HyperPod Helm chart installation completed ==="`;

    await this.executeNonBlocking(installCmd);
  }

  /**
   * 创建 HyperPod 前确保 HyperPod Helm chart 已安装。
   * 用 API 创建 HyperPod 时必须先装好这套 chart，否则创建可能失败；控制台创建的集群由
   * CloudFormation 代装。release 已存在就跳过，不改动已有安装。
   */
  static async ensureHyperPodHelmChart(clusterTag, clusterManager) {
    const configDir = this.getConfigDir(clusterTag, clusterManager);
    const { context } = kubectlContext.resolveClusterTarget(clusterTag);

    if (this.hasHyperPodHelmRelease(context)) {
      console.log(`HyperPod Helm chart release "${HYPERPOD_HELM_RELEASE}" already exists on ${clusterTag}, skipping`);
      return { installed: false };
    }

    // context 是 EKS 集群 ARN：arn:aws:eks:<region>:<account>:cluster/<name>
    const region = context.split(':')[3];
    await this.setupHelmRepos(configDir);
    await this.cloneHyperPodCLI(configDir);
    await this.installHyperPodChart(configDir, context, region);
    return { installed: true };
  }

  /**
   * 安装 S3 CSI Driver（EKS add-on + IRSA role）。add-on 已存在时跳过，不碰已有的 role 配置。
   */
  static async installGeneralDependencies(clusterConfigDir) {
    console.log('Installing EKS general dependencies...');

    const commands = `cd ${clusterConfigDir} && bash -c 'set -e && source cluster_envs &&

    echo "=== Installing S3 CSI Driver ==="

    if aws eks describe-addon --cluster-name $EKS_CLUSTER_NAME --addon-name aws-mountpoint-s3-csi-driver --region $AWS_REGION >/dev/null 2>&1; then
        echo "S3 CSI driver addon already exists, skipping"
        exit 0
    fi

    ROLE_NAME=SM_HP_S3_CSI_ROLE_$EKS_CLUSTER_NAME

    # 创建IAM服务账户和角色
    echo "Creating IAM service account for S3 CSI driver..."
    eksctl create iamserviceaccount \\
        --name s3-csi-driver-sa \\
        --namespace kube-system \\
        --override-existing-serviceaccounts \\
        --cluster $EKS_CLUSTER_NAME \\
        --region $AWS_REGION \\
        --attach-policy-arn arn:aws:iam::aws:policy/AmazonS3FullAccess \\
        --role-name $ROLE_NAME \\
        --approve \\
        --role-only || echo "S3 CSI service account already exists"

    # 获取角色ARN
    ROLE_ARN=$(aws iam get-role --role-name $ROLE_NAME --query "Role.Arn" --output text)

    # 安装S3 CSI驱动程序addon
    echo "Installing S3 CSI driver addon..."
    eksctl create addon \\
        --name aws-mountpoint-s3-csi-driver \\
        --cluster $EKS_CLUSTER_NAME \\
        --region $AWS_REGION \\
        --service-account-role-arn $ROLE_ARN \\
        --force

    echo "S3 CSI Driver installation completed"
    '`;

    await this.executeNonBlocking(commands);
  }


  /**
   * 安装 EKS Pod Identity Agent（所有集群都需要）。add-on 已存在时跳过。
   */
  static async installEKSPodIdentity(clusterConfigDir) {
    console.log('Installing EKS Pod Identity Agent...');

    const commands = `cd ${clusterConfigDir} && bash -c 'set -e && source cluster_envs &&

    if aws eks describe-addon --cluster-name \$EKS_CLUSTER_NAME --addon-name eks-pod-identity-agent --region \$AWS_REGION >/dev/null 2>&1; then
        echo "Pod Identity Agent addon already exists, skipping"
        exit 0
    fi

    echo "Creating EKS Pod Identity Agent addon..."
    aws eks create-addon \\
        --cluster-name \$EKS_CLUSTER_NAME \\
        --addon-name eks-pod-identity-agent \\
        --region \$AWS_REGION \\
        --resolve-conflicts OVERWRITE

    echo "EKS Pod Identity Agent installation completed"
    '`;

    await this.executeNonBlocking(commands);
  }

  /**
   * 基础组件：kubeconfig + OIDC、Pod Identity Agent、S3 CSI。
   * 每一步都先检查、已存在就跳过，可以重复调用。同一集群的并发调用共用一次执行。
   */
  static configureBaseDependencies(clusterTag, clusterManager) {
    const running = baseDependencyRuns.get(clusterTag);
    if (running) {
      console.log(`Base dependencies for ${clusterTag} are already being configured, waiting for that run`);
      return running;
    }

    const run = (async () => {
      const configDir = this.getConfigDir(clusterTag, clusterManager);
      console.log(`Configuring base dependencies for: ${clusterTag}`);
      await this.configureKubectlAndOIDC(configDir);
      await this.installEKSPodIdentity(configDir);
      await this.installGeneralDependencies(configDir);
      console.log(`Base dependencies configured for: ${clusterTag}`);
    })().finally(() => baseDependencyRuns.delete(clusterTag));

    baseDependencyRuns.set(clusterTag, run);
    return run;
  }

  /**
   * 面板新建的 EKS 集群在 CloudFormation CREATE_COMPLETE 后调用，此时还没有任何 worker 节点。
   */
  static async configureNewClusterDependencies(clusterTag, clusterManager) {

    await this.configureBaseDependencies(clusterTag, clusterManager);
  }

  /**
   * 获取VPC中的NAT Gateway ID
   * @param {string} vpcId - VPC ID
   * @param {string} region - AWS区域
   * @returns {Promise<string>} NAT Gateway ID
   */
  static async getNatGatewayId(vpcId, region) {
    try {
      const command = `aws ec2 describe-nat-gateways --region ${region} --filter "Name=vpc-id,Values=${vpcId}" "Name=state,Values=available" --query 'NatGateways[0].NatGatewayId' --output text`;
      const result = execSync(command, { encoding: 'utf8' }).trim();

      if (result === 'None' || !result) {
        console.warn(`No available NAT Gateway found in VPC ${vpcId}`);
        return 'nat-placeholder';
      }

      return result;
    } catch (error) {
      console.error('Error getting NAT Gateway:', error);
      return 'nat-placeholder';
    }
  }
}

module.exports = ClusterDependencyManager;
