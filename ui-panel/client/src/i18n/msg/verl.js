import { bilingual } from '../bilingual';

// VERL recipe panel. Whole file is in release-manifest.yaml paths (verl).
export default bilingual({
  field: {
    storageMounts: 'Storage Mounts',
    storageMountsExtra: 'S3 mounts at /s3, FSx at /fsx. Select what to mount into head & worker pods.',
    entryPointPath: 'Entry Point Script Path',
    headNodes: 'Num Node for Header',
    headNodesExtra: 'at least 1 header replica is required',
    workerNodes: 'Num Nodes for Worker',
    workerNodesExtra: '0-N workers (0 means head and worker on one single node)',
  },
  validation: {
    entryPointPathRequired: 'Please input entry point path!',
    workerReplicasRequired: 'Please input worker replicas!',
    gpuCountRequired: 'Please input GPU count!',
  },
  launch: 'Launch Ray Training',
}, {
  field: {
    storageMounts: '存储挂载',
    storageMountsExtra: 'S3 挂载在 /s3，FSx 挂载在 /fsx。请选择要挂载到 head 和 worker Pod 的存储。',
    entryPointPath: '入口脚本路径',
    headNodes: 'Head 节点数',
    headNodesExtra: '至少需要 1 个 head 副本',
    workerNodes: 'Worker 节点数',
    workerNodesExtra: '0-N 个 worker（0 表示 head 和 worker 在同一个节点上）',
  },
  validation: {
    entryPointPathRequired: '请输入入口脚本路径',
    workerReplicasRequired: '请输入 worker 副本数',
    gpuCountRequired: '请输入 GPU 数量',
  },
  launch: '启动 Ray 训练',
});
