/**
 * HyperPod Inference — endpoint inspection (PLAN.md §4.3 / §4.4 / §5.2).
 *
 * Two layers:
 * - Pure functions (detectMode, detectEngine, deriveHealth, derivePhases,
 *   collectConditions, collectRelated, groupResources, buildLiveTopology,
 *   summarizeEndpoint …) that turn already-fetched Kubernetes objects into the
 *   API shapes. Unit-tested with the sanitized samples in developer-docs.
 * - kubectl wrappers (listEndpoints, inspectEndpoint, getEndpointEvents,
 *   resolveEndpointAccess, withEndpointBaseUrl) that fetch those objects with
 *   runKubectl() and pin one cluster context per call.
 *
 * What an IEC owns, as observed on the live cluster (operator v3.8.3, add-on
 * v3.0.0, 2026-12-07):
 * - Owner-referenced to the IEC: cert-manager Certificate / Issuer, ConfigMaps
 *   iec-<name>-{lua,nginx,otel}, the generated DynamoGraphDeployment.
 * - Not owner-referenced (matched by name / label): Deployment <name> (labels
 *   app=<name>, deploying-service=hyperpod-inference, also status.selector),
 *   Service <name>-routing-service (443 → sidecar 8081, plain HTTP), Ingress
 *   alb-<name>, PVC inference-s3-pvc-<name>-inf, ConfigMap
 *   parallel-copy-configmap-<name>-inf.
 * - With intelligent routing or DPD the operator puts a router in front of the
 *   pods. Its objects are in hyperpod-inference-system, without owner or labels
 *   that point to the IEC: Deployment <name>-<ns>-router, Service
 *   <name>-<ns>-routing-service (443 → router 8081, plain HTTP), Ingress
 *   alb-<name>-<ns> (live 2026-12-25 for intelligent routing; AWS doc for DPD,
 *   whose Deployments are prefill-<name> and decode-<name>).
 * - Inference Gateway controller (owner IGC, label
 *   inference.sagemaker.aws.amazon.com/scheduler=<name>): EPP Deployment /
 *   Service / ConfigMaps / NetworkPolicy and the InferencePool <name>.
 * Ownership chains (Deployment → ReplicaSet → Pod, DGD → Grove → Pod) are
 * followed through ownerReferences.
 */

const YAML = require('yaml');
const { runKubectl } = require('../kubectl');
const kubectlContext = require('../kubectlContext');
const { withServicePortForward } = require('./inClusterHttp');
const { POD_METRICS_NEED_A_POD } = require('./servingRules');
const { nodeAccelerator, neuronFamilyFor, NEURON_DEVICE_KEYS, NEURON_CORE_KEY } = require('../accelerators');

const IEC = 'inferenceendpointconfigs.inference.sagemaker.aws.amazon.com';
const DGD = 'dynamographdeployments.nvidia.com';
const GPU = 'nvidia.com/gpu';
const EFA = 'vpc.amazonaws.com/efa';

// Secrets are deliberately not read (their payload would come along), so the
// counts exclude e.g. <IEC>-tls-secret-* and Grove's <IEC>-ic-sat.
const CORE_KINDS = 'deployments,replicasets,services,ingresses,configmaps,networkpolicies,pods,persistentvolumeclaims,horizontalpodautoscalers,'
  + 'serviceaccounts,roles.rbac.authorization.k8s.io,rolebindings.rbac.authorization.k8s.io';
// CRD-backed kinds; any of them may be missing on a given cluster.
const OPTIONAL_KINDS = [
  'certificates.cert-manager.io',
  'issuers.cert-manager.io',
  'scaledobjects.keda.sh',
  'inferencepools.inference.networking.k8s.io',
  'httproutes.gateway.networking.k8s.io',
  'podgroups.scheduling.run.ai',
  DGD,
  'dynamocomponentdeployments.nvidia.com',
  'podcliquesets.grove.io',
  'podcliques.grove.io',
  'podcliquescalinggroups.grove.io',
  'podgangs.scheduler.grove.io',
  'sagemakerendpointregistrations.inference.sagemaker.aws.amazon.com',
];

const MANAGERS = {
  operator: 'Inference Operator',
  dynamo: 'Dynamo platform (operator · Grove · KAI)',
  gateway: 'Inference Gateway controller',
  keda: 'KEDA',
  aws: 'AWS',
  hyperpod: 'HyperPod',
};

const OPERATOR_NAMESPACE = 'hyperpod-inference-system';
const ROUTER_KINDS = 'deployments,replicasets,services,ingresses,pods';

const GATEWAY_LABEL_SCHEDULER = 'inference.sagemaker.aws.amazon.com/scheduler';
const GATEWAY_LABEL_CONFIG = 'inference.sagemaker.aws.amazon.com/config-name';

// ---------------------------------------------------------------------------
// small helpers

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function isNotFound(err) {
  const text = `${err && err.message} ${err && err.stderr}`;
  return /\(NotFound\)|NotFound|not found/.test(text) && !(err && err.isResourceTypeNotFound);
}

function itemsOf(obj) {
  if (!obj) return [];
  if (Array.isArray(obj.items)) return obj.items;
  return obj.kind ? [obj] : [];
}

function cond(obj, type) {
  return ((obj && obj.status && obj.status.conditions) || []).find((c) => c.type === type) || null;
}

function intOr(v, d) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

// 容器对加速器资源的请求，原始单位（GPU 卡数 / Neuron 设备数 / device plugin 上报的 NeuronCore 数）。
// limits 优先：扩展资源的 requests 必须等于 limits，只写 limits 时 requests 也是这个值。
function acceleratorRequestsOfPod(pod) {
  const out = { gpuRequest: 0, neuronDeviceRequest: 0, neuronCoreRequest: 0 };
  for (const c of (pod.spec && pod.spec.containers) || []) {
    const r = c.resources || {};
    const q = (key) => intOr((r.limits && r.limits[key]) || (r.requests && r.requests[key]), 0);
    out.gpuRequest += q(GPU);
    out.neuronDeviceRequest += NEURON_DEVICE_KEYS.reduce((sum, key) => sum + q(key), 0);
    out.neuronCoreRequest += q(NEURON_CORE_KEY);
  }
  return out;
}

/**
 * Pod 占用的加速器：{ count, unit }，单位见 utils/accelerators.js（GPU 卡数 / logical NeuronCore 数）。
 * 已调度的 Pod 按所在节点折算。还没调度的 Pod：Neuron 整设备请求按端点 instanceType 的系列折算；
 * 只请求了 NeuronCore 时没有节点就不知道上报口径（物理数还是 logical 数），count 为 null。
 */
function podAccelerators(pod, node, root) {
  const raw = acceleratorRequestsOfPod(pod);
  if (node) {
    const accel = nodeAccelerator(node, nodeInfo(node).instanceType);
    return { count: accel.podRequest(raw), unit: accel.unit };
  }
  if (raw.gpuRequest) return { count: raw.gpuRequest, unit: 'gpu' };
  if (!raw.neuronDeviceRequest && !raw.neuronCoreRequest) return { count: 0, unit: null };
  const family = neuronFamilyFor((root && root.spec && root.spec.instanceType) || '');
  const unit = family ? 'neuroncore' : 'neurondevice';
  if (raw.neuronCoreRequest) return { count: null, unit };
  return { count: family ? raw.neuronDeviceRequest * (family.coresPerDevice / family.lnc) : raw.neuronDeviceRequest, unit };
}

function maxTime(times) {
  const ts = times.filter(Boolean).sort();
  return ts.length ? ts[ts.length - 1] : null;
}

function argValue(args, flag) {
  if (!Array.isArray(args)) return null;
  for (let i = 0; i < args.length; i += 1) {
    const a = String(args[i]);
    if (a === flag && i + 1 < args.length) return String(args[i + 1]);
    if (a.startsWith(`${flag}=`)) return a.slice(flag.length + 1);
  }
  return null;
}

// ---------------------------------------------------------------------------
// mode / engine / health

function detectMode(obj) {
  if (!obj) return 'unknown';
  if (obj.kind === 'DynamoGraphDeployment') return 'dgd';
  const spec = obj.spec || {};
  if (spec.dynamoSpec) return spec.dynamoSpec.disaggregation ? 'dynamo-disagg' : 'dynamo-agg';
  if (spec.pdSpec) return 'dpd';
  return 'standard';
}

function engineFromText(text) {
  const t = String(text || '').toLowerCase();
  if (!t) return null;
  if (t.includes('sglang')) return 'sglang';
  if (t.includes('vllm')) return 'vllm';
  if (t.includes('djl') || t.includes('lmi')) return 'lmi';
  if (t.includes('text-generation-inference') || t.includes('tgi')) return 'tgi';
  return null;
}

/**
 * DGD components, normalized across API versions:
 * nvidia.com/v1beta1 (Dynamo 1.6, this cluster) has `spec.components[]` with a
 * podTemplate; v1alpha1 had a `spec.services` map with extraPodSpec.mainContainer.
 */
function dgdServices(dgd) {
  const spec = (dgd && dgd.spec) || {};
  if (Array.isArray(spec.components)) {
    return spec.components.map((c) => {
      const containers = (c.podTemplate && c.podTemplate.spec && c.podTemplate.spec.containers) || [];
      const main = containers.find((x) => x.name === 'main') || containers[0] || {};
      return { key: c.name, componentType: c.componentType, subComponentType: c.subComponentType, replicas: c.replicas, main };
    });
  }
  return Object.entries(spec.services || {}).map(([key, svc]) => ({
    key,
    componentType: svc && svc.componentType,
    subComponentType: svc && svc.subComponentType,
    replicas: svc && svc.replicas,
    main: (svc && svc.extraPodSpec && svc.extraPodSpec.mainContainer) || {},
  }));
}

