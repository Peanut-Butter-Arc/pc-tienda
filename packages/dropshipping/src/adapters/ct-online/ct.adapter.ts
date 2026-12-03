import {
  SupplierIntegrationError,
  convertUsdCentsToMxn,
  fromDecimalToCents,
  toMoneyCents,
  type LiveSupplierQuote,
  type MoneyCents,
  type RawSupplierProduct,
  type SupplierPurchaseAck,
  type SupplierPurchaseCommand,
  type SupplierRmaAck,
  type SupplierRmaCommand,
  type SupplierTrackingUpdate,
} from '../../contracts/index.js';
import type {
  DistributedCachePort,
  DropshipCatalogRepository,
  ScopedLoggerPort,
} from '../../ports/runtime-ports.js';
import type { SupplierAdapter } from '../../ports/supplier-adapter.interface.js';
import type { DropshipCircuitBreaker } from '../../fulfillment/circuit-breaker.js';
import type { CtConfig } from './ct.config.js';
import { CtHttpClient } from './ct.http-client.js';
import {
  CtCatalogPromoItemSchema,
  CtCatalogPromotionsResponseSchema,
  CtExchangeRateSchema,
  CtOkResponseSchema,
  CtOrderStatusResponseSchema,
  CtPedidoListResponseSchema,
  CtPedidoRecordSchema,
  CtSerialInvoiceResponseSchema,
  CtStockByWarehouseMapSchema,
  CtVolumetryResponseSchema,
  CtWarehouseDetailResponseSchema,
  isCtDetailPromoObject,
  parseCtCatalogWarehouses,
  type CtEnvioPayload,
  type CtGuiaPayload,
  type CtProductoPayload,
} from './ct.schemas.js';
import type { FetchLike } from './ct.token-provider.js';
import { selectOptimalCtWarehouseFromStocks, type CtWarehousePlan } from './ct.warehouse-router.js';

export interface LiveCtOffer {
  codigoCt: string;
  almacenCode: string;
  unitCostCentsMxn: MoneyCents;
  rawPriceCents: MoneyCents;
  moneda: 'USD' | 'MXN';
  tipoCambio: number;
  existencia: number;
  codigoSAT: string;
  promoApplied: boolean;
}

export interface CtConnectivityProbeReport {
  ok: boolean;
  baseUrl: string;
  preferredWarehouse: string;
  checkedAtIso: string;
  totalDurationMs: number;
  tokenCheck: { ok: boolean; durationMs: number; tokenIssued: boolean; error?: string };
  exchangeRateCheck: { ok: boolean; durationMs: number; tipoCambio?: number; error?: string };
  promotionsCheck: {
    ok: boolean;
    durationMs: number;
    count: number;
    sampleItems: Array<{
      codigo: string;
      precio: number;
      moneda: 'USD' | 'MXN';
      warehouses: Array<{ warehouseCode: string; stock: number }>;
    }>;
    error?: string;
  };
  sampleDetailCheck?: {
    ok: boolean;
    durationMs: number;
    codigoCt: string;
    almacenCode: string;
    moneda?: 'USD' | 'MXN';
    rawPriceCents?: number;
    unitCostCentsMxn?: number;
    existencia?: number;
    codigoSAT?: string;
    volumetry?: {
      weightKg: number;
      lengthCm: number;
      heightCm: number;
      widthCm: number;
      upc: string | null;
      ean: string | null;
    };
    error?: string;
  };
}

export interface CtAdapterDependencies {
  config: CtConfig;
  cache: DistributedCachePort;
  catalogRepo?: DropshipCatalogRepository | undefined;
  circuitBreaker?: DropshipCircuitBreaker | undefined;
  logger?: ScopedLoggerPort | undefined;
  fetcher?: FetchLike | undefined;
  stockBuffer?: number | undefined;
}

/**
 * Implementación oficial del contrato `SupplierAdapter` y las 10 firmas exactas de CT-Connect (v1.0.11).
 */
export class CtConnectAdapter implements SupplierAdapter {
  public readonly supplierId = 'ct-online';
  public readonly displayName = 'CT Internacional (CT-Connect v1.0.11)';
  public readonly supportsCustomShippingGuides = true;

