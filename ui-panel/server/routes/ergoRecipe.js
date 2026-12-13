const express = require('express');
const fs = require('fs/promises');
const path = require('path');
const { randomUUID } = require('crypto');
const YAML = require('yaml');
const { renderTemplate, patches: P } = require('../utils/renderTemplate');
const { runKubectl } = require('../utils/kubectl');
const { resolveClusterTarget } = require('../utils/kubectlContext');

const router = express.Router();
const recipeDir = path.join(__dirname, '../../templates/ergo');
const deploymentsDir = path.join(__dirname, '../../deployments/trainings');
// The same S3 claim the other training templates mount at /s3. Ergo mounts it only for a model under /s3/.
const s3Claim = 's3-claim';
const modelId = 'Amazon-FMR/Ergo-bf16';
const dnsLabel = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/;
const imageRef = /^[a-z0-9][a-z0-9._/:@-]*$/i;

async function readTrainingConfig() {
  return YAML.parse(await fs.readFile(path.join(recipeDir, 'verl_config.yaml'), 'utf8'));
}

// Bounds and choices follow AWS 2.0.12 base_override_parameters and the verl SFT template.
// Defaults come from the resolved Ergo config, including its FSDP2 LoRA fields.
function parameterFields(config) {
  return [
    { section: 'optim', key: 'lr', label: 'Learning Rate', min: 1e-7, max: 0.001, step: 0.00001 },
    { section: 'trainer', key: 'total_epochs', label: 'Epochs', min: 1, max: 100, step: 1 },
    { section: 'model', key: 'lora_rank', label: 'LoRA Rank', choices: [8, 16, 32, 64, 128] },
    { section: 'model', key: 'lora_alpha', label: 'LoRA Alpha', choices: [16, 32, 64, 128, 256] },
    { section: 'data', key: 'train_batch_size', label: 'Global Batch Size', choices: [32, 64, 128, 256, 512, 1024] },
    { section: 'data', key: 'max_length', label: 'Max Sequence Length (tokens)', min: 256, max: config.data.max_length, step: 1 },
    { section: 'optim', key: 'lr_scheduler_type', label: 'Learning Rate Schedule', choices: ['cosine', 'constant'], advanced: true },
    { section: 'optim', key: 'lr_warmup_steps_ratio', label: 'Warmup Ratio', min: 0, max: 1, step: 0.01, advanced: true },
    { section: 'optim', key: 'weight_decay', label: 'Weight Decay', min: 0, max: 1, step: 0.01, advanced: true },
    { section: 'optim', key: 'clip_grad', label: 'Gradient Clipping Threshold', min: 0, max: 5, step: 0.1, advanced: true },
    { section: 'model', key: 'lora_dropout', label: 'LoRA Dropout', min: 0, max: 1, step: 0.01, advanced: true },
  ];
}

// The AWS recipe image is pinned by digest in job.yaml. The panel offers it as the default; users may replace it.
async function readRecipeImage() {
  const job = YAML.parse(await fs.readFile(path.join(recipeDir, 'job.yaml'), 'utf8'));
  return job.spec.replicaSpecs[0].template.spec.containers[0].image;
}

async function recipeDefaults() {
  const config = await readTrainingConfig();
  return {
    dockerImage: await readRecipeImage(),
    trainFile: '',
    validationFile: '',
    parameters: parameterFields(config).map(({ section, key, ...field }) => ({
      key, ...field, defaultValue: config[section][key],
    })),
  };
}

router.get('/ergo-recipe/defaults', async (_req, res) => {
  res.json({ success: true, ...await recipeDefaults() });
});

function applyOverrides(config, overrides = {}) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return 'Expected a hyperparameter object.';
  const fields = parameterFields(config);
  for (const [key, value] of Object.entries(overrides)) {
    const field = fields.find(f => f.key === key);
    if (!field) return `Unknown hyperparameter: ${key}.`;
    if (field.choices) {
      if (!field.choices.includes(value)) return `${field.label} must be one of ${field.choices.join(', ')}.`;
    } else {
      if (!Number.isFinite(value) || value < field.min || value > field.max) return `${field.label} must be between ${field.min} and ${field.max}.`;
      if (field.step === 1 && !Number.isInteger(value)) return `${field.label} must be an integer.`;
    }
    config[field.section][key] = value;
  }
}

