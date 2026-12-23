import type { CatalogCharacter, GarmentKind } from './api';

// The instruction sent with each garment, as shanshang's try-on (apps/device/src/views/tryon.js garmentPrompt),
// which picks the wording from the garment kind; configured garments without a kind fall back to guessing from the name.

const PRESERVE = '，保持人物身份、脸部轮廓、表情、发型、体型、姿态和背景不变，不美颜、不瘦身';
const BACK_VIEW = '，人物转身时对衣服背面根据参考图进行合理补全，保持同款颜色、材质、版型和衣长一致，前后连续自然，不新增图案、logo、装饰或无依据的结构';

const DEFAULT_CHARACTER = '视频中角色替换成参考图中角色';
export const CHARACTER_PROMPT = __API_BASE__ === '/avtryon/api' ? DEFAULT_CHARACTER
  : '视频中人物替换成参考图中角色。只取参考图中角色的外观，不采用参考图的表情、姿势和场景。'
    + '逐帧跟随原视频人物的说话口型、嘴唇开合、表情和身体动作。保留原视频的真实背景、椅子和其他物体，人物移动时保持原有遮挡关系，露出的部分连续自然。';

// The API omits the default role category. Other picture-bound presets can intentionally replace the scene.
export function catalogPrompt(c: CatalogCharacter): string {
  if (__API_BASE__ === '/avtryon/api') return c.prompt;
  const prompt = c.prompt.trim();
  const role = !c.category || c.category === 'role' || c.category === 'role_male';
  if (role && (!prompt || prompt === DEFAULT_CHARACTER || prompt === '视频中人物替换成参考图中角色')) return CHARACTER_PROMPT;
  if (!c.prompt) return DEFAULT_CHARACTER;
  if (c.category !== 'outfit') return c.prompt;
  switch (prompt) {
    case '视频中人物衣服替换成参考图中衣服': return promptFor(c.name, 'dress');
    case '将参考图的上衣穿到视频人物身上，其他保持不变': return promptFor(c.name, 'top');
    case '将参考图的下装穿到视频人物身上，其他保持不变': return promptFor(c.name, 'bottom');
    default: return c.prompt;
  }
}

export function promptFor(garmentName: string, kind?: GarmentKind): string {
  const resolved: GarmentKind = kind
    ?? (/连衣裙|连体|套装/.test(garmentName) ? 'dress' : /下装|裤子|裤装|半身裙/.test(garmentName) ? 'bottom' : 'top');
  if (__API_BASE__ !== '/avtryon/api') {
    const change = resolved === 'dress' ? '视频中人物衣服替换成参考图中衣服'
      : `将参考图的${resolved === 'bottom' ? '下装' : '上衣'}穿到视频人物身上，其他保持不变`;
    const edges = resolved === 'bottom' ? '腰线、裤脚或裙摆' : '领口、肩线和袖口';
    return `${change}。只取参考图的服装，保持视频人物原有的脸、发型、发长、发际线、体型、动作和背景，不增加头发，不美颜、不瘦身。`
      + '逐帧跟随原视频人物说话时的嘴唇开合、口型、表情和动作，保留原视频中的闭嘴停顿，不采用参考人物的嘴型。'
      + `手指、手持物和头发按原视频的前后关系遮挡衣物。抬手、起身、转身和遮挡移开时，${edges}紧随身体，保持同款颜色、材质和轮廓连续，不露出被替换的原衣${BACK_VIEW}。`;
  }
  if (resolved === 'dress') {
    return `视频中人物衣服替换成参考图中衣服${PRESERVE}，只改变服装，服装自然贴合原本身形${BACK_VIEW}`;
  }
  const part = resolved === 'bottom' ? '下装' : '上衣';
  return `将参考图的${part}穿到视频人物身上，其他保持不变${PRESERVE}${BACK_VIEW}`;
}