  public readonly httpClient: CtHttpClient;
  private readonly config: CtConfig;
  private readonly cache: DistributedCachePort;
  private readonly catalogRepo: DropshipCatalogRepository | undefined;
  private readonly logger: ScopedLoggerPort | undefined;
  private readonly stockBuffer: number;

  constructor(deps: CtAdapterDependencies) {
    this.config = deps.config;
    this.cache = deps.cache;
    this.catalogRepo = deps.catalogRepo;
    this.logger = deps.logger;
    this.stockBuffer = deps.stockBuffer ?? 2;
    this.httpClient = new CtHttpClient(
      deps.config,
      deps.cache,
      deps.circuitBreaker,
      deps.logger,
      deps.fetcher,
    );
  }

  // ---------------------------------------------------------------------------
  // 10 Firmas Exactas Exigidas en ct-connect-especificacion-equipo.md
  // ---------------------------------------------------------------------------

  public async getAuthToken(forceRefresh = false): Promise<string> {
    return this.httpClient.tokenProvider.getAuthToken(forceRefresh);
  }

  public async syncCatalogPromotionsAndRates(): Promise<{ updatedCount: number; tipoCambio: number }> {
    const rateRes = await this.httpClient.request({
      method: 'GET',
      path: '/pedido/tipoCambio',
      responseSchema: CtExchangeRateSchema,
      kind: 'read',
    });

    await this.catalogRepo?.saveExchangeRate('USD_MXN', rateRes.tipoCambio, new Date().toISOString());

    const items = await this.httpClient.request({
      method: 'GET',
      path: '/existencia/promociones',
      responseSchema: CtCatalogPromotionsResponseSchema,
      kind: 'read',
    });

    await this.cache.set('ct:rate:usd_mxn', String(rateRes.tipoCambio), 900);
    return {
      updatedCount: items.length,
      tipoCambio: rateRes.tipoCambio,
    };
  }

  public async getProductVolumetryAndBarcodes(codigoCt: string): Promise<{
    weightKg: number;
    lengthCm: number;
    heightCm: number;
    widthCm: number;
    upc: string | null;
    ean: string | null;
  }> {
    const cacheKey = `ct:volumetry:${codigoCt}`;
    const cached = await this.cache.get(cacheKey);
    if (cached) {
      return JSON.parse(cached) as {
        weightKg: number;
        lengthCm: number;
        heightCm: number;
        widthCm: number;
        upc: string | null;
        ean: string | null;
      };
    }

    const data = await this.httpClient.request({
      method: 'GET',
      path: `/paqueteria/volumetria/${encodeURIComponent(codigoCt)}`,
      responseSchema: CtVolumetryResponseSchema,
      kind: 'read',
    });

    if (!data) {
      throw new SupplierIntegrationError({
        supplierId: this.supplierId,
        code: 'CT_VOLUMETRY_EMPTY',
        message: `CT devolvió volumetría vacía para ${codigoCt}`,
        retryable: false,
        upstreamStatus: 404,
      });
    }

    const normalized = {
      weightKg: data.peso,
      lengthCm: data.largo,
      heightCm: data.alto,
      widthCm: data.ancho,
      upc: data.UPC && data.UPC.trim() !== '' ? data.UPC.trim() : null,
      ean: data.EAN && data.EAN.trim() !== '' ? data.EAN.trim() : null,
    };

    // Regla 7: caché largo de 7 días para volumetría
    await this.cache.set(cacheKey, JSON.stringify(normalized), 7 * 24 * 3600);
    await this.catalogRepo?.saveProductVolumetryAndBarcodes({
      supplierId: this.supplierId,
      supplierSku: codigoCt,
      ...normalized,
    });

    return normalized;
  }