function detectEngine(obj) {
  if (!obj) return 'unknown';
  if (obj.kind === 'DynamoGraphDeployment') {
    const spec = obj.spec || {};
    if (spec.backendFramework) return spec.backendFramework;
    for (const s of dgdServices(obj)) {
      const mc = s.main;
      const e = engineFromText(`${mc.image || ''} ${(mc.command || []).join(' ')} ${(mc.args || []).join(' ')}`);
      if (e) return e;
    }
    return 'unknown';
  }
  const spec = obj.spec || {};
  if (spec.dynamoSpec) return spec.dynamoSpec.modelServer || 'vllm';
  const w = spec.worker || {};
  return engineFromText(`${(w.command || []).join(' ')} ${w.image || ''}`) || 'custom';
}

const FAILED_STATES = new Set(['DeploymentFailed', 'DeletionFailed', 'Failed']);

function firstProblemCondition(conditions) {
  return (conditions || []).find((c) => c && c.reason && c.reason !== 'Success'
    && !(c.type === 'DeploymentComplete' && c.status === 'True')
    && !(c.type === 'Ready' && c.status === 'True')) || null;
}

/** @returns {{state: string, health: 'ok'|'progressing'|'failed', reason: string|null}} */
function deriveHealth(obj) {
  const status = (obj && obj.status) || {};
  if (obj && obj.kind === 'DynamoGraphDeployment') {
    const ready = cond(obj, 'Ready');
    const state = status.state || (ready && ready.status === 'True' ? 'Ready' : 'Pending');
    if (ready && ready.status === 'True') return { state, health: 'ok', reason: null };
    if (/fail/i.test(String(status.state || ''))) {
      return { state, health: 'failed', reason: (ready && (ready.reason || ready.message)) || status.state };
    }
    return { state, health: 'progressing', reason: ready ? ready.reason || ready.message || null : null };
  }
  const state = status.state || 'Unknown';
  const problem = firstProblemCondition(status.conditions);
  if (FAILED_STATES.has(state)) {
    const ds = status.deploymentStatus || {};
    return { state, health: 'failed', reason: (problem && problem.reason) || ds.reason || ds.message || null };
  }
  if (state === 'DeploymentComplete') return { state, health: 'ok', reason: null };
  const dsConds = (status.deploymentStatus && status.deploymentStatus.status && status.deploymentStatus.status.conditions) || [];
  const unavailable = dsConds.find((c) => c.status === 'False');
  return { state, health: 'progressing', reason: (problem && problem.reason) || (unavailable && unavailable.reason) || null };
}

// ---------------------------------------------------------------------------
// condition hints (AWS doc "Deploy models with Managed NVIDIA Dynamo on
// HyperPod", Step 5 and "KV transfer path by instance type"; Inference Gateway
// state Pending/Ready/Failed; standard Kubernetes reasons)

const HINTS = {
  DynamoOperatorNotInstalled: 'The Dynamo operator is not available on this cluster. Enable "dynamo" in the HyperPod inference add-on configuration; the inference operator retries automatically.',
  DynamoSpecInvalid: 'dynamoSpec is combined with an unsupported setting (pdSpec, intelligentRoutingSpec, kvCacheSpec, scale-to-zero, or endpoint-level autoscaling with disaggregation). Fix the spec and re-apply.',
  DynamoDeployTimeout: 'The Dynamo graph was not ready within maxDeployTimeInSeconds. Large models take long to download and load; raise maxDeployTimeInSeconds.',
  DynamoPodConfigError: 'A container cannot be created, for example a missing Secret or ConfigMap or a malformed image name. Fix the spec.',
  DynamoWorkerCrashLoop: 'A worker restarted 3 or more times without becoming ready. The message carries the last exit reason (for example OOMKilled); check the worker logs, lower max-model-len or raise tensor parallelism.',
  DynamoImagePullFailed: 'The runtime image could not be pulled for 5 minutes. Check the image name and registry access (use dynamo:1.6.2-*-runtime images).',
  DynamoPodsUnschedulable: 'A pod stayed unschedulable for 10 minutes, usually because no node has enough free GPUs or EFA devices. Free capacity, lower TP / replicas, or add nodes.',
  DynamoOperatorNotRunning: 'The Dynamo operator has not processed the deployment for 5 minutes, for example because Dynamo was disabled in the add-on after the endpoint was created. Check the Dynamo operator pods.',
  DynamoKVTransferOverTCP: 'KV cache moves from prefill to decode over TCP for this instance type and engine. The endpoint works, but disaggregation gains are limited; EFA GPUDirect RDMA instances (p5 / p5e / p5en / p6) with vLLM avoid this.',
  DynamoInProgress: 'Dynamo components are starting. The message lists which components are not ready yet and why; a pod that stays unschedulable for 10 minutes fails the endpoint with DynamoPodsUnschedulable.',
  VPCCNINetworkPolicyDisabled: 'Network policy is not enabled in the vpc-cni add-on, so the NetworkPolicies the operator created for this endpoint are not enforced and any pod can reach its internal ports. Set enableNetworkPolicy to "true" in vpc-cni (check existing NetworkPolicies first).',
  DynamoNetworkPolicyNotEnforced: 'Network policy is not enabled in the vpc-cni add-on, so the NetworkPolicies the operator created for this endpoint are not enforced and any pod can reach its internal ports. Set enableNetworkPolicy to "true" in vpc-cni (check existing NetworkPolicies first).',
  InsufficientScheduledPods: 'Grove / KAI could not place all pods of the gang yet (usually free GPUs). The whole worker is placed together or not at all.',
  DynamoFieldIgnored: 'Some fields are not applied with dynamoSpec yet (for example inferenceGateway, worker.command, nvidia.com/gpu in resources). The endpoint still deploys.',
  MinimumReplicasUnavailable: 'Pods are still starting. Model download and engine warm-up can take several minutes.',
  ProgressDeadlineExceeded: 'The Deployment did not progress in time. Check pod events for scheduling, image pull or crash errors.',
  ReplicaSetUpdated: 'A rollout is in progress.',
  NewReplicaSetAvailable: 'The latest rollout finished.',
  MinimumReplicasAvailable: 'Enough replicas are ready to serve traffic.',
  Unschedulable: 'No node currently fits the pod (accelerators, EFA, CPU or memory). Free capacity or adjust the instance type / replica count.',
  FailedScheduling: 'No node currently fits the pod (accelerators, EFA, CPU or memory). Free capacity or adjust the instance type / replica count.',
  CrashLoopBackOff: 'The container keeps restarting. Check the pod logs for the engine error.',
  ImagePullBackOff: 'The image cannot be pulled. Check the image name and registry access.',
  ErrImagePull: 'The image cannot be pulled. Check the image name and registry access.',
  OOMKilled: 'The container ran out of memory. Lower max-model-len / batch size or use a larger instance.',
};

const GATEWAY_HINTS = {
  Ready: 'The Inference Gateway routes requests for this model by the "model" field.',
  Pending: 'Waiting for the Inference Gateway controller to register this model (scheduler, InferencePool, EPP).',
  Failed: 'The Inference Gateway controller could not attach this endpoint. Check the InferenceGatewayConfig status and the gateway controller logs.',
};

function hintFor(c) {
  if (!c) return null;
  if (HINTS[c.reason]) return HINTS[c.reason];
  if (HINTS[c.type]) return HINTS[c.type];
  if (c.type === 'DeploymentComplete' && c.status === 'True') return 'The endpoint is serving: Deployment, load balancer and TLS certificate are ready.';
  if (c.type === 'Ready' && c.status === 'True') return 'All components report ready.';
  if (/OOMKilled/.test(c.message || '')) return HINTS.OOMKilled;
  return null;
}

