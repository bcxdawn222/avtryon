import type { EffectUniforms } from '../beauty/beauty';

// RGBA beauty and color-filter pass used by the compositor. It runs on the client's WebGL2 context (integrated
// graphics are enough), reads the already composed frame, and hands the graded frame back to the 2D compositor.

export interface EffectPass {
  /** Returns the filtered frame, or null when the WebGL context is gone. */
  render(input: HTMLCanvasElement, uniforms: EffectUniforms): HTMLCanvasElement | null;
  dispose(): void;
}

const VERTEX = `#version 300 es
out vec2 v_uv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  v_uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;

in vec2 v_uv;
uniform sampler2D u_tex;
uniform vec2 u_texel;
uniform float u_smoothing;
uniform float u_whiten;
uniform float u_rosy;
uniform float u_clarity;
uniform float u_brightness;
uniform float u_contrast;
uniform float u_saturation;
uniform float u_temperature;
uniform float u_tint;
uniform float u_vignette;
uniform float u_fade;
uniform float u_grain;
out vec4 outColor;

float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

float skinMask(vec3 c) {
  float y = luma(c);
  float cb = (c.b - y) * 0.564 + 0.5;
  float cr = (c.r - y) * 0.713 + 0.5;
  float m = smoothstep(0.24, 0.32, cb) * (1.0 - smoothstep(0.52, 0.60, cb));
  m *= smoothstep(0.48, 0.53, cr) * (1.0 - smoothstep(0.68, 0.75, cr));
  m *= smoothstep(0.06, 0.14, y);
  return m;
}

vec3 softBlur(vec2 uv) {
  vec3 sum = texture(u_tex, uv).rgb * 4.0;
  sum += texture(u_tex, uv + vec2(u_texel.x, 0.0)).rgb;
  sum += texture(u_tex, uv - vec2(u_texel.x, 0.0)).rgb;
  sum += texture(u_tex, uv + vec2(0.0, u_texel.y)).rgb;
  sum += texture(u_tex, uv - vec2(0.0, u_texel.y)).rgb;
  sum += texture(u_tex, uv + u_texel).rgb;
  sum += texture(u_tex, uv - u_texel).rgb;
  sum += texture(u_tex, uv + vec2(u_texel.x, -u_texel.y)).rgb;
  sum += texture(u_tex, uv + vec2(-u_texel.x, u_texel.y)).rgb;
  return sum / 12.0;
}

void main() {
  vec3 original = texture(u_tex, v_uv).rgb;
  vec3 blurred = softBlur(v_uv);
  float skin = skinMask(original);
  float amount = clamp(u_smoothing * (0.35 + 0.65 * skin), 0.0, 1.0);
  vec3 c = mix(original, blurred, amount);
  c += (original - blurred) * u_clarity * 0.9;

  c = (c - 0.5) * u_contrast + 0.5 + u_brightness;
  float l = luma(c);
  c = mix(vec3(l), c, u_saturation);
  c.r += u_temperature * 0.09;
  c.b -= u_temperature * 0.09;
  c.g += u_tint * 0.05;
  c.r -= u_tint * 0.02;
  c.b -= u_tint * 0.02;
  c = mix(c, c * 0.82 + 0.18, u_fade);

  float lift = clamp(u_whiten * (0.5 + 0.5 * skin), 0.0, 1.0);
  c = mix(c, c + (vec3(1.0) - c) * 0.30, lift);
  c += vec3(0.10, 0.01, 0.03) * u_rosy * (0.35 + 0.65 * skin);

  vec2 d = v_uv - 0.5;
  c *= 1.0 - u_vignette * smoothstep(0.35, 0.85, length(d));
  float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  c += n * u_grain * 0.12;
  outColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

type Location = WebGLUniformLocation | null;

export function createEffectPass(): EffectPass | null {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', {
    alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false,
  });
  if (!gl) return null;
  const program = link(gl);
  if (!program) return null;
  const texture = gl.createTexture();
  if (!texture) return null;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.useProgram(program);
  gl.bindVertexArray(gl.createVertexArray());

  const at = {
    tex: gl.getUniformLocation(program, 'u_tex'),
    texel: gl.getUniformLocation(program, 'u_texel'),
    smoothing: gl.getUniformLocation(program, 'u_smoothing'),
    whiten: gl.getUniformLocation(program, 'u_whiten'),
    rosy: gl.getUniformLocation(program, 'u_rosy'),
    clarity: gl.getUniformLocation(program, 'u_clarity'),
    brightness: gl.getUniformLocation(program, 'u_brightness'),
    contrast: gl.getUniformLocation(program, 'u_contrast'),
    saturation: gl.getUniformLocation(program, 'u_saturation'),
    temperature: gl.getUniformLocation(program, 'u_temperature'),
    tint: gl.getUniformLocation(program, 'u_tint'),
    vignette: gl.getUniformLocation(program, 'u_vignette'),
    fade: gl.getUniformLocation(program, 'u_fade'),
    grain: gl.getUniformLocation(program, 'u_grain'),
  } satisfies Record<string, Location>;

  return {
    render(input, u) {
      if (gl.isContextLost()) return null;
      if (canvas.width !== input.width || canvas.height !== input.height) {
        canvas.width = input.width;
        canvas.height = input.height;
      }
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, input);
      gl.useProgram(program);
      gl.uniform1i(at.tex, 0);
      gl.uniform2f(at.texel, 1.5 / input.width, 1.5 / input.height);
      gl.uniform1f(at.smoothing, u.smoothing);
      gl.uniform1f(at.whiten, u.whiten);
      gl.uniform1f(at.rosy, u.rosy);
      gl.uniform1f(at.clarity, u.clarity);
      gl.uniform1f(at.brightness, u.brightness);
      gl.uniform1f(at.contrast, u.contrast);
      gl.uniform1f(at.saturation, u.saturation);
      gl.uniform1f(at.temperature, u.temperature);
      gl.uniform1f(at.tint, u.tint);
      gl.uniform1f(at.vignette, u.vignette);
      gl.uniform1f(at.fade, u.fade);
      gl.uniform1f(at.grain, u.grain);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return gl.isContextLost() ? null : canvas;
    },
    dispose() {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}

function link(gl: WebGL2RenderingContext): WebGLProgram | null {
  const program = gl.createProgram();
  if (!program) return null;
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn('beauty shader did not compile, output is unfiltered:', gl.getShaderInfoLog(shader));
      return null;
    }
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
  console.warn('beauty program did not link, output is unfiltered:', gl.getProgramInfoLog(program));
  return null;
}