  public async getLiveOfferByWarehouse(codigoCt: string, almacenCode: string): Promise<LiveCtOffer> {
    const cacheKey = `ct:live:${codigoCt}:${almacenCode}`;
    const cached = await this.cache.get(cacheKey);
    if (cached) {
      return JSON.parse(cached) as LiveCtOffer;
    }

    const items = await this.httpClient.request({
      method: 'GET',
      path: `/existencia/detalle/${encodeURIComponent(codigoCt)}/${encodeURIComponent(almacenCode)}`,
      responseSchema: CtWarehouseDetailResponseSchema,
      kind: 'read',
    });

    const first = items[0];
    if (!first) {
      throw new SupplierIntegrationError({
        supplierId: this.supplierId,
        code: 'CT_DETAIL_EMPTY',
        message: `CT devolvió arreglo vacío para ${codigoCt} en almacén ${almacenCode}`,
        retryable: false,
        upstreamStatus: 404,
      });
    }

    let effectiveDecimalPrice = first.precio;
    let promoApplied = false;
    if (isCtDetailPromoObject(first.promocion)) {
      const nowMs = Date.now();
      const startMs = Date.parse(first.promocion.fechaInicio);
      const endMs = Date.parse(first.promocion.fechaFin);
      const inWindow =
        Number.isFinite(startMs) && Number.isFinite(endMs)
          ? nowMs >= startMs && nowMs <= endMs
          : true;

      if (inWindow) {
        const descPrecio = first.promocion.descuentoPrecio;
        const descPct = first.promocion.descuentoPorcentaje;
        if (
          descPrecio !== null &&
          descPrecio !== undefined &&
          descPrecio > 0 &&
          descPrecio < effectiveDecimalPrice
        ) {
          effectiveDecimalPrice = descPrecio;
          promoApplied = true;
        } else if (descPct !== null && descPct !== undefined && descPct > 0 && descPct < 100) {
          effectiveDecimalPrice = first.precio * (1 - descPct / 100);
          promoApplied = true;
        }
      }
    }

    const rawPriceCents = fromDecimalToCents(effectiveDecimalPrice, first.moneda);
    const unitCostCentsMxn =
      first.moneda === 'USD'
        ? convertUsdCentsToMxn(rawPriceCents, first.tipoCambio, this.config.CT_FX_SPREAD_BPS)
        : rawPriceCents;

    const offer: LiveCtOffer = {
      codigoCt,
      almacenCode,
      unitCostCentsMxn,
      rawPriceCents,
      moneda: first.moneda,
      tipoCambio: first.tipoCambio,
      existencia: first.existencia,
      codigoSAT: first.codigoSAT,
      promoApplied,
    };

    // Regla 7: caché corto de 45s en checkout
    await this.cache.set(cacheKey, JSON.stringify(offer), 45);
    return offer;
  }

  public async selectOptimalCtWarehouse(
    items: Array<{ codigoCt: string; qty: number }>,
    customerZip: string,
  ): Promise<CtWarehousePlan[]> {
    const stockBySku = new Map<string, Record<string, { existencia: number }>>();
    const uniqueSkus = Array.from(new Set(items.map((i) => i.codigoCt)));

    const entries = await Promise.all(
      uniqueSkus.map(async (codigoCt) => {
        const stockMap = await this.httpClient.request({
          method: 'GET',
          path: `/existencia/${encodeURIComponent(codigoCt)}`,
          responseSchema: CtStockByWarehouseMapSchema,
          kind: 'read',
        });
        return [codigoCt, stockMap] as const;
      }),
    );

    for (const [sku, stockMap] of entries) {
      stockBySku.set(sku, stockMap);
    }

    return selectOptimalCtWarehouseFromStocks({
      items,
      stockBySku,
      customerZip,
      safetyBuffer: this.stockBuffer,
      preferredWarehouse: this.config.CT_PREFERRED_WAREHOUSE,
    });
  }

  public async requestCtOrder(cmd: {
    idPedido: number;
    almacen: string;
    cfdi: string;
    envio: CtEnvioPayload[];
    producto: CtProductoPayload[];
  }): Promise<{ folio: string; tipoDeCambio: number; estatus: string }> {
    const payload = {
      idPedido: cmd.idPedido,
      almacen: cmd.almacen,
      tipoPago: this.config.CT_DEFAULT_TIPO_PAGO,
      cfdi: cmd.cfdi || this.config.CT_DEFAULT_CFDI,
      envio: cmd.envio,
      producto: cmd.producto,
    };

    const res = await this.httpClient.request({
      method: 'POST',
      path: '/pedido',
      body: payload,
      responseSchema: CtPedidoRecordSchema,
      kind: 'order',
    });

    // Regla 4 de CT: aunque HTTP sea 200, revisar respuestaCT.errores
    if (res.respuestaCT.errores.length > 0) {
      throw new SupplierIntegrationError({
        supplierId: this.supplierId,
        code: 'CT_BUSINESS_ORDER_REJECTION',
        message: `CT rechazó POST /pedido (idPedido=${cmd.idPedido}): ${JSON.stringify(res.respuestaCT.errores)}`,
        retryable: false,
        upstreamStatus: 422,
        details: {
          idPedido: cmd.idPedido,
          almacen: cmd.almacen,
          errores: res.respuestaCT.errores,
          estatus: res.respuestaCT.estatus,
        },
      });
    }

    return {
      folio: res.respuestaCT.pedidoWeb,
      tipoDeCambio: res.respuestaCT.tipoDeCambio,
      estatus: res.respuestaCT.estatus,
    };
  }

