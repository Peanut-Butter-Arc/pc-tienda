import {
  calculateSafeRetailPrice,
  type DropshipCheckItem,
  type LiveItemVerification,
  type LiveSupplierQuote,
  type LiveVerificationResult,
} from '../contracts/index.js';
import type { DropshipCircuitBreaker } from '../fulfillment/circuit-breaker.js';
import type {
  DistributedCachePort,
  DropshipCatalogRepository,
  DropshippingBusinessConfig,
  KillSwitchPort,
  ScopedLoggerPort,
} from '../ports/runtime-ports.js';
import type { SupplierAdapter } from '../ports/supplier-adapter.interface.js';

export interface LiveCheckServiceDeps {
  adapters: Map<string, SupplierAdapter>;
  catalogRepo: DropshipCatalogRepository;
  cache: DistributedCachePort;
  circuitBreaker: DropshipCircuitBreaker;
  killSwitch: KillSwitchPort;
  config: DropshippingBusinessConfig;
  logger?: ScopedLoggerPort | undefined;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timeout (${timeoutMs}ms) en live-check: ${label}`));
    }, timeoutMs);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * R-DROP-04: Validación síncrona en vivo pre-autorización de pago (<= 2500ms, Promise.allSettled).
 * Evalúa stock con colchón y verifica que una subida reciente de costo no rompa el piso de margen.
 * Si el proveedor primario tiene circuito abierto, falla o agota stock, evalúa respaldo.
 */
export class LiveCheckService {
  constructor(private readonly deps: LiveCheckServiceDeps) {}

  public async verifyLiveSupplierAvailability(
    items: DropshipCheckItem[],
    destZip: string,
  ): Promise<LiveVerificationResult> {
    const dropshipEnabled = await this.deps.killSwitch.isDropshippingEnabled();
    const checkedAtIso = new Date().toISOString();

    if (!dropshipEnabled) {
      return {
        allAvailable: false,
        checkedAtIso,
        items: items.map((item) => ({
          masterProductId: item.masterProductId,
          qty: item.qty,
          ok: false,
          selectedSupplierId: null,
          selectedSupplierSku: null,
          selectedWarehouseCode: null,
          unitCostCents: null,
          retailPriceCents: null,
          floorPriceCents: null,
          failoverUsed: false,
          reason: 'Kill-switch global de dropshipping activo',
        })),
      };
    }

    const settled = await Promise.allSettled(
      items.map((item) => this.verifySingleItem(item, destZip)),
    );

    const results: LiveItemVerification[] = settled.map((res, idx) => {
      const req = items[idx];
      if (!req) {
        throw new Error(`Índice inesperado en live-check: ${idx}`);
      }
      if (res.status === 'fulfilled') {
        return res.value;
      }
      return {
        masterProductId: req.masterProductId,
        qty: req.qty,
        ok: false,
        selectedSupplierId: null,
        selectedSupplierSku: null,
        selectedWarehouseCode: null,
        unitCostCents: null,
        retailPriceCents: null,
        floorPriceCents: null,
        failoverUsed: false,
        reason: res.reason instanceof Error ? res.reason.message : String(res.reason),
      };
    });

    return {
      allAvailable: results.every((r) => r.ok),
      items: results,
      checkedAtIso,
    };
  }

  private async verifySingleItem(
    item: DropshipCheckItem,
    destZip: string,
  ): Promise<LiveItemVerification> {
    const master = await this.deps.catalogRepo.getMasterProductById(item.masterProductId);
    if (!master) {
      return {
        masterProductId: item.masterProductId,
        qty: item.qty,
        ok: false,
        selectedSupplierId: null,
        selectedSupplierSku: null,
        selectedWarehouseCode: null,
        unitCostCents: null,
        retailPriceCents: null,
        floorPriceCents: null,
        failoverUsed: false,
        reason: 'Producto maestro no encontrado',
      };
    }

    const offers = await this.deps.catalogRepo.listOffersForProduct(item.masterProductId);
    const profiles = await this.deps.catalogRepo.listActiveSuppliers();
    const profileMap = new Map(profiles.map((p) => [p.supplierId, p]));

    // Ordenar ofertas poniendo primero preferredSupplierId (si existe) y luego menor priorityRank / menor costo
    const sortedOffers = [...offers].sort((a, b) => {
      if (item.preferredSupplierId) {
        if (a.supplierId === item.preferredSupplierId && b.supplierId !== item.preferredSupplierId) return -1;
        if (b.supplierId === item.preferredSupplierId && a.supplierId !== item.preferredSupplierId) return 1;
      }
      const pa = profileMap.get(a.supplierId)?.priorityRank ?? 99;
      const pb = profileMap.get(b.supplierId)?.priorityRank ?? 99;
      if (pa !== pb) return pa - pb;
      return a.supplierCostCents - b.supplierCostCents;
    });

    const buffer =
      master.isHighRiskCategory || master.category.toUpperCase() === 'GPU'
        ? this.deps.config.highRiskStockBuffer
        : this.deps.config.defaultStockBuffer;

    let failoverUsed = false;
    const rejectionReasons: string[] = [];

    for (let i = 0; i < sortedOffers.length; i += 1) {
      const offer = sortedOffers[i];
      if (!offer) continue;
      if (i > 0) failoverUsed = true;

      const supplierEnabled = await this.deps.killSwitch.isSupplierEnabled(offer.supplierId);
      if (!supplierEnabled) {
        rejectionReasons.push(`${offer.supplierId}: kill-switch activo`);
        continue;
      }

      const circuitAllowed = await this.deps.circuitBreaker.isCallAllowed(offer.supplierId);
      if (!circuitAllowed) {
        rejectionReasons.push(`${offer.supplierId}: circuit breaker abierto`);
        continue;
      }

      const adapter = this.deps.adapters.get(offer.supplierId);
      if (!adapter) {
        rejectionReasons.push(`${offer.supplierId}: adaptador no configurado`);
        continue;
      }

      let liveQuote: LiveSupplierQuote | undefined;
      try {
        const cacheKey = `dropship:live:${offer.supplierId}:${offer.supplierSku}:${destZip}`;
        const cachedRaw = await this.deps.cache.get(cacheKey);
        if (cachedRaw) {
          liveQuote = { ...(JSON.parse(cachedRaw) as LiveSupplierQuote), fromCache: true };
        } else {
          const quotes = await withTimeout(
            adapter.fetchLiveQuote([{ supplierSku: offer.supplierSku, qty: item.qty }], destZip),
            this.deps.config.liveCheckTimeoutMs,
            `${offer.supplierId}/${offer.supplierSku}`,
          );
          liveQuote = quotes.find((q) => q.supplierSku === offer.supplierSku) ?? quotes[0];
          if (liveQuote) {
            await this.deps.cache.set(cacheKey, JSON.stringify(liveQuote), 45);
          }
          await this.deps.circuitBreaker.recordSuccess(offer.supplierId);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await this.deps.circuitBreaker.recordFailure(offer.supplierId, `live-check error: ${msg}`);
        rejectionReasons.push(`${offer.supplierId}: ${msg}`);
        continue;
      }

      if (!liveQuote) {
        rejectionReasons.push(`${offer.supplierId}: sin cotización en vivo`);
        continue;
      }

      if (liveQuote.availableStock - buffer < item.qty) {
        rejectionReasons.push(
          `${offer.supplierId}: stock insuficiente en vivo (disponible=${liveQuote.availableStock}, buffer=${buffer}, requerido=${item.qty})`,
        );
        continue;
      }

      const pricing = calculateSafeRetailPrice({
        supplierCostCents: liveQuote.unitCostCents,
        estimatedShippingCents: liveQuote.estimatedShippingCents,
        paymentFeeBps: this.deps.config.paymentFeeBps,
        paymentFixedFeeCents: this.deps.config.paymentFixedFeeCents,
        taxBps: this.deps.config.taxBps,
        rmaReserveBps: this.deps.config.rmaReserveBps,
        targetMarginBps: this.deps.config.targetMarginBps,
        minMarginBps: this.deps.config.minMarginBps,
        competitorPriceCents: master.competitorPriceCents,
      });

      if (!pricing.isSellable) {
        rejectionReasons.push(
          `${offer.supplierId}: precio vivo (${liveQuote.unitCostCents}) viola piso de margen (floor=${pricing.floorPriceCents})`,
        );
        continue;
      }

      return {
        masterProductId: item.masterProductId,
        qty: item.qty,
        ok: true,
        selectedSupplierId: offer.supplierId,
        selectedSupplierSku: offer.supplierSku,
        selectedWarehouseCode: liveQuote.warehouseCode,
        unitCostCents: liveQuote.unitCostCents,
        retailPriceCents: pricing.recommendedRetailCents,
        floorPriceCents: pricing.floorPriceCents,
        failoverUsed,
      };
    }

    return {
      masterProductId: item.masterProductId,
      qty: item.qty,
      ok: false,
      selectedSupplierId: null,
      selectedSupplierSku: null,
      selectedWarehouseCode: null,
      unitCostCents: null,
      retailPriceCents: null,
      floorPriceCents: null,
      failoverUsed,
      reason: rejectionReasons.join(' | ') || 'Sin ofertas viables',
    };
  }
}
