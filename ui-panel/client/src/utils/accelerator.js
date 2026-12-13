// 后端 acceleratorUnit（server/utils/accelerators.js：gpu / neuroncore / neurondevice）→ 单位名的 i18n key。
// 还没有单位（没选机型）时用通称“加速器”。
const UNIT_KEYS = {
  gpu: 'common.accelerator.gpu',
  neuroncore: 'common.accelerator.neuroncore',
  neurondevice: 'common.accelerator.neurondevice',
};

export const acceleratorUnitKey = (unit) => UNIT_KEYS[unit] || 'common.accelerator.any';
