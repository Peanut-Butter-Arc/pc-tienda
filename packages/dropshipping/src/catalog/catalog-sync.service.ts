import type { CatalogSyncSummary, NormalizedSupplierOffer } from '../contracts/types.js';
import type {
  DropshipCatalogRepository,
  DropshippingBusinessConfig,
  HtmlSanitizerPort,
  KillSwitchPort,
  RealtimeSignalPort,
  ScopedLoggerPort,
  UrlSecurityGuardPort,
} from '../ports/runtime-ports.js';
import type { SupplierAdapter } from '../ports/supplier-adapter.interface.js';
import { normalizeBrand, normalizeMpn, normalizeSupplierOffer } from './normalizer.js';

export interface CatalogSyncServiceDeps {
  adapters: Map<string, SupplierAdapter>;
  catalogRepo: DropshipCatalogRepository;
  realtime: RealtimeSignalPort;
  killSwitch: KillSwitchPort;
  htmlSanitizer: HtmlSanitizerPort;
  urlGuard: UrlSecurityGuardPort;
  config: DropshippingBusinessConfig;
  logger?: ScopedLoggerPort | undefined;
}

/**
 * R-DROP-01 + R-DB-05:
 * Ingesta por lotes del feed del proveedor, cruce por MPN/UPC/EAN y emisión
 * coalescida a Realtime únicamente cuando cambia disponibilidad o precio final.
 */
export class CatalogSyncService {
  constructor(private readonly deps: CatalogSyncServiceDeps) {}

  public async syncSupplierCatalogBatch(
    supplierId: string,
    correlationId: string,
    cursor?: string,
  ): Promise<CatalogSyncSummary> {
    const adapter = this.deps.adapters.get(supplierId);
    if (!adapter) {
      throw new Error(`Adaptador de proveedor no registrado: ${supplierId}`);
    }

    const enabled =
      (await this.deps.killSwitch.isDropshippingEnabled()) &&
      (await this.deps.killSwitch.isSupplierEnabled(supplierId));

    if (!enabled) {
      this.deps.logger?.warn('Sincronización omitida: kill-switch activo para proveedor', {
        supplierId,
        correlationId,
      });
      return {
        supplierId,
        correlationId,
        processedCount: 0,
        matchedCount: 0,
        unmatchedCount: 0,
        sellableCount: 0,
        changedOffersCount: 0,
        coalescedRealtimeEvents: 0,
        syncedAtIso: new Date().toISOString(),
      };
    }

    let processedCount = 0;
    let matchedCount = 0;
    let unmatchedCount = 0;
    let sellableCount = 0;
    const normalizedBatch: NormalizedSupplierOffer[] = [];

    for await (const raw of adapter.fetchCatalogDelta(cursor)) {
      processedCount += 1;
      const master = await this.deps.catalogRepo.findMasterProductByIdentifiers({
        mpn: normalizeMpn(raw.mpn),
        brandNormalized: normalizeBrand(raw.brand),
        upc: raw.upc,
        ean: raw.ean,
      });

      if (!master) {
        unmatchedCount += 1;
        continue;
      }

      matchedCount += 1;
      const normalized = await normalizeSupplierOffer(raw, master, {
        config: this.deps.config,
        htmlSanitizer: this.deps.htmlSanitizer,
        urlGuard: this.deps.urlGuard,
        logger: this.deps.logger,
      });

      if (normalized.isSellable) {
        sellableCount += 1;
      }
      normalizedBatch.push(normalized);
    }

    const { changedOffers } = await this.deps.catalogRepo.upsertNormalizedOffers(normalizedBatch);

    // R-DB-05: Coalescer por masterProductId (1 evento máximo por producto cambiado, nunca por 25k filas sin cambio)
    const coalescedMap = new Map<
      string,
      {
        masterProductId: string;
        availabilityStatus: 'IN_STOCK' | 'OUT_OF_STOCK';
        displayPriceCents: NormalizedSupplierOffer['retailPriceCents'];
      }
    >();

    for (const changed of changedOffers) {
      const localAvail = await this.deps.catalogRepo.getLocalAvailableQuantity(changed.masterProductId);
      const anyStock = localAvail > 0 || (changed.isSellable && changed.publishableStock > 0);
      coalescedMap.set(changed.masterProductId, {
        masterProductId: changed.masterProductId,
        availabilityStatus: anyStock ? 'IN_STOCK' : 'OUT_OF_STOCK',
        displayPriceCents: changed.retailPriceCents,
      });
    }

    const realtimeEvents = Array.from(coalescedMap.values());
    if (realtimeEvents.length > 0) {
      await this.deps.realtime.emitCoalescedCatalogAvailabilityChanges(realtimeEvents);
    }

    return {
      supplierId,
      correlationId,
      processedCount,
      matchedCount,
      unmatchedCount,
      sellableCount,
      changedOffersCount: changedOffers.length,
      coalescedRealtimeEvents: realtimeEvents.length,
      syncedAtIso: new Date().toISOString(),
    };
  }
}
