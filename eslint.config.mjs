import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const FORBIDDEN_IO_MODULES = [
  'fs',
  'node:fs',
  'fs/promises',
  'node:fs/promises',
  'http',
  'node:http',
  'https',
  'node:https',
  'net',
  'node:net',
  'tls',
  'node:tls',
  'child_process',
  'node:child_process',
  'stripe',
  'mercadopago',
  'pg',
  'ioredis',
  'redis',
  'react',
  'react-dom',
  'next',
  '@supabase/supabase-js',
  '@supabase/ssr',
];

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/coverage/**',
      '**/node_modules/**',
      '**/.turbo/**',
      'eslint.config.mjs',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // R-ARCH-02: Bloquear imports internos cruzados entre paquetes del monorepo
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@repo/*/src/*', '@repo/*/dist/*', '**/packages/*/src/**'],
              message:
                'R-ARCH-02: Prohibido importar archivos internos de otro paquete. Usa únicamente el entrypoint público (@repo/<paquete>).',
            },
          ],
        },
      ],
    },
  },
  // Reglas de pureza estricta para Equipo 0 (packages/contracts y packages/domain)
  {
    files: ['packages/contracts/src/**/*.ts', 'packages/domain/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: FORBIDDEN_IO_MODULES.map((name) => ({
            name,
            message:
              'Equipo 0 (Fase 0): packages/contracts y packages/domain deben ser 100% puros sin I/O, DB, SDKs de pago ni UI.',
          })),
          patterns: [
            {
              group: ['@repo/*/src/*', '@repo/*/dist/*', '**/packages/*/src/**', '@supabase/*', 'next/*'],
              message:
                'R-ARCH-02 / Equipo 0: Importación interna o acoplada a runtime prohibida en el núcleo puro.',
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        {
          name: 'fetch',
          message: 'Equipo 0: prohibido usar fetch() en contracts/domain.',
        },
      ],
      'no-restricted-properties': [
        'error',
        {
          object: 'process',
          property: 'env',
          message: 'Equipo 0: prohibido leer process.env en contracts/domain.',
        },
        {
          object: 'Date',
          property: 'now',
          message: 'Equipo 0: prohibido Date.now() implícito; inyecta el timestamp explícitamente.',
        },
      ],
    },
  },
  // packages/contracts nunca debe depender de packages/domain ni de otros paquetes @repo/*
  {
    files: ['packages/contracts/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...FORBIDDEN_IO_MODULES.map((name) => ({
              name,
              message: 'Equipo 0: packages/contracts debe ser 100% puro sin I/O.',
            })),
            {
              name: '@repo/domain',
              message: 'packages/contracts es la raíz de dependencias; no puede importar @repo/domain.',
            },
          ],
          patterns: [
            {
              group: ['@repo/*', '@supabase/*', 'next/*'],
              message: 'packages/contracts no debe depender de ningún otro paquete @repo/*.',
            },
          ],
        },
      ],
    },
  },
  // Prohibir new Date() sin argumentos en código fuente de domain (permitido inyectar fechas o usar Date en tests)
  {
    files: ['packages/domain/src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'NewExpression[callee.name="Date"][arguments.length=0]',
          message:
            'Equipo 0: prohibido new Date() implícito en packages/domain; recibe la fecha/reloj por parámetro.',
        },
      ],
    },
  },
);
