import {
  addMoney,
  toMoneyCents,
  type AddressDTO,
  type FulfillmentOrderRecord,
  type FulfillmentStatus,
  type MasterProductRecord,
  type MoneyCents,
  type NormalizedSupplierOffer,
  type PlannedFulfillmentItem,
  type PlannedFulfillmentOrder,
} from '../contracts/index.js';
import type {
  DistributedCachePort,
  DropshipCatalogRepository,
  FulfillmentRepository,
  KillSwitchPort,
  OutboxPublisherPort,
  PaymentRefundPort,
  PurchaseAttemptRecord,
  RealtimeSignalPort,
  ScopedLoggerPort,
  SupplierProfile,
} from '../ports/runtime-ports.js';

export class InMemoryDistributedCache implements DistributedCachePort {
  private readonly store = new Map<string, { value: string; expiresAtMs: number }>();
  private readonly locks = new Map<string, { token: string; expiresAtMs: number }>();

  public async get(key: string): Promise<string | null> {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAtMs) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  public async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.store.set(key, {
      value,
      expiresAtMs: Date.now() + ttlSeconds * 1000,
    });
  }

  public async del(key: string): Promise<void> {
    this.store.delete(key);
  }

  public async acquireLock(key: string, ttlMs: number): Promise<string | null> {
    const current = this.locks.get(key);
    if (current && Date.now() <= current.expiresAtMs) {
      return null;
    }
    const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this.locks.set(key, { token, expiresAtMs: Date.now() + ttlMs });
    return token;
  }

  public async releaseLock(key: string, lockToken: string): Promise<void> {
    const current = this.locks.get(key);
    if (current && current.token === lockToken) {
      this.locks.delete(key);
    }
  }
}

export class InMemoryDropshipCatalogRepository implements DropshipCatalogRepository {
  public readonly masterProducts = new Map<string, MasterProductRecord>();
  public readonly localInventory = new Map<string, { availableQty: number; unitCostCents: MoneyCents }>();
  public readonly offers = new Map<string, NormalizedSupplierOffer>(); // `${supplierId}:${supplierSku}`
  public readonly suppliers = new Map<string, SupplierProfile>();
  public readonly volumetryBySku = new Map<string, Record<string, unknown>>();
  public readonly exchangeRates = new Map<string, { rate: number; updatedAtIso: string }>();

  public seedMasterProduct(product: MasterProductRecord): void {
    this.masterProducts.set(product.id, product);
  }

  public seedLocalStock(masterProductId: string, availableQty: number, unitCostCents: MoneyCents): void {
    this.localInventory.set(masterProductId, { availableQty, unitCostCents });
  }

  public seedSupplierProfile(profile: SupplierProfile): void {
    this.suppliers.set(profile.supplierId, profile);
  }

  public async findMasterProductByIdentifiers(query: {
    mpn: string;
    brandNormalized: string;
    upc?: string | null | undefined;
    ean?: string | null | undefined;
  }): Promise<MasterProductRecord | null> {
    for (const mp of this.masterProducts.values()) {
      if (query.upc && mp.upc && mp.upc === query.upc) return mp;
      if (query.ean && mp.ean && mp.ean === query.ean) return mp;
      if (
        mp.mpn &&
        mp.mpn.toUpperCase() === query.mpn.toUpperCase() &&
        (!mp.brandNormalized ||
          mp.brandNormalized === query.brandNormalized ||
          query.brandNormalized === 'CT_CATALOG')
      ) {
        return mp;
      }
    }
    return null;
  }

  public async getMasterProductById(masterProductId: string): Promise<MasterProductRecord | null> {
    return this.masterProducts.get(masterProductId) ?? null;
  }

  public async getLocalAvailableQuantity(masterProductId: string): Promise<number> {
    return this.localInventory.get(masterProductId)?.availableQty ?? 0;
  }

  public async getLocalUnitCostCents(masterProductId: string): Promise<MoneyCents | null> {
    return this.localInventory.get(masterProductId)?.unitCostCents ?? null;
  }

  public async listOffersForProduct(masterProductId: string): Promise<NormalizedSupplierOffer[]> {
    return Array.from(this.offers.values()).filter((o) => o.masterProductId === masterProductId);
  }

