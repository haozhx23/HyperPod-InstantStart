/**
 * 节点加速器的计数方式，集群状态页（clusterStatusV2.js）和 HyperPod 推理部署页（utils/hpi/）共用。
 *
 * GPU 节点按卡数计；Neuron 节点按 logical NeuronCore 数计，模型并行度（tensor parallel size）按这个数设置。
 *
 * - 物理 core 数取自机型规格，不用节点上报的 `aws.amazon.com/neuroncore`：它是否已按 LNC
 *   折算取决于 device plugin。2026-12-11 实测 neuron-device-plugin 2.19.16.0 在默认 LNC=2 的
 *   ml.trn2.48xlarge 上报 128（物理数），vLLM 在这台机器上用 `--tensor-parallel-size 64`。
 * - 各系列的每芯片物理 core 数和 LNC 放在 config/neuron-instance-types.json（来源写在文件的
 *   _comment 里）。LNC 在 Kubernetes 里看不到，节点改过 LNC 时改这个文件。每次调用时读取，
 *   改完下次刷新即生效；内容不合法时直接抛错，指出文件和条目。
 * - 按前缀匹配，`trn1n`、`trn2u` 归入 trn1、trn2。不在表里的 Neuron 系列按 Neuron 设备数计数。
 */
const fs = require('fs');
const path = require('path');

const NEURON_CONFIG_PATH = path.join(__dirname, '../../config/neuron-instance-types.json');

const GPU_KEY = 'nvidia.com/gpu';
// 同一批设备的两个资源名，device plugin 两个都上报；部署时按 NEURON_DEVICE_KEYS[0] 申请
const NEURON_DEVICE_KEYS = ['aws.amazon.com/neuron', 'aws.amazon.com/neurondevice'];
const NEURON_CORE_KEY = 'aws.amazon.com/neuroncore';

function loadNeuronFamilies() {
  const { families } = JSON.parse(fs.readFileSync(NEURON_CONFIG_PATH, 'utf8'));
  if (!Array.isArray(families)) {
    throw new Error(`config/neuron-instance-types.json: "families" must be an array, got ${JSON.stringify(families)}`);
  }
  for (const f of families) {
    const valid = typeof f?.prefix === 'string' && f.prefix !== '' &&
      [1, 2].includes(f.lnc) && Number.isInteger(f.coresPerDevice) && f.coresPerDevice > 0 &&
      f.coresPerDevice % f.lnc === 0;
    if (!valid) {
      throw new Error(`config/neuron-instance-types.json: invalid family ${JSON.stringify(f)} ` +
        '(expected prefix: non-empty string, lnc: 1 or 2, coresPerDevice: positive integer divisible by lnc)');
    }
  }
  return families;
}

/** 实例类型对应的 Neuron 系列配置（{ prefix, coresPerDevice, lnc }），不是 Neuron 系列时为 null。 */
function neuronFamilyFor(instanceType) {
  return loadNeuronFamilies().find(f => String(instanceType).replace(/^ml\./, '').startsWith(f.prefix)) || null;
}

const sumContainerRequests = (spec, resourceKey) => (spec?.containers || []).reduce(
  (sum, container) => sum + (parseInt(container.resources?.requests?.[resourceKey]) || 0), 0
);

/**
 * Pod 对各类加速器资源的请求量（原始单位：GPU 卡数、Neuron 设备数、device plugin 上报的 NeuronCore 数）
 */
function podAcceleratorRequests(spec) {
  return {
    gpuRequest: sumContainerRequests(spec, GPU_KEY),
    neuronDeviceRequest: NEURON_DEVICE_KEYS.reduce((sum, key) => sum + sumContainerRequests(spec, key), 0),
    neuronCoreRequest: sumContainerRequests(spec, NEURON_CORE_KEY)
  };
}

/**
 * 节点的加速器计数方式。total / allocatable / podRequest 都用同一个单位：
 * GPU 节点按卡数；Neuron 节点按 logical NeuronCore 数，未识别的 Neuron 系列按设备数。
 * 没有加速器的节点 unit 为 null，计数为 0。
 * resourceName / perDevice：部署时申请的资源名，以及一个该资源对应几个计数单位
 * （GPU 为 1；Neuron 为每颗设备的 logical NeuronCore 数）。
 */
function nodeAccelerator(node, instanceType) {
  const capacity = node.status?.capacity || {};
  const allocatable = node.status?.allocatable || {};
  const neuronDevices = parseInt(capacity[NEURON_DEVICE_KEYS[0]] || capacity[NEURON_DEVICE_KEYS[1]]) || 0;

  if (neuronDevices === 0) {
    const total = parseInt(capacity[GPU_KEY]) || 0;
    return {
      unit: total > 0 ? 'gpu' : null,
      lnc: null,
      resourceName: total > 0 ? GPU_KEY : null,
      perDevice: 1,
      total,
      allocatable: parseInt(allocatable[GPU_KEY]) || 0,
      podRequest: pod => pod.gpuRequest
    };
  }

  const family = neuronFamilyFor(instanceType);
  const perDevice = family ? family.coresPerDevice / family.lnc : 1;
  const total = neuronDevices * perDevice;
  // NeuronCore 请求按“本节点总量 / 上报的 neuroncore 容量”折算，不依赖上报值是物理数还是 logical 数
  const reportedCores = parseInt(capacity[NEURON_CORE_KEY]) || 0;
  const perReportedCore = reportedCores > 0 ? total / reportedCores : 0;
  const allocatableDevices = parseInt(allocatable[NEURON_DEVICE_KEYS[0]] || allocatable[NEURON_DEVICE_KEYS[1]]) || 0;
  return {
    unit: family ? 'neuroncore' : 'neurondevice',
    lnc: family ? family.lnc : null,
    resourceName: NEURON_DEVICE_KEYS[0],
    perDevice,
    total,
    allocatable: allocatableDevices * perDevice,
    podRequest: pod => pod.neuronDeviceRequest * perDevice + pod.neuronCoreRequest * perReportedCore
  };
}

module.exports = {
  GPU_KEY,
  NEURON_DEVICE_KEYS,
  NEURON_CORE_KEY,
  neuronFamilyFor,
  podAcceleratorRequests,
  nodeAccelerator
};
