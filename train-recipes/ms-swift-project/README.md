# MS-Swift Recipe

Training Recipes → MS-Swift Recipe 的配置样例，默认镜像 `hypd-msswift-torch210-pub:v1214`（ms-swift 4.6.2）。

| 文件 | 用途 |
|---|---|
| `sample1-sft.json` | Qwen3-0.6B 全参 SFT（DeepSpeed ZeRO-3） |
| `sample2-grpo.json` | GRPO 参数写法示例（未配置奖励函数，未实测） |

使用：把本目录放到 S3，面板中「MS-Swift 项目」填它的路径（如 `/s3/train-recipes/ms-swift-project/`），「MS-Swift 配置文件名」填上表中的文件名。模型需先下载到 S3（Storage → HuggingFace Download）。

配置要点（ms-swift 4.x）：

- 键即 ms-swift 命令行参数，支持 JSON / YAML，不支持 `ENV` 段。
- `output_dir` 必须指向挂载的目录，否则模型写在容器里，作业结束后随容器清理。样例写到 `/nvme/ckpt-path/`，即 rank 0 所在节点的 `/opt/dlami/nvme/ckpt-path/`；ms-swift 每次启动会在下面新建 `v<序号>-<时间>` 子目录，实际路径见日志里的 `last_model_checkpoint`。故障重启后从头训练。
- 用 `tuner_type`，不再用 `train_type`；需写明 `template`，本地模型目录无法自动选择。
- 3.x 写法的配置只能配合 `hypd-training-op-torch210-pub` 镜像（ms-swift 3.12.6）使用。
- 镜像未安装 Megatron 依赖，`megatron` 命令不可用。
