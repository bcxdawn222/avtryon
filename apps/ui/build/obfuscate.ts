import JavaScriptObfuscator from 'javascript-obfuscator';
import type { Plugin } from 'vite';

// Obfuscates only the app's own entry chunk (Vite's default name: assets/index-<hash>.js).
// Large third-party chunks (Agora, Xmax, ...) stay untouched so they load fast and remain cacheable.
const APP_CHUNK = /^assets\/index-[^/]+\.js$/;

const OBFUSCATOR_OPTIONS = {
  compact: true,
  stringArray: true,
  stringArrayEncoding: ['base64', 'rc4'],
  stringArrayThreshold: 0.75,
  // Brand strings must always land in the encoded string array, never as readable literals.
  forceTransformStrings: ['AVTRYON', 'AI生成'],
  // javascript-obfuscator 5.x names (the 4.x names rotateStringArray/shuffleStringArray are ignored by 5.x).
  stringArrayRotate: true,
  stringArrayShuffle: true,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.5,
  deadCodeInjection: true,
  deadCodeInjectionThreshold: 0.2,
  numbersToExpressions: true,
  splitStrings: true,
  splitStringsChunkLength: 8,
  identifierNamesGenerator: 'hexadecimal',
  renameGlobals: false,
  renameProperties: false,
  // Keep dynamic import('...') specifiers literal; ESM import/export syntax is preserved by the obfuscator.
  ignoreImports: true,
  selfDefending: false,
  disableConsoleOutput: false,
};

export function obfuscateAppChunk(): Plugin {
  return {
    name: 'avtryon-obfuscate-app-chunk',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const [fileName, output] of Object.entries(bundle)) {
        if (output.type !== 'chunk' || !APP_CHUNK.test(fileName)) continue;
        const result = JavaScriptObfuscator.obfuscate(output.code, OBFUSCATOR_OPTIONS);
        output.code = result.getObfuscatedCode();
      }
    },
  };
}