/** conditions table: IEC conditions, its Deployment conditions, DGD conditions and gateway state. */
function collectConditions(obj, { dgd } = {}) {
  const out = [];
  const push = (source, c) => out.push({
    source,
    type: c.type,
    status: c.status,
    reason: c.reason || '',
    message: c.message || '',
    lastTransitionTime: c.lastTransitionTime || c.lastUpdateTime || null,
    hint: hintFor(c),
  });
  const status = (obj && obj.status) || {};
  const isDgd = obj && obj.kind === 'DynamoGraphDeployment';
  for (const c of status.conditions || []) push(isDgd ? 'DynamoGraphDeployment' : 'InferenceEndpointConfig', c);
  if (!isDgd) {
    const ds = status.deploymentStatus || {};
    for (const c of (ds.status && ds.status.conditions) || []) push('Deployment', c);
    if (dgd) for (const c of (dgd.status && dgd.status.conditions) || []) push('DynamoGraphDeployment', c);
    const gw = status.inferenceGateway;
    const gwSpec = obj && obj.spec && obj.spec.inferenceGateway;
    if (gwSpec && gwSpec.enabled) {
      const state = (gw && gw.state) || 'Pending';
      out.push({
        source: 'Inference Gateway',
        type: 'GatewayAttached',
        status: state === 'Ready' ? 'True' : state === 'Failed' ? 'False' : 'Unknown',
        reason: state,
        message: `Gateway ${(gw && gw.name) || gwSpec.name || ''}: ${state}`,
        lastTransitionTime: null,
        hint: GATEWAY_HINTS[state] || null,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// related objects

const kindKey = (o) => `${o.kind}/${o.metadata && o.metadata.namespace}/${o.metadata && o.metadata.name}`;

function labelsOf(o) {
  return (o && o.metadata && o.metadata.labels) || {};
}

function matchesSelector(labels, selector) {
  if (!selector) return false;
  const pairs = String(selector).split(',').map((s) => s.trim()).filter(Boolean);
  if (!pairs.length) return false;
  return pairs.every((p) => {
    const [k, v] = p.split('=');
    return labels[k] === v;
  });
}

/** `<name>-<ns>` when a router fronts the endpoint, else null: the prefix of the router's object names. */
function routerPrefix(root) {
  const spec = root.spec || {};
  const mode = detectMode(root);
  const routed = mode === 'dpd' || (mode === 'standard' && spec.intelligentRoutingSpec && spec.intelligentRoutingSpec.enabled);
  return routed ? `${root.metadata.name}-${root.metadata.namespace}` : null;
}

/** IEC-specific objects that the operator creates without an ownerReference. */
function isNamedIecChild(o, root) {
  const { name, namespace } = root.metadata;
  const n = o.metadata.name;
  const lbl = labelsOf(o);
  if (o.metadata.namespace !== namespace) {
    const router = routerPrefix(root);
    return !!router && [`${router}-router`, `${router}-routing-service`, `alb-${router}`].includes(n);
  }
  switch (o.kind) {
    case 'Deployment':
      return (lbl['deploying-service'] === 'hyperpod-inference' && (n === name || lbl.app === name))
        || (detectMode(root) === 'dpd' && (n === `prefill-${name}` || n === `decode-${name}`));
    case 'Service':
      return n === `${name}-routing-service`;
    case 'Ingress':
      return n === `alb-${name}`;
    case 'PersistentVolumeClaim':
      return n === `inference-s3-pvc-${name}-inf` || n === `inference-fsx-pvc-${name}-inf`;
    case 'ConfigMap':
      return n === `parallel-copy-configmap-${name}-inf`
        || (n.startsWith(`iec-${name}-`) && /^[a-z0-9]+$/.test(n.slice(`iec-${name}-`.length)));
    case 'ScaledObject':
      return n === name || n === `${name}-scaledobject` || n.startsWith(`${name}-prefill`) || n.startsWith(`${name}-decode`);
    default:
      return false;
  }
}

/** Gateway controller objects for this endpoint: the operator names the scheduler after the IEC (metadata.name), not spec.modelName. */
function isGatewayChild(o, scheduler, gatewayName) {
  const lbl = labelsOf(o);
  return lbl[GATEWAY_LABEL_SCHEDULER] === scheduler && (!gatewayName || lbl[GATEWAY_LABEL_CONFIG] === gatewayName);
}

/**
 * Pick the objects that belong to an endpoint.
 * @param {object} root   IEC or raw DGD
 * @param {object[]} objects  everything fetched from its namespace, plus the operator's namespace when it has a router
 * @returns {{related: object[], dgd: object|null}} related excludes root itself
 */
function collectRelated(root, objects) {
  const name = root.metadata.name;
  const isDgd = root.kind === 'DynamoGraphDeployment';
  const gatewayName = !isDgd && root.spec && root.spec.inferenceGateway && root.spec.inferenceGateway.enabled
    ? root.spec.inferenceGateway.name : null;
  const selector = !isDgd && root.status && root.status.selector;

  const picked = new Map();
  const uids = new Set([root.metadata.uid]);
  const add = (o) => {
    const k = kindKey(o);
    if (picked.has(k)) return false;
    picked.set(k, o);
    if (o.metadata.uid) uids.add(o.metadata.uid);
    return true;
  };

  for (const o of objects) {
    if (o.metadata.uid && o.metadata.uid === root.metadata.uid) continue;
    if (!isDgd && (isNamedIecChild(o, root) || (gatewayName && isGatewayChild(o, name, gatewayName)))) add(o);
    else if (!isDgd && o.kind === 'Pod' && matchesSelector(labelsOf(o), selector)) add(o);
    else if (!isDgd && o.kind === 'DynamoGraphDeployment' && o.metadata.name === name) add(o);
  }
  // follow ownerReferences to a fixpoint (Deployment → RS → Pod, DGD → Grove → Pod, IEC → Certificate …)
  let grew = true;
  while (grew) {
    grew = false;
    for (const o of objects) {
      if (o.metadata.uid === root.metadata.uid) continue;
      const refs = o.metadata.ownerReferences || [];
      if (refs.some((r) => uids.has(r.uid)) && add(o)) grew = true;
    }
  }
  const related = [...picked.values()];
  const dgd = isDgd ? root : related.find((o) => o.kind === 'DynamoGraphDeployment') || null;
  return { related, dgd };
}

function isOwnedByIec(dgd) {
  return (dgd.metadata.ownerReferences || []).some((r) => r.kind === 'InferenceEndpointConfig');
}

// ---------------------------------------------------------------------------
// status of individual objects

function podStatus(pod) {
  const st = pod.status || {};
  const waiting = (st.containerStatuses || []).concat(st.initContainerStatuses || [])
    .map((c) => c.state && c.state.waiting && c.state.waiting.reason).filter(Boolean);
  if (waiting.some((r) => /CrashLoopBackOff|ImagePullBackOff|ErrImagePull|CreateContainerConfigError|InvalidImageName/.test(r))) return 'failed';
  if (st.phase === 'Failed') return 'failed';
  if (st.phase === 'Succeeded') return 'ok';
  const ready = cond(pod, 'Ready');
  if (st.phase === 'Running' && ready && ready.status === 'True') return 'ok';
  return 'progressing';
}

function podReason(pod) {
  const st = pod.status || {};
  for (const c of (st.initContainerStatuses || []).concat(st.containerStatuses || [])) {
    if (c.state && c.state.waiting && c.state.waiting.reason && c.state.waiting.reason !== 'PodInitializing') {
      return c.state.waiting.reason;
    }
    if (c.lastState && c.lastState.terminated && c.lastState.terminated.reason === 'OOMKilled') return 'OOMKilled';
  }
  const sched = cond(pod, 'PodScheduled');
  if (sched && sched.status === 'False') return sched.reason || 'Unschedulable';
  const init = (st.initContainerStatuses || []).find((c) => c.state && c.state.running);
  if (init) return `Init: ${init.name}`;
  return st.reason || null;
}

function objectStatus(o) {
  const st = o.status || {};
  switch (o.kind) {
    case 'Pod':
      return podStatus(o);
    case 'Deployment': {
      const prog = cond(o, 'Progressing');
      if (prog && prog.reason === 'ProgressDeadlineExceeded') return 'failed';
      const want = intOr(o.spec && o.spec.replicas, 1);
      return intOr(st.readyReplicas, 0) >= want ? 'ok' : 'progressing';
    }
    case 'Ingress':
      return st.loadBalancer && (st.loadBalancer.ingress || []).length ? 'ok' : 'progressing';
    case 'PersistentVolumeClaim':
      return st.phase === 'Bound' ? 'ok' : st.phase === 'Lost' ? 'failed' : 'progressing';
    case 'DynamoGraphDeployment':
      return deriveHealth(o).health;
    case 'PodClique':
    case 'PodCliqueScalingGroup': {
      const want = intOr(o.spec && o.spec.replicas, 1);
      const ready = intOr(st.readyReplicas, NaN);
      if (Number.isFinite(ready)) return ready >= want ? 'ok' : 'progressing';
      break;
    }
    default:
      break;
  }
  const ready = cond(o, 'Ready') || cond(o, 'Available') || cond(o, 'Accepted');
  if (ready) return ready.status === 'True' ? 'ok' : ready.status === 'False' && /fail|error/i.test(ready.reason || '') ? 'failed' : 'progressing';
  return 'ok'; // config-like objects (Service, ConfigMap, NetworkPolicy …): existing is the status
}

function managerOf(o, root, dynamoUids) {
  const lbl = labelsOf(o);
  if (dynamoUids && o.kind !== 'DynamoGraphDeployment' && (o.metadata.ownerReferences || []).some((r) => dynamoUids.has(r.uid))) return MANAGERS.dynamo;
  if (lbl['app.kubernetes.io/managed-by'] === 'sagemaker-inference-gateway' || lbl[GATEWAY_LABEL_SCHEDULER]) return MANAGERS.gateway;
  if (o.kind === 'ScaledObject' || o.kind === 'HorizontalPodAutoscaler') return MANAGERS.keda;
  if (/^(PodCliqueSet|PodClique|PodCliqueScalingGroup|PodGang|PodGroup|DynamoComponentDeployment)$/.test(o.kind)) return MANAGERS.dynamo;
  if (o.kind === 'DynamoGraphDeployment') return root.kind === 'DynamoGraphDeployment' ? MANAGERS.dynamo : MANAGERS.operator;
  if (Object.keys(lbl).some((k) => k.startsWith('nvidia.com/dynamo') || k.startsWith('grove.io/'))) return MANAGERS.dynamo;
  if (root.kind === 'DynamoGraphDeployment') return MANAGERS.dynamo;
  return MANAGERS.operator;
}

const KIND_ORDER = ['DynamoGraphDeployment', 'Deployment', 'PodCliqueSet', 'PodCliqueScalingGroup', 'PodClique', 'PodGang', 'DynamoComponentDeployment',
  'Pod', 'PodGroup', 'Service', 'Ingress', 'InferencePool', 'HTTPRoute', 'NetworkPolicy', 'Certificate', 'Issuer', 'PersistentVolumeClaim', 'ConfigMap',
  'ServiceAccount', 'Role', 'RoleBinding', 'ScaledObject', 'HorizontalPodAutoscaler', 'SageMakerEndpointRegistration'];
const kindRank = (k) => {
  const i = KIND_ORDER.indexOf(k);
  return i < 0 ? KIND_ORDER.length : i;
};

/** AWS resources the operator created for an IEC, read from its status (never ARNs: they carry the account ID). */
function awsResources(root, related) {
  if (!root || root.kind !== 'InferenceEndpointConfig') return [];
  const status = root.status || {};
  const spec = root.spec || {};
  const out = [];
  const ing = related.find((o) => o.kind === 'Ingress');
  if (ing) {
    const host = ((ing.status && ing.status.loadBalancer && ing.status.loadBalancer.ingress) || [])[0];
    out.push({ kind: 'Application Load Balancer', name: (host && host.hostname) || ing.metadata.name, status: host ? 'ok' : 'progressing', note: 'internal, HTTPS' });
  }
  const tls = status.tlsCertificate;
  if (tls && (tls.certificateARN || tls.certificateName)) {
    const health = tls.certificateHealth;
    out.push({ kind: 'ACM certificate', name: tls.certificateName || '', status: !health || health === 'Valid' ? 'ok' : health === 'Expired' ? 'failed' : 'progressing', note: tls.lastCertExpiryTime ? `expires ${tls.lastCertExpiryTime.slice(0, 10)}` : '' });
    if (tls.tlsCertificateOutputS3Bucket) out.push({ kind: 'S3 object (TLS certificate)', name: tls.tlsCertificateOutputS3Bucket, status: 'ok', note: '' });
  }
  if (spec.endpointName) {
    const sm = status.endpoints && status.endpoints.sagemaker;
    const state = sm && sm.state;
    out.push({ kind: 'SageMaker AI endpoint', name: spec.endpointName, status: state === 'InService' || state === 'CreationCompleted' ? 'ok' : /fail/i.test(state || '') ? 'failed' : 'progressing', note: state || 'registering' });
  }
  const dns = status.dnsStatus;
  if (dns && dns.recordName) {
    out.push({ kind: 'Route 53 record', name: dns.recordName, status: dns.dnsHealth === 'Active' ? 'ok' : dns.dnsHealth === 'Error' ? 'failed' : 'progressing', note: '' });
  }
  return out;
}

function hyperpodItems(root, pods, nodes) {
  const items = [];
  const nodeNames = [...new Set(pods.map((p) => p.spec && p.spec.nodeName).filter(Boolean))];
  for (const nn of nodeNames) {
    const node = nodes.find((n) => n.metadata.name === nn);
    const lbl = node ? labelsOf(node) : {};
    const health = lbl['sagemaker.amazonaws.com/node-health-status'];
    if (!lbl['sagemaker.amazonaws.com/compute-type'] && !health) continue; // not a HyperPod node
    items.push({
      kind: 'Node health monitoring',
      name: nn,
      status: !health || health === 'Schedulable' ? 'ok' : /Unschedulable|Replacement|Reboot/.test(health) ? 'failed' : 'unknown',
      note: [lbl['node.kubernetes.io/instance-type'], health].filter(Boolean).join(' · '),
    });
  }
  if (items.length) items.push({ kind: 'Automatic node replacement', name: '', status: 'ok', note: 'faulty instances are replaced in place' });
  if (root.kind === 'InferenceEndpointConfig') {
    items.push({ kind: 'Self-heal', name: '', status: 'ok', note: `selfHealCount ${intOr(root.status && root.status.selfHealCount, 0)}` });
  }
  return items;
}

/**
 * managedResources groups (PLAN.md §5.4) + counts.
 * ReplicaSets are followed for ownership but not listed (they are an
 * implementation detail of the Deployment).
 */
function groupResources(root, related, { nodes = [] } = {}) {
  const groups = new Map();
  const push = (manager, item) => {
    if (!groups.has(manager)) groups.set(manager, []);
    groups.get(manager).push(item);
  };
  let k8s = 0;
  // everything below the DGD (Grove PodCliqueSet / PodCliques / pods, DGD services) is run by the Dynamo platform
  const dgd = root.kind === 'DynamoGraphDeployment' ? root : related.find((o) => o.kind === 'DynamoGraphDeployment');
  const dynamoUids = new Set();
  if (dgd) {
    dynamoUids.add(dgd.metadata.uid);
    let grew = true;
    while (grew) {
      grew = false;
      for (const o of related) {
        if (!dynamoUids.has(o.metadata.uid) && (o.metadata.ownerReferences || []).some((r) => dynamoUids.has(r.uid))) {
          dynamoUids.add(o.metadata.uid);
          grew = true;
        }
      }
    }
  }
  const visible = related.filter((o) => o.kind !== 'ReplicaSet')
    .sort((a, b) => kindRank(a.kind) - kindRank(b.kind) || a.metadata.name.localeCompare(b.metadata.name));
  for (const o of visible) {
    k8s += 1;
    const item = { kind: o.kind, name: o.metadata.name, status: objectStatus(o), note: '' };
    if (o.kind === 'Pod') item.note = [podRole(o, root), o.spec && o.spec.nodeName].filter(Boolean).join(' · ');
    push(managerOf(o, root, dynamoUids), item);
  }
  const aws = awsResources(root, related);
  aws.forEach((it) => push(MANAGERS.aws, it));
  const pods = related.filter((o) => o.kind === 'Pod');
  hyperpodItems(root, pods, nodes).forEach((it) => push(MANAGERS.hyperpod, it));

  const order = [MANAGERS.operator, MANAGERS.dynamo, MANAGERS.gateway, MANAGERS.keda, MANAGERS.aws, MANAGERS.hyperpod];
  const out = order.filter((m) => groups.has(m)).map((m) => ({ manager: m, items: groups.get(m) }));
  return { groups: out, counts: { k8s, aws: aws.length } };
}

// ---------------------------------------------------------------------------
// pods, roles, topology

// Pods in front of the model servers: listed, but not counted as replicas of the deployment.
const ENTRY_ROLES = ['epp', 'router'];

function podRole(pod, root) {
  const lbl = labelsOf(pod);
  const sub = lbl['nvidia.com/dynamo-sub-component-type'];
  if (sub === 'prefill' || sub === 'decode') return sub;
  const comp = lbl['nvidia.com/dynamo-component-type'];
  if (comp === 'frontend') return 'frontend';
  if (comp === 'worker' || comp === 'main') return 'worker';
  const name = pod.metadata.name.toLowerCase();
  const values = Object.values(lbl).map((v) => String(v).toLowerCase());
  if (values.includes('prefill') || /prefill/.test(name)) return 'prefill';
  if (values.includes('decode') || /decode/.test(name)) return 'decode';
  if (values.includes('frontend') || /-frontend-/.test(name)) return 'frontend';
  if (root && root.metadata && labelsOf(pod)[GATEWAY_LABEL_SCHEDULER]) return 'epp';
  if (root && root.metadata && routerPrefix(root) && lbl.app === `${routerPrefix(root)}-router`) return 'router';
  return 'worker';
}

// gpus：节点的加速器容量，unit / lnc 标明单位（GPU 卡数 / logical NeuronCore 数）
function nodeInfo(node) {
  const lbl = labelsOf(node);
  const cap = (node.status && node.status.capacity) || {};
  const instanceType = lbl['node.kubernetes.io/instance-type'] || lbl['beta.kubernetes.io/instance-type'] || 'unknown';
  const accel = nodeAccelerator(node, instanceType);
  return {
    instanceType,
    gpus: accel.total,
    unit: accel.unit,
    lnc: accel.lnc,
    efa: intOr(cap[EFA], 0),
    az: lbl['topology.kubernetes.io/zone'] || '',
    instanceGroup: lbl['sagemaker.amazonaws.com/instance-group-name'] || '',
  };
}

function summarizePods(root, pods, nodes) {
  return pods.map((p) => {
    const node = nodes.find((n) => n.metadata.name === (p.spec && p.spec.nodeName));
    const ready = cond(p, 'Ready');
    const accel = podAccelerators(p, node, root);
    return {
      name: p.metadata.name,
      role: podRole(p, root),
      node: (p.spec && p.spec.nodeName) || null,
      instanceType: node ? nodeInfo(node).instanceType : null,
      // 字段名沿用 gpus；单位见 acceleratorUnit
      gpus: accel.count,
      acceleratorUnit: accel.unit,
      phase: (p.status && p.status.phase) || 'Unknown',
      ready: !!(ready && ready.status === 'True'),
      restarts: ((p.status && p.status.containerStatuses) || []).reduce((s, c) => s + intOr(c.restartCount, 0), 0),
      reason: podReason(p),
      status: podStatus(p),
      createdAt: p.metadata.creationTimestamp || null,
    };
  }).sort((a, b) => a.role.localeCompare(b.role) || a.name.localeCompare(b.name));
}

function desiredReplicas(root, mode) {
  const spec = root.spec || {};
  if (mode === 'dgd') {
    const out = {};
    for (const s of dgdServices(root)) {
      const role = /prefill/i.test(s.key) || s.subComponentType === 'prefill' ? 'prefill'
        : /decode/i.test(s.key) || s.subComponentType === 'decode' ? 'decode'
          : s.componentType === 'frontend' || /frontend/i.test(s.key) ? 'frontend' : 'worker';
      out[role] = (out[role] || 0) + intOr(s.replicas, 1);
    }
    return out;
  }
  if (mode === 'dpd') {
    return { prefill: intOr(spec.pdSpec.prefillSpec && spec.pdSpec.prefillSpec.replicas, 1), decode: intOr(spec.pdSpec.decodingSpec && spec.pdSpec.decodingSpec.replicas, 1) };
  }
  if (mode === 'dynamo-disagg') {
    const d = spec.dynamoSpec.disaggregation || {};
    return {
      frontend: intOr(spec.dynamoSpec.frontend && spec.dynamoSpec.frontend.replicas, 1),
      prefill: intOr(d.prefill && d.prefill.replicas, 1),
      decode: intOr(d.decode && d.decode.replicas, 1),
    };
  }
  if (mode === 'dynamo-agg') {
    return { frontend: intOr(spec.dynamoSpec.frontend && spec.dynamoSpec.frontend.replicas, 1), worker: intOr(spec.replicas, 1) };
  }
  return { worker: intOr(spec.replicas, 1) };
}

const ROLE_ORDER = ['frontend', 'prefill', 'decode', 'worker'];

/** roles: [{role, ready, desired}] — from pods when we have them, else from status. */
function deriveRoles(root, mode, pods) {
  const desired = desiredReplicas(root, mode);
  const ready = {};
  const seen = {};
  for (const p of pods || []) {
    const r = podRole(p, root);
    if (ENTRY_ROLES.includes(r)) continue;
    seen[r] = true;
    const rc = cond(p, 'Ready');
    if (rc && rc.status === 'True') ready[r] = (ready[r] || 0) + 1;
  }
  if (mode === 'standard' && !seen.worker) {
    const ds = (root.status && root.status.deploymentStatus && root.status.deploymentStatus.status) || {};
    ready.worker = intOr(ds.readyReplicas, 0);
  }
  // multi-node Dynamo workers: one replica = nodesPerReplica pods; report pods ready / pods desired
  const roles = Object.keys({ ...desired, ...seen }).sort((a, b) => ROLE_ORDER.indexOf(a) - ROLE_ORDER.indexOf(b));
  return roles.map((role) => ({ role, ready: ready[role] || 0, desired: desired[role] !== undefined ? desired[role] : (ready[role] || 0) }));
}

function entryOf(root, mode, podsSummary) {
  const spec = root.spec || {};
  if (mode === 'dgd' || mode.startsWith('dynamo')) {
    const fe = podsSummary.filter((p) => p.role === 'frontend');
    const routing = mode === 'dgd' ? '' : ((spec.dynamoSpec.frontend && spec.dynamoSpec.frontend.routingMode) || 'kv-aware');
    const placement = [...new Set(fe.map((p) => p.instanceType).filter(Boolean))].join(', ');
    return { kind: 'dynamo-frontend', label: `Dynamo frontend${routing ? ` (${routing})` : ''}`, replicas: fe.length || 1, placement: placement ? `${placement}${fe.every((p) => !p.gpus) ? ' · no GPU' : ''}` : '' };
  }
  if (mode === 'dpd') return { kind: 'dpd-router', label: `DPD router (threshold ${intOr(spec.pdSpec.routingThreshold, 0) || 'default'} tokens)`, replicas: 1, placement: '' };
  if (spec.intelligentRoutingSpec && spec.intelligentRoutingSpec.enabled) {
    return { kind: 'intelligent-router', label: `Intelligent router (${spec.intelligentRoutingSpec.routingStrategy || 'default'})`, replicas: 1, placement: '' };
  }
  if (spec.inferenceGateway && spec.inferenceGateway.enabled) {
    return { kind: 'gateway', label: `ALB + TLS · also behind gateway ${spec.inferenceGateway.name}`, replicas: 0, placement: '' };
  }
  return { kind: 'alb', label: 'ALB + TLS (managed)', replicas: 0, placement: '' };
}

function kvPathOf(root, mode, conditions, nodesUsed) {
  // DPD 文档只支持 GPUDirect RDMA 机型；落在 Neuron 上（手工改过 KV connector 的 pdSpec）时不标 GPUDirect
  if (mode === 'dpd') {
    const neuron = neuronFamilyFor((root.spec && root.spec.instanceType) || '')
      || nodesUsed.some((n) => n.unit === 'neuroncore' || n.unit === 'neurondevice');
    return neuron ? null : 'efa-gpudirect';
  }
  if (mode !== 'dynamo-disagg') return null;
  if ((conditions || []).some((c) => c.type === 'DynamoKVTransferOverTCP' || c.reason === 'DynamoKVTransferOverTCP')) return 'tcp';
  if (nodesUsed.some((n) => /^ml\.(p5|p5e|p5en|p6-b200|p6-b300|p6e-gb200)\./.test(n.instanceType))) return 'efa-gpudirect';
  return null;
}

/**
 * topology (PLAN.md §5.4) built from the real pods.
 * @param {object[]} nodePods  every non-terminated pod on the nodes that host
 *   this endpoint's accelerator pods, so accelerators used by other workloads show as "in-use" (TopologyView legend explains it).
 * Slots are in the node's unit (GPUs / logical NeuronCores, utils/accelerators.js).
 */
function buildLiveTopology(root, { mode, pods, nodes, nodePods = [], conditions = [] }) {
  const ours = summarizePods(root, pods, nodes);
  const gpuPods = ours.filter((p) => p.gpus > 0 && p.node);
  const nodeNames = [...new Set(gpuPods.map((p) => p.node))].sort();
  const roleIndex = {};
  const topoNodes = nodeNames.map((nn, i) => {
    const node = nodes.find((n) => n.metadata.name === nn);
    const info = node ? nodeInfo(node) : { instanceType: 'unknown', gpus: 0, unit: null, lnc: null, efa: 0, az: '' };
    const slots = [];
    for (const p of gpuPods.filter((x) => x.node === nn)) {
      const role = ['prefill', 'decode'].includes(p.role) ? p.role : 'worker';
      roleIndex[role] = roleIndex[role] === undefined ? 0 : roleIndex[role] + 1;
      for (let g = 0; g < p.gpus; g += 1) slots.push({ role, replica: roleIndex[role], pod: p.name });
    }
    const ourNames = new Set(ours.map((p) => p.name));
    const otherGpus = nodePods
      .filter((p) => p.spec && p.spec.nodeName === nn && !ourNames.has(p.metadata.name))
      .filter((p) => !['Succeeded', 'Failed'].includes(p.status && p.status.phase))
      .reduce((s, p) => s + (node ? podAccelerators(p, node, root).count : 0), 0);
    for (let g = 0; g < otherGpus && slots.length < info.gpus; g += 1) slots.push({ role: 'in-use' });
    while (slots.length < info.gpus) slots.push({ role: 'free' });
    return { id: `n${i + 1}`, instanceType: info.instanceType, gpus: info.gpus, unit: info.unit, lnc: info.lnc, efa: info.efa, az: info.az, spot: false, reserved: false, label: nn, slots };
  });

  const warnings = [];
  const pending = ours.filter((p) => p.phase === 'Pending' && !p.node);
  if (pending.length) warnings.push(`${pending.length} pod(s) not scheduled yet${pending[0].reason ? ` (${pending[0].reason})` : ''}.`);
  const used = gpuPods.reduce((s, p) => s + p.gpus, 0);
  const capacity = topoNodes.reduce((s, n) => s + n.gpus, 0);
  return {
    entry: entryOf(root, mode, ours),
    nodes: topoNodes,
    kvPath: kvPathOf(root, mode, conditions, topoNodes),
    gpuFit: capacity ? { required: used, available: capacity, fits: used <= capacity, unit: topoNodes[0].unit } : null,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// phases

function derivePhases(root, { mode, pods = [] }) {
  const status = root.status || {};
  const spec = root.spec || {};
  const isDgd = mode === 'dgd';
  const health = deriveHealth(root);
  const workPods = pods.filter((p) => !ENTRY_ROLES.includes(podRole(p, root)));
  const phases = [];

  phases.push({ key: 'submitted', label: 'Submitted', state: 'done', at: root.metadata.creationTimestamp || null, detail: '' });

  // scheduled
  const unsched = workPods.find((p) => {
    const c = cond(p, 'PodScheduled');
    return c && c.status === 'False';
  });
  const allScheduled = workPods.length > 0 && workPods.every((p) => {
    const c = cond(p, 'PodScheduled');
    return c && c.status === 'True';
  });
  const scheduled = {
    key: 'scheduled',
    label: 'Scheduled',
    state: allScheduled ? 'done' : unsched ? (health.health === 'failed' ? 'failed' : 'active') : workPods.length ? 'active' : 'pending',
    at: allScheduled ? maxTime(workPods.map((p) => (cond(p, 'PodScheduled') || {}).lastTransitionTime)) : null,
    detail: unsched ? `${(cond(unsched, 'PodScheduled') || {}).reason || 'Unschedulable'}: ${((cond(unsched, 'PodScheduled') || {}).message || '').slice(0, 200)}` : '',
  };

  // model download = init containers (prefetch-<name>-inf for S3 / FSx prefetch) until Initialized
  const allInit = workPods.length > 0 && workPods.every((p) => {
    const c = cond(p, 'Initialized');
    return c && c.status === 'True';
  });
  const downloading = workPods.find((p) => ((p.status && p.status.initContainerStatuses) || []).some((c) => c.state && c.state.running));
  const hasPrefetch = workPods.some((p) => ((p.spec && p.spec.initContainers) || []).some((c) => /prefetch|download|copy/.test(c.name)));
  const download = {
    key: 'download',
    label: 'Model download',
    state: allInit ? 'done' : downloading ? 'active' : allScheduled ? 'active' : 'pending',
    at: allInit ? maxTime(workPods.map((p) => (cond(p, 'Initialized') || {}).lastTransitionTime)) : null,
    detail: isDgd ? 'Downloaded by the worker itself (raw DGD)'
      : hasPrefetch ? `${(spec.modelSourceConfig && spec.modelSourceConfig.modelSourceType) || 'model'} prefetch init container`
        : (spec.modelSourceConfig && spec.modelSourceConfig.modelSourceType) || '',
  };

  // Real order on the cluster: the pod is scheduled first, then its init container downloads the model.
  phases.push(scheduled, download);

  const readyPods = workPods.filter((p) => {
    const c = cond(p, 'Ready');
    return c && c.status === 'True';
  });
  const isReady = health.health === 'ok' || (isDgd && (cond(root, 'Ready') || {}).status === 'True');
  phases.push({
    key: 'ready',
    label: 'Ready',
    state: isReady ? 'done' : health.health === 'failed' ? 'failed' : readyPods.length ? 'active' : allInit ? 'active' : 'pending',
    at: isReady ? (maxTime(readyPods.map((p) => (cond(p, 'Ready') || {}).lastTransitionTime)) || null) : null,
    detail: `${readyPods.length}/${workPods.length || 0} pods ready`,
  });

  if (isDgd) {
    phases.push({ key: 'registered', label: 'Endpoint registered', state: 'skipped', at: null, detail: 'Raw DGD: the inference operator creates no ALB, TLS or SageMaker endpoint' });
    phases.push({ key: 'gateway', label: 'Gateway attached', state: 'skipped', at: null, detail: 'Not supported for raw DGD' });
    return phases;
  }

  const complete = (status.conditions || []).find((c) => c.type === 'DeploymentComplete' && c.status === 'True');
  const sm = spec.endpointName ? (status.endpoints && status.endpoints.sagemaker) : null;
  phases.push({
    key: 'registered',
    label: 'Endpoint registered',
    state: complete ? 'done' : health.health === 'failed' ? 'failed' : isReady ? 'active' : 'pending',
    at: complete ? complete.lastTransitionTime : null,
    detail: [complete ? complete.message : 'ALB + TLS certificate', spec.endpointName ? `SageMaker endpoint ${spec.endpointName}: ${(sm && sm.state) || 'pending'}` : ''].filter(Boolean).join(' · '),
  });

  const gwSpec = spec.inferenceGateway;
  if (gwSpec && gwSpec.enabled && !mode.startsWith('dynamo')) {
    const state = (status.inferenceGateway && status.inferenceGateway.state) || 'Pending';
    phases.push({
      key: 'gateway',
      label: 'Gateway attached',
      state: state === 'Ready' ? 'done' : state === 'Failed' ? 'failed' : 'active',
      at: null,
      detail: `${gwSpec.name}: ${state}`,
    });
  } else {
    phases.push({
      key: 'gateway',
      label: 'Gateway attached',
      state: 'skipped',
      at: null,
      detail: gwSpec && gwSpec.enabled ? 'inferenceGateway is ignored with dynamoSpec' : 'Not attached to a gateway',
    });
  }
  return phases;
}

// ---------------------------------------------------------------------------
// list row

function summarizeEndpoint(root, { pods = [], dgd = null } = {}) {
  const mode = detectMode(root);
  const h = deriveHealth(root);
  const spec = root.spec || {};
  const gwSpec = spec.inferenceGateway;
  const gwStatus = root.status && root.status.inferenceGateway;
  const conditions = mode === 'dgd' ? [] : collectConditions(root, { dgd });
  const problem = h.health === 'failed' ? conditions.find((c) => c.reason && c.reason === h.reason) : null;
  return {
    kind: root.kind,
    namespace: root.metadata.namespace,
    name: root.metadata.name,
    mode,
    engine: detectEngine(root),
    instanceType: spec.instanceType || null,
    modelName: spec.modelName || null,
    roles: deriveRoles(root, mode, pods),
    state: h.state,
    health: h.health,
    reason: h.reason,
    hint: problem ? problem.hint : (h.reason ? HINTS[h.reason] || null : null),
    gateway: {
      enabled: !!(gwSpec && gwSpec.enabled) && !mode.startsWith('dynamo'),
      name: (gwSpec && gwSpec.name) || null,
      state: (gwStatus && gwStatus.state) || (gwSpec && gwSpec.enabled ? 'Pending' : null),
    },
    intelligentRouting: !!(spec.intelligentRoutingSpec && spec.intelligentRoutingSpec.enabled),
    routingThreshold: mode === 'dpd' ? intOr(spec.pdSpec.routingThreshold, null) : null,
    selfHealCount: mode === 'dgd' ? null : intOr(root.status && root.status.selfHealCount, 0),
    createdAt: root.metadata.creationTimestamp || null,
  };
}

/**
 * 网关规则（servingRules.gatewayAttachState / gatewaySwitchState）需要的部署信息。
 * Dynamo IEC 与 raw DGD 也给出，规则据此说明为什么不能挂。
 * `gateway`：已挂的网关名；enabled 但 spec 没写名字时 operator 生成 inf-igw-<uuid>，记在 status 里。
 */
function gatewayTarget(root) {
  const spec = root.spec || {};
  const w = spec.worker || {};
  const gw = spec.inferenceGateway || {};
  const gwStatus = (root.status && root.status.inferenceGateway) || {};
  const h = deriveHealth(root);
  return {
    namespace: root.metadata.namespace,
    name: root.metadata.name,
    mode: detectMode(root),
    engine: detectEngine(root),
    image: w.image || null,
    args: Array.isArray(w.args) ? w.args.map(String) : [],
    modelName: spec.modelName || null,
    gateway: gw.enabled ? gw.name || gwStatus.name || null : null,
    intelligentRouting: !!(spec.intelligentRoutingSpec && spec.intelligentRoutingSpec.enabled),
    state: h.state,
    health: h.health,
  };
}

// ---------------------------------------------------------------------------
// scaling

function triggerNames(as) {
  if (!as) return [];
  const t = [];
  if (as.cloudWatchTrigger && as.cloudWatchTrigger.metricName) t.push(`CloudWatch ${as.cloudWatchTrigger.metricName}`);
  if (as.prometheusTrigger && as.prometheusTrigger.query) t.push(`Prometheus ${as.prometheusTrigger.name || 'query'}`);
  (as.cloudWatchTriggerList || []).forEach((x) => t.push(`CloudWatch ${x.metricName || x.name || ''}`.trim()));
  (as.prometheusTriggerList || []).forEach((x) => t.push(`Prometheus ${x.name || 'query'}`));
  return t;
}

function asSummary(as) {
  if (!as) return null;
  return { min: intOr(as.minReplicaCount, null), max: intOr(as.maxReplicaCount, null), triggers: triggerNames(as) };
}

/** Engine metrics (vllm:*, sglang:*) are the only source of the replica count: gone when no pod runs. */
function scalesOnPodMetrics(as) {
  const triggers = [as.prometheusTrigger, ...(as.prometheusTriggerList || [])].filter((t) => t && t.query);
  const cloudWatch = [as.cloudWatchTrigger, ...(as.cloudWatchTriggerList || [])].some((t) => t && t.metricName);
  return !cloudWatch && triggers.length > 0 && triggers.every((t) => /\b(vllm|sglang):/.test(t.query));
}

function roleAutoscaling(root, mode, role) {
  if (mode === 'dpd') return (root.spec.pdSpec.autoScalingSpec || {})[role === 'prefill' ? 'prefillAutoScaling' : 'decodingAutoScaling'];
  return ((root.spec.dynamoSpec.disaggregation || {})[role] || {}).autoScalingSpec;
}

function scalingSummary(root, roles) {
  const mode = detectMode(root);
  const spec = root.spec || {};
  const byRole = Object.fromEntries(roles.map((r) => [r.role, r]));
  if (mode === 'dgd') return { mode, editable: false, reason: 'HyperPod does not manage scaling for a raw DGD; edit the DGD itself.', roles };
  if (mode === 'dpd') {
    const as = spec.pdSpec.autoScalingSpec || {};
    return {
      mode,
      editable: true,
      perRole: true,
      roles: [
        { ...(byRole.prefill || { role: 'prefill', ready: 0 }), desired: intOr(spec.pdSpec.prefillSpec.replicas, 1), autoscaling: asSummary(as.prefillAutoScaling) },
        { ...(byRole.decode || { role: 'decode', ready: 0 }), desired: intOr(spec.pdSpec.decodingSpec.replicas, 1), autoscaling: asSummary(as.decodingAutoScaling) },
      ],
    };
  }
  if (mode === 'dynamo-disagg') {
    const d = spec.dynamoSpec.disaggregation || {};
    return {
      mode,
      editable: true,
      perRole: true,
      minReplicas: 1,
      roles: [
        { ...(byRole.prefill || { role: 'prefill', ready: 0 }), desired: intOr(d.prefill && d.prefill.replicas, 1), autoscaling: asSummary(d.prefill && d.prefill.autoScalingSpec) },
        { ...(byRole.decode || { role: 'decode', ready: 0 }), desired: intOr(d.decode && d.decode.replicas, 1), autoscaling: asSummary(d.decode && d.decode.autoScalingSpec) },
      ],
      frontend: byRole.frontend || null,
    };
  }
  return {
    mode,
    editable: true,
    perRole: false,
    minReplicas: mode === 'dynamo-agg' ? 1 : 0,
    replicas: intOr(spec.replicas, 1),
    roles,
    autoscaling: asSummary(spec.autoScalingSpec),
  };
}

/**
 * Build the JSON merge patch for PATCH .../scaling. Throws an Error with
 * status 400 for combinations that do not apply to the endpoint's mode.
 */
function buildScalingPatch(root, body) {
  const mode = detectMode(root);
  if (mode === 'dgd') throw httpError(400, 'Scaling a raw DynamoGraphDeployment is not managed by HyperPod; edit the DGD instead.');
  const { replicas, roles, autoscaling } = body || {};
  if (replicas === undefined && !roles && !autoscaling) throw httpError(400, 'Body must contain replicas, roles or autoscaling.');
  const minReplicas = mode.startsWith('dynamo') ? 1 : 0;
  const spec = {};
  // The body may hold only one of min and max; the endpoint keeps the other one.
  const checkMinMax = (a, where, current) => {
    const cur = current || {};
    const min = a.min !== undefined ? a.min : cur.minReplicaCount;
    const max = a.max !== undefined ? a.max : cur.maxReplicaCount;
    if (min !== undefined && max !== undefined && Number(min) > Number(max)) throw httpError(400, `${where}: min must be <= max (min ${min}, max ${max})`);
    if (a.min !== undefined && Number(a.min) < minReplicas) throw httpError(400, `${where}: min must be >= ${minReplicas} for ${mode}`);
    if (a.min !== undefined && Number(a.min) === 0 && scalesOnPodMetrics(cur)) throw httpError(400, `${where}: ${POD_METRICS_NEED_A_POD}`);
  };
  const asPatch = (a) => ({
    ...(a.min !== undefined ? { minReplicaCount: Number(a.min) } : {}),
    ...(a.max !== undefined ? { maxReplicaCount: Number(a.max) } : {}),
  });

  if (replicas !== undefined) {
    if (mode === 'dpd' || mode === 'dynamo-disagg') throw httpError(400, `${mode} scales per role; send roles.prefill / roles.decode instead of replicas.`);
    if (Number(replicas) < minReplicas) throw httpError(400, `replicas must be >= ${minReplicas} for ${mode}`);
    spec.replicas = Number(replicas);
  }
  if (autoscaling) {
    if (mode === 'dpd' || mode === 'dynamo-disagg') throw httpError(400, `${mode} autoscales per role; send roles.<role>.min / max.`);
    checkMinMax(autoscaling, 'autoscaling', root.spec.autoScalingSpec);
    spec.autoScalingSpec = asPatch(autoscaling);
  }
  if (roles) {
    if (mode !== 'dpd' && mode !== 'dynamo-disagg') throw httpError(400, `roles only apply to DPD and Dynamo disaggregated endpoints (this one is ${mode}).`);
    for (const r of Object.keys(roles)) {
      if (r !== 'prefill' && r !== 'decode') throw httpError(400, `Unknown role "${r}"; expected prefill or decode.`);
    }
    for (const [role, v] of Object.entries(roles)) {
      if (!v) continue;
      checkMinMax(v, `roles.${role}`, roleAutoscaling(root, mode, role));
      if (v.replicas !== undefined && Number(v.replicas) < minReplicas) throw httpError(400, `roles.${role}.replicas must be >= ${minReplicas}`);
      const hasAs = v.min !== undefined || v.max !== undefined;
      if (mode === 'dpd') {
        spec.pdSpec = spec.pdSpec || {};
        const key = role === 'prefill' ? 'prefillSpec' : 'decodingSpec';
        if (v.replicas !== undefined) spec.pdSpec[key] = { replicas: Number(v.replicas) };
        if (hasAs) {
          spec.pdSpec.autoScalingSpec = spec.pdSpec.autoScalingSpec || {};
          spec.pdSpec.autoScalingSpec[role === 'prefill' ? 'prefillAutoScaling' : 'decodingAutoScaling'] = asPatch(v);
        }
      } else {
        spec.dynamoSpec = spec.dynamoSpec || { disaggregation: {} };
        const target = {};
        if (v.replicas !== undefined) target.replicas = Number(v.replicas);
        if (hasAs) target.autoScalingSpec = asPatch(v);
        spec.dynamoSpec.disaggregation[role] = target;
      }
    }
  }
  return { spec };
}

// ---------------------------------------------------------------------------
// access (how to reach the OpenAI-compatible API from this host)

function chatPath(invocationEndpoint) {
  const p = String(invocationEndpoint || '').replace(/^\/+/, '');
  if (/chat\/completions$/.test(p)) return `/${p}`;
  return '/v1/chat/completions';
}

function dgdServedModelName(dgd) {
  if (!dgd) return null;
  const comps = (dgd.status && dgd.status.components) || {};
  for (const c of Object.values(comps)) if (c && c.servedModelName) return c.servedModelName;
  for (const s of dgdServices(dgd)) {
    const args = s.main.args || [];
    const v = argValue(args, '--served-model-name') || argValue(args.join(' ').split(/\s+/), '--served-model-name');
    if (v) return v;
  }
  return null;
}

function servedModelName(root, dgd) {
  if (root.kind === 'DynamoGraphDeployment') return dgdServedModelName(root);
  const fromDgd = dgdServedModelName(dgd);
  if (fromDgd) return fromDgd;
  const spec = root.spec || {};
  const d = spec.dynamoSpec || {};
  const argSets = [
    d.aggregation && d.aggregation.args,
    d.disaggregation && d.disaggregation.args,
    spec.worker && spec.worker.args,
  ];
  for (const a of argSets) {
    const v = argValue(a, '--served-model-name');
    if (v) return v;
  }
  return null;
}

/**
 * Pure part of resolveEndpointAccess: pick the Service that fronts the
 * OpenAI-compatible API.
 * - Dynamo (IEC dynamoSpec or raw DGD): `<dgd>-frontend` on 8000 (AWS doc Step 5).
 * - Other IECs: `<name>-routing-service` (443 → sidecar reverse proxy 8081,
 *   plain HTTP; the ALB terminates TLS), or the router's
 *   `<name>-<ns>-routing-service` in the operator's namespace.
 */
function pickAccess(root, services, dgd) {
  const router = routerPrefix(root);
  const ns = router ? OPERATOR_NAMESPACE : root.metadata.namespace;
  const name = root.metadata.name;
  const mode = detectMode(root);
  const wanted = mode === 'dgd' || mode.startsWith('dynamo')
    ? `${(dgd && dgd.metadata.name) || name}-frontend`
    : `${router || name}-routing-service`;
  const svc = services.find((s) => s.metadata.name === wanted && s.metadata.namespace === ns);
  if (!svc) throw httpError(409, `Service ${ns}/${wanted} not found yet; the endpoint may still be deploying.`);
  const ports = (svc.spec && svc.spec.ports) || [];
  const port = (mode === 'dgd' || mode.startsWith('dynamo'))
    ? (ports.find((p) => p.port === 8000) || ports[0])
    : (ports.find((p) => p.name === 'https' || p.port === 443) || ports[0]);
  if (!port) throw httpError(409, `Service ${ns}/${wanted} exposes no ports.`);
  return {
    service: svc.metadata.name,
    namespace: ns,
    port: port.port,
    path: mode === 'dgd' || mode.startsWith('dynamo') ? '/v1/chat/completions' : chatPath(root.spec && root.spec.invocationEndpoint),
    model: servedModelName(root, dgd), // null → withEndpointBaseUrl asks GET /v1/models
    mode,
    via: mode === 'dgd' || mode.startsWith('dynamo') ? 'dynamo-frontend' : 'routing-service',
  };
}

// ---------------------------------------------------------------------------
// kubectl layer

async function kget(args, context, timeout) {
  const out = await runKubectl([...args, '-o', 'json'], { context, timeout });
  return JSON.parse(out);
}

/** Get an IEC, else a DGD with that name. Throws 404 when neither exists. */
async function getRoot(ns, name, context) {
  try {
    return await kget(['get', IEC, name, '-n', ns], context);
  } catch (err) {
    if (!isNotFound(err) && !err.isResourceTypeNotFound) throw err;
  }
  try {
    return await kget(['get', DGD, name, '-n', ns], context);
  } catch (err) {
    if (isNotFound(err) || err.isResourceTypeNotFound) throw httpError(404, `No InferenceEndpointConfig or DynamoGraphDeployment named ${ns}/${name}.`);
    throw err;
  }
}

async function getOptional(kinds, ns, context) {
  try {
    return itemsOf(await kget(['get', kinds.join(','), '-n', ns], context));
  } catch (err) {
    if (!err.isResourceTypeNotFound) throw err;
  }
  // one of the CRDs is missing: fetch them one by one and skip the missing ones
  const lists = await Promise.all(kinds.map(async (k) => {
    try {
      return itemsOf(await kget(['get', k, '-n', ns], context));
    } catch (err) {
      if (err.isResourceTypeNotFound) return [];
      throw err;
    }
  }));
  return lists.flat();
}

async function getNamespaceObjects(ns, context) {
  const [core, optional] = await Promise.all([
    kget(['get', CORE_KINDS, '-n', ns], context, 60000).then(itemsOf),
    getOptional(OPTIONAL_KINDS, ns, context),
  ]);
  return core.concat(optional);
}

async function getNodes(names, context) {
  if (!names.length) return [];
  // --ignore-not-found：pod 所在节点刚被替换、孤儿 pod 还没被回收时，只返回仍存在的节点，不让整个详情失败。
  // 全部不存在时 kubectl 输出为空。
  const out = await runKubectl(['get', 'nodes', ...names, '-o', 'json', '--ignore-not-found'], { context });
  return out.trim() ? itemsOf(JSON.parse(out)) : [];
}

async function getPodsOnNodes(names, context) {
  const lists = await Promise.all(names.map((n) => kget(['get', 'pods', '-A', '--field-selector', `spec.nodeName=${n}`], context).then(itemsOf)));
  return lists.flat();
}

/** GET /hpi/endpoints */
async function listEndpoints() {
  const context = kubectlContext.resolveActiveContext();
  const missing = (err) => {
    if (err.isResourceTypeNotFound) return null;
    throw err;
  };
  const [iecList, dgdList] = await Promise.all([
    kget(['get', IEC, '-A'], context).catch(missing),
    kget(['get', DGD, '-A'], context).catch(missing),
  ]);
  if (!iecList) {
    return { items: [], notice: 'InferenceEndpointConfig CRD not found: the HyperPod inference add-on is not installed on this cluster.' };
  }
  const iecs = itemsOf(iecList);
  const dgds = itemsOf(dgdList);
  const dgdNotice = dgdList ? null : 'DynamoGraphDeployment CRD not found (Dynamo is not enabled in the add-on).';
  const iecKeys = new Set(iecs.map((i) => `${i.metadata.namespace}/${i.metadata.name}`));
  const rawDgds = dgds.filter((d) => !isOwnedByIec(d) && !iecKeys.has(`${d.metadata.namespace}/${d.metadata.name}`));
  const namespaces = [...new Set(iecs.concat(rawDgds).map((o) => o.metadata.namespace))];
  const podsByNs = Object.fromEntries(await Promise.all(namespaces.map(async (ns) => [ns, itemsOf(await kget(['get', 'pods', '-n', ns], context))])));
  const dgdsByKey = new Map(dgds.map((d) => [`${d.metadata.namespace}/${d.metadata.name}`, d]));

  const podsFor = (root, dgd) => {
    const ns = root.metadata.namespace;
    const pods = podsByNs[ns] || [];
    const uids = new Set([root.metadata.uid, dgd && dgd.metadata.uid].filter(Boolean));
    const selector = root.status && root.status.selector;
    const dgdName = (dgd && dgd.metadata.name) || (root.kind === 'DynamoGraphDeployment' ? root.metadata.name : null);
    return pods.filter((p) => {
      const lbl = labelsOf(p);
      if (selector && matchesSelector(lbl, selector)) return true;
      if (dgdName && lbl['nvidia.com/dynamo-graph-deployment-name'] === dgdName) return true;
      return (p.metadata.ownerReferences || []).some((r) => uids.has(r.uid));
    });
  };

  const items = iecs.map((iec) => {
    const dgd = detectMode(iec).startsWith('dynamo') ? dgdsByKey.get(`${iec.metadata.namespace}/${iec.metadata.name}`) || null : null;
    return summarizeEndpoint(iec, { pods: podsFor(iec, dgd), dgd });
  }).concat(rawDgds.map((d) => summarizeEndpoint(d, { pods: podsFor(d, d) })));
  items.sort((a, b) => a.namespace.localeCompare(b.namespace) || a.name.localeCompare(b.name));
  return dgdNotice ? { items, notice: dgdNotice } : { items };
}

/** Everything the detail page needs, from one consistent set of reads. */
async function collectEndpoint(ns, name, context = kubectlContext.resolveActiveContext()) {
  const root = await getRoot(ns, name, context);
  if (root.kind === 'DynamoGraphDeployment' && isOwnedByIec(root)) {
    const owner = root.metadata.ownerReferences.find((r) => r.kind === 'InferenceEndpointConfig');
    throw httpError(409, `DynamoGraphDeployment ${ns}/${name} is generated by InferenceEndpointConfig ${owner.name}; open that endpoint instead.`);
  }
  const [own, router] = await Promise.all([
    getNamespaceObjects(ns, context),
    routerPrefix(root) ? kget(['get', ROUTER_KINDS, '-n', OPERATOR_NAMESPACE], context).then(itemsOf) : [],
  ]);
  const objects = own.concat(router);
  const { related, dgd } = collectRelated(root, objects);
  const pods = related.filter((o) => o.kind === 'Pod');
  const nodeNames = [...new Set(pods.map((p) => p.spec && p.spec.nodeName).filter(Boolean))].sort();
  const [nodes, nodePods] = await Promise.all([getNodes(nodeNames, context), getPodsOnNodes(nodeNames, context)]);
  return { context, root, objects, related, dgd, pods, nodes, nodePods };
}

function stripForYaml(obj) {
  const copy = JSON.parse(JSON.stringify(obj));
  if (copy.metadata) {
    delete copy.metadata.managedFields;
    if (copy.metadata.annotations) {
      delete copy.metadata.annotations['kubectl.kubernetes.io/last-applied-configuration'];
      if (!Object.keys(copy.metadata.annotations).length) delete copy.metadata.annotations;
    }
  }
  return copy;
}

/** The manifest the user wrote: last-applied-configuration when present, else spec only. */
function userManifest(root) {
  const ann = (root.metadata.annotations || {})['kubectl.kubernetes.io/last-applied-configuration'];
  if (ann) {
    try {
      const o = JSON.parse(ann);
      if (o.metadata && o.metadata.annotations && !Object.keys(o.metadata.annotations).length) delete o.metadata.annotations;
      return { source: 'last-applied-configuration', object: o };
    } catch {
      // fall through
    }
  }
  return {
    source: 'spec',
    object: { apiVersion: root.apiVersion, kind: root.kind, metadata: { name: root.metadata.name, namespace: root.metadata.namespace }, spec: root.spec },
  };
}

function invocationInfo(root, related, access) {
  const out = { model: access ? access.model : null, panelRoute: null, alb: null, albNote: null, inCluster: null, inClusterNote: null, gateway: null, sagemakerEndpoint: null, note: null };
  if (access) {
    out.panelRoute = `kubectl port-forward -n ${access.namespace} svc/${access.service} → ${access.path}`;
    out.inCluster = `http://${access.service}.${access.namespace}.svc.cluster.local:${access.port}${access.path}`;
    if (access.via === 'routing-service') {
      out.inClusterNote = `Port 443 of the routing service is plain HTTP to the ${routerPrefix(root) ? 'router' : 'sidecar proxy'} (8081); TLS terminates at the load balancer.`;
    }
  }
  if (root.kind === 'DynamoGraphDeployment') {
    out.note = 'The inference operator does not create a load balancer, TLS certificate or SageMaker endpoint for a raw DGD; expose the frontend yourself.';
    return out;
  }
  const spec = root.spec || {};
  const ing = related.find((o) => o.kind === 'Ingress');
  const host = ing && (((ing.status && ing.status.loadBalancer && ing.status.loadBalancer.ingress) || [])[0] || {}).hostname;
  if (host) {
    out.alb = `https://${host}/${String(spec.invocationEndpoint || 'v1/chat/completions').replace(/^\/+/, '')}`;
    out.albNote = 'Only this path is routed. The certificate is issued by the operator (cert-manager), so clients need its CA or curl -k.';
  }
  if (spec.inferenceGateway && spec.inferenceGateway.enabled && !detectMode(root).startsWith('dynamo')) {
    out.gateway = { name: spec.inferenceGateway.name, state: (root.status && root.status.inferenceGateway && root.status.inferenceGateway.state) || 'Pending', model: spec.modelName || null };
  }
  if (spec.endpointName) out.sagemakerEndpoint = spec.endpointName;
  return out;
}

/** GET /hpi/endpoints/:ns/:name */
async function inspectEndpoint(ns, name) {
  const c = await collectEndpoint(ns, name);
  const { root, related, dgd, pods, nodes, nodePods, objects } = c;
  const mode = detectMode(root);
  const conditions = collectConditions(root, { dgd: root.kind === 'DynamoGraphDeployment' ? null : dgd });
  const { groups, counts } = groupResources(root, related, { nodes });
  const services = objects.filter((o) => o.kind === 'Service');
  let access = null;
  let accessError = null;
  try {
    access = pickAccess(root, services, dgd);
  } catch (err) {
    accessError = err.message;
  }
  const manifest = userManifest(root);
  const userYaml = YAML.stringify(manifest.object);
  const fullYaml = YAML.stringify(stripForYaml(root));
  const roles = deriveRoles(root, mode, pods);
  const summary = summarizeEndpoint(root, { pods, dgd });
  return {
    summary,
    cr: stripForYaml(root),
    yaml: userYaml,
    lines: userYaml.trimEnd().split('\n').length,
    yamlSource: manifest.source,
    fullYaml,
    mode,
    phases: derivePhases(root, { mode, pods }),
    conditions,
    resources: groups,
    counts,
    pods: summarizePods(root, pods, nodes),
    topology: buildLiveTopology(root, { mode, pods, nodes, nodePods, conditions }),
    scaling: scalingSummary(root, roles),
    invocation: { ...invocationInfo(root, related, access), error: accessError },
    dgd: dgd && root.kind !== 'DynamoGraphDeployment' ? { name: dgd.metadata.name, state: deriveHealth(dgd).state } : null,
  };
}

/** GET /hpi/endpoints/:ns/:name/events */
async function getEndpointEvents(ns, name) {
  const context = kubectlContext.resolveActiveContext();
  const c = await collectEndpoint(ns, name, context);
  const keys = new Set([c.root, ...c.related].map((o) => `${o.metadata.namespace}/${o.metadata.name}`));
  const namespaces = routerPrefix(c.root) ? [ns, OPERATOR_NAMESPACE] : [ns];
  const events = (await Promise.all(namespaces.map((n) => kget(['get', 'events', '-n', n], context).then(itemsOf)))).flat();
  return events
    .filter((e) => e.involvedObject && keys.has(`${e.metadata.namespace}/${e.involvedObject.name}`))
    .map((e) => ({
      type: e.type || 'Normal',
      reason: e.reason || '',
      message: e.message || '',
      object: `${e.involvedObject.kind}/${e.involvedObject.name}`,
      count: e.count || (e.series && e.series.count) || 1,
      firstTimestamp: e.firstTimestamp || e.eventTime || e.metadata.creationTimestamp || null,
      lastTimestamp: e.lastTimestamp || (e.series && e.series.lastObservedTime) || e.eventTime || e.metadata.creationTimestamp || null,
      hint: HINTS[e.reason] || null,
    }))
    .sort((a, b) => String(b.lastTimestamp).localeCompare(String(a.lastTimestamp)));
}

/** { service, namespace, port, path, model, mode, via } */
async function resolveEndpointAccess(ns, name) {
  const context = kubectlContext.resolveActiveContext();
  const root = await getRoot(ns, name, context);
  const mode = detectMode(root);
  let dgd = null;
  if (mode.startsWith('dynamo')) {
    try {
      dgd = await kget(['get', DGD, name, '-n', ns], context);
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
  } else if (mode === 'dgd') {
    dgd = root;
  }
  const services = itemsOf(await kget(['get', 'services', '-n', routerPrefix(root) ? OPERATOR_NAMESPACE : ns], context));
  const access = pickAccess(root, services, dgd);
  access.root = root;
  // 随后的 port-forward 打到同一个集群
  access.context = context;
  return access;
}

async function discoverModel(baseUrl, signal) {
  const res = await fetch(`${baseUrl}/v1/models`, { signal });
  if (!res.ok) throw new Error(`GET /v1/models returned HTTP ${res.status}: ${(await res.text()).slice(0, 500)}`);
  const data = await res.json();
  const first = data && Array.isArray(data.data) && data.data[0];
  if (!first || !first.id) throw new Error('GET /v1/models returned no models');
  return first.id;
}

/**
 * Open a temporary port-forward to the endpoint's API Service and call
 * fn(baseUrl, access). The panel host cannot reach pod IPs (CLUSTER_SETUP.md
 * C1) and the per-endpoint ALB presents an operator-issued certificate, so the
 * port-forward is the one path that works from here for every mode.
 * access.model is filled from GET /v1/models when the spec does not name it.
 * Pass a pre-resolved `access` to report lookup errors before opening a stream.
 */
async function withEndpointBaseUrl(ns, name, fn, { signal, access: resolved } = {}) {
  const access = resolved || await resolveEndpointAccess(ns, name);
  return withServicePortForward({ ns: access.namespace, service: access.service, port: access.port, context: access.context }, async (baseUrl) => {
    if (!access.model) access.model = await discoverModel(baseUrl, signal);
    return fn(baseUrl, access);
  });
}

module.exports = {
  IEC,
  DGD,
  MANAGERS,
  HINTS,
  // pure
  detectMode,
  detectEngine,
  deriveHealth,
  collectConditions,
  collectRelated,
  groupResources,
  summarizePods,
  deriveRoles,
  buildLiveTopology,
  derivePhases,
  summarizeEndpoint,
  gatewayTarget,
  scalingSummary,
  buildScalingPatch,
  pickAccess,
  servedModelName,
  podRole,
  userManifest,
  isOwnedByIec,
  isNotFound,
  // kubectl
  getRoot,
  listEndpoints,
  inspectEndpoint,
  getEndpointEvents,
  resolveEndpointAccess,
  withEndpointBaseUrl,
};
