#!/bin/bash
# set -e

echo "Installing dependencies..."
echo "SMHP TRAINING OP NPROC_PER_NODE: ${NPROC_PER_NODE}"
echo "SMHP TRAINING OP NNODES: ${NNODES}"

LOCAL_WORKDIR=/docker_workspace

cd $LOCAL_WORKDIR

# 只去掉结尾的 /。原来的 %/* 在路径不以 / 结尾时会去掉最后一级目录，复制成上一级目录
cp -r ${SCRIPT_RECIPE_PROJECT_PATH%/}/* ./

# 入口按 bash 执行：Ubuntu 的 sh 是 dash，不支持 bash 语法（数组、[[ ]]、source 等）
exec bash $SCRIPT_RECIPE_ENTRY_PATH

