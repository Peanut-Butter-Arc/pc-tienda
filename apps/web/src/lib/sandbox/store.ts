import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  AddressDTO,
  ApproveRepairQuoteRequest,
  CartItemInput,
  CompatibilityReport,
  CreateRepairAppointmentInput,
  DomainError,
  FulfillmentStatus,
  FulfillmentStatusDTO,
  InsufficientStockError,
  LedgerEntryDTO,
  MarginViolationError,
  MasterProductDTO,
  MoneyCents,
  OpenRmaClaimRequest,
  OrderStatusDTO,
  PreparedCheckoutDTO,
  PrepareCheckoutRequest,
  QaStressTestInput,
  RegisterSerialsInput,
  RepairQuoteLineType,
  RepairStatus,
  RepairTicketDTO,
  RmaClaimDTO,
  RmaStatus,
  SignedMoneyCents,
  SplitOrderPlanDTO,
  VerifiedWebhookEvent,
} from '../contracts';
import {
  addMoney,
  assertValidFulfillmentTransition,
  assertValidOrderTransition,
  assertValidPaymentTransition,
  assertValidRepairTransition,
  calculateSafeRetailPrice,
  multiplyMoney,
  toMoneyCents,
  validatePcBuildCompatibility,
} from '../domain';
import { realtimeBus } from './realtime-bus';
import { createWebRepairRmaRuntime } from '../repair-runtime';
import {
  getWebQueueModule,
  replayDlqViaQueueModule,
  resetWebQueueModuleForTests,
  syncKillSwitchFlagsToQueueModule,
} from '../queue-runtime';
import {
  acknowledgeWebObservabilityAlert,
  emitWebRedactedTestLog,
  executeWebDailyReconciliation,
  executeWebSupplierHealthEvaluation,
  readWebObservabilitySnapshot,
  resetWebObservabilityModuleForTests,
  type WebObservabilitySnapshot,
} from '../observability-runtime';
import {
  calculateWebOrderTaxes,
  cancelWebElectronicInvoice,
  emitWebElectronicInvoice,
  listWebCustomerTaxProfiles,
  listWebInvoicesForOrder,
  readWebTaxBillingSnapshot,
  resetWebTaxBillingForTests,
  upsertWebCustomerTaxProfile,
  type WebTaxBillingSnapshot,
} from '../tax-billing-runtime';
import type {
  CustomerTaxProfileDTO,
  CustomerTaxProfileInput,
  EmitElectronicInvoiceOptions,
  FiscalDocumentArchiveDTO,
  InvoiceArtifactDTO,
  SatCancellationMotive,
  TaxCalculationDTO,
  TaxDestinationAddress,
  TaxableLineInput,
} from '@repo/tax-billing';
import {
  createHybridAuditLogWriter,
  evaluateOrderFraudRisk,
  InMemoryAuditLogWriter,
  redactSensitiveAuditData,
  sanitizeExternalSupplierHtml,
  toDeterministicAuditUuid,
  writeAuditLog,
  type SessionUser,
} from '@repo/security';
import {
  AuditLogEntry,
  createInitialSandboxState,
  DeadLetterJobRecord,
  PRODUCT_IMAGE_BY_ID,
  SandboxState,
  SupplierHealthRecord,
  SystemRuntimeFlags,
} from './seed';
import {
  clearCtSnapshotCache,
  loadRealCtSnapshotProducts,
} from '../ct-catalog-store';

const STORE_DIR = path.join(process.cwd(), '.sandbox-data');
const STORE_FILE = path.join(STORE_DIR, 'store.json');

interface StoreGlobal {
  state?: SandboxState;
  lockChain: Promise<void>;
  ctLoadedMtime?: string | null;
}

const globalForStore = globalThis as unknown as {
  __pcTiendaSandboxStore?: StoreGlobal;
};

function isVitestRuntime(): boolean {
  return process.env.VITEST === 'true';
}

function buildAssemblyServiceProduct(): MasterProductDTO {
  const seedAsm = createInitialSandboxState().products.find(
    (p) => p.id === 'prod_service_assembly',
  );
  if (seedAsm) {
    return seedAsm;
  }
  const now = new Date().toISOString();
  return {
    id: 'prod_service_assembly',
    slug: 'servicio-armado-pc-y-stress-test',
    mpn: 'SRV-LOCAL-PC-ASSEMBLY',
    ean: null,
    upc: null,
    satCode: '81111800',
    name: 'Servicio de Armado Profesional, Gestión de Cables y Stress Test 24h',
    brand: 'PC Tienda Taller',
    category: 'SERVICE',
    shortDescription:
      'Armado en banco técnico antiestático, BIOS, gestión de cables y pruebas de estabilidad.',
    descriptionSafe:
      'Servicio opcional en taller: ensamblaje físico de las piezas CT adquiridas, actualización BIOS y pruebas térmicas antes del envío.',
    imageEmojiOrCode: 'SRV',
    specs: {},
    localStockOnHand: 99,
    localStockReserved: 0,
    localAvailableQty: 99,
    dropshipAvailableQty: 0,
    retailPriceCents: toMoneyCents(99900),
    floorPriceCents: toMoneyCents(59900),
    currency: 'MXN',
    isSellable: true,
    availabilityStatus: 'IN_STOCK_LOCAL',
    bestFulfillmentSource: 'LOCAL',
    warrantyMonths: 3,
    weightKg: 0,
    offers: [],
    updatedAt: now,
  };
}

function buildRealOnlyProductsList(): {
  products: MasterProductDTO[];
  syncedAtIso: string | null;
  exchangeRateUsdMxn: number;
} {
  const ctSnap = loadRealCtSnapshotProducts();
  const realProducts = ctSnap.products.map((p) => ({
    ...p,
    localStockOnHand: 0,
    localStockReserved: 0,
    localAvailableQty: 0,
  }));
  return {
    products: [...realProducts, buildAssemblyServiceProduct()],
    syncedAtIso: ctSnap.syncedAtIso,
    exchangeRateUsdMxn: ctSnap.exchangeRateUsdMxn,
  };
}

function createCleanRealAppState(): SandboxState {
  const now = new Date().toISOString();
  const realCatalog = buildRealOnlyProductsList();
  return {
    products: realCatalog.products,
    orders: [],
    fulfillmentOrders: [],
    reservations: [],
    processedWebhookEvents: [],
    ledgerEntries: [],
    repairTickets: [],
    repairOtpCodes: {},
    rmaClaims: [],
    serialRegistry: [],
    suppliers: [
      {
        supplierCode: 'CT_INTERNACIONAL',
        supplierName: 'CT Internacional (CT-Connect API v1.0.11 + FTP)',
        healthScore: 100,
        rejectionRatePct: 0,
        avgLatencyMs: 380,
        circuitOpen: false,
        killSwitchActive: false,
        warehouses: [
          { code: '27A', label: '27A — CT Oaxaca (Principal)', active: true },
          { code: '35A', label: '35A — CT CDMX Azcapotzalco', active: true },
          { code: '13A', label: '13A — CT Guadalajara', active: true },
          { code: '24A', label: '24A — CT Monterrey', active: true },
          { code: '01A', label: '01A — CT Hermosillo Matriz', active: true },
          { code: '53A', label: '53A — CT CEDIS México', active: true },
        ],
        lastSyncAt: realCatalog.syncedAtIso ?? now,
      },
    ],
    runtimeFlags: {
      dropshippingEnabled: true,
      defaultSafetyBuffer: 2,
      gpuSafetyBuffer: 3,
      minMarginBps: 800,
      usdToMxnRate: realCatalog.exchangeRateUsdMxn,
      currencySpreadBps: 150,
      simulateSupplierOutage: false,
      simulatePriceSpikePct: 0,
    },
    dlqJobs: [],
    auditLogs: [],
    taxProfiles: [],
    nextSupplierNumericRef: 10001,
    nextOrderSeq: 1,
  };
}

function getGlobalHandle(): StoreGlobal {
  if (!globalForStore.__pcTiendaSandboxStore) {
    globalForStore.__pcTiendaSandboxStore = {
      lockChain: Promise.resolve(),
    };
  }
  return globalForStore.__pcTiendaSandboxStore;
}

function syncLoadedStateWithRealCatalog(handle: StoreGlobal, state: SandboxState): void {
  if (isVitestRuntime()) return;
  const ctSnap = loadRealCtSnapshotProducts();
  if (handle.ctLoadedMtime !== ctSnap.syncedAtIso || state.products.length <= 1) {
    const realCatalog = buildRealOnlyProductsList();
    state.products = realCatalog.products;
    state.runtimeFlags.usdToMxnRate = realCatalog.exchangeRateUsdMxn;
    const ctSup = state.suppliers.find((s) => s.supplierCode === 'CT_INTERNACIONAL');
    if (ctSup && realCatalog.syncedAtIso) {
      ctSup.lastSyncAt = realCatalog.syncedAtIso;
    }
    handle.ctLoadedMtime = ctSnap.syncedAtIso;
  }
}

export function refreshSandboxCtCatalogFromSnapshot(): void {
  clearCtSnapshotCache();
  const handle = getGlobalHandle();
  handle.ctLoadedMtime = '__FORCE_RELOAD__';
  if (handle.state && !isVitestRuntime()) {
    syncLoadedStateWithRealCatalog(handle, handle.state);
  }
}

function loadOrInitState(): SandboxState {
  const handle = getGlobalHandle();
  if (handle.state) {
    syncLoadedStateWithRealCatalog(handle, handle.state);
    return handle.state;
  }

  if (isVitestRuntime()) {
    handle.state = createInitialSandboxState();
    return handle.state;
  }

  try {
    if (fs.existsSync(STORE_FILE)) {
      const raw = fs.readFileSync(STORE_FILE, 'utf8');
      const parsed = JSON.parse(raw) as SandboxState;
      if (parsed && Array.isArray(parsed.orders)) {
        const cleanBase = createCleanRealAppState();
        parsed.products = cleanBase.products;
        if (!Array.isArray(parsed.suppliers) || parsed.suppliers.length === 0) {
          parsed.suppliers = cleanBase.suppliers;
        } else {
          // Modo real: solo proveedor CT_INTERNACIONAL sin respaldo ficticio CVA
          parsed.suppliers = parsed.suppliers.filter(
            (s) => s.supplierCode === 'CT_INTERNACIONAL',
          );
          if (parsed.suppliers.length === 0) {
            parsed.suppliers = cleanBase.suppliers;
          }
        }
        handle.state = parsed;
        handle.ctLoadedMtime = cleanBase.suppliers[0]?.lastSyncAt ?? null;
        return handle.state;
      }
    }
  } catch {
    // Fallback al estado limpio sin inventario local
  }

  handle.state = createCleanRealAppState();
  handle.ctLoadedMtime = handle.state.suppliers[0]?.lastSyncAt ?? null;
  persistStateSync(handle.state);
  return handle.state;
}

