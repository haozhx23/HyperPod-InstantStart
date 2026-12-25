#!/usr/bin/env python3
# llama-factory-project/ 里有一份相同的副本，修改时两份一起改。启动脚本先把配方目录复制到工作目录，副本会覆盖镜像里的
# 这个文件；hypd-training-op-torch210-pub:v1211 及更早的镜像还不能展开 output_dir 里的 $JOB_NAME，需要这份副本。
import yaml
import os
import sys
import json
from datetime import datetime

def load_yaml(file_path):
    """加载YAML文件"""
    try:
        with open(file_path, 'r') as file:
            return yaml.safe_load(file) or {}
    except FileNotFoundError:
        print(f"错误: 文件 {file_path} 不存在")
        sys.exit(1)
    except yaml.YAMLError as e:
        print(f"错误: YAML解析失败 - {e}")
        sys.exit(1)

def save_yaml(data, file_path):
    """保存YAML文件"""
    try:
        with open(file_path, 'w') as file:
            yaml.safe_dump(data, file, default_flow_style=False, indent=2)
    except Exception as e:
        print(f"错误: 保存文件失败 - {e}")
        sys.exit(1)

def prepare_output_dir(data):
    """展开 output_dir 里的 $JOB_NAME（HPTO 注入，故障重启时不变），让每个作业有自己的输出目录。

    overwrite_output_dir 为 false 时，LlamaFactory 从 output_dir 里最近的 checkpoint 继续，由每个 rank 各自查找。
    多节点而目录在节点本地盘上时，换过节点的 Pod 找不到 checkpoint，各 rank 的步数和权重对不上，训练会挂住
    或得到错误的结果，所以这种情况改为从头训练。
    """
    output_dir = str(data.get('output_dir', ''))
    if 'JOB_NAME' not in output_dir:
        return

    data['output_dir'] = os.path.expandvars(output_dir)
    print(f"output_dir: {data['output_dir']}")

    if os.environ.get('NNODES', '1') != '1' and data['output_dir'].startswith(('/nvme/', '/local/')):
        data['overwrite_output_dir'] = True
        print("多节点作业的 output_dir 在节点本地盘上，故障重启后从头训练。要续训，把 output_dir 改到共享存储")

def main():


    # 获取环境变量
    yaml_file = os.environ.get('LMF_RECIPE_YAML_FILE')
    mlflow_uri = os.environ.get('MLFLOW_TRACKING_URI', '')
    llama_factory_dir = os.environ.get('LMA_RECIPE_LLAMA_FACTORY_DIR', '')
    
    if not yaml_file:
        print("错误: 未设置 LlamaFactory Yaml 配置")
        sys.exit(1)
    
    # 加载YAML数据
    data = load_yaml(yaml_file)
    
    # 处理MLflow配置
    timetag = datetime.now().strftime('%Y%m%d_%H%M%S')
    
    if mlflow_uri and mlflow_uri.strip():
        print("配置MLflow tracking...")
        data['report_to'] = 'mlflow'
        
        # 检查是否存在run_name
        if 'run_name' in data and data['run_name']:
            run_name_value = str(data['run_name'])
            data['run_name'] = f"{run_name_value}_{timetag}"
            print(f"更新run_name: {data['run_name']}")
        else:
            data['run_name'] = f"run_{timetag}"
            print(f"创建run_name: {data['run_name']}")

    else:
        # 只去掉 mlflow：不写 report_to 时 transformers 4.x 默认 "all"，镜像里装了 mlflow 会照样启用
        print("清理MLflow配置...")
        report_to = data.get('report_to')
        if isinstance(report_to, str) and report_to.strip() == 'mlflow':
            data['report_to'] = 'none'
        elif isinstance(report_to, list) and 'mlflow' in report_to:
            data['report_to'] = [r for r in report_to if r != 'mlflow'] or 'none'

    prepare_output_dir(data)

    # 处理dataset_dir配置
    dataset_dir = data.get('dataset_dir')
    
    if dataset_dir is None:
        data['dataset_dir'] = f"{llama_factory_dir}/data"
        print(f"dataset_dir设置为: {llama_factory_dir}/data")
    
    # 保存修改后的YAML
    save_yaml(data, yaml_file)
    print("YAML配置处理完成")

    # mlflow-tags.json 只给 post_train.sh → set_mlflow_tags.py 用，未启用 MLflow 时不需要
    if not (mlflow_uri and mlflow_uri.strip()):
        return

    # 以下字段都是可选的，缺省值与 LlamaFactory 的默认值一致（没有 deepspeed 即 DDP）
    mlflow_lmf_tag_envs = {
        'MLFLOW_RUN': data['run_name'],
        'MODEL': str(data.get('model_name_or_path', '')).rstrip('/').split('/')[-1],
        'DATASET': str(data.get('dataset', '')).split('/')[-1],
        'CUTOFF': str(data.get('cutoff_len', 2048)),
        'ZEROCONF': str(data['deepspeed']).split('/')[-1] if data.get('deepspeed') else 'DDP',
        'MBS': data.get('per_device_train_batch_size', 8),
        'ACCUM': data.get('gradient_accumulation_steps', 1)
    }

    with open('mlflow-tags.json', 'w') as f:
        json.dump(mlflow_lmf_tag_envs, f)

    print("Parsed MLFlow Tags")


if __name__ == "__main__":
    main()
