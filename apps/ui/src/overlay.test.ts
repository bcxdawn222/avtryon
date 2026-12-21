import { describe, expect, it } from 'vitest';
import { cleanOverlay, hitOverlay, labelBox, pipBox, readOverlay } from './overlay';

describe('overlay settings', () => {
  it('sanitizes stored values and falls back per field', () => {
    const v = cleanOverlay({ aiVisible: false, aiText: 'AI', aiX: 4, aiY: -1, aiFontRatio: 1, aiColor: 'bad', showPip: false, pipX: 0, pipY: 2 });
    expect(v.aiVisible).toBe(false);
    expect(v.aiText).toBe('AI');
    expect(v.aiX).toBe(0.98);
    expect(v.aiY).toBe(0.02);
    expect(v.aiFontRatio).toBe(0.085);
    expect(v.aiColor).toBe('#F5F5F7');
    expect(v.showPip).toBe(false);
    expect(v.pipX).toBe(0.1);
    expect(v.pipY).toBe(0.9);
  });

  it('reads defaults for missing or invalid storage', () => {
    expect(readOverlay({ getItem: () => null }).aiText).toBe('AI生成');
    expect(readOverlay({ getItem: () => null }).showPip).toBe(false);
    expect(readOverlay({ getItem: () => '{bad json' }).showPip).toBe(false);
    expect(readOverlay({ getItem: () => '{"showPip":true}' }).showPip).toBe(true);
    expect(readOverlay({ getItem: () => { throw new Error('denied'); } }).aiX).toBe(0.08);
    expect(cleanOverlay({ aiFontRatio: 0.04 }).aiFontRatio).toBe(0.024);
    expect(cleanOverlay({ aiX: 0.5, aiY: 0.07 }).aiX).toBe(0.08);
  });

  it('hit-tests the on-air picture-in-picture and label boxes', () => {
    const state = cleanOverlay({ showPip: true });
    const label = labelBox(state);
    const pip = pipBox(state);
    expect(hitOverlay(label.x + label.width / 2, label.y + label.height / 2, state)).toBe('label');
    expect(hitOverlay(pip.x + pip.width / 2, pip.y + pip.height / 2, state)).toBe('pip');
    expect(hitOverlay(0.01, 0.99, state)).toBeNull();
    expect(hitOverlay(pip.x + pip.width / 2, pip.y + pip.height / 2, { ...state, showPip: false })).toBeNull();
  });
});
