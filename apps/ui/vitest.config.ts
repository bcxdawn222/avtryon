import vue from '@vitejs/plugin-vue';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

// Compositor tests need a real canvas, so UI tests run in the locally installed Edge (no browser download).
// Bind to 127.0.0.1: Node resolves localhost to ::1 first on this machine and Edge then cannot connect.
export default defineConfig({
  plugins: [vue()],
  // Stable version and HTTPS origin for manifest checks. Tests inject the API, never contact it.
  define: { __UI_VERSION__: JSON.stringify('0.0.0'), __API_BASE__: JSON.stringify('https://127.0.0.1:8310/api') },
  test: {
    include: ['src/**/*.test.ts'],
    browser: {
      enabled: true,
      headless: true,
      api: { host: '127.0.0.1' },
      provider: playwright({ launchOptions: { channel: 'msedge', args: ['--no-proxy-server'] } }),
      instances: [{ browser: 'chromium' }],
    },
  },
});
