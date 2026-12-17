import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { thirdParty } from './build/third-party';
import { xmaxProxy } from './build/xmax-proxy';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };
// services/api. Local by default; a deployed build sets AVTRYON_API_BASE.
const apiBase = (process.env.AVTRYON_API_BASE ?? 'http://127.0.0.1:8310/api').replace(/\/+$/, '');

export default defineConfig({
  plugins: [vue(), xmaxProxy(`${apiBase}/rt`), thirdParty(fileURLToPath(new URL('../..', import.meta.url)))],
  // Relative asset paths: the host serves the build from a virtual host folder mapping.
  base: './',
  define: { __UI_VERSION__: JSON.stringify(version), __API_BASE__: JSON.stringify(apiBase) },
  // The dev server pre-bundles dependencies without plugin transforms; the SDK must go through xmaxProxy.
  optimizeDeps: { exclude: ['@xmaxai/web-sdk'] },
  server: { host: '127.0.0.1', port: 5310, strictPort: true },
});
