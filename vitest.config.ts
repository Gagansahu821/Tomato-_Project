import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 30_000,
    env: {
      EVAL_ENABLED: 'true',
      RATE_LIMIT_ENABLED: 'false',
      OFFER_TTL_SEC: '3',          // short so the timeout test takes seconds
      JWT_SECRET: 'test-secret',
      WEBHOOK_SECRET: 'whsec_aiopen_r2_test',
      ANTHROPIC_API_KEY: '',       // support tests use the deterministic path
    },
  },
});