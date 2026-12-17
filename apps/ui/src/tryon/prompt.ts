import type { GarmentKind } from './api';

// The instruction sent with each garment, as shanshang's try-on (apps/device/src/views/tryon.js garmentPrompt),
// which picks the wording from the garment kind; configured garments without a kind fall back to guessing from the name.

const PRESERVE = '，保持人物身份、脸部轮廓、表情、发型、体型、姿态和背景不变，不美颜、不瘦身';
const BACK_VIEW = '，人物转身时对衣服背面根据参考图进行合理补全，保持同款颜色、材质、版型和衣长一致，前后连续自然，不新增图案、logo、装饰或无依据的结构';

/** Become the person in a picture, as shanshang's character mode (apps/server/src/consumer/orders.ts). */
export const CHARACTER_PROMPT = '视频中角色替换成参考图中角色';

export function promptFor(garmentName: string, kind?: GarmentKind): string {
  const resolved: GarmentKind = kind
    ?? (/连衣裙|连体|套装/.test(garmentName) ? 'dress' : /下装|裤子|裤装|半身裙/.test(garmentName) ? 'bottom' : 'top');
  if (resolved === 'dress') {
    return `视频中人物衣服替换成参考图中衣服${PRESERVE}，只改变服装，服装自然贴合原本身形${BACK_VIEW}`;
  }
  const part = resolved === 'bottom' ? '下装' : '上衣';
  return `将参考图的${part}穿到视频人物身上，其他保持不变${PRESERVE}${BACK_VIEW}`;
}
