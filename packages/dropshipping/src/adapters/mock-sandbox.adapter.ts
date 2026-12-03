import {
  SupplierIntegrationError,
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
} from '../contracts/index.js';
import type { SupplierAdapter } from '../ports/supplier-adapter.interface.js';

export interface MockSandboxItemSeed {
  supplierSku: string;
  mpn: string;
  brand: string;
  title: string;
  category: string;
  descriptionHtml?: string | undefined;
  upc?: string | undefined;
  ean?: string | undefined;
  imageUrls?: string[] | undefined;
  costCentsMxn: MoneyCents;
  stock: number;
  warehouseCode?: string | undefined;
  isHighRiskCategory?: boolean | undefined;
  codigoSat?: string | undefined;
}

export type MockChaosMode =
  | 'NONE'
  | 'TIMEOUT_ON_QUOTE'
  | 'TIMEOUT_ON_ORDER'
  | 'OUT_OF_STOCK_ON_ORDER'
  | 'HTTP_503_ON_ORDER'
  | 'PRICE_SPIKE_ON_QUOTE';

/**
 * Simulador determinista para pruebas unitarias, Hito de Integración 3 y pruebas de caos.
 */
export class MockSandboxAdapter implements SupplierAdapter {
  public readonly supplierId: string;
  public readonly displayName: string;
  public readonly supportsCustomShippingGuides = false;

  private readonly inventory = new Map<string, MockSandboxItemSeed>();
  private readonly orders = new Map<
    string,
    {
      supplierOrderId: string;
      status: SupplierTrackingUpdate['status'];
      trackingNumber: string;
      carrier: string;
      cmd: SupplierPurchaseCommand;
    }
  >();
  private readonly idempotencyIndex = new Map<string, SupplierPurchaseAck>();
  private chaosMode: MockChaosMode = 'NONE';
  private orderSeq = 1000;
  private priceSpikeMultiplierBps = 13_000; // +30% por defecto en modo caos

  constructor(options?: {
    supplierId?: string | undefined;
    displayName?: string | undefined;
    seedItems?: MockSandboxItemSeed[] | undefined;
  }) {
    this.supplierId = options?.supplierId ?? 'mock-sandbox-b';
    this.displayName = options?.displayName ?? 'Mock Mayorista Backup Sandbox';
    for (const item of options?.seedItems ?? []) {
      this.inventory.set(item.supplierSku, { ...item });
    }
  }

  public setChaosMode(mode: MockChaosMode, priceSpikeMultiplierBps = 13_000): void {
    this.chaosMode = mode;
    this.priceSpikeMultiplierBps = priceSpikeMultiplierBps;
  }

  public setStock(supplierSku: string, stock: number): void {
    const item = this.inventory.get(supplierSku);
    if (item) {
      item.stock = stock;
    }
  }

  public setCostCents(supplierSku: string, costCentsMxn: MoneyCents): void {
    const item = this.inventory.get(supplierSku);
    if (item) {
      item.costCentsMxn = costCentsMxn;
    }
  }

  public advanceOrderStatus(
    supplierOrderId: string,
    status: SupplierTrackingUpdate['status'],
    trackingNumber?: string,
  ): void {
    const order = this.orders.get(supplierOrderId);
    if (order) {
      order.status = status;
      if (trackingNumber) order.trackingNumber = trackingNumber;
    }
  }

  public getPlacedOrderCount(): number {
    return this.orders.size;
  }

  public async *fetchCatalogDelta(_cursor?: string): AsyncIterable<RawSupplierProduct> {
    for (const item of this.inventory.values()) {
      yield {
        supplierId: this.supplierId,
        supplierSku: item.supplierSku,
        mpn: item.mpn,
        brand: item.brand,
        title: item.title,
        descriptionHtml: item.descriptionHtml,
        category: item.category,
        upc: item.upc,
        ean: item.ean,
        codigoSat: item.codigoSat ?? '43211500',
        imageUrls: item.imageUrls ?? [],
        rawCostDecimal: item.costCentsMxn / 100,
        currency: 'MXN',
        warehouseStocks: [
          {
            warehouseCode: item.warehouseCode ?? 'MOCK-CDMX',
            stock: item.stock,
          },
        ],
        isHighRiskCategory: item.isHighRiskCategory,
      };
    }
  }

  public async fetchLiveQuote(
    items: Array<{ supplierSku: string; qty: number }>,
    _destZip: string,
  ): Promise<LiveSupplierQuote[]> {
    if (this.chaosMode === 'TIMEOUT_ON_QUOTE') {
      throw new SupplierIntegrationError({
        supplierId: this.supplierId,
        code: 'MOCK_QUOTE_TIMEOUT',
        message: `Timeout simulado consultando cotización en ${this.supplierId}`,
        retryable: true,
        upstreamStatus: 504,
      });
    }

    return items.map((req) => {
      const item = this.inventory.get(req.supplierSku);
      if (!item) {
        return {
          supplierId: this.supplierId,
          supplierSku: req.supplierSku,
          warehouseCode: 'MOCK-CDMX',
          availableStock: 0,
          unitCostCents: toMoneyCents(0, 'MXN'),
          originalCurrency: 'MXN',
          exchangeRateUsed: null,
          estimatedShippingCents: toMoneyCents(15000, 'MXN'),
          codigoSat: null,
          checkedAtIso: new Date().toISOString(),
          fromCache: false,
        };
      }

      const unitCostCents =
        this.chaosMode === 'PRICE_SPIKE_ON_QUOTE'
          ? fromDecimalToCents(((item.costCentsMxn / 100) * this.priceSpikeMultiplierBps) / 10_000, 'MXN')
          : item.costCentsMxn;

      return {
        supplierId: this.supplierId,
        supplierSku: item.supplierSku,
        warehouseCode: item.warehouseCode ?? 'MOCK-CDMX',
        availableStock: item.stock,
        unitCostCents,
        originalCurrency: 'MXN',
        exchangeRateUsed: null,
        estimatedShippingCents: toMoneyCents(15000, 'MXN'),
        codigoSat: item.codigoSat ?? '43211500',
        checkedAtIso: new Date().toISOString(),
        fromCache: false,
      };
    });
  }

