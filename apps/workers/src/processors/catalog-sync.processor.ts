import type {
  CatalogSyncSummary,
  CtConnectAdapter,
  DropshippingModule,
  ScopedLoggerPort,
} from '@pc-tienda/dropshipping';
import type { CatalogSyncJobPayload } from '../queues.js';

export interface CatalogSyncProcessorDeps {
  module: Pick<DropshippingModule, 'workerHandlers'>;
  ctAdapter?: Pick<CtConnectAdapter, 'syncCatalogPromotionsAndRates'> | undefined;
  logger?: ScopedLoggerPort | undefined;
}

/**
 * Regla 7 anti-429: Sincroniza tipo de cambio + catálogo completo cada 15-30 min en background.
 */
export function createCatalogSyncProcessor(deps: CatalogSyncProcessorDeps) {
  return async function processCatalogSyncJob(data: CatalogSyncJobPayload): Promise<{
    summary: CatalogSyncSummary;
    tipoCambio?: number | undefined;
  }> {
    let tipoCambio: number | undefined;
    if (data.supplierId === 'ct-online' && deps.ctAdapter) {
      const rateRes = await deps.ctAdapter.syncCatalogPromotionsAndRates();
      tipoCambio = rateRes.tipoCambio;
    }

    const summary = await deps.module.workerHandlers.onCatalogSyncCron({
      supplierId: data.supplierId,
      correlationId: data.correlationId,
    });

    deps.logger?.info('Job de sincronización de catálogo completado', {
      supplierId: data.supplierId,
      correlationId: data.correlationId,
      processedCount: summary.processedCount,
      changedOffersCount: summary.changedOffersCount,
      coalescedRealtimeEvents: summary.coalescedRealtimeEvents,
      tipoCambio,
    });

    return { summary, tipoCambio };
  };
}
