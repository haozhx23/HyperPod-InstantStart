#!/bin/bash
# set -e

echo "Installing dependencies..."
echo "SMHP TRAINING OP NPROC_PER_NODE: ${NPROC_PER_NODE}"
echo "SMHP TRAINING OP NNODES: ${NNODES}"

LOCAL_WORKDIR=/docker_workspace
export LMA_RECIPE_LLAMA_FACTORY_DIR=$LOCAL_WORKDIR/LLaMA-Factory
LMA_RECIPE_LLAMA_FACTORY_LAUNCHER=$LMA_RECIPE_LLAMA_FACTORY_DIR/src/llamafactory/launcher.py

cd $LOCAL_WORKDIR
cp -r ${LMF_RECIPE_RUN_PATH%/}/* ./

# 镜像里已按 editable 方式装好 v0.9.5。只有 recipe 目录自带 LLaMA-Factory 源码（上面的 cp 覆盖了镜像里的副本）
# 或镜像里没有时才安装，避免每个 Pod 每次启动（包括故障后重启）都重新解析依赖
if [ -d "${LMF_RECIPE_RUN_PATH%/}/LLaMA-Factory" ]; then
    echo "Installing LLaMA-Factory from the recipe directory..."
    (cd LLaMA-Factory && pip install -e . --no-build-isolation)
elif [ ! -d "LLaMA-Factory" ]; then
    echo "LLaMA-Factory directory not found, cloning from GitHub..."
    git clone --depth 1 -b v0.9.5 https://github.com/hiyouga/LlamaFactory.git LLaMA-Factory
    (cd LLaMA-Factory && pip install -e . --no-build-isolation && pip install -r requirements/metrics.txt)
fi

echo "LlamaFactory Yaml adapt"

python lmf_process_train_yaml.py

echo "LlamaFactory Yaml adapt done."

# runtag=$(date '+%Y%m%d_%H%M%S')
# export MLFLOW_RUN_NAME="run-$runtag"

# envsubst < $LMF_RECIPE_YAML_FILE > current_lmf_conf.yaml

# # Generate post-train script
# echo "Generating post-train script..."
# cat > post_train.sh << 'EOF'
# #!/bin/bash
# # Post-train script to set MLflow tags in background
# nohup python set_mlflow_tags.py > /tmp/hyperpod/mlflow_tags.log 2>&1 &
# exit 0
# EOF
# chmod +x post_train.sh

SERVER_LOG_LEVEL=${SERVER_LOG_LEVEL:-info}

# Start training
hyperpodrun \
    --nnodes=${NNODES} --nproc-per-node=${NPROC_PER_NODE} \
    --server-host=0.0.0.0 --server-port=8080 \
    --server-log-level=${SERVER_LOG_LEVEL} \
    --tee=3 --log_dir=/tmp/hyperpod \
    --post-train-script=$LOCAL_WORKDIR/post_train.sh \
    $LMA_RECIPE_LLAMA_FACTORY_LAUNCHER \
        $LMF_RECIPE_YAML_FILE

