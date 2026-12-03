import {
  calculateSafeRetailPrice,
  convertUsdCentsToMxn,
  fromDecimalToCents,
  toMoneyCents,
  type MasterProductRecord,
  type MoneyCents,
  type NormalizedSupplierOffer,
  type RawSupplierProduct,
} from '../contracts/index.js';
import type {
  DropshippingBusinessConfig,
  HtmlSanitizerPort,
  ScopedLoggerPort,
  UrlSecurityGuardPort,
} from '../ports/runtime-ports.js';

export function normalizeMpn(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9._-]/g, '');
}

export function normalizeBrand(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, ' ');
}

function isPromoActive(validFrom?: string, validTo?: string, nowMs = Date.now()): boolean {
  if (!validFrom || !validTo) return true;
  const from = Date.parse(validFrom);
  const to = Date.parse(validTo);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return true;
  return nowMs >= from && nowMs <= to;
}

export interface NormalizeOfferDependencies {
  config: DropshippingBusinessConfig;
  htmlSanitizer: HtmlSanitizerPort;
  urlGuard: UrlSecurityGuardPort;
  estimatedShippingCents?: MoneyCents | undefined;
  logger?: ScopedLoggerPort | undefined;
  now?: (() => number) | undefined;
}

/**
 * R-DROP-01, R-DROP-02, R-DROP-03, R-SEC-07, R-CT-03:
 * Normaliza un producto crudo de proveedor contra el Catálogo Maestro usando MPN/UPC/EAN,
 * sanitiza HTML y URLs, aplica colchón de stock y calcula piso de seguridad.
 */
export async function normalizeSupplierOffer(
  raw: RawSupplierProduct,
  masterProduct: MasterProductRecord,
  deps: NormalizeOfferDependencies,
): Promise<NormalizedSupplierOffer> {
  const nowMs = deps.now ? deps.now() : Date.now();

  // R-SEC-07: Sanitización HTML estricta
  const sanitizedDescriptionHtml = raw.descriptionHtml
    ? deps.htmlSanitizer.sanitizeSupplierHtml(raw.descriptionHtml)
    : '';

  // R-SEC-07: Validación SSRF de URLs de imágenes (descarta URLs internas o maliciosas)
  const validatedImageUrls: string[] = [];
  for (const rawUrl of raw.imageUrls) {
    try {
      const safeUrl = await deps.urlGuard.assertSafeExternalUrl(rawUrl);
      validatedImageUrls.push(safeUrl.toString());
    } catch (err) {
      deps.logger?.warn('URL de imagen bloqueada por política anti-SSRF durante normalización', {
        supplierId: raw.supplierId,
        supplierSku: raw.supplierSku,
        rawUrl,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Selección de costo efectivo (promoción vigente si es menor al costo base)
  let effectiveCostDecimal = raw.rawCostDecimal;
  if (
    raw.promoCostDecimal !== null &&
    raw.promoCostDecimal !== undefined &&
    raw.promoCostDecimal > 0 &&
    raw.promoCostDecimal < effectiveCostDecimal &&
    isPromoActive(raw.promoValidFrom, raw.promoValidTo, nowMs)
  ) {
    effectiveCostDecimal = raw.promoCostDecimal;
  }

  const rawCostCents = fromDecimalToCents(effectiveCostDecimal, raw.currency);
  const supplierCostCents =
    raw.currency === 'USD'
      ? convertUsdCentsToMxn(rawCostCents, raw.exchangeRate ?? 20, deps.config.fxSpreadBps)
      : rawCostCents;

  // R-DROP-03: Colchón de seguridad (2 general, 3 GPUs/alto riesgo)
  const isHighRisk =
    raw.isHighRiskCategory ||
    masterProduct.isHighRiskCategory ||
    masterProduct.category.toUpperCase() === 'GPU';
  const safetyBufferApplied = isHighRisk
    ? deps.config.highRiskStockBuffer
    : deps.config.defaultStockBuffer;

  const warehouseStocks = raw.warehouseStocks.map((w) => ({
    warehouseCode: w.warehouseCode,
    stock: Math.max(0, Math.floor(w.stock)),
  }));

  const rawStock = warehouseStocks.reduce((acc, w) => acc + w.stock, 0);
  const maxSingleWarehouseRaw = warehouseStocks.reduce((max, w) => Math.max(max, w.stock), 0);

  // Stock publicable aplica el colchón al mejor almacén o total según política conservadora
  const publishableStock =
    maxSingleWarehouseRaw <= safetyBufferApplied
      ? 0
      : Math.max(0, rawStock - safetyBufferApplied);

  const preferredWh =
    warehouseStocks.find(
      (w) => w.warehouseCode === deps.config.preferredCtWarehouse && w.stock > safetyBufferApplied,
    )?.warehouseCode ??
    warehouseStocks
      .filter((w) => w.stock > safetyBufferApplied)
      .sort((a, b) => b.stock - a.stock)[0]?.warehouseCode ??
    warehouseStocks[0]?.warehouseCode ??
    null;

  const estimatedShippingCents =
    deps.estimatedShippingCents ?? toMoneyCents(16000, 'MXN');

  // R-DROP-02: Piso de margen seguro
  const pricing = calculateSafeRetailPrice({
    supplierCostCents,
    estimatedShippingCents,
    paymentFeeBps: deps.config.paymentFeeBps,
    paymentFixedFeeCents: deps.config.paymentFixedFeeCents,
    taxBps: deps.config.taxBps,
    rmaReserveBps: deps.config.rmaReserveBps,
    targetMarginBps: deps.config.targetMarginBps,
    minMarginBps: deps.config.minMarginBps,
    competitorPriceCents: masterProduct.competitorPriceCents,
  });

  const isSellable = pricing.isSellable && publishableStock > 0;

  return {
    supplierId: raw.supplierId,
    supplierSku: raw.supplierSku,
    masterProductId: masterProduct.id,
    mpn: normalizeMpn(raw.mpn),
    brandNormalized: normalizeBrand(raw.brand),
    upc: raw.upc ?? masterProduct.upc ?? null,
    ean: raw.ean ?? masterProduct.ean ?? null,
    codigoSat: raw.codigoSat ?? null,
    sanitizedDescriptionHtml,
    validatedImageUrls,
    supplierCostCents,
    originalCurrency: raw.currency,
    exchangeRateUsed: raw.currency === 'USD' ? (raw.exchangeRate ?? null) : null,
    rawStock,
    safetyBufferApplied,
    publishableStock,
    warehouseStocks,
    preferredWarehouseCode: preferredWh,
    estimatedShippingCents,
    floorPriceCents: pricing.floorPriceCents,
    retailPriceCents: pricing.recommendedRetailCents,
    projectedMarginBps: pricing.projectedMarginBps,
    isSellable,
    updatedAtIso: new Date(nowMs).toISOString(),
  };
}
