import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import vue from '@vitejs/plugin-vue';
import { obfuscateAppChunk } from './build/obfuscate';
import { xmaxProxy } from './build/xmax-proxy';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };
// services/api. Local by default; a deployed build sets AVTRYON_API_BASE.
const apiBase = (process.env.AVTRYON_API_BASE ?? 'http://127.0.0.1:8310/api').replace(/\/+$/, '');
const buildInfo = (): Plugin => ({
  name: 'avtryon-build-info',
  apply: 'build',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'build-info.json', source: JSON.stringify({ version, apiBase }, null, 2) });
  },
});

const webEntry: Plugin = {
  name: 'avtryon-web-entry',
  transformIndexHtml: {
    order: 'pre',
    handler: html => html.replace('/src/main.ts', '/src/web/main.ts')
      .replace('initial-scale=1', 'initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content'),
  },
};

export default defineConfig(({ mode }) => {
  const web = mode === 'web';
  const api = web ? '/avtryon/api' : apiBase;
  return {
    plugins: [vue(), xmaxProxy(`${api}/rt`), ...(web ? [webEntry] : [obfuscateAppChunk(), buildInfo()])],
    base: web ? '/avtryon/app/' : './',
    ...(web ? { publicDir: false, envDir: false, build: { outDir: 'dist-web', target: ['es2020', 'safari16'] } } : {}),
    define: { __UI_VERSION__: JSON.stringify(version), __API_BASE__: JSON.stringify(api) },
    // The SDK must go through xmaxProxy rather than the dev server's pre-bundler.
    optimizeDeps: { exclude: ['@xmaxai/web-sdk'] },
    server: { host: '127.0.0.1', port: 5310, strictPort: true },
  };
});
