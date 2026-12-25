---
name: deploy-model
description: Deploy a containerized inference model (vLLM, SGLang, etc.) to the cluster. Use when user wants to deploy a model, start inference service, or serve a model.
---

## Overview

Deploy a containerized inference service by parsing the user's deployment command and calling `inference_deploy_container`.

## Step 1: Collect Information

Ask user for:
- **Deployment command** (required): the full command to run, e.g.:
  ```
  vllm serve /s3/Qwen-Qwen3-0.6B --tensor-parallel-size 1 --host 0.0.0.0 --port 8000
  ```
  ```
  python3 -m sglang.launch_server --model-path Qwen/Qwen3-0.6B --tp-size 1 --host 0.0.0.0 --port 8000
  ```
- **gpuCount** (required): how many GPUs per replica
- **replicas**: how many replicas (default 1)
- **serviceType**: clusterip (default) or external (LoadBalancer)? Don't ask if user doesn't mention it.
- **instanceTypes** (required by the tool): which instance type(s) to schedule on — can be multiple, e.g. ml.g5.xlarge and ml.g5.2xlarge. If user doesn't specify, call `cluster_get_status` to get the instance types in the cluster and use only GPU instance types (ml.g*, ml.p*, g*, p*). Never schedule inference workloads on CPU-only nodes. A type that is not in the cluster leaves the Pods pending.

## Step 2: Parse Command and Infer Parameters

### Engine & Docker Image
- Command contains `vllm` → default image: `vllm/vllm-openai:v0.35.0`
- Command contains `sglang` → default image: `lmsysorg/sglang:v1.0.0`
- Otherwise → ask user for docker image

### Port
- Parse `--port N` from command → use that port
- If not found → default 8000
- The server must listen on all interfaces and on this port. SGLang listens on 127.0.0.1:30000 by default: if the command has no `--host`, add `--host 0.0.0.0`; if it has no `--port`, add `--port 8000`. Show the completed command in Step 3.

### Defaults (do not ask user)
- gpuMemory: -1
- cpuRequest: -1
- memoryRequest: -1
- deploymentName: auto-generated (unless user specifies)

User can override docker image if they specify one explicitly.

The container runs the command directly, without a shell. `$VAR`, pipes, redirections, `&&` and comments are refused; `NAME=value` before the command sets an environment variable.

## Step 3: Confirm and Deploy

1. Call `cluster_list_all` for the active cluster's tag, then show parsed parameters summary:
   - Cluster
   - Docker image (inferred or user-specified)
   - Deployment command
   - GPU count × replicas
   - Port
   - Service type
   - Instance types
2. After user confirms, call `inference_deploy_container` with `clusterTag`. If it is refused because the active cluster has changed, nothing was deployed: tell the user and stop

## Step 4: Verify

1. Call `inference_get_deployment_status` with the returned `deploymentTag`. Call `wait_seconds` (30) and repeat until `ready` is true. Downloading and loading a model takes from a few minutes to more than half an hour
2. If a Pod has a `problem` other than `starting` (for example `Unschedulable`, `ImagePullBackOff`, `CrashLoopBackOff`), stop waiting and show it to the user
3. When the deployment is ready, call `inference_list_services` for the address. If external, show the endpoint URL once available

## Rules

- gpuCount MUST be provided by user. Do NOT infer from tensor-parallel-size or tp-size.
- Docker image: infer from command engine type. Only ask if engine is unrecognizable.
- Port: infer from --port in command. Default 8000.
- serviceType: default clusterip. Only use external if user explicitly asks.
- Do NOT ask about gpuMemory, cpuRequest, memoryRequest, deploymentName unless user brings them up.
- Confirm parameters with user before deploying.
