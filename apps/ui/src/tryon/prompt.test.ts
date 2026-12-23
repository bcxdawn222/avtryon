import { describe, expect, it } from 'vitest';
import { characterLook, garmentLook, promptOf } from './look';
import { mineLook, officialLook } from './library';
import { CHARACTER_PROMPT, promptFor } from './prompt';

describe('promptFor and look promptOf', () => {
  const picture = { id: 'c3', name: '测试', url: 'https://cdn.example/pink.jpg', width: 100, height: 100, bytes: 1, sort: 1 };
  const preset = (prompt: string, category = 'outfit') => officialLook({ ...picture, category, prompt });
  it('keeps the picture-bound ticket and constrains the garment through occlusions', () => {
    const outfit = preset('视频中人物衣服替换成参考图中衣服');
    expect(outfit).toMatchObject({ kind: 'character', characterId: 'c3', url: 'https://cdn.example/pink.jpg' });
    for (const look of [outfit, garmentLook({ id: 'm1', name: '外套', url: 'mock', kind: 'top' })]) {
      const prompt = promptOf(look);
      for (const word of ['发型', '发长', '手指', '袖口', '遮挡', '原衣']) expect(prompt).toContain(word);
      expect(prompt).not.toContain('替换成参考图中角色');
    }
  });

  it('follows the live mouth and expressions for the three default built-in and uploaded outfits', () => {
    const looks = [preset('视频中人物衣服替换成参考图中衣服'),
      preset('将参考图的上衣穿到视频人物身上，其他保持不变'),
      preset('将参考图的下装穿到视频人物身上，其他保持不变'),
      ...(['top', 'bottom', 'dress'] as const).map(kind => garmentLook({ id: kind, name: kind, url: 'mock', kind }))];
    for (const look of looks) {
      const prompt = promptOf(look);
      for (const phrase of ['逐帧跟随原视频人物', '说话时的嘴唇开合', '表情和动作', '闭嘴停顿', '不采用参考人物的嘴型',
        '保持视频人物原有的脸', '遮挡衣物', '颜色、材质、版型']) expect(prompt).toContain(phrase);
    }
  });

  it('limits edits to the selected part, without dressing the user for accessories or custom instructions', () => {
    const bottom = promptOf(preset('将参考图的下装穿到视频人物身上，其他保持不变'));
    expect(bottom).toContain('下装');
    expect(bottom).not.toContain('袖口');
    expect(promptOf(preset('将参考图的上衣穿到视频人物身上，其他保持不变'))).toContain('袖口');
    for (const text of ['将参考图棒球帽应用到视频角色身上', '将参考图眼镜应用到视频角色身上', '保留自定义指令']) {
      expect(promptOf(preset(text))).toBe(text);
    }
    expect(promptOf(preset('视频中人物衣服替换成参考图中衣服', 'style'))).toBe('视频中人物衣服替换成参考图中衣服');
  });

  it('takes only the role appearance from the picture, including default-category and uploaded roles', () => {
    const role = '视频中人物替换成参考图中角色';
    const photo = mineLook({ id: 3, url: 'https://cos.test/c3.png', createdAt: 0 });
    const defaultRole = officialLook({ ...picture, prompt: role });
    expect(defaultRole).toMatchObject({ characterId: 'c3', url: picture.url });
    expect(photo).toMatchObject({ characterId: 3, url: 'https://cos.test/c3.png' });
    for (const look of [photo, defaultRole, preset(role, 'role'), preset(role, 'role_male'),
      preset('', 'role'), preset('视频中角色替换成参考图中角色', 'role')]) {
      const prompt = promptOf(look);
      for (const word of ['只取参考图中角色的外观', '原视频', '说话口型', '表情', '动作', '背景', '椅子', '遮挡']) expect(prompt).toContain(word);
    }
  });

  it('preserves deliberate scene changes, custom instructions and non-role defaults', () => {
    const style = '参考图角色重现视频动作，角色全部外观细节保留，保留并使用参考图的背景。';
    const custom = '视频中人物替换成参考图中角色，背景换成海边';
    expect(promptOf(preset(style, 'style'))).toBe(style);
    expect(promptOf(preset(custom, 'role'))).toBe(custom);
    expect(promptOf(preset('', 'general'))).toBe('视频中角色替换成参考图中角色');
  });

  it('uses explicit kind over name guessing', () => {
    expect(promptFor('牛仔裤', 'dress')).toContain('视频中人物衣服替换成参考图中衣服');
    expect(promptFor('夏日新款', 'bottom')).toContain('将参考图的下装穿到视频人物身上');
    expect(promptFor('连衣裙配饰', 'top')).toContain('将参考图的上衣穿到视频人物身上');
  });

  it('falls back to guessing from name when kind is omitted', () => {
    expect(promptFor('碎花连衣裙')).toContain('视频中人物衣服替换成参考图中衣服');
    expect(promptFor('休闲套装')).toContain('视频中人物衣服替换成参考图中衣服');
    expect(promptFor('高腰牛仔裤子')).toContain('将参考图的下装穿到视频人物身上');
    expect(promptFor('百褶半身裙')).toContain('将参考图的下装穿到视频人物身上');
    expect(promptFor('黑色西装外套')).toContain('将参考图的上衣穿到视频人物身上');
  });

  it('garmentLook passes kind into promptOf while characterLook uses CHARACTER_PROMPT', () => {
    const dress = garmentLook({ id: 'm1', name: '爆款1号', url: 'https://cos.test/m1.png', kind: 'dress', mine: true });
    expect(dress).toEqual({ kind: 'garment', key: 'g:m1', name: '爆款1号', url: 'https://cos.test/m1.png', garmentKind: 'dress' });
    expect(promptOf(dress)).toContain('视频中人物衣服替换成参考图中衣服');

    const bottom = garmentLook({ id: 'm2', name: '爆款2号', url: 'https://cos.test/m2.png', kind: 'bottom', mine: true });
    expect(promptOf(bottom)).toContain('将参考图的下装穿到视频人物身上');

    const configured = garmentLook({ id: 'g1', name: '外套', url: 'https://cdn.example/g1.jpg' });
    expect(configured).toEqual({ kind: 'garment', key: 'g:g1', name: '外套', url: 'https://cdn.example/g1.jpg' });
    expect(promptOf(configured)).toContain('将参考图的上衣穿到视频人物身上');

    const char = characterLook({ id: 3, url: 'https://cos.test/c3.png', createdAt: 0 }, '我上传的 #3');
    expect(promptOf(char)).toBe(CHARACTER_PROMPT);
  });
});
