import { describe, expect, it } from 'vitest';
import { characterLook, garmentLook, promptOf } from './look';
import { CHARACTER_PROMPT, promptFor } from './prompt';

describe('promptFor and look promptOf', () => {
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
