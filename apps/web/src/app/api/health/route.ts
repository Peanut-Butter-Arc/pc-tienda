import { NextResponse } from 'next/server';
import { bffClient } from '@/lib/bff-client';
import { getRequestCorrelationId, isSandboxEnabled } from '@/lib/http';

export async function GET() {
  const correlationId = await getRequestCorrelationId();
  const obsMod = bffClient.observability.getModule();
  const logger = obsMod.createScopedLogger({
    correlationId,
    module: 'api.health',
  });
  logger.debug('Healthcheck consultado');

  return NextResponse.json({
    ok: true,
    service: 'apps/web',
    runtime: 'nodejs',
    sandboxMode: isSandboxEnabled(),
    observability: {
      module: 'active',
      mode: obsMod.mode,
      metricsCount: obsMod.metrics.getSnapshot().length,
    },
    correlationId,
    timestamp: new Date().toISOString(),
  });
}
