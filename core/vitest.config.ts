import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // The sync property tests verify many Ed25519 signatures per run and took
    // over the 5 s default on a slow CI runner.
    testTimeout: 30_000,
  },
});
