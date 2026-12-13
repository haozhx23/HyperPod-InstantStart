# Amazon Ergo SFT LoRA 数据准备

AWS HyperPod Recipes `2.0.12` 的 Ergo 启动脚本通过 `TRAIN_DATA` 和 `VAL_DATA` 接收用户的训练集和验证集。请在 Training Recipes → Amazon Ergo 填写所选 FSx 卷中的实际文件路径。[AWS Ergo 配方](https://github.com/aws/sagemaker-hyperpod-recipes/blob/8a62ef579305f357c664329bdb370873ed5a5daf/recipes_collection/recipes/fine-tuning/ergo-0_9_0/verl-sft-ergo-1-dot-0-p6-b200-48xl-16k-tt-lora.yaml) · [AWS 启动脚本](https://github.com/aws/sagemaker-hyperpod-recipes/blob/8a62ef579305f357c664329bdb370873ed5a5daf/launcher_scripts/ergo-0_9_0/run_verl_sft_ergo_1_dot_0_p6_b200_48xl_16k_tt_lora.sh)

## 文件格式与字段

当前固定的 AWS 训练镜像 `hyperpod-recipes-verl-0-9-0:verl-v1.0.3-smtj`（digest `sha256:8a15612a786c05c8db9df89857b563746c588e4e0580b71ff61096b7b778bb63`）中，`verl/trainer/sft_trainer.py` 的 `create_sft_dataset` 默认选择 `MultiTurnSFTDataset`。镜像内的 `verl/utils/dataset/multiturn_sft_dataset.py` 实现了以下读取逻辑：

- `_read_files_and_process` 对后缀 `.jsonl` 按行解析 JSON，每行写一个对象，字符串中的换行使用 JSON 转义。其他后缀走 Parquet 读取分支。因此普通 `.json` 数组需要先整理，修改文件名不足以完成转换。
- 每条记录可直接提供 `prompt` 和 `completion` 两个文本字段，另可提供 `system`。`convert_hf_to_messages` 会把它们映射为角色消息。记录也可以直接使用非空 `messages` 列表，其中的消息包含 `role` 和 `content`。当前配方监督最后一条 assistant 回复。

SageMaker 文档里的 SFT 示例已经包含 `prompt` 和 `completion`。把每条已格式化记录序列化为 JSONL 即可使用。该页面是通用 SFT 格式参考，Ergo 配方的版本与参数见上面的 AWS 配方链接。[SageMaker 官方 SFT 格式示例](https://docs.aws.amazon.com/sagemaker/latest/dg/model-customize-open-weight-samples.html#model-customize-open-weight-samples-sft)

## 最小冒烟测试样本

`sample-sft-32.jsonl` 是 32 条合成记录，用来确认整条链路能跑通：作业能读到数据、完成训练步并做验证。每条记录是一张两行的财务小表格加一个问题（变化量、两年合计、百分比变化或哪一年更高），`completion` 是按表格算出的答案。内容由脚本生成，不适合用来评估模型效果。

之所以是 32 条：面板固定使用 4 × 8 = 32 张 GPU，Global Batch Size 默认也是 32。镜像中的 SFT trainer 对训练集和验证集的 sampler 与 dataloader 都设置了 `drop_last=True`，凑不满一个 global batch 的数据不会产生任何一步。训练集少于 32 条时，作业在进入训练循环前报错退出；验证集少于 32 条时只打印警告，不产生验证指标。用这份样本按默认 2 个 epoch 训练，共 2 步，每个 epoch 结束验证一次。如果把 Global Batch Size 调大，这份样本就不够用了。

使用时把文件复制到所选 FSx 卷，训练集和验证集填同一个路径。下例同样假设 FSx 卷在本机挂载为 `/fsx`：

```bash
mkdir -p /fsx/datasets/ergo-sample
cp sample-sft-32.jsonl /fsx/datasets/ergo-sample/
```

然后在 Training Recipes → Amazon Ergo 中，把 Training Dataset 和 Validation Dataset 都填为 `/fsx/datasets/ergo-sample/sample-sft-32.jsonl`。

## 从 TAT-QA 作者的原始文件开始

从作者仓库自行取得原始 `tatqa_dataset_train.json` 和 `tatqa_dataset_dev.json`。这些文件按表格组织，包含段落、问题和参考答案。`prepare_tatqa.py` 演示如何把表格、段落和单个问题组合成 `prompt`，把无需单位换算的单段答案写入 `completion`。脚本读取本地文件，输出位置由使用者指定。[作者发布的数据与许可](https://huggingface.co/datasets/next-tat/TAT-QA/tree/c96247f5077eac447f63527fd3dcfdc58bb56d6a)

从本目录运行，替换原始文件路径和输出目录。下例假设所选 FSx 卷在准备数据的机器上挂载为 `/fsx`。

```bash
mkdir -p /fsx/datasets/my-task
uv run --no-project --with pandas python prepare_tatqa.py /path/to/tatqa_dataset_train.json /fsx/datasets/my-task/train.jsonl
uv run --no-project --with pandas python prepare_tatqa.py /path/to/tatqa_dataset_dev.json /fsx/datasets/my-task/validation.jsonl
```
