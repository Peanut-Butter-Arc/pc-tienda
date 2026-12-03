import type {
  DropshippingModule,
  ScopedLoggerPort,
  TrackingSyncStats,
} from '@pc-tienda/dropshipping';
import type { TrackingSyncJobPayload } from '../queues.js';

export interface TrackingSyncProcessorDeps {
  module: Pick<DropshippingModule, 'workerHandlers'>;
  logger?: ScopedLoggerPort | undefined;
}

export function createTrackingSyncProcessor(deps: TrackingSyncProcessorDeps) {
  return async function processTrackingSyncJob(
    data: TrackingSyncJobPayload,
  ): Promise<TrackingSyncStats> {
    const stats = await deps.module.workerHandlers.onTrackingSyncCron({
      batchLimit: data.batchLimit,
    });

    deps.logger?.info('Job de sincronización de tracking completado', {
      correlationId: data.correlationId,
      ...stats,
    });

    return stats;
  };
}