  public async confirmCtOrder(folio: string): Promise<{ okCode: string; okReference: string }> {
    const res = await this.httpClient.request({
      method: 'POST',
      path: '/pedido/confirmar',
      body: { folio },
      responseSchema: CtOkResponseSchema,
      kind: 'order',
    });

    if (res.okCode !== '2000') {
      throw new SupplierIntegrationError({
        supplierId: this.supplierId,
        code: `CT_CONFIRM_${res.okCode}`,
        message: `Confirmación de pedido CT ${folio} devolvió okCode=${res.okCode}: ${res.okMessage}`,
        retryable: false,
        upstreamStatus: 422,
      });
    }

    return { okCode: res.okCode, okReference: res.okReference };
  }

  public async attachShippingGuidesToCtOrder(
    folio: string,
    guias: CtGuiaPayload[],
  ): Promise<{ okCode: string; okReference: string }> {
    const res = await this.httpClient.request({
      method: 'POST',
      path: '/pedido/guias',
      body: { folio, guias },
      responseSchema: CtOkResponseSchema,
      kind: 'order',
    });

    if (res.okCode !== '2000') {
      throw new SupplierIntegrationError({
        supplierId: this.supplierId,
        code: `CT_GUIAS_${res.okCode}`,
        message: `Envío de guías CT ${folio} devolvió okCode=${res.okCode}: ${res.okMessage}`,
        retryable: false,
        upstreamStatus: 422,
      });
    }

    return { okCode: res.okCode, okReference: res.okReference };
  }

  public async pollCtOrderStatusAndInvoiceUuid(
    folio: string,
  ): Promise<{ status: string; folio: string; cfdiUuid: string | null }> {
    const items = await this.httpClient.request({
      method: 'GET',
      path: `/pedido/estatus/${encodeURIComponent(folio)}`,
      responseSchema: CtOrderStatusResponseSchema,
      kind: 'read',
    });

    const entry = items[0];
    if (!entry) {
      throw new SupplierIntegrationError({
        supplierId: this.supplierId,
        code: 'CT_STATUS_NOT_FOUND',
        message: `Sin estado para folio CT ${folio}`,
        retryable: false,
        upstreamStatus: 404,
      });
    }

    const uuid = entry.uuid && entry.uuid !== 'string' && entry.uuid.trim() !== '' ? entry.uuid : null;
    return {
      status: entry.status,
      folio: entry.folio,
      cfdiUuid: uuid,
    };
  }

  public async fetchSerialNumbersByInvoice(
    factura: string,
  ): Promise<Array<{ codigoCt: string; cantidad: number; series: string[] }>> {
    const items = await this.httpClient.request({
      method: 'GET',
      path: `/serie/detalle/${encodeURIComponent(factura)}`,
      responseSchema: CtSerialInvoiceResponseSchema,
      kind: 'read',
    });

    return items.map((item) => ({
      codigoCt: item.articulo,
      cantidad: item.cantidad,
      series: item.series,
    }));
  }

  // ---------------------------------------------------------------------------
  // Implementación del Puerto Genérico `SupplierAdapter`
  // ---------------------------------------------------------------------------

