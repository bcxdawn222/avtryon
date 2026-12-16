import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

// Compositor tests need a real canvas, so UI tests run in the locally installed Edge (no browser download).
// Bind to 127.0.0.1: Node resolves localhost to ::1 first on this machine and Edge then cannot connect.
export default defineConfig({
  // Same globals as vite.config.ts; tests never reach the API (they inject fetch).
  define: { __UI_VERSION__: JSON.stringify('test'), __API_BASE__: JSON.stringify('http://127.0.0.1:8310/api') },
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
