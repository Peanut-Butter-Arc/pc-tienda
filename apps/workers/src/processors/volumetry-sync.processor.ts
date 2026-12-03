import type { CtConnectAdapter, ScopedLoggerPort } from '@pc-tienda/dropshipping';
import type { VolumetrySyncJobPayload } from '../queues.js';

export interface VolumetrySyncProcessorDeps {
  ctAdapter: Pick<CtConnectAdapter, 'getProductVolumetryAndBarcodes'>;
  logger?: ScopedLoggerPort | undefined;
}

/**
 * Regla 7: Ingesta bajo demanda de dimensiones y UPC/EAN (GET /paqueteria/volumetria/:codigo)
 * con caché largo de 7 días para vincular catálogo maestro y cotizar paquetería.
 */
export function createVolumetrySyncProcessor(deps: VolumetrySyncProcessorDeps) {
  return async function processVolumetrySyncJob(data: VolumetrySyncJobPayload) {
    const result = await deps.ctAdapter.getProductVolumetryAndBarcodes(data.codigoCt);
    deps.logger?.info('Volumetría y códigos de barras CT sincronizados', {
      correlationId: data.correlationId,
      codigoCt: data.codigoCt,
      upc: result.upc,
      ean: result.ean,
      weightKg: result.weightKg,
    });
    return result;
  };
}