// Live claim/PV pairs in the job namespace. The storage settings list also includes saved declarations
// that may no longer exist.
async function listBindings(context) {
  const [claims, volumes] = await Promise.all(['pvc', 'pv'].map(kind =>
    runKubectl(['get', kind, '-o', 'json'], { context }).then(text => JSON.parse(text).items)
  ));
  const byName = new Map(volumes.map(pv => [pv.metadata.name, pv]));
  return claims.map(claim => ({ claim, pv: byName.get(claim.spec.volumeName) })).filter(({ claim, pv }) =>
    claim.status?.phase === 'Bound' && !claim.metadata.deletionTimestamp &&
    pv?.status?.phase === 'Bound' && !pv.metadata.deletionTimestamp && pv.spec.claimRef?.uid === claim.metadata.uid);
}

// Training writes checkpoints to /fsx, so the FSx binding must be writable from several nodes.
function readyFsxVolumes(bindings) {
  return bindings.filter(({ claim, pv }) => pv.spec.csi?.driver === 'fsx.csi.aws.com' &&
      !pv.spec.csi.readOnly && !pv.spec.mountOptions?.includes('ro') && pv.spec.volumeMode !== 'Block' &&
      claim.spec.accessModes?.includes('ReadWriteMany'))
    .map(({ claim, pv }) => ({ pvcName: claim.metadata.name, uid: claim.metadata.uid,
      namespace: claim.metadata.namespace, pvName: pv.metadata.name }))
    .sort((a, b) => a.pvcName.localeCompare(b.pvcName));
}

router.get('/ergo-recipe/options', async (_req, res) => {
  try {
    const { context, clusterTag } = resolveClusterTarget();
    const [bindings, defaults] = await Promise.all([listBindings(context), recipeDefaults()]);
    const volumes = readyFsxVolumes(bindings);
    res.json({ success: true, clusterTag, volumes, parameters: defaults.parameters });
  } catch (error) {
    res.status(503).json({ success: false, error: error.message });
  }
});

function isPathUnder(root, value) {
  return typeof value === 'string' && value.startsWith(root) &&
    value.length > root.length && !value.split('/').includes('..') &&
    !value.includes('${') && !/[\x00-\x1f]/.test(value);
}

function validateInputs({ jobName, pvcName, dockerImage, modelPath, trainFile, validationFile, outputRoot }) {
  if (typeof jobName !== 'string' || jobName.length > 40 || !dnsLabel.test(jobName)) {
    return 'Use a job name of up to 40 lowercase letters, digits or hyphens, starting and ending with a letter or digit.';
  }
  if (typeof pvcName !== 'string' || pvcName.length > 253 ||
      !pvcName.split('.').every(label => label.length <= 63 && dnsLabel.test(label))) {
    return 'Enter the name of the shared filesystem PVC in the job namespace.';
  }
  // Omitted means the recipe image in job.yaml.
  if (dockerImage !== undefined && (typeof dockerImage !== 'string' || dockerImage.length > 512 || !imageRef.test(dockerImage))) {
    return 'Enter a container image such as registry/repository:tag or registry/repository@sha256:digest.';
  }
  // The model ID still works, but then every Pod downloads the weights. The panel recommends a shared directory.
  if (modelPath !== modelId && !isPathUnder('/fsx/', modelPath) && !isPathUnder('/s3/', modelPath)) {
    return `Use ${modelId} or its downloaded directory under /fsx/ or /s3/.`;
  }
  for (const [label, value] of Object.entries({ trainFile, validationFile, outputRoot })) {
    if (!isPathUnder('/fsx/', value)) return `${label} must be a literal path under /fsx/.`;
  }
}