  public async *fetchCatalogDelta(_cursor?: string): AsyncIterable<RawSupplierProduct> {
    const rateRes = await this.httpClient.request({
      method: 'GET',
      path: '/pedido/tipoCambio',
      responseSchema: CtExchangeRateSchema,
      kind: 'read',
    });
    await this.catalogRepo?.saveExchangeRate('USD_MXN', rateRes.tipoCambio, new Date().toISOString());

    const promoList = await this.httpClient.request({
      method: 'GET',
      path: '/existencia/promociones',
      responseSchema: CtCatalogPromotionsResponseSchema,
      kind: 'read',
    });

    for (const item of promoList) {
      const warehouseStocks = parseCtCatalogWarehouses(item);
      const activePromo = warehouseStocks.find((w) => w.promoPriceDecimal !== null);
      yield {
        supplierId: this.supplierId,
        supplierSku: item.codigo,
        mpn: item.codigo,
        brand: 'CT_CATALOG',
        title: item.codigo,
        category: 'HARDWARE',
        imageUrls: [],
        rawCostDecimal: item.precio,
        currency: item.moneda,
        exchangeRate: rateRes.tipoCambio,
        promoCostDecimal: activePromo?.promoPriceDecimal ?? null,
        promoValidFrom: activePromo?.promoValidFrom,
        promoValidTo: activePromo?.promoValidTo,
        warehouseStocks: warehouseStocks.map((w) => ({
          warehouseCode: w.warehouseCode,
          stock: w.stock,
          promoCostDecimal: w.promoPriceDecimal,
        })),
      };
    }
  }

  public async fetchLiveQuote(
    items: Array<{ supplierSku: string; qty: number }>,
    destZip: string,
  ): Promise<LiveSupplierQuote[]> {
    const plans = await this.selectOptimalCtWarehouse(
      items.map((i) => ({ codigoCt: i.supplierSku, qty: i.qty })),
      destZip,
    );

    const quotes: LiveSupplierQuote[] = [];
    for (const plan of plans) {
      for (const item of plan.items) {
        const live = await this.getLiveOfferByWarehouse(item.codigoCt, plan.almacen);
        quotes.push({
          supplierId: this.supplierId,
          supplierSku: item.codigoCt,
          warehouseCode: plan.almacen,
          availableStock: live.existencia,
          unitCostCents: live.unitCostCentsMxn,
          originalCurrency: live.moneda,
          exchangeRateUsed: live.tipoCambio,
          estimatedShippingCents: toMoneyCents(18000, 'MXN'), // tarifa base estimada hasta cotizar paquetería
          codigoSat: live.codigoSAT,
          checkedAtIso: new Date().toISOString(),
          fromCache: false,
        });
      }
    }

    return quotes;
  }

  public async placePurchaseOrder(cmd: SupplierPurchaseCommand): Promise<SupplierPurchaseAck> {
    // Regla 2 de CT: antes de emitir un nuevo POST /pedido en reintentos, revisar GET /pedido/listar
    const existingOrders = await this.httpClient
      .request({
        method: 'GET',
        path: '/pedido/listar',
        responseSchema: CtPedidoListResponseSchema,
        kind: 'read',
      })
      .catch(() => []);

    const matchedExisting = existingOrders.find(
      (o) => o.idPedido === cmd.supplierNumericRef && o.respuestaCT.errores.length === 0,
    );
    let folio: string;
    let exchangeRateUsed: number;

    if (matchedExisting) {
      folio = matchedExisting.respuestaCT.pedidoWeb;
      exchangeRateUsed = matchedExisting.respuestaCT.tipoDeCambio;
      this.logger?.info('Pedido CT existente detectado por idPedido en /pedido/listar (idempotencia)', {
        idPedido: cmd.supplierNumericRef,
        folio,
      });
    } else {
      const postalCodeValue: string | number = this.config.CT_POSTAL_CODE_AS_STRING
        ? cmd.shippingAddress.postalCode
        : Number.parseInt(cmd.shippingAddress.postalCode, 10);

      const envioPayload: CtEnvioPayload = {
        nombre: cmd.shippingAddress.recipientName,
        direccion: cmd.shippingAddress.street,
        entreCalles: cmd.shippingAddress.crossStreets || ' ',
        noExterior: cmd.shippingAddress.exteriorNumber,
        noInterior: cmd.shippingAddress.interiorNumber || '',
        colonia: cmd.shippingAddress.neighborhood,
        estado: cmd.shippingAddress.state,
        ciudad: cmd.shippingAddress.city,
        codigoPostal: postalCodeValue,
        telefono: cmd.shippingAddress.phone,
      };

      const productoPayload: CtProductoPayload[] = await Promise.all(
        cmd.items.map(async (item) => {
          const live = await this.getLiveOfferByWarehouse(item.supplierSku, cmd.warehouseCode);
          return {
            cantidad: item.qty,
            clave: item.supplierSku,
            precio: Number((live.rawPriceCents / 100).toFixed(2)),
            moneda: live.moneda,
          };
        }),
      );

      const created = await this.requestCtOrder({
        idPedido: cmd.supplierNumericRef,
        almacen: cmd.warehouseCode,
        cfdi: cmd.cfdiUse || this.config.CT_DEFAULT_CFDI,
        envio: [envioPayload],
        producto: productoPayload,
      });

      folio = created.folio;
      exchangeRateUsed = created.tipoDeCambio;
    }

    let confirmed = false;
    if (cmd.autoConfirmOrder) {
      await this.confirmCtOrder(folio);
      confirmed = true;
    }

    return {
      accepted: true,
      supplierOrderId: folio,
      confirmed,
      warehouseCode: cmd.warehouseCode,
      exchangeRateUsed,
      frozenItems: cmd.items.map((item) => ({
        supplierSku: item.supplierSku,
        confirmedUnitCostCents: item.expectedUnitCostCents,
        currency: item.currency,
      })),
    };
  }

