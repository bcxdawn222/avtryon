import { describe, expect, it } from 'vitest';
import { faceRestorationRequested } from './face-restoration';

describe('faceRestorationRequested', () => {
  it('defaults off and only enables for the explicit opt-in value', () => {
    expect(faceRestorationRequested('')).toBe(false);
    expect(faceRestorationRequested('?faceRestoration=1')).toBe(true);
    expect(faceRestorationRequested('?faceRestoration=true')).toBe(false);
  });
});