  public async getOfferBySupplierAndMasterProduct(
    supplierId: string,
    masterProductId: string,
  ): Promise<NormalizedSupplierOffer | null> {
    return (
      Array.from(this.offers.values()).find(
        (o) => o.supplierId === supplierId && o.masterProductId === masterProductId,
      ) ?? null
    );
  }

  public async listActiveSuppliers(): Promise<SupplierProfile[]> {
    return Array.from(this.suppliers.values()).filter((s) => s.isActive);
  }

  public async upsertNormalizedOffers(offers: NormalizedSupplierOffer[]) {
    const changedOffers: Array<{
      masterProductId: string;
      supplierId: string;
      isSellable: boolean;
      retailPriceCents: MoneyCents;
      publishableStock: number;
    }> = [];

    for (const offer of offers) {
      const key = `${offer.supplierId}:${offer.supplierSku}`;
      const prev = this.offers.get(key);
      const changed =
        !prev ||
        prev.isSellable !== offer.isSellable ||
        prev.retailPriceCents !== offer.retailPriceCents ||
        prev.publishableStock !== offer.publishableStock;

      this.offers.set(key, offer);
      if (changed) {
        changedOffers.push({
          masterProductId: offer.masterProductId,
          supplierId: offer.supplierId,
          isSellable: offer.isSellable,
          retailPriceCents: offer.retailPriceCents,
          publishableStock: offer.publishableStock,
        });
      }
    }
    return { changedOffers };
  }

  public async saveProductVolumetryAndBarcodes(input: {
    supplierId: string;
    supplierSku: string;
    weightKg: number;
    lengthCm: number;
    heightCm: number;
    widthCm: number;
    upc: string | null;
    ean: string | null;
  }): Promise<void> {
    this.volumetryBySku.set(`${input.supplierId}:${input.supplierSku}`, input);
  }

  public async saveExchangeRate(pair: string, rate: number, updatedAtIso: string): Promise<void> {
    this.exchangeRates.set(pair, { rate, updatedAtIso });
  }
}

export class InMemoryFulfillmentRepository implements FulfillmentRepository {
  public readonly orders = new Map<string, FulfillmentOrderRecord>();
  public readonly purchaseAttempts = new Map<string, PurchaseAttemptRecord>();
  public readonly capturedSerials: Array<{
    fulfillmentOrderId: string;
    invoiceNumber: string;
    supplierSku: string;
    series: string[];
  }> = [];
  private numericSeq = 100;

  public createFromPlannedOrder(input: {
    id: string;
    orderId: string;
    planned: PlannedFulfillmentOrder;
    shippingAddress: AddressDTO;
    paymentMode?: FulfillmentOrderRecord['paymentMode'] | undefined;
    linkedRepairTicketId?: string | null | undefined;
  }): FulfillmentOrderRecord {
    this.numericSeq += 1;
    const nowIso = new Date().toISOString();
    const record: FulfillmentOrderRecord = {
      id: input.id,
      orderId: input.orderId,
      supplierNumericRef: this.numericSeq,
      sourceType: input.planned.sourceType,
      supplierId: input.planned.supplierId,
      warehouseCode: input.planned.warehouseCode,
      status: input.planned.initialStatus,
      attemptCount: 0,
      supplierOrderId: null,
      cfdiUuid: null,
      shippingAddress: input.shippingAddress,
      shippingCostCents: input.planned.shippingCostCents,
      linkedRepairTicketId: input.linkedRepairTicketId ?? null,
      paymentMode: input.paymentMode ?? 'INSTANT_CAPTURED',
      items: input.planned.items,
      trackingNumber: null,
      carrierName: null,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };
    this.orders.set(record.id, record);
    return record;
  }

  public async getFulfillmentOrderById(fulfillmentOrderId: string): Promise<FulfillmentOrderRecord | null> {
    return this.orders.get(fulfillmentOrderId) ?? null;
  }

  public async listActiveSupplierShipments(limit: number): Promise<FulfillmentOrderRecord[]> {
    return Array.from(this.orders.values())
      .filter((o) => o.status === 'SUPPLIER_ACCEPTED' || o.status === 'IN_TRANSIT')
      .slice(0, limit);
  }

