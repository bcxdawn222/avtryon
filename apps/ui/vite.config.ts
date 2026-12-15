import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

export default defineConfig({
  plugins: [vue()],
  // Relative asset paths: the host serves the build from a virtual host folder mapping.
  base: './',
  define: { __UI_VERSION__: JSON.stringify(version) },
  server: { host: '127.0.0.1', port: 5310, strictPort: true },
});
