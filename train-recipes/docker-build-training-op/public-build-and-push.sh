#!/bin/bash

# 设置错误时退出
set -e

algorithm_name=hypd-training-op-torch210-pub
docker_filename=Dockerfile.torch
# MS-Swift recipe 镜像（ms-swift 4.6.2，与 LLaMA-Factory 的 datasets 版本冲突，所以单独构建）：
# algorithm_name=hypd-msswift-torch210-pub
# docker_filename=Dockerfile.msswift
# img_version=v1214
# Verl recipe 镜像（当前发布版本为 img_version=v1118，Dockerfile.verl 自那以后未改）：
# algorithm_name=hypd-verl-torch210-pub
# docker_filename=Dockerfile.verl

img_version=v1211

region=$(aws configure get region)
account=$(aws sts get-caller-identity --query Account --output text)

# 获取 ECR Public 别名
registry_alias=$(aws ecr-public describe-registries --region us-east-1 --query 'registries[0].aliases[0].name' --output text)

echo "Building in region: $region"
echo "Account: $account"
echo "Registry alias: $registry_alias"
echo "Algorithm name: $algorithm_name"

# 登录到私有 ECR
echo "Logging into private ECR..."
aws ecr get-login-password --region ${region} | docker login --username AWS --password-stdin "${account}.dkr.ecr.${region}.amazonaws.com"
# 基础镜像（Dockerfile 里的 FROM）固定在 us-west-2，与当前 region 无关
aws ecr get-login-password --region us-west-2 | docker login --username AWS --password-stdin "763104351884.dkr.ecr.us-west-2.amazonaws.com"

# 登录到 ECR Public (必须使用 us-east-1)
echo "Logging into ECR Public..."
aws ecr-public get-login-password --region us-east-1 | docker login --username AWS --password-stdin public.ecr.aws

# 检查 ECR Public 仓库是否存在
echo "Checking if ECR Public repository exists..."
if ! aws ecr-public describe-repositories --region us-east-1 --repository-names "${algorithm_name}" > /dev/null 2>&1; then
    echo "Creating ECR Public repository: ${algorithm_name}"
    aws ecr-public create-repository --region us-east-1 --repository-name "${algorithm_name}"
else
    echo "ECR Public repository ${algorithm_name} already exists"
fi

# 构建 Docker 镜像
echo "Building Docker image..."
docker build -t ${algorithm_name} -f ${docker_filename} .

# 推送到 ECR Public
fullname="public.ecr.aws/${registry_alias}/${algorithm_name}:${img_version}"
echo "Tagging image as: $fullname"
docker tag ${algorithm_name} ${fullname}

echo "Pushing to ECR Public..."
docker push ${fullname}

echo "Successfully pushed: $fullname"