  public async acquirePurchaseAttempt(input: {
    idempotencyKey: string;
    fulfillmentOrderId: string;
    supplierId: string;
  }): Promise<{ acquired: boolean; existing?: PurchaseAttemptRecord | undefined }> {
    const existing = this.purchaseAttempts.get(input.idempotencyKey);
    if (existing && (existing.status === 'ACCEPTED' || existing.status === 'IN_FLIGHT')) {
      return { acquired: false, existing };
    }
    const created: PurchaseAttemptRecord = {
      idempotencyKey: input.idempotencyKey,
      fulfillmentOrderId: input.fulfillmentOrderId,
      supplierId: input.supplierId,
      status: 'IN_FLIGHT',
    };
    this.purchaseAttempts.set(input.idempotencyKey, created);
    return { acquired: true };
  }

  public async completePurchaseAttempt(input: {
    idempotencyKey: string;
    status: PurchaseAttemptRecord['status'];
    supplierOrderId?: string | null | undefined;
    errorMessage?: string | null | undefined;
  }): Promise<void> {
    const current = this.purchaseAttempts.get(input.idempotencyKey);
    if (!current) return;
    current.status = input.status;
    current.supplierOrderId = input.supplierOrderId;
    current.errorMessage = input.errorMessage;
  }

  public async markSupplierAccepted(input: {
    fulfillmentOrderId: string;
    supplierId: string;
    warehouseCode: string;
    supplierOrderId: string;
    exchangeRateUsed: number | null;
    frozenItems: PlannedFulfillmentItem[];
  }): Promise<void> {
    const fo = this.orders.get(input.fulfillmentOrderId);
    if (!fo) return;
    fo.status = 'SUPPLIER_ACCEPTED';
    fo.supplierId = input.supplierId;
    fo.warehouseCode = input.warehouseCode;
    fo.supplierOrderId = input.supplierOrderId;
    fo.items = input.frozenItems;
    fo.updatedAtIso = new Date().toISOString();
  }

  public async updateFulfillmentState(input: {
    fulfillmentOrderId: string;
    status: FulfillmentStatus;
    supplierId?: string | null | undefined;
    warehouseCode?: string | null | undefined;
    incrementAttempt?: boolean | undefined;
    trackingNumber?: string | null | undefined;
    carrierName?: string | null | undefined;
    cfdiUuid?: string | null | undefined;
  }): Promise<void> {
    const fo = this.orders.get(input.fulfillmentOrderId);
    if (!fo) return;
    fo.status = input.status;
    if (input.supplierId !== undefined) fo.supplierId = input.supplierId;
    if (input.warehouseCode !== undefined) fo.warehouseCode = input.warehouseCode;
    if (input.incrementAttempt) fo.attemptCount += 1;
    if (input.trackingNumber !== undefined) fo.trackingNumber = input.trackingNumber;
    if (input.carrierName !== undefined) fo.carrierName = input.carrierName;
    if (input.cfdiUuid !== undefined) fo.cfdiUuid = input.cfdiUuid;
    fo.updatedAtIso = new Date().toISOString();
  }

  public async recordSupplierSerials(input: {
    fulfillmentOrderId: string;
    invoiceNumber: string;
    items: Array<{ supplierSku: string; series: string[] }>;
  }): Promise<number> {
    let count = 0;
    for (const item of input.items) {
      this.capturedSerials.push({
        fulfillmentOrderId: input.fulfillmentOrderId,
        invoiceNumber: input.invoiceNumber,
        supplierSku: item.supplierSku,
        series: item.series,
      });
      count += item.series.length;
    }
    return count;
  }
}

export class InMemoryPaymentRefundPort implements PaymentRefundPort {
  public readonly capturedOrders: string[] = [];
  public readonly refunds: Array<{
    refundId: string;
    fulfillmentOrderId: string;
    reason: string;
    refundedCents: MoneyCents;
  }> = [];

  constructor(private readonly fulfillmentRepo: InMemoryFulfillmentRepository) {}

  public async captureAuthorizedOrderIfNeeded(orderId: string, _correlationId: string): Promise<void> {
    if (!this.capturedOrders.includes(orderId)) {
      this.capturedOrders.push(orderId);
    }
  }