  public async fetchOrderTracking(supplierOrderId: string): Promise<SupplierTrackingUpdate> {
    const statusInfo = await this.pollCtOrderStatusAndInvoiceUuid(supplierOrderId);
    const normalized = statusInfo.status.toUpperCase();

    let mappedStatus: SupplierTrackingUpdate['status'] = 'PENDING';
    if (normalized.includes('CONFIRM')) mappedStatus = 'CONFIRMED';
    if (normalized.includes('ENVI') || normalized.includes('TRANSIT') || normalized.includes('GUIA')) {
      mappedStatus = 'IN_TRANSIT';
    }
    if (normalized.includes('ENTREG') || normalized.includes('DELIVER')) mappedStatus = 'DELIVERED';
    if (normalized.includes('CANCEL')) mappedStatus = 'CANCELLED';

    return {
      supplierOrderId,
      status: mappedStatus,
      cfdiUuid: statusInfo.cfdiUuid,
      events: [
        {
          occurredAtIso: new Date().toISOString(),
          status: statusInfo.status,
          description: `Estatus reportado por CT-Connect: ${statusInfo.status}`,
        },
      ],
    };
  }

  public async requestSupplierRma(cmd: SupplierRmaCommand): Promise<SupplierRmaAck> {
    // API-CONNECT 1.0.11 no publica endpoint REST de RMA; se verifica estado y se genera expediente para portal CT
    const statusInfo = await this.pollCtOrderStatusAndInvoiceUuid(cmd.supplierOrderId).catch(() => null);
    return {
      accepted: true,
      supplierRmaId: `CT-RMA-${cmd.supplierOrderId}-${cmd.serialNumber}`,
      instructions:
        `Expediente RMA generado para CT Internacional (folio=${cmd.supplierOrderId}, ` +
        `cfdiUuid=${statusInfo?.cfdiUuid ?? 'pendiente'}, SKU=${cmd.supplierSku}, serie=${cmd.serialNumber}). ` +
        `Tramitar autorización en portal distribuidor CT / ecom@ctin.com.mx.`,
    };
  }

  public async fetchPromoBySku(codigoCt: string) {
    return this.httpClient.request({
      method: 'GET',
      path: `/existencia/promociones/${encodeURIComponent(codigoCt)}`,
      responseSchema: CtCatalogPromoItemSchema,
      kind: 'read',
    });
  }

