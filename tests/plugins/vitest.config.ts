import { defineConfig } from 'vitest/config';

/**
 * Plugin unit tests live under tests/plugins (root vitest.config.ts only includes src/**).
 * Run: npx vitest run --config tests/plugins/vitest.config.ts
 */
export default defineConfig({
  test: {
    root: new URL('../..', import.meta.url).pathname,
    environment: 'node',
    include: ['tests/plugins/**/*.test.ts'],
    globals: false,
  },
});