  public async issuePartialFulfillmentRefund(input: {
    fulfillmentOrderId: string;
    reason: 'SUPPLIER_OUT_OF_STOCK' | 'SUPPLIER_REJECTED' | 'CIRCUIT_OPEN';
    actorId: string;
    correlationId: string;
  }): Promise<{ refundId: string; refundedCents: MoneyCents }> {
    const fo = await this.fulfillmentRepo.getFulfillmentOrderById(input.fulfillmentOrderId);
    let total = toMoneyCents(0, 'MXN');
    if (fo) {
      for (const item of fo.items) {
        total = addMoney(
          total,
          addMoney(toMoneyCents(item.unitRetailPriceCents * item.qty, 'MXN'), item.taxCents),
        );
      }
      total = addMoney(total, fo.shippingCostCents);
    }
    const refundId = `re_mock_${this.refunds.length + 1}`;
    this.refunds.push({
      refundId,
      fulfillmentOrderId: input.fulfillmentOrderId,
      reason: input.reason,
      refundedCents: total,
    });
    return { refundId, refundedCents: total };
  }
}

export class InMemoryOutboxPublisher implements OutboxPublisherPort {
  public readonly events: Array<{
    topic: string;
    payload: Record<string, unknown>;
    correlationId: string;
    delaySeconds?: number | undefined;
  }> = [];

  public async publishEvent(event: {
    topic:
      | 'FULFILLMENT_RETRY_DISPATCH'
      | 'SUBORDER_FAILED_REFUND'
      | 'FULFILLMENT_DISPATCHED'
      | 'REPAIR_PARTS_ARRIVED'
      | 'SUPPLIER_CIRCUIT_OPENED';
    payload: Record<string, unknown>;
    correlationId: string;
    delaySeconds?: number | undefined;
  }): Promise<void> {
    this.events.push(event);
  }
}

export class InMemoryRealtimeSignal implements RealtimeSignalPort {
  public readonly catalogEvents: Array<{
    masterProductId: string;
    availabilityStatus: 'IN_STOCK' | 'OUT_OF_STOCK';
    displayPriceCents: MoneyCents;
  }> = [];
  public readonly fulfillmentEvents: Array<{
    orderId: string;
    fulfillmentOrderId: string;
    status: FulfillmentStatus;
    trackingNumber?: string | null | undefined;
    linkedRepairTicketId?: string | null | undefined;
  }> = [];

  public async emitCoalescedCatalogAvailabilityChanges(
    events: Array<{
      masterProductId: string;
      availabilityStatus: 'IN_STOCK' | 'OUT_OF_STOCK';
      displayPriceCents: MoneyCents;
    }>,
  ): Promise<void> {
    this.catalogEvents.push(...events);
  }

  public async emitFulfillmentStatusChange(input: {
    orderId: string;
    fulfillmentOrderId: string;
    status: FulfillmentStatus;
    trackingNumber?: string | null | undefined;
    linkedRepairTicketId?: string | null | undefined;
  }): Promise<void> {
    this.fulfillmentEvents.push(input);
  }
}

export class InMemoryKillSwitch implements KillSwitchPort {
  public dropshippingEnabled = true;
  public disabledSuppliers = new Set<string>();
  public disabledCategories = new Set<string>();

  public async isDropshippingEnabled(): Promise<boolean> {
    return this.dropshippingEnabled;
  }

  public async isSupplierEnabled(supplierId: string): Promise<boolean> {
    return !this.disabledSuppliers.has(supplierId);
  }

  public async isCategoryEnabled(category: string): Promise<boolean> {
    return !this.disabledCategories.has(category);
  }
}

export class InMemoryScopedLogger implements ScopedLoggerPort {
  public readonly logs: Array<{ level: string; message: string; meta?: Record<string, unknown> | undefined }> =
    [];

  public info(message: string, meta?: Record<string, unknown>): void {
    this.logs.push({ level: 'info', message, meta });
  }
  public warn(message: string, meta?: Record<string, unknown>): void {
    this.logs.push({ level: 'warn', message, meta });
  }
  public error(message: string, meta?: Record<string, unknown>): void {
    this.logs.push({ level: 'error', message, meta });
  }
  public debug(message: string, meta?: Record<string, unknown>): void {
    this.logs.push({ level: 'debug', message, meta });
  }
}