  /**
   * Diagnóstico seguro de conectividad real (100% solo lectura, NUNCA llama POST /pedido):
   * Verifica POST /cliente/token, GET /pedido/tipoCambio, GET /existencia/promociones
   * y detalle + volumetría de un SKU de muestra.
   */
  public async probeConnectivity(options?: {
    sampleSku?: string | undefined;
    warehouseCode?: string | undefined;
  }): Promise<CtConnectivityProbeReport> {
    const startedAt = Date.now();
    const preferredWarehouse = options?.warehouseCode ?? this.config.CT_PREFERRED_WAREHOUSE;
    const formatErr = (err: unknown): string => {
      if (err instanceof SupplierIntegrationError) {
        return `[${err.code} HTTP ${err.upstreamStatus ?? 500}] ${err.message}`;
      }
      return err instanceof Error ? err.message : String(err);
    };

    const report: CtConnectivityProbeReport = {
      ok: false,
      baseUrl: this.config.CT_BASE_URL,
      preferredWarehouse,
      checkedAtIso: new Date().toISOString(),
      totalDurationMs: 0,
      tokenCheck: { ok: false, durationMs: 0, tokenIssued: false },
      exchangeRateCheck: { ok: false, durationMs: 0 },
      promotionsCheck: { ok: false, durationMs: 0, count: 0, sampleItems: [] },
    };

    // 1. Auth token (POST /cliente/token)
    const t0 = Date.now();
    try {
      const token = await this.getAuthToken(true);
      report.tokenCheck = {
        ok: token.length > 0,
        durationMs: Date.now() - t0,
        tokenIssued: token.length > 0,
      };
    } catch (err) {
      report.tokenCheck = {
        ok: false,
        durationMs: Date.now() - t0,
        tokenIssued: false,
        error: formatErr(err),
      };
      report.totalDurationMs = Date.now() - startedAt;
      return report;
    }

    // 2. Tipo de cambio (GET /pedido/tipoCambio)
    const t1 = Date.now();
    try {
      const rate = await this.httpClient.request({
        method: 'GET',
        path: '/pedido/tipoCambio',
        responseSchema: CtExchangeRateSchema,
        kind: 'read',
      });
      report.exchangeRateCheck = {
        ok: true,
        durationMs: Date.now() - t1,
        tipoCambio: rate.tipoCambio,
      };
    } catch (err) {
      report.exchangeRateCheck = {
        ok: false,
        durationMs: Date.now() - t1,
        error: formatErr(err),
      };
    }

    // 3. Catálogo / promociones (GET /existencia/promociones)
    const t2 = Date.now();
    try {
      const promoList = await this.httpClient.request({
        method: 'GET',
        path: '/existencia/promociones',
        responseSchema: CtCatalogPromotionsResponseSchema,
        kind: 'read',
      });
      const sampleItems = promoList.slice(0, 5).map((item) => ({
        codigo: item.codigo,
        precio: item.precio,
        moneda: item.moneda,
        warehouses: parseCtCatalogWarehouses(item).map((w) => ({
          warehouseCode: w.warehouseCode,
          stock: w.stock,
        })),
      }));
      report.promotionsCheck = {
        ok: true,
        durationMs: Date.now() - t2,
        count: promoList.length,
        sampleItems,
      };
    } catch (err) {
      report.promotionsCheck = {
        ok: false,
        durationMs: Date.now() - t2,
        count: 0,
        sampleItems: [],
        error: formatErr(err),
      };
    }

    // 4. Detalle de un SKU y su volumetría (solo lectura)
    const chosenSample = options?.sampleSku?.trim() || report.promotionsCheck.sampleItems[0]?.codigo;
    const sampleWarehouse =
      options?.warehouseCode ??
      report.promotionsCheck.sampleItems[0]?.warehouses.find((w) => w.stock > 0)?.warehouseCode ??
      preferredWarehouse;

    if (chosenSample) {
      const t3 = Date.now();
      try {
        const detail = await this.getLiveOfferByWarehouse(chosenSample, sampleWarehouse);
        const vol = await this.getProductVolumetryAndBarcodes(chosenSample).catch(() => undefined);
        report.sampleDetailCheck = {
          ok: true,
          durationMs: Date.now() - t3,
          codigoCt: detail.codigoCt,
          almacenCode: detail.almacenCode,
          moneda: detail.moneda,
          rawPriceCents: detail.rawPriceCents,
          unitCostCentsMxn: detail.unitCostCentsMxn,
          existencia: detail.existencia,
          codigoSAT: detail.codigoSAT,
          ...(vol ? { volumetry: vol } : {}),
        };
      } catch (err) {
        report.sampleDetailCheck = {
          ok: false,
          durationMs: Date.now() - t3,
          codigoCt: chosenSample,
          almacenCode: sampleWarehouse,
          error: formatErr(err),
        };
      }
    }

    report.ok = report.tokenCheck.ok && report.exchangeRateCheck.ok;
    report.totalDurationMs = Date.now() - startedAt;
    return report;
  }
}