  public async placePurchaseOrder(cmd: SupplierPurchaseCommand): Promise<SupplierPurchaseAck> {
    const existing = this.idempotencyIndex.get(cmd.idempotencyKey);
    if (existing) {
      return existing;
    }

    if (this.chaosMode === 'TIMEOUT_ON_ORDER') {
      throw new SupplierIntegrationError({
        supplierId: this.supplierId,
        code: 'MOCK_ORDER_TIMEOUT',
        message: `Timeout simulado creando orden en ${this.supplierId}`,
        retryable: true,
        upstreamStatus: 504,
      });
    }

    if (this.chaosMode === 'HTTP_503_ON_ORDER') {
      throw new SupplierIntegrationError({
        supplierId: this.supplierId,
        code: 'MOCK_ORDER_503',
        message: `Servicio no disponible (503) simulado en ${this.supplierId}`,
        retryable: true,
        upstreamStatus: 503,
      });
    }

    const outOfStockSkus: string[] = [];
    if (this.chaosMode === 'OUT_OF_STOCK_ON_ORDER') {
      outOfStockSkus.push(...cmd.items.map((i) => i.supplierSku));
    } else {
      for (const req of cmd.items) {
        const item = this.inventory.get(req.supplierSku);
        if (!item || item.stock < req.qty) {
          outOfStockSkus.push(req.supplierSku);
        }
      }
    }

    if (outOfStockSkus.length > 0) {
      return {
        accepted: false,
        supplierOrderId: '',
        confirmed: false,
        warehouseCode: cmd.warehouseCode,
        exchangeRateUsed: null,
        frozenItems: [],
        rejectionReason: `Stock agotado en ${this.supplierId} para: ${outOfStockSkus.join(', ')}`,
        retryable: false,
        outOfStockSkus,
      };
    }

    for (const req of cmd.items) {
      const item = this.inventory.get(req.supplierSku);
      if (item) {
        item.stock -= req.qty;
      }
    }

    this.orderSeq += 1;
    const supplierOrderId = `MOCK-PO-${this.orderSeq}`;
    const trackingNumber = `TRK-MOCK-${this.orderSeq}`;
    this.orders.set(supplierOrderId, {
      supplierOrderId,
      status: cmd.autoConfirmOrder ? 'CONFIRMED' : 'PENDING',
      trackingNumber,
      carrier: 'estafeta',
      cmd,
    });

    const ack: SupplierPurchaseAck = {
      accepted: true,
      supplierOrderId,
      confirmed: cmd.autoConfirmOrder,
      warehouseCode: cmd.warehouseCode,
      exchangeRateUsed: null,
      frozenItems: cmd.items.map((req) => ({
        supplierSku: req.supplierSku,
        confirmedUnitCostCents: this.inventory.get(req.supplierSku)?.costCentsMxn ?? req.expectedUnitCostCents,
        currency: 'MXN',
      })),
    };
    this.idempotencyIndex.set(cmd.idempotencyKey, ack);
    return ack;
  }

  public async fetchOrderTracking(supplierOrderId: string): Promise<SupplierTrackingUpdate> {
    const found = this.orders.get(supplierOrderId);
    if (!found) {
      throw new SupplierIntegrationError({
        supplierId: this.supplierId,
        code: 'MOCK_ORDER_NOT_FOUND',
        message: `Orden ${supplierOrderId} no existe en ${this.supplierId}`,
        retryable: false,
        upstreamStatus: 404,
      });
    }

    return {
      supplierOrderId,
      status: found.status,
      carrier: found.carrier,
      trackingNumber: found.trackingNumber,
      cfdiUuid: `UUID-MOCK-${supplierOrderId}`,
      invoiceNumber: `FAC-${supplierOrderId}`,
      events: [
        {
          occurredAtIso: new Date().toISOString(),
          status: found.status,
          description: `Estado simulado ${found.status}`,
          location: 'CDMX Hub',
        },
      ],
    };
  }

  public async requestSupplierRma(cmd: SupplierRmaCommand): Promise<SupplierRmaAck> {
    return {
      accepted: true,
      supplierRmaId: `RMA-${this.supplierId}-${cmd.serialNumber}`,
      returnCarrier: 'estafeta',
      returnTrackingNumber: `RET-${cmd.serialNumber}`,
      instructions: `Enviar pieza defectuosa (${cmd.supplierSku}, serie ${cmd.serialNumber}) a centro RMA ${this.supplierId}.`,
    };
  }
}
