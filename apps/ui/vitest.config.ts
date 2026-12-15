import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

// Compositor tests need a real canvas, so UI tests run in the locally installed Edge (no browser download).
// Bind to 127.0.0.1: Node resolves localhost to ::1 first on this machine and Edge then cannot connect.
export default defineConfig({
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
