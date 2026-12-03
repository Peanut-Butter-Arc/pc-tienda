import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  poweredByHeader: false,
  serverExternalPackages: ['sanitize-html', 'bullmq', 'ioredis', 'pg', 'stripe'],
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
