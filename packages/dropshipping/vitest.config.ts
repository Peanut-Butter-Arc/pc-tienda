import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'dropshipping',
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