function persistStateSync(state: SandboxState): void {
  if (isVitestRuntime()) {
    return;
  }
  try {
    if (!fs.existsSync(STORE_DIR)) {
      fs.mkdirSync(STORE_DIR, { recursive: true });
    }
    // No duplicar miles de productos CT en store.json: viven cacheados en ct-catalog.json
    const operationalSnapshot: SandboxState = {
      ...state,
      products: [],
    };
    fs.writeFileSync(STORE_FILE, JSON.stringify(operationalSnapshot, null, 2), 'utf8');
  } catch {
    // En entornos solo lectura, el estado sigue vivo en memoria
  }
}

async function withStoreLock<T>(fn: (state: SandboxState) => Promise<T> | T): Promise<T> {
  const handle = getGlobalHandle();
  const prev = handle.lockChain;
  let release!: () => void;
  handle.lockChain = new Promise<void>((resolve) => {
    release = resolve;
  });

  await prev;
  try {
    const state = loadOrInitState();
    releaseExpiredReservationsSync(state);
    const result = await fn(state);
    persistStateSync(state);
    return result;
  } finally {
    release();
  }
}

export function resetSandboxStateForTests(): void {
  const handle = getGlobalHandle();
  handle.state = createInitialSandboxState();
  resetWebQueueModuleForTests();
  resetWebObservabilityModuleForTests();
  resetWebTaxBillingForTests();
}

function recomputeProductAvailability(
  product: MasterProductDTO,
  suppliers: SupplierHealthRecord[],
  flags: SystemRuntimeFlags
): void {
  const now = new Date().toISOString();
  const safetyBuffer =
    product.category === 'GPU' ? flags.gpuSafetyBuffer : flags.defaultSafetyBuffer;

  let dropshipSum = 0;
  for (const offer of product.offers) {
    const sup = suppliers.find((s) => s.supplierCode === offer.supplierCode);
    const isSupBlocked =
      !flags.dropshippingEnabled ||
      flags.simulateSupplierOutage ||
      Boolean(sup?.killSwitchActive) ||
      Boolean(sup?.circuitOpen);

    offer.safetyBuffer = safetyBuffer;
    offer.isCircuitOpen = Boolean(sup?.circuitOpen);
    offer.isKillSwitched = Boolean(sup?.killSwitchActive) || !flags.dropshippingEnabled;
    offer.availableStock = isSupBlocked
      ? 0
      : Math.max(0, offer.stockRaw - safetyBuffer);
    offer.updatedAt = now;
    dropshipSum += offer.availableStock;
  }

  product.localAvailableQty = Math.max(0, product.localStockOnHand - product.localStockReserved);
  product.dropshipAvailableQty = product.category === 'SERVICE' ? 0 : dropshipSum;

  if (product.category === 'SERVICE') {
    product.bestFulfillmentSource = 'LOCAL';
    product.availabilityStatus = 'IN_STOCK_LOCAL';
    product.isSellable = true;
    product.updatedAt = now;
    return;
  }

  if (product.localAvailableQty > 0) {
    product.bestFulfillmentSource = 'LOCAL';
    product.availabilityStatus = product.localAvailableQty <= 2 ? 'LOW_STOCK' : 'IN_STOCK_LOCAL';
  } else if (product.dropshipAvailableQty > 0) {
    product.bestFulfillmentSource = 'DROPSHIP';
    product.availabilityStatus = 'IN_STOCK_DROPSHIP';
  } else {
    product.bestFulfillmentSource = 'UNAVAILABLE';
    product.availabilityStatus = !flags.dropshippingEnabled
      ? 'KILL_SWITCHED'
      : 'OUT_OF_STOCK';
  }

  product.isSellable =
    product.bestFulfillmentSource !== 'UNAVAILABLE' &&
    product.retailPriceCents >= product.floorPriceCents;
  product.updatedAt = now;
}

function publishCatalogDelta(product: MasterProductDTO): void {
  realtimeBus.publish({
    type: 'CATALOG_AVAILABILITY_UPDATED',
    channel: 'public:catalog',
    payload: {
      productId: product.id,
      slug: product.slug,
      localAvailableQty: product.localAvailableQty,
      dropshipAvailableQty: product.dropshipAvailableQty,
      availabilityStatus: product.availabilityStatus,
      retailPriceCents: product.retailPriceCents,
      isSellable: product.isSellable,
      updatedAt: product.updatedAt,
    },
  });
}

function publishOrderDelta(
  order: OrderStatusDTO,
  fulfillments: FulfillmentStatusDTO[]
): void {
  realtimeBus.publish({
    type: 'ORDER_STATUS_UPDATED',
    channel: `order:${order.id}`,
    payload: {
      orderId: order.id,
      orderStatus: order.status,
      fulfillmentUpdates: fulfillments.map((f) => ({
        fulfillmentId: f.id,
        status: f.status,
        trackingNumber: f.trackingNumber,
      })),
      updatedAt: order.updatedAt,
    },
  });
}

function publishRepairDelta(ticket: RepairTicketDTO): void {
  realtimeBus.publish({
    type: 'REPAIR_TICKET_UPDATED',
    channel: `repair:${ticket.id}`,
    payload: {
      ticketId: ticket.id,
      trackingCode: ticket.trackingCode,
      status: ticket.status,
      linkedFulfillmentOrderId: ticket.linkedFulfillmentOrderId,
      hasPendingQuote: ticket.quotes.some((q) => q.status === 'PENDING_APPROVAL'),
      updatedAt: ticket.updatedAt,
    },
  });
}

const sandboxSecurityAuditWriter = new InMemoryAuditLogWriter();
const hybridAuditWriter = createHybridAuditLogWriter({
  fallbackWriter: sandboxSecurityAuditWriter,
  sandboxMode: process.env.SANDBOX_MODE !== 'false',
});

function appendAuditLog(
  state: SandboxState,
  entry: Omit<AuditLogEntry, 'id' | 'createdAt'>,
  diff?: {
    beforeState?: Record<string, unknown> | null;
    afterState?: Record<string, unknown> | null;
  }
): void {
  const safeBefore = redactSensitiveAuditData(diff?.beforeState);
  const safeAfter = redactSensitiveAuditData(diff?.afterState);

  state.auditLogs.unshift({
    ...entry,
    id: `aud_${crypto.randomUUID().slice(0, 8)}`,
    createdAt: new Date().toISOString(),
  });
  if (state.auditLogs.length > 200) {
    state.auditLogs.length = 200;
  }

  void writeAuditLog(
    {
      actorId: toDeterministicAuditUuid(entry.actorId),
      actorRole: entry.actorRole,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      beforeState: safeBefore,
      afterState: safeAfter,
      correlationId: toDeterministicAuditUuid(entry.correlationId),
    },
    { writer: hybridAuditWriter }
  ).catch(() => undefined);
}

function releaseExpiredReservationsSync(state: SandboxState): number {
  const nowMs = Date.now();
  const expiredOrderIds = new Set<string>();
  let releasedCount = 0;

  for (const res of state.reservations) {
    if (res.status === 'ACTIVE' && new Date(res.expiresAt).getTime() <= nowMs) {
      res.status = 'EXPIRED';
      releasedCount++;
      expiredOrderIds.add(res.orderId);
      if (res.source === 'LOCAL') {
        const prod = state.products.find((p) => p.id === res.productId);
        if (prod) {
          prod.localStockReserved = Math.max(0, prod.localStockReserved - res.quantity);
          recomputeProductAvailability(prod, state.suppliers, state.runtimeFlags);
          publishCatalogDelta(prod);
        }
      }
    }
  }

  for (const orderId of expiredOrderIds) {
    const order = state.orders.find((o) => o.id === orderId);
    if (
      order &&
      (order.status === 'RESERVED_PENDING_PAYMENT' || order.status === 'PAYMENT_ACTION_REQUIRED')
    ) {
      order.status = 'EXPIRED_RELEASED';
      order.updatedAt = new Date().toISOString();
      const subs = state.fulfillmentOrders.filter((f) => f.orderId === order.id);
      publishOrderDelta(order, subs);
    }
  }

  return releasedCount;
}

