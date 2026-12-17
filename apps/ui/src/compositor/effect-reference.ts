import type { EffectUniforms } from '../beauty/beauty';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function luma(r: number, g: number, b: number): number {
  return r * 0.299 + g * 0.587 + b * 0.114;
}

function skinMask(red: number, green: number, blue: number): number {
  const light = red * 0.2126 + green * 0.7152 + blue * 0.0722;
  const cb = (blue - light) * 0.5389 + 0.5;
  const cr = (red - light) * 0.635 + 0.5;
  const blueWeight = smoothstep(0.24, 0.32, cb) * (1 - smoothstep(0.52, 0.60, cb));
  const redWeight = smoothstep(0.565, 0.59, cr) * (1 - smoothstep(0.68, 0.75, cr));
  return blueWeight * redWeight * smoothstep(0.06, 0.14, light);
}

export function applyEffectCpu(rgba: Uint8ClampedArray, w: number, h: number, u: EffectUniforms): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba.length);
  const offsets = [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 2], [-2, -2], [2, -2], [-2, 2]] as const;
  const clarity = u.clarity * Math.min(1, Math.min(w, h) / 1080);

  for (let y = 0; y < h; y += 1) {
    const v = (y + 0.5) / h;
    const fy = y + 0.5;
    for (let x = 0; x < w; x += 1) {
      const uu = (x + 0.5) / w;
      const fx = x + 0.5;
      const idx = (y * w + x) * 4;
      const or = rgba[idx]! / 255;
      const og = rgba[idx + 1]! / 255;
      const ob = rgba[idx + 2]! / 255;

      const centerSkin = skinMask(or, og, ob);
      let skinSum = centerSkin * 4;
      let br = or * 4;
      let bg = og * 4;
      let bb = ob * 4;
      let total = 4;
      for (const [dx, dy] of offsets) {
        const index = (clamp(y + dy, 0, h - 1) * w + clamp(x + dx, 0, w - 1)) * 4;
        const red = rgba[index]! / 255;
        const green = rgba[index + 1]! / 255;
        const blue = rgba[index + 2]! / 255;
        const distance = (red - or) ** 2 + (green - og) ** 2 + (blue - ob) ** 2;
        const weight = 1 / (1 + 24 * distance);
        br += red * weight;
        bg += green * weight;
        bb += blue * weight;
        total += weight;
        skinSum += skinMask(red, green, blue);
      }
      br /= total;
      bg /= total;
      bb /= total;

      const skin = smoothstep(0, 1, Math.min(centerSkin, skinSum / 12));
      const amount = clamp(u.smoothing * (0.10 + 0.90 * skin), 0, 1);
      const detail = (or - br) * 0.2126 + (og - bg) * 0.7152 + (ob - bb) * 0.0722;
      const sharpen = clamp(detail * clarity * 0.9, -0.025, 0.025);
      let r = mix(or, br, amount) + sharpen;
      let g = mix(og, bg, amount) + sharpen;
      let b = mix(ob, bb, amount) + sharpen;

      r = (r - 0.5) * u.contrast + 0.5 + u.brightness;
      g = (g - 0.5) * u.contrast + 0.5 + u.brightness;
      b = (b - 0.5) * u.contrast + 0.5 + u.brightness;

      const l = luma(r, g, b);
      r = mix(l, r, u.saturation);
      g = mix(l, g, u.saturation);
      b = mix(l, b, u.saturation);

      r += u.temperature * 0.09 - u.tint * 0.02;
      g += u.tint * 0.05;
      b -= u.temperature * 0.09 + u.tint * 0.02;

      r = mix(r, r * 0.82 + 0.18, u.fade);
      g = mix(g, g * 0.82 + 0.18, u.fade);
      b = mix(b, b * 0.82 + 0.18, u.fade);

      const lift = clamp(u.whiten * skin, 0, 1);
      r = mix(r, r + (1 - r) * 0.30, lift);
      g = mix(g, g + (1 - g) * 0.30, lift);
      b = mix(b, b + (1 - b) * 0.30, lift);

      const rosyScale = u.rosy * skin;
      r += 0.10 * rosyScale;
      g += 0.01 * rosyScale;
      b += 0.03 * rosyScale;

      const dx = uu - 0.5;
      const dy = v - 0.5;
      const vig = 1 - u.vignette * smoothstep(0.35, 0.85, Math.hypot(dx, dy));
      r *= vig;
      g *= vig;
      b *= vig;

      const s = Math.sin(fx * 12.9898 + fy * 78.233) * 43758.5453;
      const n = (s - Math.floor(s)) - 0.5;
      const grain = n * u.grain * 0.12;
      r += grain;
      g += grain;
      b += grain;

      out[idx] = Math.round(clamp(r, 0, 1) * 255);
      out[idx + 1] = Math.round(clamp(g, 0, 1) * 255);
      out[idx + 2] = Math.round(clamp(b, 0, 1) * 255);
      out[idx + 3] = 255;
    }
  }
  return out;
}
