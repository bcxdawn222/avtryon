import type { EffectUniforms } from '../beauty/beauty';
import type { Rect, Size } from './layout';

// RGBA beauty and color-filter stage used inside the compositor's shared WebGL2 context.
// It reads the uploaded raw frame texture and renders the graded RGBA frame into the active framebuffer.

export interface EffectStage {
  /** Renders the beauty/filter shader from inputTex (TEXTURE0) into the currently bound framebuffer/viewport. */
  draw(inputTex: WebGLTexture, size: Size, crop: Rect, target: Rect, uniforms: EffectUniforms | null): void;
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
uniform highp sampler2D u_tex;
uniform vec4 u_crop;
uniform bool u_enabled;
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

float luminance(vec3 color) { return dot(color, vec3(0.2126, 0.7152, 0.0722)); }

float skinMask(vec3 color) {
  float y = luminance(color);
  float cb = (color.b - y) * 0.5389 + 0.5;
  float cr = (color.r - y) * 0.6350 + 0.5;
  float mask = smoothstep(0.24, 0.32, cb) * (1.0 - smoothstep(0.52, 0.60, cb));
  mask *= smoothstep(0.565, 0.59, cr) * (1.0 - smoothstep(0.68, 0.75, cr));
  return mask * smoothstep(0.06, 0.14, y);
}

vec3 softBlur(vec2 uv, vec3 center, out float skin) {
  const vec2 offsets[8] = vec2[8](vec2(1,0), vec2(-1,0), vec2(0,1), vec2(0,-1),
                                  vec2(2,2), vec2(-2,-2), vec2(2,-2), vec2(-2,2));
  vec3 sum = center * 4.0;
  float total = 4.0;
  float centerSkin = skinMask(center);
  float coverage = centerSkin * 4.0;
  for (int index = 0; index < 8; index++) {
    vec3 neighbor = texture(u_tex, uv + offsets[index] * u_texel).rgb;
    vec3 diff = neighbor - center;
    float weight = 1.0 / (1.0 + 24.0 * dot(diff, diff));
    sum += neighbor * weight;
    total += weight;
    coverage += skinMask(neighbor);
  }
  skin = smoothstep(0.0, 1.0, min(centerSkin, coverage / 12.0));
  return sum / total;
}

void main() {
  vec2 uv = u_crop.xy + v_uv * u_crop.zw;
  vec3 original = texture(u_tex, uv).rgb;
  if (!u_enabled) {
    outColor = vec4(original, 1.0);
    return;
  }
  float skin;
  vec3 blurred = softBlur(uv, original, skin);
  float amount = clamp(u_smoothing * (0.10 + 0.90 * skin), 0.0, 1.0);
  vec3 c = mix(original, blurred, amount);
  float detail = luminance(original - blurred) * u_clarity * 0.9;
  c += vec3(clamp(detail, -0.025, 0.025));

  c = (c - 0.5) * u_contrast + 0.5 + u_brightness;
  float l = luma(c);
  c = mix(vec3(l), c, u_saturation);
  c.r += u_temperature * 0.09;
  c.b -= u_temperature * 0.09;
  c.g += u_tint * 0.05;
  c.r -= u_tint * 0.02;
  c.b -= u_tint * 0.02;
  c = mix(c, c * 0.82 + 0.18, u_fade);

  float lift = clamp(u_whiten * skin, 0.0, 1.0);
  c = mix(c, c + (vec3(1.0) - c) * 0.30, lift);
  c += vec3(0.10, 0.01, 0.03) * u_rosy * skin;

  vec2 d = v_uv - 0.5;
  c *= 1.0 - u_vignette * smoothstep(0.35, 0.85, length(d));
  float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  c += n * u_grain * 0.12;
  outColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

type Location = WebGLUniformLocation | null;

export function createEffectStage(
  gl: WebGL2RenderingContext,
  fragmentSource: string = FRAGMENT,
): EffectStage | null {
  const program = link(gl, fragmentSource);
  if (!program) return null;

  const at = {
    tex: gl.getUniformLocation(program, 'u_tex'),
    crop: gl.getUniformLocation(program, 'u_crop'),
    enabled: gl.getUniformLocation(program, 'u_enabled'),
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

  gl.useProgram(program);
  gl.uniform1i(at.tex, 0);

  return {
    draw(inputTex, size, crop, target, u) {
      gl.useProgram(program);
      gl.bindTexture(gl.TEXTURE_2D, inputTex);
      const wide = crop.width / size.width;
      const high = crop.height / size.height;
      gl.uniform4f(at.crop, crop.x / size.width, crop.y / size.height, wide, high);
      gl.uniform1i(at.enabled, u ? 1 : 0);
      if (!u) {
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        return;
      }
      gl.uniform2f(at.texel, wide / target.width, high / target.height);
      gl.uniform1f(at.smoothing, u.smoothing);
      gl.uniform1f(at.whiten, u.whiten);
      gl.uniform1f(at.rosy, u.rosy);
      gl.uniform1f(at.clarity, u.clarity * Math.min(1, Math.min(crop.width, crop.height) / 1080));
      gl.uniform1f(at.brightness, u.brightness);
      gl.uniform1f(at.contrast, u.contrast);
      gl.uniform1f(at.saturation, u.saturation);
      gl.uniform1f(at.temperature, u.temperature);
      gl.uniform1f(at.tint, u.tint);
      gl.uniform1f(at.vignette, u.vignette);
      gl.uniform1f(at.fade, u.fade);
      gl.uniform1f(at.grain, u.grain);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      if (!gl.isContextLost()) {
        if (gl.getParameter(gl.CURRENT_PROGRAM) === program) gl.useProgram(null);
        gl.deleteProgram(program);
      }
    },
  };
}

function link(gl: WebGL2RenderingContext, fragmentSource: string): WebGLProgram | null {
  const program = gl.createProgram();
  if (!program) return null;
  const attached: WebGLShader[] = [];
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragmentSource]] as const) {
    const shader = gl.createShader(type);
    if (!shader) {
      cleanup(gl, program, attached);
      return null;
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn('beauty shader did not compile, output is unfiltered:', gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      cleanup(gl, program, attached);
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
  console.warn('beauty program did not link, output is unfiltered:', gl.getProgramInfoLog(program));
  gl.deleteProgram(program);
  return null;
}

function cleanup(gl: WebGL2RenderingContext, program: WebGLProgram, attached: readonly WebGLShader[]): void {
  for (const shader of attached) {
    gl.detachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.deleteProgram(program);
}
