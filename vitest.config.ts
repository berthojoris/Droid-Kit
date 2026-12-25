import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@droidkit/core': fileURLToPath(new URL('./packages/core/src/index.ts', import.meta.url)),
      '@droidkit/droid-adapter': fileURLToPath(
        new URL('./packages/droid-adapter/src/index.ts', import.meta.url),
      ),
    },
  },
  test: {
    environment: 'node',
    include: ['packages/*/test/**/*.test.ts', 'tests/**/*.test.ts'],
    // Durable-state tests fsync many small files, which is slow on a loaded Windows machine.
    testTimeout: 30_000,
  },
});
