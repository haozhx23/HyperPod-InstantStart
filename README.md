# HyperPod-InstantStart

<p align="center">
    <a href="https://amzn-chn.feishu.cn/wiki/KKgVwwfiuiof9KkAP0CcYXfnnqd?from=from_copylink" target="_blank">
        <img src="https://img.shields.io/badge/Lark Guide-English-blue" alt="English Documentation">
    </a>
    <a href="https://amzn-chn.feishu.cn/docx/VZfAdXTJKor7TCxPrZdcbGYXnaf?from=from_copylink" target="_blank">
        <img src="https://img.shields.io/badge/飞书文档-中文-orange" alt="Chinese Documentation">
    </a>
</p>

HyperPod InstantStart is a training-and-inference integrated platform built on SageMaker HyperPod. It utilizes standard EKS orchestration and supports training and inference tasks with arbitrary GPU resource granularity. 

## Overview

HyperPod-InstantStart provides a unified interface for managing ML infrastructure, from cluster provisioning to training job orchestration and model serving.

- For training, it leverages HyperPod Training Operator (significantly simplifying distributed configuration with process-level recovery and log exception monitoring; optional).
  - For reinforcement learning, KubeRay serves as the orchestrator for the VERL framework.
- For inference, it supports deployment on single or multi-node setups using arbitrary containers, such as standard vLLM/SGLang or self-built containers, while also providing standardized API exposure (e.g., OpenAI-compatible API). You can self-manage serving with intelligent routing and metrics.
  - You can also use the HyperPod-managed Inference Operator for built-in routing, L1/L2 KV-cache sharing, and integrated observability.
- Additionally, it offers managed MLFlow Tracking Server for storing training metrics, enabling sharing and collaboration with fine-grained IAM permission controls.
- It also introduces Agent-Driven AI Infra: launch the Kiro Agent and build production-grade clusters, model deployments, and managed Operator configurations from scratch through minimal interaction, powered by MCP tools (wrapping project backend APIs for best-practice compliance) and project-level Agent SKILLs that orchestrate complete end-to-end workflows.

## Architecture

![Architecture Diagram](./resources/arch-en.png)


## Installation

The panel runs in a Docker container on an x86_64 Linux EC2 instance. It uses the AWS credentials of that instance to create and manage clusters.

1. Create the workspace instance. This [CloudFormation template](cli-min/pre-requisites/eks-hypd-workspace.yaml) creates the instance with Docker and the AWS tools, an IAM role and an S3 bucket. The role can create and delete infrastructure in your account, so read [IAM_PERMISSIONS.md](cli-min/pre-requisites/IAM_PERMISSIONS.md) first. The bucket name is `<ResourceTag>-s3-<region>`: choose a lowercase `ResourceTag` that makes it unique. Run this command in a copy of this repository on your computer:

   ```bash
   aws cloudformation create-stack --stack-name <name> \
     --template-body file://cli-min/pre-requisites/eks-hypd-workspace.yaml \
     --parameters ParameterKey=ResourceTag,ParameterValue=<name> \
     --capabilities CAPABILITY_NAMED_IAM
   ```

   If the Region has no default VPC, also set `VpcId`, `SubnetId` and `SecurityGroupId`. To use your own instance instead, install Docker on it and attach a role with the same permissions.

2. Connect to the instance with `aws ssm start-session --target <instance ID>` (it needs the [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html)) and change to the user `ubuntu` with `sudo su - ubuntu`. Then start the panel:

   ```bash
   git clone <URL of this repository> instantstart
   cd instantstart/ui-panel
   bash start-prod.sh
   ```

   The script gets the container image, creates an access key and prints it. It also installs the Kiro CLI if the instance does not have it.

3. The panel listens on port 3099 with plain HTTP. Do not open this port to the internet. Forward it to your computer instead, then open `http://localhost:3099` and enter the access key:

   ```bash
   aws ssm start-session --target <instance ID> \
     --document-name AWS-StartPortForwardingSession \
     --parameters '{"portNumber":["3099"],"localPortNumber":["3099"]}'
   ```

   Anyone who has the access key can use the permissions of the instance role. The key stays the same after a restart. You can find it in `ui-panel/config/auth.json`.

