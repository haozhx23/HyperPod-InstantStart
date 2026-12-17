"""Expand an ms-swift JSON/YAML config into command-line arguments.

ms-swift 4.x reads a config file only in its `swift` CLI entry (swift/cli/main.py, parse_yaml_args), and that
entry then starts its own torchrun. On HyperPod the launcher is hyperpodrun, so msswift_recipe_dist_run.sh runs
the module (e.g. swift.cli.sft) directly and expands the file here, the same way ms-swift 4.6.2 does: every key
becomes --key, list items follow as separate values, dicts are passed as JSON. The arguments are written to
stdout separated by NUL so values containing spaces survive.
"""
import json
import sys

import yaml

path = sys.argv[1]
if path.endswith('.json'):
    with open(path, encoding='utf-8') as f:
        config = json.load(f)
elif path.endswith(('.yaml', '.yml')):
    with open(path, encoding='utf-8') as f:
        config = yaml.safe_load(f)
else:
    sys.exit(f'{path}: expected an ms-swift config ending in .json, .yaml or .yml')

if not isinstance(config, dict):
    sys.exit(f'{path}: expected a mapping of ms-swift arguments, got {type(config).__name__}')
# `swift sft` exports the ENV section before it starts torchrun. hyperpodrun has already started this process,
# so the variables cannot take effect the same way; refuse instead of passing --ENV through.
if 'ENV' in config:
    sys.exit(f'{path}: the ENV section is not supported when launching with hyperpodrun; remove it and set the '
             'variables in the container environment instead')

args = []
for key, value in config.items():
    args.append(f'--{key}')
    if isinstance(value, list):
        args += [str(item) for item in value]
    elif isinstance(value, dict):
        args.append(json.dumps(value, ensure_ascii=False))
    else:
        args.append(str(value))
sys.stdout.write('\0'.join(args))
