# Verl Recipe

Training Recipes → Verl Recipe 的入口脚本样例，以 KubeRay RayJob 运行。默认镜像 `hypd-verl-torch210-pub:v1118`（verl v0.9.0、vLLM 0.19.1、torch 2.10、Python 3.13）。

| 文件 | 用途 |
|---|---|
| `qwen-06b-grpo-kuberay.sh` | Qwen3-0.6B 在 GSM8K 上的 GRPO 训练，启动时先生成数据 |
| `download_data_and_model.sh` | 单独执行 GSM8K 数据预处理 |

使用：把本目录放到 S3，面板中「入口脚本路径」填 `/s3/train-recipes/verl-project/qwen-06b-grpo-kuberay.sh`，存储挂载勾选 S3。模型需先下载到 `/s3/Qwen-Qwen3-0.6B`（Storage → HuggingFace Download）。

要点：

- 节点数和每节点 GPU 数由面板通过 `INSTRT_NUM_NODES`、`INSTRT_PROC_PER_NODE` 传入；路径后可追加 Hydra 参数覆盖脚本中的默认值，如 `trainer.total_epochs=1`。
- checkpoint 写到 `/fsx/ckpt-path/verl/<作业名>/`（勾选 FSx 时）或 `/ckpt-path/verl/<作业名>/`（节点本地盘，宿主机上是 `/opt/dlami/nvme/checkpoints/`），保留最近 2 个。多节点请勾选 FSx：否则分片分散在各节点的本地盘上，不能直接合并或续训。
- 脚本使用 `set -e`，训练失败时 RayJob 也会显示失败。
- verl v0.9.1 起要求 Python <3.13，而 DLC 的 torch 2.10 只有 Python 3.13，所以镜像停在 v0.9.0。
