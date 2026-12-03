import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  poweredByHeader: false,
  serverExternalPackages: ['sanitize-html', 'bullmq', 'ioredis', 'pg', 'stripe'],
  outputFileTracingExcludes: {
    '*': ['**/.sandbox-data/**', '**/.git/**', '**/coverage/**', '**/apps/workers/**'],
  },
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
