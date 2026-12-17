# 训练镜像

各 recipe 镜像的 Dockerfile 和容器入口脚本，均基于 DLC `pytorch-training:2.10.0-gpu-py313-cu130-ubuntu22.04-ec2`。

| Dockerfile | 镜像（`public.ecr.aws/t5u4s6i0/`） | 用于 |
|---|---|---|
| `Dockerfile.torch` | `hypd-training-op-torch210-pub:v1211` | Torch / LlamaFactory / Script recipe，自定义训练页 HyperPod Job |
| `Dockerfile.msswift` | `hypd-msswift-torch210-pub:v1214` | MS-Swift recipe |

Verl recipe 使用 `Dockerfile.verl`（`hypd-verl-torch210-pub:v1118`）。

- MS-Swift 单独构建：ms-swift 4.x 需要的 datasets 版本超出 LlamaFactory 的上限。
- `*_recipe_dist_run.sh` 是容器入口：先把 recipe 目录复制到 `/docker_workspace`，再用 `hyperpodrun` 启动训练。
- 发布：修改 `public-build-and-push.sh` 顶部的 `algorithm_name`、`docker_filename`、`img_version` 后运行。