router.get('/ergo-recipe/capacity', async (_req, res) => {
  try {
    const { context } = resolveClusterTarget();
    const output = await runKubectl(['get', 'nodes', '-l',
      'node.kubernetes.io/instance-type=ml.p6-b200.48xlarge', '-o', 'json'], { context, dedup: true });
    const readyNodes = JSON.parse(output).items.filter(node =>
      !node.spec?.unschedulable && node.status?.conditions?.some(c => c.type === 'Ready' && c.status === 'True') &&
      Number(node.status.allocatable?.['nvidia.com/gpu']) >= 8 &&
      Number(node.status.allocatable?.['vpc.amazonaws.com/efa']) >= 8
    ).length;
    res.json({ success: true, readyNodes });
  } catch (error) {
    res.status(503).json({ success: false, error: error.message });
  }
});

// Preview and create share the same render so the inspected manifest is exactly what gets submitted.
router.post(['/ergo-recipe/preview', '/launch-ergo-training'], async (req, res) => {
  const inputs = req.body || {};
  const problem = validateInputs(inputs);
  if (problem) return res.status(400).json({ success: false, error: problem });
  const { jobName, pvcName, dockerImage, modelPath, trainFile, validationFile, outputRoot } = inputs;
  try {
    const config = await readTrainingConfig();
    const invalid = applyOverrides(config, inputs.hyperparameters);
    if (invalid) return res.status(400).json({ success: false, error: invalid });
    config.model.path = modelPath;
    config.model.tokenizer_path = modelPath;
    config.data.train_files = trainFile;
    config.data.val_files = validationFile;
    config.trainer.default_local_dir = path.posix.join(outputRoot, jobName);
    const modelOnS3 = modelPath.startsWith('/s3/');
    const podSpec = ['spec', 'replicaSpecs', 0, 'template', 'spec'];
    const patches = [];
    if (dockerImage !== undefined) patches.push(P.set([...podSpec, 'containers', 0, 'image'], dockerImage));
    if (modelOnS3) {
      patches.push(
        P.append([...podSpec, 'volumes'], { name: 's3', persistentVolumeClaim: { claimName: s3Claim } }),
        P.append([...podSpec, 'containers', 0, 'volumeMounts'], { name: 's3', mountPath: '/s3', readOnly: true }),
      );
    }
    const manifest = renderTemplate(path.join(recipeDir, 'job.yaml'), { values: {
      JOB_NAME: jobName, PVC_NAME: pvcName, TRAINING_CONFIG: YAML.stringify(config, { lineWidth: 0 }),
    }, patches });
    if (req.path === '/ergo-recipe/preview') return res.json({ success: true, manifest });

    const { context, clusterTag } = resolveClusterTarget();
    if (inputs.clusterTag !== undefined && inputs.clusterTag !== clusterTag) {
      return res.status(409).json({ success: false, error: 'The active cluster changed. Refresh the FSx volumes.' });
    }
    const bindings = await listBindings(context);
    const volume = readyFsxVolumes(bindings).find(v => v.pvcName === pvcName && (inputs.pvcUid === undefined || inputs.pvcUid === v.uid));
    if (!volume) return res.status(409).json({ success: false, error: `No ready, writable FSx binding for ${pvcName}. Refresh the FSx volumes.` });
    if (modelOnS3 && !bindings.some(({ claim, pv }) => claim.metadata.name === s3Claim && pv.spec.csi?.driver === 's3.csi.aws.com')) {
      return res.status(409).json({ success: false, error: `The model is under /s3/, but ${s3Claim} is not a bound S3 claim in ${volume.namespace}.` });
    }
    await fs.mkdir(deploymentsDir, { recursive: true });
    const savedTemplate = `${jobName}-${randomUUID()}.yaml`;
    const file = path.join(deploymentsDir, savedTemplate);
    await fs.writeFile(file, manifest, { flag: 'wx' });
    // create rejects name collisions. A repeated submit cannot edit a running job's configuration.
    await runKubectl(['create', '-n', volume.namespace, '-f', file], { context, timeout: 60000 });
    res.json({ success: true, jobName, savedTemplate, message: `Submitted Ergo training job ${jobName}` });
  } catch (error) {
    res.status(error.stderr?.includes('(AlreadyExists)') ? 409 : 500).json({ success: false, error: error.message });
  }
});

module.exports = router;
