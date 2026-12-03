import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'security',
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
