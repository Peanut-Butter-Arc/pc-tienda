import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@pc-tienda/dropshipping': path.resolve(__dirname, '../../packages/dropshipping/src/index.ts'),
      '@repo/observability': path.resolve(__dirname, '../../packages/observability/src/index.ts'),
      '@repo/tax-billing': path.resolve(__dirname, '../../packages/tax-billing/src/index.ts'),
      '@repo/payments': path.resolve(__dirname, '../../packages/payments/src/index.ts'),
      '@repo/db': path.resolve(__dirname, '../../packages/db/src/index.ts'),
    },
  },
  test: {
    name: 'workers',
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
