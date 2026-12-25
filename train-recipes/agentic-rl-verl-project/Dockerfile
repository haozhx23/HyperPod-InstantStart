# Agentic-RL (veRL Fully Async Policy) training image.
# Base = the Verl recipe image of this project: torch 2.10.0+cu130, vLLM 0.19.1, transformers 5.9.0,
# flash-attn 2.8.3 and veRL v0.9.0 on Python 3.13. ../docker-build-training-op/Dockerfile.verl lists the
# version constraints; veRL after v0.9.0 needs Python < 3.13, which the AWS DLC for torch 2.10 does not have.
# Project CODE/DATA/MODELS live on FSx (mounted at /fsx) — only the framework is baked here.
FROM public.ecr.aws/t5u4s6i0/hypd-verl-torch210-pub:v1118

# The entry scripts and the task configs look for veRL in /workspace/verl
RUN mkdir -p /workspace && ln -s /verl_workspace/verl /workspace/verl
WORKDIR /workspace

# Project runtime deps (tool envs, reward fns, data prep, sandbox manager) on top of the base image.
RUN pip install cachetools requests sympy pyyaml fastapi uvicorn kubernetes pydantic

# Fails if one of them changed a version that veRL and vLLM depend on
RUN python -c "import torch, transformers, vllm; \
from verl.tools.base_tool import BaseTool; \
assert torch.__version__ == '2.10.0+cu130', torch.__version__; \
assert transformers.__version__ == '5.9.0', transformers.__version__; \
assert vllm.__version__.startswith('0.19.1'), vllm.__version__"

ENV VLLM_USE_V1=1 \
    PYTHONUNBUFFERED=1
