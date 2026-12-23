import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/media/**/*.test.ts'],
    globals: false,
  },
});
