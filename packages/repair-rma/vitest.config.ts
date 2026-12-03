import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@pc-tienda/dropshipping': path.resolve(__dirname, '../dropshipping/src/index.ts'),
      '@repo/contracts': path.resolve(__dirname, '../contracts/src/index.ts'),
      '@repo/domain': path.resolve(__dirname, '../domain/src/index.ts'),
      '@repo/db': path.resolve(__dirname, '../db/src/index.ts'),
      '@repo/security': path.resolve(__dirname, '../security/src/index.ts'),
      '@repo/queue': path.resolve(__dirname, '../queue/src/index.ts'),
    },
  },
  test: {
    name: 'repair-rma',
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
