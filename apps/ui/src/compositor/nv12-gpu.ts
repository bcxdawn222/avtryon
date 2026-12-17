import type { EffectUniforms } from '../beauty/beauty';
import { createEffectStage, type EffectStage } from './effect';
import { cropFor, ORIENTATION } from '../orientation';
import { FRAME, fitContain } from './layout';
import type { Picture } from './compositor';

// The packed target is (W/4)x(H*3/2) RGBA8 laid out as NV12 memory: rows 0..H-1 hold 4 Y bytes per texel, rows
// H..3H/2-1 hold 2 UV pairs per texel. Because UNPACK_FLIP_Y_WEBGL is false, rawTex and filteredTex both keep canvas
// row 0 at texel y = 0, so readPixels reads NV12 memory in order without flipping; preview blits flip Y once to
// match the WebGL default framebuffer's bottom-up origin.

export type GpuNv12Options = {
  readonly effectFragmentSource?: string;
  readonly nv12FragmentSource?: string;
  readonly onContextLost?: () => void;
  readonly onContextRestored?: (state: { readonly hasEffect: boolean; readonly hasNv12: boolean }) => void;
};

export type ConvertResult = {
  readonly ok: boolean;
  readonly previewCanvas: HTMLCanvasElement | null;
  readonly effectApplied: boolean;
};

export interface GpuNv12 {
  /** True when the beauty/filter shader and FBO are ready in this context. */
  readonly hasEffect: boolean;
  /** True when the NV12 packing shader and FBO are ready in this context. */
  readonly hasNv12: boolean;
  /**
   * Upload source once, optionally run beauty/filter on GPU, then pack NV12 into out (NV12_BYTES long).
   * When effect is active and preview is true, also blits the filtered RGBA frame to previewCanvas for 2D display.
   */
  convert(source: Picture, out: Uint8Array, effect: EffectUniforms | null, preview: boolean): ConvertResult;
  /** Upload source once, run beauty/filter on GPU, and blit to the returned canvas for preview-only frames. */
  renderEffect(source: Picture, effect: EffectUniforms | null): HTMLCanvasElement | null;
  /** Blit the last rendered filtered FBO frame to the GL canvas without re-uploading or re-running the shader. */
  blitLastEffect(): HTMLCanvasElement | null;
  isContextLost(): boolean;
  dispose(): void;
}

