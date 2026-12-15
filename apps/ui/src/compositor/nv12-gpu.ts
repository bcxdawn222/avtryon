import { FRAME } from './layout';

// RGBA frame to NV12 on the GPU, with the same integer BT.709 formula as rgbaToNv12 (nv12.ts), so both give equal bytes.
// The target is 320x1080 RGBA8 laid out as NV12 memory: rows 0-719 hold 4 Y bytes per texel, rows 720-1079 hold
// 2 UV pairs per texel. readPixels returns framebuffer row 0 first, so memory row = gl_FragCoord.y and nothing flips.

export interface GpuNv12 {
  /** Convert a 1280x720 frame into out (NV12_BYTES long); false when the GPU context is gone. */
  convert(source: TexImageSource, out: Uint8Array): boolean;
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

export function createGpuNv12(): GpuNv12 | null {
  const gl = document.createElement('canvas').getContext('webgl2', {
    alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false,
  });
  if (!gl) return null;
  const program = link(gl);
  if (!program) return null;
  const frame = texture(gl, FRAME.width, FRAME.height);
  const packed = texture(gl, PACKED.width, PACKED.height);
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, packed, 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
  gl.useProgram(program);
  gl.viewport(0, 0, PACKED.width, PACKED.height);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, frame);
  return {
    convert(source, out) {
      if (gl.isContextLost()) return false;
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.readPixels(0, 0, PACKED.width, PACKED.height, gl.RGBA, gl.UNSIGNED_BYTE, out);
      return !gl.isContextLost();
    },
    dispose() {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}

function texture(gl: WebGL2RenderingContext, width: number, height: number): WebGLTexture {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

function link(gl: WebGL2RenderingContext): WebGLProgram | null {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn('NV12 shader did not compile, using the CPU readout:', gl.getShaderInfoLog(shader));
      return null;
    }
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
  console.warn('NV12 program did not link, using the CPU readout:', gl.getProgramInfoLog(program));
  return null;
}
