import { defineConfig } from 'vitest/config';
import base from './vitest.config';

// Perf runs only on demand (pnpm test:perf): same Edge setup, perf files only.
export default defineConfig({ ...base, test: { ...base.test, include: ['src/**/*.perf.ts'], testTimeout: 120_000 } });