function computeSplitPlanSync(
  state: SandboxState,
  items: CartItemInput[],
  shippingAddress: AddressDTO,
  includeAssembly: boolean
): SplitOrderPlanDTO {
  const aggregated = new Map<string, number>();
  for (const item of items) {
    aggregated.set(item.productId, (aggregated.get(item.productId) ?? 0) + item.quantity);
  }
  if (includeAssembly && !aggregated.has('prod_service_assembly')) {
    aggregated.set('prod_service_assembly', 1);
  }

  const groupsMap = new Map<
    string,
    {
      groupKey: string;
      sourceType: 'LOCAL_WAREHOUSE' | 'DROPSHIP_SUPPLIER' | 'LOCAL_ASSEMBLY';
      supplierCode: 'LOCAL_TIENDA' | 'CT_INTERNACIONAL' | 'CVA_BACKUP';
      warehouseCode: string;
      warehouseLabel: string;
      shippingCostCents: MoneyCents;
      etaLabel: string;
      items: Array<{
        productId: string;
        productName: string;
        mpn: string;
        quantity: number;
        unitRetailCents: MoneyCents;
        lineSubtotalCents: MoneyCents;
      }>;
    }
  >();

  let subtotalCents = toMoneyCents(0);

  // Ordenar por productId ascendente (Error Mortal #2: prevenir deadlocks)
  const sortedIds = Array.from(aggregated.keys()).sort();

  for (const productId of sortedIds) {
    const qty = aggregated.get(productId) ?? 0;
    const product = state.products.find((p) => p.id === productId);
    if (!product) {
      throw new DomainError('NOT_FOUND', `Producto no encontrado: ${productId}`, 404);
    }

    recomputeProductAvailability(product, state.suppliers, state.runtimeFlags);

    // Simular subida de precio en live-check de proveedor (R-DROP-04)
    if (product.localAvailableQty < qty && product.category !== 'SERVICE') {
      if (!state.runtimeFlags.dropshippingEnabled) {
        if (product.localStockOnHand > 0) {
          throw new InsufficientStockError(
            `Stock local insuficiente para "${product.name}" (disponible: ${product.localAvailableQty}, solicitado: ${qty}).`,
            {
              productId: product.id,
              localAvailable: product.localAvailableQty,
              requested: qty,
            }
          );
        }
        throw new DomainError(
          'KILL_SWITCH_ACTIVE',
          `El canal de dropshipping está temporalmente pausado para ${product.name}.`,
          503
        );
      }
      if (state.runtimeFlags.simulateSupplierOutage) {
        throw new DomainError(
          'SUPPLIER_UNAVAILABLE',
          `El mayorista CT Internacional no responde en verificación en vivo (timeout 2.5s) para ${product.name}.`,
          503
        );
      }
      if (state.runtimeFlags.simulatePriceSpikePct > 0) {
        const baseOffer = product.offers[0];
        if (baseOffer) {
          const spikedCost = toMoneyCents(
            Math.round(baseOffer.costCents * (1 + state.runtimeFlags.simulatePriceSpikePct / 100))
          );
          const recheck = calculateSafeRetailPrice({
            supplierCostCents: spikedCost,
            estimatedShippingCents: baseOffer.estimatedShippingCents,
            paymentFeeBps: 360,
            paymentFixedFeeCents: toMoneyCents(300),
            taxBps: 1600,
            rmaReserveBps: 200,
            targetMarginBps: 1400,
            minMarginBps: state.runtimeFlags.minMarginBps,
            competitorPriceCents: product.retailPriceCents,
          });
          if (!recheck.isSellable) {
            throw new MarginViolationError(
              `El costo en vivo de ${product.name} subió ${state.runtimeFlags.simulatePriceSpikePct}% en el mayorista y rompe el margen mínimo de seguridad (R-DROP-04). Checkout detenido antes de cobrar.`,
              { productId: product.id, newFloorPriceCents: recheck.floorPriceCents }
            );
          }
        }
      }
    }

    const lineSubtotal = multiplyMoney(product.retailPriceCents, qty);
    subtotalCents = addMoney(subtotalCents, lineSubtotal);

    if (product.category === 'SERVICE') {
      const key = 'LOCAL_ASSEMBLY';
      if (!groupsMap.has(key)) {
        groupsMap.set(key, {
          groupKey: key,
          sourceType: 'LOCAL_ASSEMBLY',
          supplierCode: 'LOCAL_TIENDA',
          warehouseCode: 'TALLER-CDMX',
          warehouseLabel: 'Banco Técnico y QA Local',
          shippingCostCents: toMoneyCents(0),
          etaLabel: '24–48h tras llegada de piezas',
          items: [],
        });
      }
      groupsMap.get(key)!.items.push({
        productId: product.id,
        productName: product.name,
        mpn: product.mpn,
        quantity: qty,
        unitRetailCents: product.retailPriceCents,
        lineSubtotalCents: lineSubtotal,
      });
      continue;
    }

    // R-DROP-06: Prioridad 1 = Inventario local propio
    if (product.localAvailableQty >= qty) {
      const key = 'LOCAL_TIENDA';
      const isCdmx = shippingAddress.postalCode.startsWith('0');
      if (!groupsMap.has(key)) {
        groupsMap.set(key, {
          groupKey: key,
          sourceType: 'LOCAL_WAREHOUSE',
          supplierCode: 'LOCAL_TIENDA',
          warehouseCode: 'TIENDA-CDMX',
          warehouseLabel: 'Bodega Tienda Local',
          shippingCostCents: toMoneyCents(isCdmx ? 0 : 14900),
          etaLabel: isCdmx ? 'Mismo día / 24h' : '1–2 días hábiles',
          items: [],
        });
      }
      groupsMap.get(key)!.items.push({
        productId: product.id,
        productName: product.name,
        mpn: product.mpn,
        quantity: qty,
        unitRetailCents: product.retailPriceCents,
        lineSubtotalCents: lineSubtotal,
      });
      continue;
    }

    // Prioridad 2 = Proveedor dropship activo con stock disponible (después de colchón R-DROP-03)
    const eligibleOffer = product.offers.find(
      (o) => !o.isKillSwitched && !o.isCircuitOpen && o.availableStock >= qty
    );

    if (!eligibleOffer) {
      throw new InsufficientStockError(
        `Stock insuficiente para "${product.name}". Disponible local: ${product.localAvailableQty}, dropship seguro: ${product.dropshipAvailableQty}, solicitado: ${qty}.`,
        {
          productId: product.id,
          localAvailable: product.localAvailableQty,
          dropshipAvailable: product.dropshipAvailableQty,
          requested: qty,
        }
      );
    }

    const key = `${eligibleOffer.supplierCode}:${eligibleOffer.warehouseCode}`;
    if (!groupsMap.has(key)) {
      groupsMap.set(key, {
        groupKey: key,
        sourceType: 'DROPSHIP_SUPPLIER',
        supplierCode:
          eligibleOffer.supplierCode === 'CVA_BACKUP' ? 'CVA_BACKUP' : 'CT_INTERNACIONAL',
        warehouseCode: eligibleOffer.warehouseCode,
        warehouseLabel: eligibleOffer.warehouseLabel,
        shippingCostCents: eligibleOffer.estimatedShippingCents,
        etaLabel: `${eligibleOffer.etaDays}–${eligibleOffer.etaDays + 1} días hábiles`,
        items: [],
      });
    }
    groupsMap.get(key)!.items.push({
      productId: product.id,
      productName: product.name,
      mpn: product.mpn,
      quantity: qty,
      unitRetailCents: product.retailPriceCents,
      lineSubtotalCents: lineSubtotal,
    });
  }

  const groups = Array.from(groupsMap.values());
  let shippingTotalCents = toMoneyCents(0);
  for (const g of groups) {
    shippingTotalCents = addMoney(shippingTotalCents, g.shippingCostCents);
  }

  const taxLines: TaxableLineInput[] = [];
  for (const g of groups) {
    const isAssembly = g.sourceType === 'LOCAL_ASSEMBLY';
    for (const item of g.items) {
      const prod = state.products.find((p) => p.id === item.productId);
      const isService = isAssembly || prod?.category === 'SERVICE';
      taxLines.push({
        productId: item.productId,
        mpn: item.mpn,
        description: item.productName,
        taxCategory: isService ? 'LABOR' : 'HARDWARE',
        satProdServCode: prod?.satCode ?? (isService ? '81111800' : '43211500'),
        quantity: item.quantity,
        unitAmountCents: item.unitRetailCents as unknown as TaxableLineInput['unitAmountCents'],
        priceIncludesTax: true,
        currency: 'MXN',
      });
    }
    if (g.shippingCostCents > 0) {
      taxLines.push({
        description: `Envío ${g.warehouseLabel}`,
        taxCategory: 'SHIPPING',
        quantity: 1,
        unitAmountCents: g.shippingCostCents as unknown as TaxableLineInput['unitAmountCents'],
        priceIncludesTax: true,
        currency: 'MXN',
      });
    }
  }

  const taxCalc = calculateWebOrderTaxes(taxLines, {
    countryCode: 'MX',
    state: shippingAddress.state,
    postalCode: shippingAddress.postalCode,
    city: shippingAddress.city,
  });

  const grandTotalCents = addMoney(subtotalCents, shippingTotalCents);
  const taxTotalCents = toMoneyCents(taxCalc.taxTotalCents);

  return {
    groups,
    subtotalCents,
    shippingTotalCents,
    taxTotalCents,
    grandTotalCents,
    currency: 'MXN',
  };
}