To update the panel, run `git pull` and then `bash start-prod.sh` again. The script restarts the panel and keeps your clusters and settings. If this release builds its image on your instance (the script prints `mode=local-build`), run `docker rmi -f instantstart-web:latest` before you start the script. Otherwise the script uses the old image again.


## Demo Videos

### Create HyperPod Cluster
![hypd create](./resources/hypd-create.gif)

### Download Model from HuggingFace
![model download](./resources/model-download.gif)

### Model Deployment from S3
![deploy](./resources/deploy.gif)

### Distributed Verl Training with KubeRay
![verl](./resources/verl.gif)

### Agentic Orchestration and AI Workloads
![agentic](./resources/agentic.gif)

## Key Components

- **Cluster Management**: Supports EKS cluster creation, importing existing EKS clusters, cluster environment configuration, HyperPod cluster creation and scaling
- **Model Management**: Supports multiple S3 CSI configurations, as well as HuggingFace model downloads (CPU Pod)
- **Inference**: Hosting for vLLM, SGLang or any custom container, with support for binding Pods to different Services (no need to repeatedly destroy and create Pods during resource rebalancing)
- **Training**: Supports model training patterns including LlamaFactory and Torch Script
- **Training History**: Integration with SageMaker-managed MLFlow creation and display/sharing of training performance metrics
- **(NEW)Agentic Orchestration**: Provides integrated MCP server for Natural language based AI task orchestration, e.g. Cluster Management, Inference, (Coming Soon) Training & Hosting
- **(NEW)SandBox Service for RL Training**: Provides interactive SandBox Service within the Cluster for (Coding) RL Training

For detailed setup instructions, please refer to [Feishu Doc (zh_cn)](https://amzn-chn.feishu.cn/docx/VZfAdXTJKor7TCxPrZdcbGYXnaf?from=from_copylink), or [Lark Doc (en)](https://amzn-chn.feishu.cn/wiki/KKgVwwfiuiof9KkAP0CcYXfnnqd?from=from_copylink)


## Key Features

- **Agent-driven AI infrastructure** — Just launch the Kiro Agent and, through minimal interaction, build production-grade HyperPod clusters, model deployments, and managed Operator configurations from scratch. Unlike directly letting a coding agent call AWS CLI/SDKs, the project's MCP tools wrap backend APIs to enforce AI-workload best practices (avoiding agent improvisation while cutting interaction rounds and context usage), and project-level Agent SKILLs orchestrate complete business workflows for robust, reproducible multi-step operations — all running in-container with zero local setup. See the **[Agentic]** section of the project manual.
  - For cluster troubleshooting (NCCL, node/GPU, performance, creation failures), install the HyperPod skills from the AWS [`sagemaker-ai`](https://github.com/awslabs/agent-plugins/tree/main/plugins/sagemaker-ai) plugin following its README, which covers Claude Code, Kiro and other agents. In Claude Code: `/plugin marketplace add awslabs/agent-plugins`, then `/plugin install sagemaker-ai@agent-plugins-for-aws`.
- **One-click cluster provisioning & node management** — End-to-end EKS + HyperPod creation (cluster add-ons installed automatically), scaling, and node lifecycle operations from a single interface.
- **High-resilience distributed training** — HyperPod Training Operator greatly simplifies Torch distributed setup and adds business-log anomaly monitoring with process-level restart recovery.
- **RL training orchestration** — Standard KubeRay acts as the orchestrator for the Verl reinforcement-learning framework. The platform can also deploy **sandbox-as-a-service** — isolated, on-demand execution sandboxes exposed as a service — to serve as the interactive environment for agent RL training (e.g. tool-use / code-execution rollouts).
- **Flexible inference serving** — Self-manage any container (e.g. OSS vLLM/SGLang) with intelligent routing and metrics.
  - Or use the HyperPod-managed Inference Operator with built-in intelligent routing, L1/L2 KV-cache sharing, and integrated observability.
- **Karpenter-based autoscaling** — Just-in-time GPU node provisioning that scales capacity to match workload demand.
  - On HyperPod, including HyperPod Spot instances.
- **Model & storage management** — HuggingFace model downloads and flexible S3 storage mounting for training and inference assets.
- **Training observability** — Managed MLflow tracking server for storing metrics, with sharing and collaboration under fine-grained IAM permission controls.