const PACKED = { width: FRAME.width / 4, height: (FRAME.height * 3) / 2 };

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D frame;
out vec4 color;
const int H = ${FRAME.height};
ivec3 px(int x, int y) { return ivec3(round(texelFetch(frame, ivec2(x, y), 0).rgb * 255.0)); }
int luma(ivec3 c) { return ((11966 * c.r + 40254 * c.g + 4064 * c.b + 32768) >> 16) + 16; }
ivec2 chroma(int x, int y) {
  ivec3 s = px(x, y) + px(x + 1, y) + px(x, y + 1) + px(x + 1, y + 1);
  return ivec2(((-6596 * s.r - 22188 * s.g + 28784 * s.b + 131072) >> 18) + 128,
               ((28784 * s.r - 26145 * s.g - 2639 * s.b + 131072) >> 18) + 128);
}
void main() {
  int col = int(gl_FragCoord.x) * 4;
  int row = int(gl_FragCoord.y);
  if (row < H) {
    color = vec4(luma(px(col, row)), luma(px(col + 1, row)), luma(px(col + 2, row)), luma(px(col + 3, row))) / 255.0;
  } else {
    int y = (row - H) * 2;
    color = vec4(chroma(col, y), chroma(col + 2, y)) / 255.0;
  }
}`;

export function createGpuNv12(options: GpuNv12Options = {}): GpuNv12 | null {
  const glCanvas = document.createElement('canvas');
  glCanvas.width = FRAME.width;
  glCanvas.height = FRAME.height;
  const ctx = glCanvas.getContext('webgl2', {
    alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false,
  });
  if (!ctx) return null;
  const gl: WebGL2RenderingContext = ctx;

  let vao: WebGLVertexArrayObject | null = null;
  let rawTex: WebGLTexture | null = null;
  let nv12Program: WebGLProgram | null = null;
  let packedTex: WebGLTexture | null = null;
  let packedFbo: WebGLFramebuffer | null = null;
  let effectStage: EffectStage | null = null;
  let filteredTex: WebGLTexture | null = null;
  let filteredFbo: WebGLFramebuffer | null = null;
  let hasNv12 = false;
  let hasEffect = false;
  let rawWidth = 0;
  let rawHeight = 0;
  let hasFilteredFrame = false;
  let lost = gl.isContextLost();
  let disposed = false;

  function clearHandles(): void {
    vao = null;
    rawTex = null;
    nv12Program = null;
    packedTex = null;
    packedFbo = null;
    effectStage = null;
    filteredTex = null;
    filteredFbo = null;
    hasNv12 = false;
    hasEffect = false;
    hasFilteredFrame = false;
  }

  function releaseResources(): void {
    if (!lost && !gl.isContextLost()) {
      gl.useProgram(null);
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, null);
      if (packedFbo) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, packedFbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
      }
      if (filteredFbo) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, filteredFbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (packedFbo) gl.deleteFramebuffer(packedFbo);
      if (filteredFbo) gl.deleteFramebuffer(filteredFbo);
      if (rawTex) gl.deleteTexture(rawTex);
      if (packedTex) gl.deleteTexture(packedTex);
      if (filteredTex) gl.deleteTexture(filteredTex);
      if (nv12Program) gl.deleteProgram(nv12Program);
      effectStage?.dispose();
      if (vao) gl.deleteVertexArray(vao);
    }
    clearHandles();
  }

  function initResources(): boolean {
    if (lost || gl.isContextLost()) return false;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.activeTexture(gl.TEXTURE0);

    vao = gl.createVertexArray();
    if (!vao) {
      releaseResources();
      return false;
    }
    gl.bindVertexArray(vao);

    nv12Program = link(gl, options.nv12FragmentSource ?? FRAGMENT);
    if (nv12Program) {
      packedTex = createTexture(gl, PACKED.width, PACKED.height, gl.NEAREST);
      packedFbo = packedTex ? createFbo(gl, packedTex) : null;
      if (packedTex && packedFbo) {
        hasNv12 = true;
        gl.useProgram(nv12Program);
        gl.uniform1i(gl.getUniformLocation(nv12Program, 'frame'), 0);
      } else {
        gl.useProgram(null);
        gl.bindTexture(gl.TEXTURE_2D, null);
        if (packedTex) gl.deleteTexture(packedTex);
        gl.deleteProgram(nv12Program);
        packedTex = null;
        packedFbo = null;
        nv12Program = null;
      }
    }

    effectStage = createEffectStage(gl, options.effectFragmentSource);
    if (effectStage) {
      filteredTex = createTexture(gl, FRAME.width, FRAME.height, gl.NEAREST);
      filteredFbo = filteredTex ? createFbo(gl, filteredTex) : null;
      if (filteredTex && filteredFbo) {
        hasEffect = true;
      } else {
        gl.bindTexture(gl.TEXTURE_2D, null);
        if (filteredTex) gl.deleteTexture(filteredTex);
        effectStage.dispose();
        filteredTex = null;
        filteredFbo = null;
        effectStage = null;
      }
    }

    if (!hasNv12 && !hasEffect) {
      releaseResources();
      return false;
    }

    return true;
  }

  function render(source: Picture, effect: EffectUniforms | null): boolean {
    if (lost || gl.isContextLost() || !effectStage || !filteredFbo) return false;
    const size = source instanceof HTMLVideoElement ? { width: source.videoWidth, height: source.videoHeight } : source;
    const { width, height } = size;
    const crop = cropFor(ORIENTATION, size);
    const target = fitContain(crop, FRAME);
    const minify = crop.width > target.width || crop.height > target.height;
    if (!rawTex || width !== rawWidth || height !== rawHeight) {
      if (rawTex) gl.deleteTexture(rawTex);
      const levels = minify ? 1 + Math.floor(Math.log2(Math.max(width, height))) : 1;
      rawTex = createTexture(gl, width, height, gl.LINEAR, levels);
      if (!rawTex) return false;
      rawWidth = width;
      rawHeight = height;
    }
    gl.bindTexture(gl.TEXTURE_2D, rawTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
    if (minify) gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindFramebuffer(gl.FRAMEBUFFER, filteredFbo);
    if (target.width !== FRAME.width || target.height !== FRAME.height) {
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.viewport(target.x, target.y, target.width, target.height);
    effectStage.draw(rawTex, size, crop, target, effect);
    hasFilteredFrame = true;
    return true;
  }

  function blitFilteredToCanvas(): void {
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, filteredFbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(
      0, 0, FRAME.width, FRAME.height,
      0, FRAME.height, FRAME.width, 0,
      gl.COLOR_BUFFER_BIT, gl.NEAREST,
    );
  }

  const onLost = (event: Event): void => {
    event.preventDefault();
    lost = true;
    clearHandles();
    options.onContextLost?.();
  };

  const onRestored = (): void => {
    if (disposed) return;
    lost = false;
    initResources();
    options.onContextRestored?.({ hasEffect, hasNv12 });
  };

  glCanvas.addEventListener('webglcontextlost', onLost);
  glCanvas.addEventListener('webglcontextrestored', onRestored);

  if (!initResources()) {
    glCanvas.removeEventListener('webglcontextlost', onLost);
    glCanvas.removeEventListener('webglcontextrestored', onRestored);
    glCanvas.width = 0;
    glCanvas.height = 0;
    return null;
  }

  return {
    get hasEffect() {
      return !lost && hasEffect;
    },
    get hasNv12() {
      return !lost && hasNv12;
    },
    convert(source, out, effect, preview) {
      if (!hasNv12 || !nv12Program || !packedFbo || !filteredTex || !render(source, effect)) {
        return { ok: false, previewCanvas: null, effectApplied: false };
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, packedFbo);
      gl.viewport(0, 0, PACKED.width, PACKED.height);
      gl.useProgram(nv12Program);
      gl.bindTexture(gl.TEXTURE_2D, filteredTex);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.readPixels(0, 0, PACKED.width, PACKED.height, gl.RGBA, gl.UNSIGNED_BYTE, out);
      if (lost || gl.isContextLost()) return { ok: false, previewCanvas: null, effectApplied: false };
      if (preview) blitFilteredToCanvas();
      return { ok: true, previewCanvas: preview ? glCanvas : null, effectApplied: effect !== null };
    },
    renderEffect(source, effect) {
      if (!render(source, effect)) return null;
      blitFilteredToCanvas();
      return lost || gl.isContextLost() ? null : glCanvas;
    },
    blitLastEffect() {
      if (lost || gl.isContextLost() || !hasFilteredFrame || !filteredFbo) return null;
      blitFilteredToCanvas();
      return lost || gl.isContextLost() ? null : glCanvas;
    },
    isContextLost() {
      return lost || gl.isContextLost();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      glCanvas.removeEventListener('webglcontextlost', onLost);
      glCanvas.removeEventListener('webglcontextrestored', onRestored);
      releaseResources();
      glCanvas.width = 0;
      glCanvas.height = 0;
    },
  };
}

function createTexture(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
  filter: number,
  levels = 1,
): WebGLTexture | null {
  const t = gl.createTexture();
  if (!t) return null;
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA8, width, height);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

function createFbo(gl: WebGL2RenderingContext, target: WebGLTexture): WebGLFramebuffer | null {
  const fbo = gl.createFramebuffer();
  if (!fbo) return null;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) return fbo;
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(fbo);
  return null;
}

function link(gl: WebGL2RenderingContext, fragmentSource: string): WebGLProgram | null {
  const program = gl.createProgram();
  if (!program) return null;
  const attached: WebGLShader[] = [];
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragmentSource]] as const) {
    const shader = gl.createShader(type);
    if (!shader) {
      cleanupProgram(gl, program, attached);
      return null;
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn('NV12 shader did not compile, using the CPU readout:', gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      cleanupProgram(gl, program, attached);
      return null;
    }
    gl.attachShader(program, shader);
    attached.push(shader);
  }
  gl.linkProgram(program);
  for (const shader of attached) {
    gl.detachShader(program, shader);
    gl.deleteShader(shader);
  }
  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
  console.warn('NV12 program did not link, using the CPU readout:', gl.getProgramInfoLog(program));
  gl.deleteProgram(program);
  return null;
}

function cleanupProgram(gl: WebGL2RenderingContext, program: WebGLProgram, attached: readonly WebGLShader[]): void {
  for (const shader of attached) {
    gl.detachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.deleteProgram(program);
}
