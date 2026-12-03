import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@pc-tienda/dropshipping': path.resolve(__dirname, '../../packages/dropshipping/src/index.ts'),
      '@repo/contracts': path.resolve(__dirname, '../../packages/contracts/src/index.ts'),
      '@repo/db': path.resolve(__dirname, '../../packages/db/src/index.ts'),
      '@repo/domain': path.resolve(__dirname, '../../packages/domain/src/index.ts'),
      '@repo/observability': path.resolve(__dirname, '../../packages/observability/src/index.ts'),
      '@repo/payments': path.resolve(__dirname, '../../packages/payments/src/index.ts'),
      '@repo/tax-billing': path.resolve(__dirname, '../../packages/tax-billing/src/index.ts'),
    },
  },
});