export const sandboxStore = {
    async listCatalog(): Promise<{ products: MasterProductDTO[]; dropshippingEnabled: boolean }> {
    return withStoreLock((state) => {
      for (const p of state.products) {
        recomputeProductAvailability(p, state.suppliers, state.runtimeFlags);
      }
      return {
        products: state.products,
        dropshippingEnabled: state.runtimeFlags.dropshippingEnabled,
      };
    });
  },

  async getProductBySlug(slug: string): Promise<MasterProductDTO | null> {
    return withStoreLock((state) => {
      const prod = state.products.find((p) => p.slug === slug);
      if (!prod) return null;
      recomputeProductAvailability(prod, state.suppliers, state.runtimeFlags);
      return structuredClone(prod);
    });
  },

  async validatePcBuild(
    componentIds: string[],
    includeAssembly: boolean
  ): Promise<{
    report: CompatibilityReport;
    components: MasterProductDTO[];
    estimatedSubtotalCents: MoneyCents;
  }> {
    return withStoreLock((state) => {
      const selected: MasterProductDTO[] = [];
      for (const id of componentIds) {
        const prod = state.products.find((p) => p.id === id);
        if (prod) {
          recomputeProductAvailability(prod, state.suppliers, state.runtimeFlags);
          selected.push(structuredClone(prod));
        }
      }

      const report = validatePcBuildCompatibility(
        selected.map((p) => ({
          productId: p.id,
          name: p.name,
          category: p.category,
          specs: p.specs,
          retailPriceCents: p.retailPriceCents,
        }))
      );

      let estimatedSubtotalCents = selected.reduce(
        (acc, p) => addMoney(acc, p.retailPriceCents),
        toMoneyCents(0)
      );
      if (includeAssembly) {
        const srv = state.products.find((p) => p.id === 'prod_service_assembly');
        if (srv) {
          estimatedSubtotalCents = addMoney(estimatedSubtotalCents, srv.retailPriceCents);
        }
      }

      return { report, components: selected, estimatedSubtotalCents };
    });
  },

  async previewSplitPlan(
    items: CartItemInput[],
    shippingAddress: AddressDTO,
    includeAssembly: boolean
  ): Promise<SplitOrderPlanDTO> {
    return withStoreLock((state) =>
      computeSplitPlanSync(state, items, shippingAddress, includeAssembly)
    );
  },

  /**
   * R-DB-01 + R-ARCH-03 + R-DROP-04 + R-DROP-05:
   * Recalcula todo en servidor, valida compatibilidad, hace live-check, adquiere reserva atómica
   * ordenada ascendentemente por productId (TTL 15 min) y crea PaymentIntent.
   */
  async prepareCheckout(
    input: PrepareCheckoutRequest,
    user: SessionUser,
    correlationId: string
  ): Promise<PreparedCheckoutDTO> {
    return withStoreLock(async (state) => {
      if (input.isPcBuild) {
        const buildComponents = input.items
          .map((i) => state.products.find((p) => p.id === i.productId))
          .filter((p): p is MasterProductDTO => p !== undefined && p.category !== 'SERVICE')
          .map((p) => ({
            productId: p.id,
            name: p.name,
            category: p.category,
            specs: p.specs,
            retailPriceCents: p.retailPriceCents,
          }));

        const report = validatePcBuildCompatibility(buildComponents);
        if (!report.compatible) {
          throw new DomainError(
            'INCOMPATIBLE_BUILD',
            report.blockers.map((b) => b.message).join(' '),
            422,
            { blockers: report.blockers }
          );
        }
      }

      const splitPlan = computeSplitPlanSync(
        state,
        input.items,
        input.shippingAddress,
        input.includeAssembly
      );

      const now = new Date();
      const expiresAt = new Date(now.getTime() + 15 * 60_000).toISOString();
      const orderSeq = state.nextOrderSeq++;
      const orderId = `ord_${crypto.randomUUID().slice(0, 8)}`;
      const orderNumber = `ORD-2026-${String(orderSeq).padStart(4, '0')}`;

      // Adquirir reservas atómicas por grupo/ítem
      for (const group of splitPlan.groups) {
        for (const item of group.items) {
          const prod = state.products.find((p) => p.id === item.productId);
          if (!prod) continue;

          if (group.sourceType === 'LOCAL_WAREHOUSE' && prod.category !== 'SERVICE') {
            const avail = prod.localStockOnHand - prod.localStockReserved;
            if (avail < item.quantity) {
              throw new InsufficientStockError(
                `Stock local agotado en reserva atómica para ${prod.name}.`,
                { productId: prod.id }
              );
            }
            prod.localStockReserved += item.quantity;
            recomputeProductAvailability(prod, state.suppliers, state.runtimeFlags);
            publishCatalogDelta(prod);
          }

          state.reservations.push({
            id: `res_${crypto.randomUUID().slice(0, 8)}`,
            orderId,
            productId: item.productId,
            quantity: item.quantity,
            source: group.sourceType === 'DROPSHIP_SUPPLIER' ? 'DROPSHIP' : 'LOCAL',
            status: 'ACTIVE',
            expiresAt,
          });
        }
      }

      const usdToMxn = Math.max(1, state.runtimeFlags.usdToMxnRate || 19.8);
      const amountUsdCents = Math.round(splitPlan.grandTotalCents / usdToMxn);
      const fraud = await evaluateOrderFraudRisk({
        orderId,
        amountUsdCents,
        isFirstOrder: state.orders.filter((o) => o.customerId === user.userId).length === 0,
        billingSameAsShipping: input.billingSameAsShipping,
        failedCardAttemptsLast30m: 0,
        customerEmail: user.email,
        distinctAccountsSameShipping24h: 1,
      });

      const hasDropship = splitPlan.groups.some((g) => g.sourceType === 'DROPSHIP_SUPPLIER');
      const captureMode: 'automatic' | 'manual' =
        hasDropship && input.paymentMethodKind === 'card' && splitPlan.grandTotalCents >= 600_000
          ? 'manual'
          : 'automatic';

      const initialStatus =
        input.paymentMethodKind === 'card'
          ? 'RESERVED_PENDING_PAYMENT'
          : 'PAYMENT_ACTION_REQUIRED';

      const order: OrderStatusDTO = {
        id: orderId,
        orderNumber,
        customerId: user.userId,
        status: initialStatus,
        paymentStatus: input.paymentMethodKind === 'card' ? 'created' : 'requires_action',
        gateway: input.gateway,
        paymentMethodKind: input.paymentMethodKind,
        fraudRiskScore: fraud.score,
        fraudRiskLevel: fraud.riskLevel,
        fraudTriggeredRules: fraud.triggeredRules,
        subtotalCents: splitPlan.subtotalCents,
        shippingTotalCents: splitPlan.shippingTotalCents,
        taxTotalCents: splitPlan.taxTotalCents,
        totalCents: splitPlan.grandTotalCents,
        currency: 'MXN',
        reservationExpiresAt: expiresAt,
        shippingCityState: `${input.shippingAddress.city}, ${input.shippingAddress.state} (CP ${input.shippingAddress.postalCode})`,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
      state.orders.unshift(order);

      // Crear N Sub-órdenes de despacho (R-ARCH-04)
      const createdFulfillments: FulfillmentStatusDTO[] = splitPlan.groups.map((group) => {
        const numericRef =
          group.sourceType === 'DROPSHIP_SUPPLIER' ? state.nextSupplierNumericRef++ : null;
        return {
          id: `ful_${crypto.randomUUID().slice(0, 8)}`,
          orderId,
          sourceType: group.sourceType,
          supplierCode: group.supplierCode,
          warehouseCode: group.warehouseCode,
          warehouseLabel: group.warehouseLabel,
          supplierNumericRef: numericRef,
          supplierOrderFolio: null,
          status: 'PENDING_ROUTING',
          shippingCostCents: group.shippingCostCents,
          carrier: null,
          trackingNumber: null,
          etaLabel: group.etaLabel,
          linkedRepairTicketId: null,
          items: group.items.map((item) => ({
            id: `fi_${crypto.randomUUID().slice(0, 8)}`,
            productId: item.productId,
            productName: item.productName,
            mpn: item.mpn,
            quantity: item.quantity,
            unitRetailCents: item.unitRetailCents,
            supplierSkuSnapshot:
              group.sourceType === 'DROPSHIP_SUPPLIER' ? `CT-${item.mpn}` : `LOC-${item.mpn}`,
            serialNumbers: [],
          })),
          updatedAt: now.toISOString(),
        };
      });

      state.fulfillmentOrders.unshift(...createdFulfillments);

      appendAuditLog(state, {
        actorId: user.userId,
        actorRole: user.appMetadata.role,
        action: 'CHECKOUT_PREPARED',
        entityType: 'order',
        entityId: orderId,
        summary: `Orden ${orderNumber} preparada (${createdFulfillments.length} sub-órdenes), total ${splitPlan.grandTotalCents} centavos MXN.`,
        correlationId,
      });

      const offlineInstructions =
        input.paymentMethodKind === 'spei'
          ? {
              kind: 'spei' as const,
              referenceCode: `SPEI-${orderSeq}99`,
              clabe: '646180110400991234',
              expiresAt,
              warning:
                'R-CT-05 / R-PAY-01: El apartado CT-Connect no se envía sino hasta recibir la acreditación del webhook SPEI.',
            }
          : input.paymentMethodKind === 'oxxo'
            ? {
                kind: 'oxxo' as const,
                referenceCode: `9300-4821-${orderSeq}88-14`,
                expiresAt,
                warning:
                  'R-CT-05 / R-PAY-01: El código OXXO tiene vigencia de 48h y dispara el pedido al mayorista solo al confirmar pago.',
              }
            : null;

      return {
        orderId,
        orderNumber,
        paymentIntentId: `pi_sandbox_${orderId}`,
        clientSecret: `pi_sandbox_${orderId}_secret_${crypto.randomBytes(6).toString('hex')}`,
        gateway: input.gateway,
        paymentMethodKind: input.paymentMethodKind,
        captureMode,
        reservationExpiresAt: expiresAt,
        splitPlan,
        offlineInstructions,
      };
    });
  },

  /**
   * R-PAY-01 + R-PAY-02 + R-PAY-04:
   * Única transición legítima hacia estado pagado, idempotente por providerEventId,
   * con asiento contable balanceado (DEBIT == CREDIT) y despacho a sub-órdenes.
   */
  async processVerifiedPaymentWebhook(
    event: VerifiedWebhookEvent,
    correlationId: string
  ): Promise<{ alreadyProcessed: boolean; order: OrderStatusDTO }> {
    return withStoreLock(async (state) => {
      const dedupeKey = `${event.provider}:${event.providerEventId}`;
      const order = state.orders.find((o) => o.id === event.orderId);
      if (!order) {
        throw new DomainError('NOT_FOUND', `Orden ${event.orderId} no encontrada`, 404);
      }

      if (state.processedWebhookEvents.includes(dedupeKey)) {
        return { alreadyProcessed: true, order: structuredClone(order) };
      }

      if (event.amountCents !== order.totalCents || event.currency !== order.currency) {
        throw new DomainError(
          'VALIDATION_ERROR',
          `Monto de webhook (${event.amountCents}) no coincide con orden (${order.totalCents})`,
          400
        );
      }

      state.processedWebhookEvents.push(dedupeKey);
      const now = new Date().toISOString();

      assertValidOrderTransition(order.status, 'PAID_VERIFYING_FRAUD');
      assertValidPaymentTransition(order.paymentStatus, 'captured');

      order.status = 'PAID_VERIFYING_FRAUD';
      order.paymentStatus = 'captured';
      order.updatedAt = now;

      // Comprometer reservas locales (descontar stock_on_hand y stock_reserved simultáneamente)
      for (const res of state.reservations) {
        if (res.orderId === order.id && res.status === 'ACTIVE') {
          res.status = 'COMMITTED';
          if (res.source === 'LOCAL') {
            const prod = state.products.find((p) => p.id === res.productId);
            if (prod) {
              prod.localStockReserved = Math.max(0, prod.localStockReserved - res.quantity);
              prod.localStockOnHand = Math.max(0, prod.localStockOnHand - res.quantity);
              recomputeProductAvailability(prod, state.suppliers, state.runtimeFlags);
              publishCatalogDelta(prod);
            }
          }
        }
      }

      // Libro contable doble partida (R-PAY-04: SUM(DEBIT) === SUM(CREDIT))
      const txId = `ltx_${crypto.randomUUID().slice(0, 8)}`;
      const netRevenueExTax = order.totalCents - order.taxTotalCents;
      const entries: LedgerEntryDTO[] = [
        {
          id: `le_${crypto.randomUUID().slice(0, 8)}`,
          transactionId: txId,
          referenceType: 'ORDER_PAYMENT',
          referenceId: order.id,
          accountCode: 'CASH_CLEARING',
          direction: 'DEBIT',
          amountCents: order.totalCents as unknown as SignedMoneyCents,
          currency: order.currency,
          createdAt: now,
        },
        {
          id: `le_${crypto.randomUUID().slice(0, 8)}`,
          transactionId: txId,
          referenceType: 'ORDER_PAYMENT',
          referenceId: order.id,
          accountCode: 'REVENUE_HARDWARE',
          direction: 'CREDIT',
          amountCents: netRevenueExTax as unknown as SignedMoneyCents,
          currency: order.currency,
          createdAt: now,
        },
        {
          id: `le_${crypto.randomUUID().slice(0, 8)}`,
          transactionId: txId,
          referenceType: 'ORDER_PAYMENT',
          referenceId: order.id,
          accountCode: 'TAX_PAYABLE_IVA',
          direction: 'CREDIT',
          amountCents: order.taxTotalCents as unknown as SignedMoneyCents,
          currency: order.currency,
          createdAt: now,
        },
      ];
      state.ledgerEntries.unshift(...entries);

      const subs = state.fulfillmentOrders.filter((f) => f.orderId === order.id);

      if (order.fraudRiskLevel === 'HIGH') {
        assertValidOrderTransition(order.status, 'MANUAL_FRAUD_REVIEW');
        order.status = 'MANUAL_FRAUD_REVIEW';
      } else {
        assertValidOrderTransition(order.status, 'FULFILLMENT_IN_PROGRESS');
        order.status = 'FULFILLMENT_IN_PROGRESS';

        for (const sub of subs) {
          if (sub.sourceType === 'DROPSHIP_SUPPLIER') {
            assertValidFulfillmentTransition(sub.status, 'QUEUED_FOR_SUPPLIER');
            sub.status = 'QUEUED_FOR_SUPPLIER';
            assertValidFulfillmentTransition(sub.status, 'SUPPLIER_ACCEPTED');
            sub.status = 'SUPPLIER_ACCEPTED';
            sub.supplierOrderFolio = `W01-${String(sub.supplierNumericRef ?? 10050).padStart(6, '0')}`;
            sub.carrier = 'Estafeta / CT Logística';
            sub.trackingNumber = `CT${sub.supplierNumericRef ?? 10050}MX`;
          } else if (sub.sourceType === 'LOCAL_ASSEMBLY') {
            assertValidFulfillmentTransition(sub.status, 'WAITING_BUILD_BENCH');
            sub.status = 'WAITING_BUILD_BENCH';
          } else {
            assertValidFulfillmentTransition(sub.status, 'PICKING_LOCAL');
            sub.status = 'PICKING_LOCAL';
          }
          sub.updatedAt = now;
        }
      }

      const queueMod = getWebQueueModule();
      await queueMod.outboxPublisher.publish({
        topic: 'ORDER_PAID_DISPATCH',
        orderId: order.id,
        fulfillmentOrderIds: subs.map((s) => s.id),
        correlationId,
      });
      await queueMod.relayPendingOutboxEvents(10);

      appendAuditLog(state, {
        actorId: 'webhook_processor',
        actorRole: 'system',
        action: 'PAYMENT_WEBHOOK_COMMITTED',
        entityType: 'order',
        entityId: order.id,
        summary: `Webhook ${event.providerEventId} verificado y aplicado -> ${order.status}.`,
        correlationId,
      });

      publishOrderDelta(order, subs);
      return { alreadyProcessed: false, order: structuredClone(order) };
    });
  },

  async getOrderWithFulfillments(
    orderId: string,
    actor: SessionUser | null
  ): Promise<{ order: OrderStatusDTO; fulfillments: FulfillmentStatusDTO[] } | null> {
    return withStoreLock((state) => {
      const order = state.orders.find((o) => o.id === orderId);
      if (!order) return null;

      // R-SEC-02 / R-DB-04: Cliente solo ve sus propias órdenes; Staff con aal2 ve todas
      const isStaff =
        actor &&
        actor.appMetadata.role !== 'customer' &&
        actor.aal === 'aal2';
      if (!isStaff && (!actor || actor.userId !== order.customerId)) {
        throw new DomainError(
          'FORBIDDEN',
          'No tienes permiso para consultar los datos privados de esta orden (R-SEC-02).',
          403
        );
      }

      const fulfillments = state.fulfillmentOrders.filter((f) => f.orderId === order.id);
      return {
        order: structuredClone(order),
        fulfillments: structuredClone(fulfillments),
      };
    });
  },

  async listOrdersForCustomer(userId: string): Promise<OrderStatusDTO[]> {
    return withStoreLock((state) =>
      structuredClone(state.orders.filter((o) => o.customerId === userId))
    );
  },

  async listRepairTickets(actor: SessionUser | null, trackingLookup?: string): Promise<RepairTicketDTO[]> {
    return withStoreLock((state) => {
      const isStaff =
        actor && actor.appMetadata.role !== 'customer' && actor.aal === 'aal2';

      if (isStaff) {
        return structuredClone(state.repairTickets);
      }

      if (trackingLookup) {
        const cleanCode = trackingLookup.trim().toUpperCase();
        const found = state.repairTickets.filter(
          (t) =>
            t.trackingCode.toUpperCase() === cleanCode ||
            t.id.toUpperCase() === cleanCode
        );
        // Enmascarar datos si es búsqueda anónima o usuario distinto, excepto si es dueño
        return found.map((t) => {
          const cloned = structuredClone(t);
          if (!actor || actor.userId !== t.customerId) {
            cloned.customerAlias = 'Cliente verificado (privado)';
          }
          return cloned;
        });
      }

      if (!actor) {
        return [];
      }

      return structuredClone(
        state.repairTickets.filter((t) => t.customerId === actor.userId)
      );
    });
  },

  async getRepairTicket(
    ticketIdOrCode: string,
    actor: SessionUser | null
  ): Promise<RepairTicketDTO | null> {
    return withStoreLock((state) => {
      const clean = ticketIdOrCode.trim();
      const ticket = state.repairTickets.find(
        (t) =>
          t.id === clean ||
          t.trackingCode.toUpperCase() === clean.toUpperCase()
      );
      if (!ticket) return null;

      const isStaff =
        actor && actor.appMetadata.role !== 'customer' && actor.aal === 'aal2';
      const isOwner = actor && actor.userId === ticket.customerId;

      if (!isStaff && !isOwner) {
        throw new DomainError(
          'FORBIDDEN',
          'Inicia sesión como el dueño del ticket o personal autorizado para ver este expediente de taller (R-DB-04).',
          403
        );
      }

      return structuredClone(ticket);
    });
  },

  async createRepairAppointment(
    input: CreateRepairAppointmentInput,
    user: SessionUser,
    correlationId: string
  ): Promise<RepairTicketDTO> {
    return withStoreLock(async (state) => {
      const runtime = createWebRepairRmaRuntime(state, { correlationId });
      runtime.setActorContext(user.userId, user.appMetadata.role);
      runtime.setTimelineNote(
        'Cita registrada por el cliente desde portal web. Pendiente evidencia fotográfica en mostrador.',
        'customer'
      );

      const created = await runtime.module.intakeService.createAppointmentDraft({
        customerId: user.userId,
        deviceType: input.deviceType,
        deviceModel: input.deviceModel,
        reportedIssue: input.reportedIssue,
        capturedSerials: input.capturedSerials,
        correlationId,
      });

      const webTicket = state.repairTickets.find((t) => t.id === created.id);
      if (!webTicket) {
        throw new DomainError('CONFLICT', 'No se pudo persistir cita en taller', 500);
      }
      webTicket.customerAlias = user.displayName;
      return structuredClone(webTicket);
    });
  },

  /**
   * R-REP-02 & R-REP-05: Cliente aprueba o rechaza cotización con OTP de 6 dígitos
   * delegando en @repo/repair-rma.
   */
  async approveRepairQuote(
    ticketId: string,
    payload: ApproveRepairQuoteRequest,
    user: SessionUser,
    correlationId: string
  ): Promise<RepairTicketDTO> {
    return withStoreLock(async (state) => {
      const ticket = state.repairTickets.find((t) => t.id === ticketId);
      if (!ticket) {
        throw new DomainError('NOT_FOUND', 'Ticket de reparación no encontrado', 404);
      }

      const isStaff = user.appMetadata.role !== 'customer' && user.aal === 'aal2';
      if (!isStaff && ticket.customerId !== user.userId) {
        throw new DomainError('FORBIDDEN', 'Solo el titular del equipo puede aprobar la cotización', 403);
      }

      const runtime = createWebRepairRmaRuntime(state, { correlationId });
      runtime.setActorContext(user.userId, user.appMetadata.role);
      const quote = ticket.quotes.find((q) => q.id === payload.quoteId);
      const versionLabel = quote ? `v${quote.version}` : '';
      runtime.setTimelineNote(
        payload.decision === 'REJECT'
          ? `Cotización ${versionLabel} rechazada mediante verificación OTP por el cliente.`
          : `Cotización ${versionLabel} aprobada con verificación OTP (${payload.otpCode.slice(0, 2)}****).`,
        'customer'
      );

      await runtime.module.approveRepairQuoteByCustomer(
        ticketId,
        payload.quoteId,
        payload.otpCode,
        payload.decision,
        correlationId
      );

      const updated = state.repairTickets.find((t) => t.id === ticketId);
      if (!updated) {
        throw new DomainError('NOT_FOUND', 'Ticket de reparación no encontrado', 404);
      }
      return structuredClone(updated);
    });
  },

  async listRmaClaims(actor: SessionUser | null): Promise<RmaClaimDTO[]> {
    return withStoreLock((state) => {
      const isStaff = actor && actor.appMetadata.role !== 'customer' && actor.aal === 'aal2';
      if (isStaff) {
        return structuredClone(state.rmaClaims);
      }
      if (!actor) {
        return [];
      }
      const customerOrderIds = new Set(
        state.orders.filter((o) => o.customerId === actor.userId).map((o) => o.id)
      );
      const customerFoItemIds = new Set(
        state.fulfillmentOrders
          .filter((fo) => customerOrderIds.has(fo.orderId))
          .flatMap((fo) => fo.items.map((i) => i.id))
      );
      const customerTicketIds = new Set(
        state.repairTickets.filter((t) => t.customerId === actor.userId).map((t) => t.id)
      );

      return structuredClone(
        state.rmaClaims.filter(
          (r) =>
            (r.repairTicketId !== null && customerTicketIds.has(r.repairTicketId)) ||
            (r.fulfillmentItemId !== null && customerFoItemIds.has(r.fulfillmentItemId))
        )
      );
    });
  },

  async openRmaClaim(
    input: OpenRmaClaimRequest,
    actor: SessionUser,
    correlationId: string
  ): Promise<RmaClaimDTO> {
    return withStoreLock(async (state) => {
      const isStaff = actor.appMetadata.role !== 'customer' && actor.aal === 'aal2';
      if (!isStaff) {
        if (input.repairTicketId) {
          const ticket = state.repairTickets.find((t) => t.id === input.repairTicketId);
          if (!ticket || ticket.customerId !== actor.userId) {
            throw new DomainError('FORBIDDEN', 'No puedes abrir RMA sobre un ticket ajeno (R-SEC-02)', 403);
          }
        }
        if (input.fulfillmentItemId) {
          const fo = state.fulfillmentOrders.find((f) =>
            f.items.some((i) => i.id === input.fulfillmentItemId)
          );
          const order = fo ? state.orders.find((o) => o.id === fo.orderId) : null;
          if (!order || order.customerId !== actor.userId) {
            throw new DomainError('FORBIDDEN', 'No puedes abrir RMA sobre un envío ajeno (R-SEC-02)', 403);
          }
        }
      }

      const runtime = createWebRepairRmaRuntime(state, { correlationId });
      runtime.setActorContext(actor.userId, actor.appMetadata.role);

      const created = await runtime.module.openRmaClaim({
        fulfillmentItemId: input.fulfillmentItemId,
        repairTicketId: input.repairTicketId,
        serialNumber: input.serialNumber,
        claimScope: input.claimScope,
        reason: input.reason,
        correlationId,
      });

      const stored = state.rmaClaims.find((r) => r.id === created.id);
      return structuredClone(stored ?? created);
    });
  },

  // ============================================================================
  // OPERACIONES DE ADMIN / STAFF (Protegidas por requireStaffWithMFA)
  // ============================================================================

  async listAdminOrders(): Promise<{
    orders: OrderStatusDTO[];
    fulfillments: FulfillmentStatusDTO[];
    dlqJobs: DeadLetterJobRecord[];
    ledgerEntries: LedgerEntryDTO[];
    auditLogs: AuditLogEntry[];
  }> {
    return withStoreLock((state) => ({
      orders: structuredClone(state.orders),
      fulfillments: structuredClone(state.fulfillmentOrders),
      dlqJobs: structuredClone(state.dlqJobs),
      ledgerEntries: structuredClone(state.ledgerEntries.slice(0, 30)),
      auditLogs: structuredClone(state.auditLogs.slice(0, 30)),
    }));
  },

  async reviewFraudOrder(
    orderId: string,
    decision: 'APPROVE' | 'REJECT',
    staff: SessionUser,
    correlationId: string
  ): Promise<OrderStatusDTO> {
    return withStoreLock((state) => {
      const order = state.orders.find((o) => o.id === orderId);
      if (!order) {
        throw new DomainError('NOT_FOUND', 'Orden no encontrada', 404);
      }

      const now = new Date().toISOString();
      const subs = state.fulfillmentOrders.filter((f) => f.orderId === order.id);

      if (decision === 'APPROVE') {
        assertValidOrderTransition(order.status, 'FULFILLMENT_IN_PROGRESS');
        order.status = 'FULFILLMENT_IN_PROGRESS';
        order.paymentStatus = 'captured';
        order.updatedAt = now;

        for (const sub of subs) {
          if (sub.status === 'PENDING_ROUTING') {
            if (sub.sourceType === 'DROPSHIP_SUPPLIER') {
              assertValidFulfillmentTransition(sub.status, 'QUEUED_FOR_SUPPLIER');
              sub.status = 'QUEUED_FOR_SUPPLIER';
              assertValidFulfillmentTransition(sub.status, 'SUPPLIER_ACCEPTED');
              sub.status = 'SUPPLIER_ACCEPTED';
              sub.supplierOrderFolio = `W01-${String(sub.supplierNumericRef ?? 10051).padStart(6, '0')}`;
              sub.carrier = 'Estafeta / CT Logística';
              sub.trackingNumber = `CT${sub.supplierNumericRef ?? 10051}MX`;
              sub.etaLabel = '2 días hábiles';
            } else {
              assertValidFulfillmentTransition(sub.status, 'PICKING_LOCAL');
              sub.status = 'PICKING_LOCAL';
            }
            sub.updatedAt = now;
          }
        }
      } else {
        assertValidOrderTransition(order.status, 'CANCELLED_REFUNDED');
        order.status = 'CANCELLED_REFUNDED';
        order.paymentStatus = 'refunded';
        order.updatedAt = now;

        for (const res of state.reservations) {
          if (res.orderId === order.id && res.status !== 'EXPIRED') {
            res.status = 'EXPIRED';
            if (res.source === 'LOCAL') {
              const prod = state.products.find((p) => p.id === res.productId);
              if (prod) {
                prod.localStockOnHand += res.quantity;
                recomputeProductAvailability(prod, state.suppliers, state.runtimeFlags);
                publishCatalogDelta(prod);
              }
            }
          }
        }
      }

      appendAuditLog(state, {
        actorId: staff.userId,
        actorRole: staff.appMetadata.role,
        action: `FRAUD_REVIEW_${decision}`,
        entityType: 'order',
        entityId: order.id,
        summary: `Staff ${staff.displayName} ejecutó ${decision} sobre orden ${order.orderNumber} (score ${order.fraudRiskScore}).`,
        correlationId,
      });

      publishOrderDelta(order, subs);
      return structuredClone(order);
    });
  },

  async advanceFulfillmentOrder(
    fulfillmentId: string,
    nextStatus: FulfillmentStatus,
    staff: SessionUser,
    correlationId: string
  ): Promise<FulfillmentStatusDTO> {
    return withStoreLock((state) => {
      const sub = state.fulfillmentOrders.find((f) => f.id === fulfillmentId);
      if (!sub) {
        throw new DomainError('NOT_FOUND', 'Sub-orden no encontrada', 404);
      }

      assertValidFulfillmentTransition(sub.status, nextStatus);
      const now = new Date().toISOString();
      sub.status = nextStatus;
      if (nextStatus === 'READY_FOR_PICKUP_OR_COURIER' && !sub.trackingNumber) {
        sub.carrier = 'Entrega Tienda / Mensajería Local';
        sub.trackingNumber = `LOC-${sub.id.slice(-5).toUpperCase()}`;
      }
      if (nextStatus === 'IN_TRANSIT' && !sub.trackingNumber) {
        sub.carrier = 'Estafeta Express';
        sub.trackingNumber = `EST${Date.now().toString().slice(-8)}`;
      }
      sub.updatedAt = now;

      const order = state.orders.find((o) => o.id === sub.orderId);
      if (order) {
        const siblings = state.fulfillmentOrders.filter((f) => f.orderId === order.id);
        const allDelivered = siblings.every((f) => f.status === 'DELIVERED');
        const someShipped = siblings.some((f) =>
          ['READY_FOR_PICKUP_OR_COURIER', 'IN_TRANSIT', 'DELIVERED'].includes(f.status)
        );
        if (allDelivered && order.status !== 'COMPLETED') {
          order.status = 'COMPLETED';
        } else if (someShipped && order.status === 'FULFILLMENT_IN_PROGRESS') {
          order.status = 'PARTIALLY_FULFILLED';
        }
        order.updatedAt = now;
        publishOrderDelta(order, siblings);
      }

      appendAuditLog(state, {
        actorId: staff.userId,
        actorRole: staff.appMetadata.role,
        action: 'FULFILLMENT_STATUS_ADVANCED',
        entityType: 'fulfillment_order',
        entityId: sub.id,
        summary: `Sub-orden ${sub.id} pasó a ${nextStatus}.`,
        correlationId,
      });

      return structuredClone(sub);
    });
  },

  async replayDlqJob(
    dlqId: string,
    staff: SessionUser,
    correlationId: string
  ): Promise<DeadLetterJobRecord> {
    return withStoreLock(async (state) => {
      const job = state.dlqJobs.find((j) => j.id === dlqId);
      if (!job) {
        throw new DomainError('NOT_FOUND', 'Trabajo DLQ no encontrado', 404);
      }

      const replayed = await replayDlqViaQueueModule(
        dlqId,
        staff.userId,
        correlationId,
        state.dlqJobs
      );

      job.status = 'REPLAYED';
      job.replayedAt = replayed.replayedAt ?? new Date().toISOString();
      job.attempts += 1;

      appendAuditLog(state, {
        actorId: staff.userId,
        actorRole: staff.appMetadata.role,
        action: 'DLQ_JOB_REPLAYED',
        entityType: 'dead_letter_job',
        entityId: job.id,
        summary: `DLQ ${job.id} (${job.referenceId}) re-encolado manualmente tras recuperación de ${job.supplierCode}.`,
        correlationId,
      });

      return structuredClone(job);
    });
  },

  async checkInRepairDevice(
    input: {
      ticketId: string;
      photosCount: number;
      serials: string[];
      technicianName: string;
    },
    staff: SessionUser,
    correlationId: string
  ): Promise<RepairTicketDTO> {
    return withStoreLock(async (state) => {
      const ticket = state.repairTickets.find((t) => t.id === input.ticketId);
      if (!ticket) {
        throw new DomainError('NOT_FOUND', 'Ticket no encontrado', 404);
      }

      const now = new Date().toISOString();
      const photos = Array.from({ length: input.photosCount }, (_, idx) => ({
        id: `med_${crypto.randomUUID().slice(0, 6)}`,
        storagePath: `sandbox/intake/${ticket.id}_${idx + 1}.jpg`,
        label: `Evidencia fotográfica ingreso #${idx + 1}`,
        sha256Hash: crypto
          .createHash('sha256')
          .update(`${ticket.id}:${idx}:${now}`)
          .digest('hex'),
        capturedAt: now,
      }));

      const runtime = createWebRepairRmaRuntime(state, { correlationId });
      runtime.setActorContext(staff.userId, staff.appMetadata.role);
      runtime.setTimelineNote(
        `Check-in completado con ${input.photosCount} fotos firmadas por ${staff.displayName}.`,
        staff.appMetadata.role
      );

      await runtime.module.checkInRepairDevice({
        ticketId: ticket.id,
        customerId: ticket.customerId,
        deviceType: ticket.deviceType,
        deviceModel: ticket.deviceModel,
        reportedIssue: ticket.reportedIssue,
        capturedSerials: input.serials.length > 0 ? input.serials : ticket.capturedSerials,
        checklist: [
          { item: 'Chasis y pantalla inspeccionados en recepción', passed: true },
          { item: 'Fotografías con hash SHA-256 archivadas', passed: true },
        ],
        photos,
        correlationId,
      });

      const updated = state.repairTickets.find((t) => t.id === ticket.id)!;
      updated.assignedTechnician = input.technicianName;
      return structuredClone(updated);
    });
  },

  async createRepairQuote(
    input: {
      ticketId: string;
      lines: Array<{
        lineType: RepairQuoteLineType;
        description: string;
        productId?: string | null;
        unitPriceCents: number;
      }>;
    },
    staff: SessionUser,
    correlationId: string
  ): Promise<{ ticket: RepairTicketDTO; generatedOtp: string }> {
    return withStoreLock(async (state) => {
      const ticket = state.repairTickets.find((t) => t.id === input.ticketId);
      if (!ticket) {
        throw new DomainError('NOT_FOUND', 'Ticket no encontrado', 404);
      }

      const runtime = createWebRepairRmaRuntime(state, { correlationId });
      runtime.setActorContext(staff.userId, staff.appMetadata.role);

      if (ticket.status === 'CHECKED_IN') {
        runtime.setTimelineNote(
          `Diagnóstico iniciado por ${staff.displayName}.`,
          staff.appMetadata.role
        );
        await runtime.module.intakeService.assignTechnicianAndStartDiagnosis(
          ticket.id,
          staff.displayName,
          correlationId
        );
      }

      runtime.setTimelineNote(
        `Cotización emitida (${input.lines.length} conceptos). Esperando aprobación OTP del cliente.`,
        staff.appMetadata.role
      );

      const quoteRes = await runtime.module.createRepairQuote(
        ticket.id,
        input.lines.map((l) => ({
          lineType: l.lineType,
          description: l.description,
          productId: l.productId ?? null,
          quantity: 1,
          unitPriceCents: toMoneyCents(l.unitPriceCents),
          taxBps: 1600,
          warrantyDays: l.lineType === 'LABOR' ? 90 : 365,
        })),
        staff.displayName,
        correlationId
      );

      state.repairOtpCodes[ticket.id] = quoteRes.approvalOtpToken;
      const updated = state.repairTickets.find((t) => t.id === ticket.id)!;
      return { ticket: structuredClone(updated), generatedOtp: quoteRes.approvalOtpToken };
    });
  },

  async advanceRepairTicket(
    input: {
      ticketId: string;
      nextStatus: RepairStatus;
      note: string;
      qaNotes?: string;
    },
    staff: SessionUser,
    correlationId: string
  ): Promise<RepairTicketDTO> {
    return withStoreLock(async (state) => {
      const ticket = state.repairTickets.find((t) => t.id === input.ticketId);
      if (!ticket) {
        throw new DomainError('NOT_FOUND', 'Ticket no encontrado', 404);
      }

      const runtime = createWebRepairRmaRuntime(state, { correlationId });
      runtime.setActorContext(staff.userId, staff.appMetadata.role);
      const safeNote = sanitizeExternalSupplierHtml(
        input.note || `Actualizado a ${input.nextStatus} en taller.`
      );

      if (input.nextStatus === 'DIAGNOSING') {
        runtime.setTimelineNote(safeNote, staff.appMetadata.role);
        await runtime.module.intakeService.assignTechnicianAndStartDiagnosis(
          ticket.id,
          staff.displayName,
          correlationId
        );
      } else if (input.nextStatus === 'REPAIR_IN_PROGRESS') {
        runtime.setTimelineNote(safeNote, staff.appMetadata.role);
        await runtime.module.intakeService.startRepairInProgress(
          ticket.id,
          staff.displayName,
          correlationId
        );
      } else {
        // Transición genérica validada por state-machine de dominio
        assertValidRepairTransition(ticket.status, input.nextStatus);
        const now = new Date().toISOString();
        ticket.status = input.nextStatus;
        if (input.qaNotes) {
          ticket.qaNotes = sanitizeExternalSupplierHtml(input.qaNotes);
        }
        ticket.updatedAt = now;
        ticket.timeline.push({
          status: input.nextStatus,
          note: safeNote,
          at: now,
          actorRole: staff.appMetadata.role,
        });

        appendAuditLog(state, {
          actorId: staff.userId,
          actorRole: staff.appMetadata.role,
          action: 'REPAIR_STATUS_ADVANCED',
          entityType: 'repair_ticket',
          entityId: ticket.id,
          summary: `${ticket.trackingCode} -> ${input.nextStatus}`,
          correlationId,
        });

        publishRepairDelta(ticket);
      }

      const updated = state.repairTickets.find((t) => t.id === ticket.id)!;
      return structuredClone(updated);
    });
  },

  async recordRepairQaStressTest(
    input: {
      ticketId: string;
      qa: QaStressTestInput;
    },
    staff: SessionUser,
    correlationId: string
  ): Promise<RepairTicketDTO> {
    return withStoreLock(async (state) => {
      const runtime = createWebRepairRmaRuntime(state, { correlationId });
      runtime.setActorContext(staff.userId, staff.appMetadata.role);
      runtime.setTimelineNote(
        input.qa.passed && input.qa.voltageRailsStable
          ? `QA Stress Test (${input.qa.stressTestMinutes} min) APROBADO: CPU ${input.qa.maxCpuTempCelsius}°C.`
          : `QA Stress Test FALLIDO (${input.qa.maxCpuTempCelsius}°C); regresa a banco de reparación.`,
        staff.appMetadata.role
      );

      await runtime.module.intakeService.recordQaStressTesting(
        input.ticketId,
        {
          ...input.qa,
          technicianId: staff.displayName,
        },
        correlationId
      );

      const updated = state.repairTickets.find((t) => t.id === input.ticketId);
      if (!updated) {
        throw new DomainError('NOT_FOUND', 'Ticket no encontrado', 404);
      }
      return structuredClone(updated);
    });
  },

  async settleRepairPayment(
    ticketId: string,
    staff: SessionUser,
    correlationId: string
  ): Promise<RepairTicketDTO> {
    return withStoreLock(async (state) => {
      const runtime = createWebRepairRmaRuntime(state, { correlationId });
      runtime.setActorContext(staff.userId, staff.appMetadata.role);
      await runtime.module.intakeService.markRepairPaymentSettled(
        ticketId,
        staff.userId,
        correlationId
      );
      const updated = state.repairTickets.find((t) => t.id === ticketId);
      if (!updated) {
        throw new DomainError('NOT_FOUND', 'Ticket no encontrado', 404);
      }
      updated.timeline.push({
        status: updated.status,
        note: `Pago liquidado y cotización bloqueada (Error Mortal #10) por ${staff.displayName}.`,
        at: updated.updatedAt,
        actorRole: staff.appMetadata.role,
      });
      return structuredClone(updated);
    });
  },

  async deliverRepairDevice(
    input: { ticketId: string; deliverySignatureHash: string },
    staff: SessionUser,
    correlationId: string
  ): Promise<RepairTicketDTO> {
    return withStoreLock(async (state) => {
      const runtime = createWebRepairRmaRuntime(state, { correlationId });
      runtime.setActorContext(staff.userId, staff.appMetadata.role);
      runtime.setTimelineNote(
        `Equipo entregado con acta firmada (${input.deliverySignatureHash.slice(0, 12)}...). Garantía activa.`,
        staff.appMetadata.role
      );
      await runtime.module.intakeService.deliverRepairedDevice(
        input.ticketId,
        input.deliverySignatureHash,
        staff.userId,
        correlationId
      );
      const updated = state.repairTickets.find((t) => t.id === input.ticketId);
      if (!updated) {
        throw new DomainError('NOT_FOUND', 'Ticket no encontrado', 404);
      }
      return structuredClone(updated);
    });
  },

  async registerDispatchedSerials(
    input: RegisterSerialsInput,
    staff: SessionUser,
    correlationId: string
  ): Promise<{ registeredCount: number }> {
    return withStoreLock(async (state) => {
      const runtime = createWebRepairRmaRuntime(state, { correlationId });
      runtime.setActorContext(staff.userId, staff.appMetadata.role);

      const fo = state.fulfillmentOrders.find((f) =>
        f.items.some((i) => i.id === input.fulfillmentItemId)
      );
      const foItem = fo?.items.find((i) => i.id === input.fulfillmentItemId);

      await runtime.module.registerDispatchedSerials(
        input.fulfillmentItemId,
        input.serialNumbers,
        staff.userId,
        {
          repairTicketId: input.repairTicketId ?? fo?.linkedRepairTicketId ?? null,
          masterProductId: input.masterProductId ?? foItem?.productId ?? null,
          sourceType:
            input.sourceType ??
            (fo?.sourceType === 'DROPSHIP_SUPPLIER' ? 'DROPSHIP' : 'LOCAL'),
          supplierId: fo?.supplierCode === 'CT_INTERNACIONAL' ? 'ct_online' : null,
          supplierOrderId: fo?.supplierOrderFolio ?? null,
          supplierSku: foItem?.supplierSkuSnapshot ?? null,
          warrantyDays: input.warrantyDays,
          correlationId,
        }
      );

      return { registeredCount: input.serialNumbers.length };
    });
  },

  async advanceRmaClaim(
    input: { rmaId: string; nextStatus: RmaStatus; resolutionNotes?: string },
    staff: SessionUser,
    correlationId: string
  ): Promise<RmaClaimDTO> {
    return withStoreLock(async (state) => {
      const runtime = createWebRepairRmaRuntime(state, { correlationId });
      runtime.setActorContext(staff.userId, staff.appMetadata.role);
      await runtime.module.rmaService.advanceRmaStatus(
        input.rmaId,
        input.nextStatus,
        staff.userId,
        input.resolutionNotes,
        correlationId
      );
      const updated = state.rmaClaims.find((r) => r.id === input.rmaId);
      if (!updated) {
        throw new DomainError('NOT_FOUND', 'Caso RMA no encontrado', 404);
      }
      return structuredClone(updated);
    });
  },

  async listWorkshopFulfillmentItems(): Promise<
    Array<{
      fulfillmentItemId: string;
      fulfillmentOrderId: string;
      productName: string;
      sourceType: string;
      serialNumbers: string[];
    }>
  > {
    return withStoreLock((state) =>
      state.fulfillmentOrders.flatMap((fo) =>
        fo.items.map((item) => ({
          fulfillmentItemId: item.id,
          fulfillmentOrderId: fo.id,
          productName: item.productName,
          sourceType: fo.sourceType,
          serialNumbers: [...item.serialNumbers],
        }))
      )
    );
  },

  async getRepairOtpDebugForStaff(ticketId: string): Promise<string | null> {
    return withStoreLock((state) => state.repairOtpCodes[ticketId] ?? null);
  },

  async listSuppliersAndFlags(): Promise<{
    suppliers: SupplierHealthRecord[];
    runtimeFlags: SystemRuntimeFlags;
    rmaClaims: RmaClaimDTO[];
  }> {
    return withStoreLock((state) => ({
      suppliers: structuredClone(state.suppliers),
      runtimeFlags: structuredClone(state.runtimeFlags),
      rmaClaims: structuredClone(state.rmaClaims),
    }));
  },

  async updateSupplierOrRuntimeFlags(
    patch: {
      dropshippingEnabled?: boolean;
      simulateSupplierOutage?: boolean;
      simulatePriceSpikePct?: number;
      minMarginBps?: number;
      defaultSafetyBuffer?: number;
      toggleSupplierCode?: 'CT_INTERNACIONAL' | 'CVA_BACKUP';
      supplierKillSwitch?: boolean;
      supplierCircuitOpen?: boolean;
    },
    staff: SessionUser,
    correlationId: string
  ): Promise<{ suppliers: SupplierHealthRecord[]; runtimeFlags: SystemRuntimeFlags }> {
    return withStoreLock(async (state) => {
      await syncKillSwitchFlagsToQueueModule(patch, staff.userId, correlationId);
      if (typeof patch.dropshippingEnabled === 'boolean') {
        state.runtimeFlags.dropshippingEnabled = patch.dropshippingEnabled;
      }
      if (typeof patch.simulateSupplierOutage === 'boolean') {
        state.runtimeFlags.simulateSupplierOutage = patch.simulateSupplierOutage;
      }
      if (typeof patch.simulatePriceSpikePct === 'number') {
        state.runtimeFlags.simulatePriceSpikePct = Math.max(0, Math.min(100, patch.simulatePriceSpikePct));
      }
      if (typeof patch.minMarginBps === 'number') {
        state.runtimeFlags.minMarginBps = Math.max(100, Math.min(4000, patch.minMarginBps));
      }
      if (typeof patch.defaultSafetyBuffer === 'number') {
        state.runtimeFlags.defaultSafetyBuffer = Math.max(0, Math.min(10, patch.defaultSafetyBuffer));
      }

      if (patch.toggleSupplierCode) {
        const sup = state.suppliers.find((s) => s.supplierCode === patch.toggleSupplierCode);
        if (sup) {
          if (typeof patch.supplierKillSwitch === 'boolean') {
            sup.killSwitchActive = patch.supplierKillSwitch;
          }
          if (typeof patch.supplierCircuitOpen === 'boolean') {
            sup.circuitOpen = patch.supplierCircuitOpen;
          }
          sup.lastSyncAt = new Date().toISOString();
        }
      }

      let publishedDeltaCount = 0;
      for (const p of state.products) {
        recomputeProductAvailability(p, state.suppliers, state.runtimeFlags);
        if (publishedDeltaCount < 60) {
          publishCatalogDelta(p);
          publishedDeltaCount += 1;
        }
      }

      appendAuditLog(
        state,
        {
          actorId: staff.userId,
          actorRole: staff.appMetadata.role,
          action: 'RUNTIME_FLAGS_OR_KILL_SWITCH_UPDATED',
          entityType: 'system_runtime_flags',
          entityId: patch.toggleSupplierCode ?? 'global',
          summary: `Actualización Kill-Switch/Flags por ${staff.displayName}: ${JSON.stringify(patch)}`,
          correlationId,
        },
        { afterState: patch as Record<string, unknown> }
      );

      return {
        suppliers: structuredClone(state.suppliers),
        runtimeFlags: structuredClone(state.runtimeFlags),
      };
    });
  },

  async adjustLocalStock(
    productId: string,
    delta: number,
    staff: SessionUser,
    correlationId: string
  ): Promise<MasterProductDTO> {
    return withStoreLock((state) => {
      const prod = state.products.find((p) => p.id === productId);
      if (!prod) {
        throw new DomainError('NOT_FOUND', 'Producto no encontrado', 404);
      }

      const nextOnHand = prod.localStockOnHand + delta;
      if (nextOnHand < prod.localStockReserved) {
        throw new DomainError(
          'CONFLICT',
          `R-DB-02: stock_on_hand (${nextOnHand}) no puede ser menor a stock_reserved (${prod.localStockReserved}).`,
          409
        );
      }

      prod.localStockOnHand = nextOnHand;
      recomputeProductAvailability(prod, state.suppliers, state.runtimeFlags);
      publishCatalogDelta(prod);

      appendAuditLog(state, {
        actorId: staff.userId,
        actorRole: staff.appMetadata.role,
        action: 'LOCAL_INVENTORY_ADJUSTED',
        entityType: 'local_inventory',
        entityId: prod.id,
        summary: `Stock local de ${prod.name} ajustado (${delta >= 0 ? `+${delta}` : delta}) -> ${prod.localStockOnHand} físicos.`,
        correlationId,
      });

      return structuredClone(prod);
    });
  },

  async getObservabilitySnapshot(): Promise<WebObservabilitySnapshot> {
    return withStoreLock((state) => readWebObservabilitySnapshot(state));
  },

  async runDailyReconciliation(
    input: {
      targetDateISO: string;
      currency?: 'MXN' | 'USD';
      injectDiscrepancyCents?: number;
    },
    staff: SessionUser,
    correlationId: string
  ) {
    return withStoreLock(async (state) => {
      const report = await executeWebDailyReconciliation(state, {
        ...input,
        correlationId,
      });
      appendAuditLog(state, {
        actorId: staff.userId,
        actorRole: staff.appMetadata.role,
        action: 'DAILY_FINANCIAL_RECONCILIATION_RUN',
        entityType: 'financial_reconciliation_report',
        entityId: report.id,
        summary: `Conciliación ${report.targetDateISO}: ${report.status} (discrepancia=${report.discrepancyCents} centavos).`,
        correlationId,
      });
      return report;
    });
  },

  async evaluateSupplierHealth(
    input: { simulateCtStockRejections?: boolean },
    staff: SessionUser,
    correlationId: string
  ) {
    return withStoreLock(async (state) => {
      const report = await executeWebSupplierHealthEvaluation(state, {
        ...input,
        correlationId,
      });
      for (const s of report.suppliers) {
        if (s.actionTaken !== 'NONE') {
          appendAuditLog(state, {
            actorId: staff.userId,
            actorRole: staff.appMetadata.role,
            action: `SUPPLIER_HEALTH_${s.actionTaken}`,
            entityType: 'supplier_health',
            entityId: s.supplierCode,
            summary: `${s.supplierCode}: ${s.actionTaken} (${s.reason ?? 'SLA'})`,
            correlationId,
          });
        }
      }
      return report;
    });
  },

  async acknowledgeObservabilityAlert(
    alertId: string,
    staff: SessionUser,
    correlationId: string
  ) {
    return withStoreLock(async (state) => {
      const updated = await acknowledgeWebObservabilityAlert(alertId, staff.userId);
      if (!updated) {
        throw new DomainError('NOT_FOUND', `Alerta ${alertId} no encontrada`, 404);
      }
      appendAuditLog(state, {
        actorId: staff.userId,
        actorRole: staff.appMetadata.role,
        action: 'OBSERVABILITY_ALERT_ACKNOWLEDGED',
        entityType: 'observability_alert',
        entityId: alertId,
        summary: `Alerta ${updated.title} confirmada por ${staff.displayName}.`,
        correlationId,
      });
      return updated;
    });
  },

  async emitTestRedactedLog(
    input: { sampleEmail: string; samplePhone: string; sampleSecretToken?: string },
    staff: SessionUser,
    correlationId: string
  ) {
    return emitWebRedactedTestLog({
      ...input,
      correlationId,
      actorId: staff.userId,
    });
  },

  // ============================================================================
  // MÓDULO 9 — Fiscalidad, Impuestos Dinámicos y Facturación CFDI 4.0
  // ============================================================================

  async calculateTaxes(
    lines: TaxableLineInput[],
    destinationAddress: TaxDestinationAddress,
    options?: { priceIncludesTax?: boolean; enableMxBorderStimulus?: boolean }
  ): Promise<TaxCalculationDTO> {
    return calculateWebOrderTaxes(lines, destinationAddress, options);
  },

  async listCustomerTaxProfiles(customerId: string): Promise<CustomerTaxProfileDTO[]> {
    return withStoreLock((state) => listWebCustomerTaxProfiles(state, customerId));
  },

  async upsertCustomerTaxProfile(
    input: CustomerTaxProfileInput,
    actor: SessionUser,
    correlationId: string
  ): Promise<CustomerTaxProfileDTO> {
    return withStoreLock(async (state) => {
      const isStaff = actor.appMetadata.role !== 'customer' && actor.aal === 'aal2';
      if (!isStaff && input.customerId !== actor.userId) {
        throw new DomainError(
          'FORBIDDEN',
          'No puedes modificar perfiles fiscales de otro cliente (R-SEC-02).',
          403
        );
      }
      const saved = await upsertWebCustomerTaxProfile(state, input, correlationId);
      appendAuditLog(state, {
        actorId: actor.userId,
        actorRole: actor.appMetadata.role,
        action: 'CUSTOMER_TAX_PROFILE_UPSERTED',
        entityType: 'customer_tax_profile',
        entityId: saved.id,
        summary: `Perfil fiscal ${saved.taxId} (${saved.taxRegime}) actualizado por ${actor.displayName}.`,
        correlationId,
      });
      return saved;
    });
  },

  async listOrderInvoices(
    orderId: string,
    actor: SessionUser | null
  ): Promise<{
    invoices: InvoiceArtifactDTO[];
    archivesByInvoiceId: Record<string, FiscalDocumentArchiveDTO[]>;
  }> {
    return withStoreLock(async (state) => {
      const order = state.orders.find((o) => o.id === orderId);
      if (!order) {
        throw new DomainError('NOT_FOUND', `Orden ${orderId} no encontrada`, 404);
      }
      const isStaff = Boolean(actor && actor.appMetadata.role !== 'customer' && actor.aal === 'aal2');
      if (!isStaff && (!actor || actor.userId !== order.customerId)) {
        throw new DomainError(
          'FORBIDDEN',
          'No tienes permiso para consultar comprobantes fiscales de otra cuenta (R-SEC-02).',
          403
        );
      }
      return listWebInvoicesForOrder(state, orderId);
    });
  },

  async emitOrderInvoice(
    orderId: string,
    actor: SessionUser,
    options: Omit<EmitElectronicInvoiceOptions, 'actorId' | 'actorRole'> = {}
  ): Promise<InvoiceArtifactDTO> {
    return withStoreLock(async (state) => {
      const order = state.orders.find((o) => o.id === orderId);
      if (!order) {
        throw new DomainError('NOT_FOUND', `Orden ${orderId} no encontrada`, 404);
      }
      const isStaff = actor.appMetadata.role !== 'customer' && actor.aal === 'aal2';
      if (!isStaff && actor.userId !== order.customerId) {
        throw new DomainError(
          'FORBIDDEN',
          'No tienes permiso para emitir factura sobre una orden ajena (R-SEC-02).',
          403
        );
      }

      const correlationId = options.correlationId ?? crypto.randomUUID();
      const invoice = await emitWebElectronicInvoice(state, orderId, {
        ...options,
        correlationId,
        actorId: actor.userId,
        actorRole: actor.appMetadata.role,
      });

      if (!invoice.alreadyIssued) {
        const queueMod = getWebQueueModule();
        await queueMod.outboxPublisher.publish({
          topic: 'INVOICE_REQUESTED',
          orderId,
          taxProfileId: invoice.taxProfileId ?? undefined,
          usoCfdi: invoice.receiver.usoCfdi,
          idempotencyKey: invoice.idempotencyKey,
          correlationId,
        });
        await queueMod.relayPendingOutboxEvents(10);

        appendAuditLog(state, {
          actorId: actor.userId,
          actorRole: actor.appMetadata.role,
          action: 'ELECTRONIC_INVOICE_STAMPED',
          entityType: 'fiscal_invoice',
          entityId: invoice.id,
          summary: `CFDI ${invoice.invoiceSeries}-${invoice.invoiceFolio} (${invoice.fiscalUuid}) timbrado para ${order.orderNumber} por ${invoice.grandTotalCents} centavos.`,
          correlationId,
        });
      }

      return invoice;
    });
  },

  async cancelOrderInvoice(
    input: {
      invoiceId: string;
      motive: SatCancellationMotive;
      replacementFiscalUuid?: string | null;
    },
    staff: SessionUser,
    correlationId: string
  ): Promise<InvoiceArtifactDTO> {
    return withStoreLock(async (state) => {
      const cancelled = await cancelWebElectronicInvoice(state, {
        invoiceId: input.invoiceId,
        motive: input.motive,
        replacementFiscalUuid: input.replacementFiscalUuid,
        actorId: staff.userId,
        actorRole: staff.appMetadata.role,
        correlationId,
      });
      appendAuditLog(state, {
        actorId: staff.userId,
        actorRole: staff.appMetadata.role,
        action: 'ELECTRONIC_INVOICE_CANCELLED',
        entityType: 'fiscal_invoice',
        entityId: cancelled.id,
        summary: `CFDI ${cancelled.fiscalUuid} cancelado (Motivo SAT ${input.motive}).`,
        correlationId,
      });
      return cancelled;
    });
  },

  async getTaxBillingSnapshot(): Promise<WebTaxBillingSnapshot> {
    return withStoreLock((state) => readWebTaxBillingSnapshot(state));
  },
};
