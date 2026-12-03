import type { ScopedLoggerPort } from '@pc-tienda/dropshipping';
import { releaseExpiredReservations, type DbQueryExecutor } from '@repo/db';
import type { ReservationCleanupJobPayload } from '../queues.js';

export interface ReservationCleanupProcessorDeps {
  db: DbQueryExecutor;
  logger?: ScopedLoggerPort | undefined;
}

/**
 * R-DB-01: Cron cada 60s para liberar reservas de inventario activas cuyo TTL (15m) expiró.
 */
export function createReservationCleanupProcessor(deps: ReservationCleanupProcessorDeps) {
  return async function processReservationCleanupJob(
    data: ReservationCleanupJobPayload,
  ): Promise<{ releasedCount: number }> {
    const releasedCount = await releaseExpiredReservations(deps.db, data.batchLimit);
    if (releasedCount > 0) {
      deps.logger?.info('Reservas expiradas liberadas por cron (R-DB-01)', {
        correlationId: data.correlationId,
        releasedCount,
      });
    }
    return { releasedCount };
  };
}
