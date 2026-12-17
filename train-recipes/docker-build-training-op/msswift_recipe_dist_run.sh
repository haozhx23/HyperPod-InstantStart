#!/bin/bash

echo "Installing dependencies..."
echo "SMHP TRAINING OP NPROC_PER_NODE: ${NPROC_PER_NODE}"
echo "SMHP TRAINING OP NNODES: ${NNODES}"

DOCKER_WORKDIR=/docker_workspace

cd $DOCKER_WORKDIR
cp -r ${MSSWIFT_RECIPE_RUN_PATH%/}/* ./
# cp -r /s3/train-recipes/ms-swift-project/* ./

# recipe 自带 ms-swift 源码时按原方式安装；否则用镜像里装好的版本（Dockerfile.msswift 为 4.6.2，
# Dockerfile.torch 为 3.12.6），都没有时装 4.6.2 的 wheel（3.x 的 setup.py 在 Python 3.13 上无法 `pip install -e`）
if [ -d "ms-swift" ]; then
    (cd ms-swift/ && pip install -e .)
elif python -c "import swift" 2>/dev/null; then
    echo "Using ms-swift $(python -c 'import swift; print(swift.__version__)') installed in the image"
else
    echo "ms-swift not found in the image, installing ms-swift==4.6.2..."
    pip install ms-swift==4.6.2
fi

# ms-swift 4.x 只在 `swift` 命令入口读取配置文件，而该入口会自己再起 torchrun；这里由 hyperpodrun 启动模块，
# 所以先把配置展开成命令行参数（规则与 ms-swift 4.6.2 相同，3.x 也能解析）。SWIFT_CONFIG_FILE 让 ms-swift
# 像 `swift sft <config>` 一样把配置文件复制到输出目录
python $DOCKER_WORKDIR/msswift_config_to_args.py "$MSSWIFT_RECIPE_YAML_FILE" > /tmp/msswift_args || exit 1
mapfile -d '' -t MSSWIFT_ARGS < /tmp/msswift_args
export SWIFT_CONFIG_FILE="$DOCKER_WORKDIR/$MSSWIFT_RECIPE_YAML_FILE"

SERVER_LOG_LEVEL=${SERVER_LOG_LEVEL:-info}
    # --post-train-script=$DOCKER_WORKDIR/post_train.sh \
# sleep 3000
hyperpodrun \
    --nnodes=${NNODES} --nproc-per-node=${NPROC_PER_NODE} \
    --server-host=0.0.0.0 --server-port=8080 \
    --server-log-level=${SERVER_LOG_LEVEL} \
    --tee=3 --log_dir=/tmp/hyperpod \
        -m $MSSWIFT_COMMAND_TYPE \
        "${MSSWIFT_ARGS[@]}"
