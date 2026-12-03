import crypto from 'node:crypto';
import {
  CtConnectAdapter,
  InMemoryDistributedCache,
  PostgresDropshipCatalogRepository,
  SupabaseRealtimeSignal,
  loadCtConfig,
  syncFullCtCatalog,
  type CtCatalogSyncReport,
  type CtConnectivityProbeReport,
  type DistributedCachePort,
} from '@pc-tienda/dropshipping';
import {
  resolveCtCatalogSnapshotPath,
} from '../ct-catalog-store';
import { refreshSandboxCtCatalogFromSnapshot } from '../sandbox/store';
import {
  createPostgresPoolExecutor,
  createServiceWorkerClient,
  deterministicUuid,
  insertAuditLog,
  PostgresStorefrontRepository,
  reserveInventoryAtomic,
  type PostgresPoolExecutor,
  type StorefrontCatalogProductRow,
  type StorefrontFulfillmentRow,
  type StorefrontOrderRow,
} from '@repo/db';
import { toMoneyCents as toDomainCents, validatePcBuildCompatibility } from '@repo/domain';
import {
  createObservabilityModule,
  createScopedLogger,
  type ObservabilityAlertRecord,
  type ObservabilityModule,
  type OTelSpanRecord,
  type ReconciliationReport,
  type StructuredLogEntry,
  type SupplierHealthEvaluationReport,
} from '@repo/observability';
import { PRODUCT_IMAGE_BY_ID } from '../sandbox/seed';
import { createPaymentsModule, type PaymentsModule } from '@repo/payments';
import {
  createQueueModule,
  type DeadLetterJobDTO,
  type QueueModule,
} from '@repo/queue';
import {
  createRepairRmaModule,
  PostgresRepairTicketRepository,
  PostgresRmaRepository,
  PostgresSerialRegistryRepository,
  PostgresWorkshopAssemblyRepository,
  QueueOutboxRepairAdapter,
  RealtimeContractRepairAdapter,
  SecurityOtpAdapter,
  SecurityRepairAuditAdapter,
  type RepairRmaModule,
  type RepairTicketDTO as PkgRepairTicketDTO,
  type RmaCaseDTO as PkgRmaCaseDTO,
} from '@repo/repair-rma';
import {
  assertAuthenticatedSession,
  evaluateOrderFraudRisk,
  StaffRoleSchema,
  type SessionUser,
} from '@repo/security';
import {
  createTaxBillingModule,
  listSupportedUsStateRules,
  type CancelElectronicInvoiceInput,
  type CustomerTaxProfileDTO,
  type CustomerTaxProfileInput,
  type EmitElectronicInvoiceOptions,
  type FiscalDocumentArchiveDTO,
  type InvoiceArtifactDTO,
  type SatRegimenFiscal,
  type TaxBillingModule,
  type TaxableLineInput,
  type TaxDestinationAddress,
} from '@repo/tax-billing';
import {
  DomainError,
  type AddressDTO,
  type ApproveRepairQuoteRequest,
  type CartItemInput,
  type CompatibilityReport,
  type CreateRepairAppointmentInput,
  type FulfillmentStatus,
  type FulfillmentStatusDTO,
  type LedgerEntryDTO,
  type MasterProductDTO,
  type MoneyCents,
  type OpenRmaClaimRequest,
  type OrderStatusDTO,
  type PrepareCheckoutRequest,
  type PreparedCheckoutDTO,
  type QaStressTestInput,
  type RegisterSerialsInput,
  type RepairQuoteLineType,
  type RepairStatus,
  type RepairTicketDTO,
  type RmaClaimDTO,
  type RmaStatus,
  type SignedMoneyCents,
  type SplitOrderPlanDTO,
  type VerifiedWebhookEvent,
} from '@/lib/contracts';
import type { WebObservabilitySnapshot } from '@/lib/observability-runtime';
import type { WebTaxBillingSnapshot } from '@/lib/tax-billing-runtime';

export interface LiveDeadLetterJobRecord {
  id: string;
  topic: 'ORDER_PAID_DISPATCH' | 'SUBORDER_FAILED_REFUND' | 'REPAIR_PART_REQUESTED';
  referenceId: string;
  supplierCode: string;
  attempts: number;
  lastError: string;
  status: 'PENDING_REPLAY' | 'REPLAYED';
  createdAt: string;
  replayedAt: string | null;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BORDER_POSTAL_PREFIXES = ['21', '22', '31', '32', '83', '84', '87', '88'];

function ensureUuid(rawId: string): string {
  return UUID_REGEX.test(rawId) ? rawId : deterministicUuid(`actor:${rawId}`);
}

function asWebCents(cents: number): MoneyCents {
  return Math.round(cents) as MoneyCents;
}

function categoryIconCode(category: StorefrontCatalogProductRow['category']): string {
  const icons: Record<StorefrontCatalogProductRow['category'], string> = {
    CPU: 'CPU',
    MOTHERBOARD: 'MOBO',
    RAM: 'RAM',
    GPU: 'GPU',
    STORAGE: 'NVMe',
    PSU: 'PSU',
    CASE: 'CASE',
    COOLER: 'COOL',
    MONITOR: 'MON',
    LAPTOP: 'LAP',
    PERIPHERAL: 'PERI',
    SERVICE: 'SRV',
  };
  return icons[category] ?? 'HW';
}

function mapCatalogRowToWebDto(row: StorefrontCatalogProductRow): MasterProductDTO {
  return {
    id: row.id,
    slug: row.slug,
    mpn: row.mpn,
    ean: row.ean,
    upc: row.upc,
    satCode: row.satCode,
    name: row.name,
    brand: row.brand,
    category: row.category,
    ctCategory: row.ctCategory ?? undefined,
    ctSubcategory: row.ctSubcategory ?? undefined,
    shortDescription: row.shortDescription,
    descriptionSafe: row.descriptionSafe,
    imageEmojiOrCode: categoryIconCode(row.category),
    imageUrl: row.imageUrl ?? PRODUCT_IMAGE_BY_ID[row.id],
    specs: row.specs as MasterProductDTO['specs'],
    localStockOnHand: row.localStockOnHand,
    localStockReserved: row.localStockReserved,
    localAvailableQty: row.localAvailableQty,
    dropshipAvailableQty: row.dropshipAvailableQty,
    retailPriceCents: asWebCents(row.retailPriceCents),
    floorPriceCents: asWebCents(row.floorPriceCents),
    currency: 'MXN',
    isSellable: row.isSellable,
    availabilityStatus: row.availabilityStatus,
    bestFulfillmentSource: row.bestFulfillmentSource,
    warrantyMonths: row.warrantyMonths,
    weightKg: row.weightKg,
    offers: row.offers.map((o) => ({
      ...o,
      costCents: asWebCents(o.costCents),
      estimatedShippingCents: asWebCents(o.estimatedShippingCents),
    })),
    updatedAt: row.updatedAt,
  };
}

function mapOrderRowToWebDto(row: StorefrontOrderRow): OrderStatusDTO {
  return {
    ...row,
    currency: 'MXN',
    subtotalCents: asWebCents(row.subtotalCents),
    shippingTotalCents: asWebCents(row.shippingTotalCents),
    taxTotalCents: asWebCents(row.taxTotalCents),
    totalCents: asWebCents(row.totalCents),
  };
}

function mapFulfillmentRowToWebDto(row: StorefrontFulfillmentRow): FulfillmentStatusDTO {
  return {
    ...row,
    shippingCostCents: asWebCents(row.shippingCostCents),
    items: row.items.map((it) => ({
      ...it,
      unitRetailCents: asWebCents(it.unitRetailCents),
    })),
  };
}

function mapPkgRepairToWebDto(tkt: PkgRepairTicketDTO): RepairTicketDTO {
  return {
    id: tkt.id,
    trackingCode: tkt.trackingCode,
    customerId: tkt.customerId,
    customerAlias: `Cliente ${tkt.customerId.slice(0, 8)}`,
    deviceType: tkt.deviceType,
    deviceModel: tkt.deviceModel,
    reportedIssue: tkt.reportedIssue,
    capturedSerials: tkt.capturedSerials,
    intakeChecklist: tkt.checklist,
    intakeMedia: tkt.intakeMedia.map((m, idx) => ({
      id: m.id,
      label: m.label,
      storagePath: m.storagePath,
      capturedAt: m.capturedAt,
      sha256Hash: m.sha256Hash,
      previewTone: (['slate', 'blue', 'amber', 'emerald'] as const)[idx % 4] ?? 'slate',
    })),
    status: tkt.status,
    assignedTechnician: tkt.assignedTechnicianId,
    linkedFulfillmentOrderId: tkt.linkedFulfillmentOrderId,
    approvedQuoteId: tkt.approvedQuoteId,
    approvedQuoteVersion: tkt.approvedQuoteVersion,
    paymentSettled: tkt.paymentSettled,
    deliverySignatureHash: tkt.deliverySignatureHash,
    qaResult: tkt.qaResult ?? null,
    quotes: tkt.quotes.map((q) => ({
      id: q.id,
      version: q.version,
      status: q.status,
      lines: q.lines.map((l) => ({
        id: l.id,
        lineType: l.lineType,
        description: l.description,
        productId: l.productId,
        supplierSku: l.supplierSku,
        quantity: l.quantity,
        unitPriceCents: asWebCents(l.unitPriceCents),
        taxCents: asWebCents(l.taxIncludedCents),
        lineTotalCents: asWebCents(l.lineTotalCents),
        warrantyDays: l.warrantyDays,
      })),
      partsSubtotalCents: asWebCents(q.partsSubtotalExTaxCents),
      partsLocalSubtotalCents: asWebCents(q.partsLocalSubtotalCents),
      partsDropshipSubtotalCents: asWebCents(q.partsDropshipSubtotalCents),
      laborSubtotalCents: asWebCents(q.laborSubtotalCents),
      taxTotalCents: asWebCents(q.taxIncludedTotalCents),
      totalCents: asWebCents(q.totalCents),
      currency: 'MXN',
      createdByTechnician: q.createdByTechnicianId,
      approvedAt: q.approvedAt,
      createdAt: q.createdAt,
    })),
    qaNotes: tkt.qaResult?.notes ?? null,
    timeline: [
      {
        status: tkt.status,
        note: `Estado actual en taller (${tkt.status})`,
        at: tkt.updatedAt,
        actorRole: 'technician',
      },
    ],
    createdAt: tkt.createdAt,
    updatedAt: tkt.updatedAt,
  };
}

function mapPkgRmaToWebDto(rma: PkgRmaCaseDTO): RmaClaimDTO {
  return {
    id: rma.id,
    fulfillmentItemId: rma.fulfillmentItemId,
    repairTicketId: rma.repairTicketId,
    serialNumber: rma.serialNumber,
    claimScope: rma.claimScope,
    resolutionChannel: rma.resolutionChannel,
    reason: rma.reason,
    status: rma.status,
    supplierRmaRef: rma.supplierRmaRef,
    returnCarrier: rma.returnCarrier,
    returnTrackingNumber: rma.returnTrackingNumber,
    instructions: rma.instructions,
    createdAt: rma.createdAt,
    updatedAt: rma.updatedAt,
  };
}

function mapDlqDtoToWebRecord(job: DeadLetterJobDTO): LiveDeadLetterJobRecord {
  const topic: LiveDeadLetterJobRecord['topic'] =
    job.topic === 'SUBORDER_FAILED_REFUND' || job.topic === 'REPAIR_PART_REQUESTED'
      ? job.topic
      : 'ORDER_PAID_DISPATCH';
  const payloadRef =
    (typeof job.payload['fulfillmentOrderId'] === 'string' && job.payload['fulfillmentOrderId']) ||
    (typeof job.payload['orderId'] === 'string' && job.payload['orderId']) ||
    (typeof job.payload['ticketId'] === 'string' && job.payload['ticketId']) ||
    job.id;
  const supplierCode =
    typeof job.payload['supplierId'] === 'string'
      ? job.payload['supplierId']
      : 'CT_INTERNACIONAL';

  return {
    id: job.id,
    topic,
    referenceId: payloadRef,
    supplierCode,
    attempts: job.attempts,
    lastError: job.errorMessage,
    status: job.status === 'REPLAYED' ? 'REPLAYED' : 'PENDING_REPLAY',
    createdAt: job.createdAt,
    replayedAt: job.replayedAt ?? null,
  };
}

interface LiveBackendContainer {
  db: PostgresPoolExecutor;
  storefrontRepo: PostgresStorefrontRepository;
  paymentsModule: PaymentsModule;
  queueModule: QueueModule;
  observabilityModule: ObservabilityModule;
  taxBillingModule: TaxBillingModule;
  repairRmaModule: RepairRmaModule;
  repairTicketRepo: PostgresRepairTicketRepository;
  rmaRepo: PostgresRmaRepository;
  realtimeSignal: SupabaseRealtimeSignal;
  recentLogs: StructuredLogEntry[];
  recentSpans: OTelSpanRecord[];
  lastHealthEvaluation: SupplierHealthEvaluationReport | null;
  otpDebugCache: Map<string, string>;
  ctAdapter: CtConnectAdapter | null;
}

interface LiveCatalogCacheEntry {
  rows: StorefrontCatalogProductRow[];
  dtos: MasterProductDTO[];
  dropshippingEnabled: boolean;
  expiresAtMs: number;
}

const LIVE_CATALOG_CACHE_TTL_MS = 30_000;

const globalForLive = globalThis as unknown as {
  __pcTiendaLiveContainer?: LiveBackendContainer | undefined;
  __pcTiendaLiveCatalogCache?: LiveCatalogCacheEntry | undefined;
  __pcTiendaLiveCatalogInFlight?: Promise<LiveCatalogCacheEntry> | undefined;
};

function invalidateLiveCatalogCache(): void {
  globalForLive.__pcTiendaLiveCatalogCache = undefined;
  globalForLive.__pcTiendaLiveCatalogInFlight = undefined;
}

async function getCachedCatalog(forceRefresh = false): Promise<LiveCatalogCacheEntry> {
  const cached = globalForLive.__pcTiendaLiveCatalogCache;
  const now = Date.now();
  if (!forceRefresh && cached && cached.expiresAtMs > now) {
    return cached;
  }
  if (!forceRefresh && globalForLive.__pcTiendaLiveCatalogInFlight) {
    return globalForLive.__pcTiendaLiveCatalogInFlight;
  }

  const fetchPromise = (async () => {
    const { storefrontRepo } = getLive();
    const { products, dropshippingEnabled } = await storefrontRepo.listCatalog();
    const entry: LiveCatalogCacheEntry = {
      rows: products,
      dtos: products.map(mapCatalogRowToWebDto),
      dropshippingEnabled,
      expiresAtMs: Date.now() + LIVE_CATALOG_CACHE_TTL_MS,
    };
    globalForLive.__pcTiendaLiveCatalogCache = entry;
    return entry;
  })();

  globalForLive.__pcTiendaLiveCatalogInFlight = fetchPromise;
  try {
    return await fetchPromise;
  } finally {
    if (globalForLive.__pcTiendaLiveCatalogInFlight === fetchPromise) {
      globalForLive.__pcTiendaLiveCatalogInFlight = undefined;
    }
  }
}

function createDistributedCacheForWeb(): DistributedCachePort {
  return new InMemoryDistributedCache();
}

function buildLiveContainer(): LiveBackendContainer {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new DomainError(
      'SUPPLIER_UNAVAILABLE',
      'DATABASE_URL es obligatorio en producción (SANDBOX_MODE=false).',
      500,
    );
  }

  const db = createPostgresPoolExecutor(databaseUrl);
  const storefrontRepo = new PostgresStorefrontRepository(db);
  const recentLogs: StructuredLogEntry[] = [];
  const recentSpans: OTelSpanRecord[] = [];

  const queueModule = createQueueModule({
    db,
    queuePrefix: process.env.WORKER_QUEUE_PREFIX?.trim() || 'pc-tienda',
    alertWebhookUrl: process.env.DLQ_ALERT_WEBHOOK_URL?.trim() || undefined,
    killSwitchCacheTtlMs: Number(process.env.KILL_SWITCH_CACHE_TTL_MS || 5000),
    logger: createScopedLogger(
      { correlationId: 'web-queue', module: 'web.queue' },
      { serviceName: 'pc-tienda-web' },
    ),
  });

  const emailRecipients = process.env.OBS_ALERT_EMAIL_RECIPIENTS
    ? process.env.OBS_ALERT_EMAIL_RECIPIENTS.split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;

  const observabilityModule = createObservabilityModule({
    db,
    serviceName: process.env.OTEL_SERVICE_NAME?.trim() || 'pc-tienda-web',
    otlpEndpointUrl: process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim() || undefined,
    slackWebhookUrl: process.env.OBS_ALERT_SLACK_WEBHOOK_URL?.trim() || undefined,
    discordWebhookUrl: process.env.OBS_ALERT_DISCORD_WEBHOOK_URL?.trim() || undefined,
    emailWebhookUrl: process.env.OBS_ALERT_EMAIL_WEBHOOK_URL?.trim() || undefined,
    emailRecipients,
    logTransport: {
      write(entry) {
        recentLogs.unshift(entry);
        if (recentLogs.length > 50) recentLogs.length = 50;
      },
    },
    spanExporter: {
      exportSpan(span) {
        recentSpans.unshift(span);
        if (recentSpans.length > 50) recentSpans.length = 50;
      },
    },
  });

  const taxBillingModule = createTaxBillingModule({
    db,
    emitterConfig: {
      rfc: process.env.FISCAL_EMITTER_RFC?.trim() || 'PCT260101AAA',
      legalName:
        process.env.FISCAL_EMITTER_NAME?.trim() || 'PC TIENDA Y REPARACION SA DE CV',
      taxRegime: (process.env.FISCAL_EMITTER_REGIME?.trim() || '601') as SatRegimenFiscal,
      postalCode: process.env.FISCAL_EMITTER_POSTAL_CODE?.trim() || '03100',
      invoiceSeries: process.env.FISCAL_INVOICE_SERIES?.trim() || 'A',
      retentionYears: Number(process.env.FISCAL_RETENTION_YEARS || 5),
    },
    jurisdictionPolicy: {
      enableMxBorderStimulus: process.env.TAX_ENABLE_MX_BORDER_STIMULUS !== 'false',
    },
    ...(process.env.FISCAL_PAC_ENDPOINT_URL?.trim()
      ? {
          httpPacConfig: {
            endpointUrl: process.env.FISCAL_PAC_ENDPOINT_URL.trim(),
            plainApiKey: process.env.FISCAL_PAC_API_KEY?.trim() || undefined,
          },
        }
      : {}),
  });

  const paymentsModule = createPaymentsModule({
    db,
    stripe: process.env.STRIPE_SECRET_KEY?.trim()
      ? {
          secretKey: process.env.STRIPE_SECRET_KEY.trim(),
          webhookSecret:
            process.env.STRIPE_WEBHOOK_SECRET?.trim() || 'whsec_unconfigured_stripe',
        }
      : undefined,
    mercadopago: process.env.MERCADOPAGO_ACCESS_TOKEN?.trim()
      ? {
          accessToken: process.env.MERCADOPAGO_ACCESS_TOKEN.trim(),
          webhookSecret: process.env.MERCADOPAGO_WEBHOOK_SECRET?.trim() || undefined,
        }
      : undefined,
    sandboxMode: false,
  });

  const supabaseUrl =
    process.env.SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SECRET_KEY?.trim();

  const realtimeSignal = new SupabaseRealtimeSignal({
    supabaseUrl,
    serviceRoleKey,
    logger: createScopedLogger(
      { correlationId: 'web-realtime', module: 'web.realtime' },
      { serviceName: 'pc-tienda-web' },
    ),
  });

  const ctAdapter =
    process.env.CT_EMAIL?.trim() &&
    process.env.CT_CLIENTE?.trim() &&
    process.env.CT_RFC?.trim()
      ? new CtConnectAdapter({
          config: loadCtConfig(process.env),
          cache: createDistributedCacheForWeb(),
          catalogRepo: new PostgresDropshipCatalogRepository(db),
        })
      : null;

  const repairTicketRepo = new PostgresRepairTicketRepository(db);
  const serialRepo = new PostgresSerialRegistryRepository(db);
  const rmaRepo = new PostgresRmaRepository(db);
  const assemblyRepo = new PostgresWorkshopAssemblyRepository(db);

  const repairRmaModule = createRepairRmaModule({
    ticketRepo: repairTicketRepo,
    serialRepo,
    rmaRepo,
    assemblyRepo,
    otpSecurity: new SecurityOtpAdapter({
      secret: process.env.REPAIR_OTP_SECRET?.trim() || undefined,
      sandboxMode: false,
    }),
    realtime: new RealtimeContractRepairAdapter({ db }),
    audit: new SecurityRepairAuditAdapter({ dbExecutor: db, sandboxMode: false }),
    outbox: new QueueOutboxRepairAdapter(queueModule.outboxPublisher),
    dropshipProcurement: {
      async createLinkedDropshipOrder(input) {
        const ticketRes = await db.query<{ customer_id: string }>(
          `SELECT customer_id::text AS customer_id FROM public.repair_tickets WHERE id = $1::uuid LIMIT 1`,
          [input.repairTicketId],
        );
        const customerId =
          ticketRes.rows[0]?.customer_id ?? deterministicUuid('workshop:store-customer');
        const supplierId = await storefrontRepo.getSupplierIdByCode('CT_INTERNACIONAL');
        const orderId = crypto.randomUUID();
        const foId = crypto.randomUUID();
        const totalCents = input.lines.reduce((s, l) => s + l.lineTotalCents, 0);

        await db.query(
          `INSERT INTO public.orders (
             id, customer_id, status, currency, subtotal_cents, shipping_cents, tax_cents, total_cents,
             shipping_address, correlation_id
           ) VALUES (
             $1::uuid, $2::uuid, 'FULFILLMENT_IN_PROGRESS', 'MXN', $3::bigint, 0, 0, $3::bigint,
             $4::jsonb, $5::uuid
           )`,
          [
            orderId,
            customerId,
            totalCents,
            JSON.stringify({
              recipientName: process.env.STORE_NAME || 'PC Tienda - Taller Central',
              street: process.env.STORE_STREET || 'Av. Universidad',
              exteriorNumber: process.env.STORE_EXT_NUMBER || '1200',
              neighborhood: process.env.STORE_NEIGHBORHOOD || 'Del Valle',
              city: process.env.STORE_CITY || 'Benito Juárez',
              state: process.env.STORE_STATE || 'CDMX',
              postalCode: process.env.STORE_POSTAL_CODE || '03100',
              phone: process.env.STORE_PHONE || '5512345678',
              destinationTag: input.destination,
            }),
            ensureUuid(input.correlationId),
          ],
        );

        await db.query(
          `INSERT INTO public.fulfillment_orders (
             id, order_id, fulfillment_type, supplier_id, warehouse_code, linked_repair_ticket_id, status, cost_total_cents
           ) VALUES (
             $1::uuid, $2::uuid, 'DROPSHIP_SUPPLIER', $3::uuid, '01A', $4::uuid, 'QUEUED_FOR_SUPPLIER', $5::bigint
           )`,
          [foId, orderId, supplierId, input.repairTicketId, totalCents],
        );

        for (const line of input.lines) {
          if (!line.productId || !UUID_REGEX.test(line.productId)) continue;
          await db.query(
            `INSERT INTO public.fulfillment_items (
               fulfillment_order_id, master_product_id, supplier_sku_snapshot, qty,
               unit_retail_cents, snapshot_unit_cost_cents, snapshot_currency
             ) VALUES ($1::uuid, $2::uuid, $3::text, $4::integer, $5::bigint, $5::bigint, 'MXN')`,
            [foId, line.productId, line.supplierSku ?? null, line.quantity, line.unitPriceCents],
          );
        }

        return { fulfillmentOrderId: foId };
      },
    },
    supplierRma: {
      async requestSupplierRma(input) {
        if (ctAdapter && input.supplierOrderId) {
          const ack = await ctAdapter.requestSupplierRma({
            supplierOrderId: input.supplierOrderId,
            supplierSku: input.supplierSku,
            serialNumber: input.serialNumber,
            reason: `${input.reason}: ${input.notes}`,
            correlationId: input.correlationId,
          });
          return {
            accepted: ack.accepted,
            supplierRmaId: ack.supplierRmaId,
            returnCarrier: ack.returnCarrier,
            returnTrackingNumber: ack.returnTrackingNumber,
            instructions: ack.instructions,
          };
        }
        return {
          accepted: true,
          supplierRmaId: `RMA-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
          returnCarrier: 'estafeta',
          returnTrackingNumber: `RET-${Date.now().toString().slice(-8)}`,
          instructions:
            'Presentar equipo/componente en sucursal o enviar con etiqueta de retorno adjunta y empaque antiestático.',
        };
      },
    },
  });

  return {
    db,
    storefrontRepo,
    paymentsModule,
    queueModule,
    observabilityModule,
    taxBillingModule,
    repairRmaModule,
    repairTicketRepo,
    rmaRepo,
    realtimeSignal,
    recentLogs,
    recentSpans,
    lastHealthEvaluation: null,
    otpDebugCache: new Map<string, string>(),
    ctAdapter,
  };
}

function getLive(): LiveBackendContainer {
  if (!globalForLive.__pcTiendaLiveContainer) {
    globalForLive.__pcTiendaLiveContainer = buildLiveContainer();
  }
  return globalForLive.__pcTiendaLiveContainer;
}

function computeSplitPlanFromProducts(
  allProducts: StorefrontCatalogProductRow[],
  items: CartItemInput[],
  shippingAddress: AddressDTO,
  includeAssembly: boolean,
  dropshippingEnabled: boolean,
): {
  splitPlan: SplitOrderPlanDTO;
  fulfillments: Array<{
    id: string;
    fulfillmentType: 'LOCAL_WAREHOUSE' | 'DROPSHIP_SUPPLIER' | 'LOCAL_ASSEMBLY';
    supplierCode: 'LOCAL_TIENDA' | 'CT_INTERNACIONAL' | 'CVA_BACKUP';
    warehouseCode: string;
    shippingCents: number;
    routingSnapshot: Record<string, unknown>;
    items: Array<{
      productId: string;
      supplierSkuSnapshot: string | null;
      qty: number;
      unitRetailCents: number;
      snapshotUnitCostCents: number;
      reservationSource: 'LOCAL' | 'DROPSHIP' | null;
      supplierUuid: string | null;
    }>;
  }>;
} {
  const byId = new Map(allProducts.map((p) => [p.id, p]));

  type DraftGroup = {
    groupKey: string;
    sourceType: 'LOCAL_WAREHOUSE' | 'DROPSHIP_SUPPLIER' | 'LOCAL_ASSEMBLY';
    supplierCode: 'LOCAL_TIENDA' | 'CT_INTERNACIONAL' | 'CVA_BACKUP';
    warehouseCode: string;
    warehouseLabel: string;
    shippingCostCents: number;
    etaLabel: string;
    items: Array<{
      productId: string;
      productName: string;
      mpn: string;
      quantity: number;
      unitRetailCents: number;
      lineSubtotalCents: number;
      supplierSkuSnapshot: string | null;
      snapshotUnitCostCents: number;
      reservationSource: 'LOCAL' | 'DROPSHIP' | null;
      supplierUuid: string | null;
    }>;
  };

  const groupsMap = new Map<string, DraftGroup>();
  let subtotalCents = 0;

  for (const line of items) {
    const prod = byId.get(line.productId);
    if (!prod || !prod.isSellable) {
      throw new DomainError(
        'INSUFFICIENT_STOCK',
        `Producto no disponible o sin existencia: ${prod?.name ?? line.productId}`,
        409,
      );
    }

    if (prod.category === 'SERVICE') {
      const key = 'LOCAL_ASSEMBLY:LOCAL_TIENDA:TALLER';
      const existing = groupsMap.get(key) ?? {
        groupKey: key,
        sourceType: 'LOCAL_ASSEMBLY',
        supplierCode: 'LOCAL_TIENDA',
        warehouseCode: 'TALLER',
        warehouseLabel: 'Banco de Ensamble Taller Central',
        shippingCostCents: 0,
        etaLabel: '24-48h QA Térmico + Envío asegurado',
        items: [],
      };
      const lineSub = prod.retailPriceCents * line.quantity;
      subtotalCents += lineSub;
      existing.items.push({
        productId: prod.id,
        productName: prod.name,
        mpn: prod.mpn,
        quantity: line.quantity,
        unitRetailCents: prod.retailPriceCents,
        lineSubtotalCents: lineSub,
        supplierSkuSnapshot: null,
        snapshotUnitCostCents: Math.round(prod.retailPriceCents * 0.4),
        reservationSource: null,
        supplierUuid: null,
      });
      groupsMap.set(key, existing);
      continue;
    }

    const useLocal = !includeAssembly && prod.localAvailableQty >= line.quantity;
    if (useLocal) {
      const key = 'LOCAL_WAREHOUSE:LOCAL_TIENDA:LOCAL';
      const existing = groupsMap.get(key) ?? {
        groupKey: key,
        sourceType: 'LOCAL_WAREHOUSE',
        supplierCode: 'LOCAL_TIENDA',
        warehouseCode: 'LOCAL',
        warehouseLabel: 'Bodega Tienda Local',
        shippingCostCents: 9900,
        etaLabel: 'Mismo día / 24h',
        items: [],
      };
      const lineSub = prod.retailPriceCents * line.quantity;
      subtotalCents += lineSub;
      existing.items.push({
        productId: prod.id,
        productName: prod.name,
        mpn: prod.mpn,
        quantity: line.quantity,
        unitRetailCents: prod.retailPriceCents,
        lineSubtotalCents: lineSub,
        supplierSkuSnapshot: null,
        snapshotUnitCostCents:
          prod.offers[0]?.costCents ?? Math.round(prod.retailPriceCents * 0.78),
        reservationSource: 'LOCAL',
        supplierUuid: null,
      });
      groupsMap.set(key, existing);
      continue;
    }

    if (includeAssembly && prod.localAvailableQty >= line.quantity) {
      const key = 'LOCAL_ASSEMBLY:LOCAL_TIENDA:TALLER';
      const existing = groupsMap.get(key) ?? {
        groupKey: key,
        sourceType: 'LOCAL_ASSEMBLY',
        supplierCode: 'LOCAL_TIENDA',
        warehouseCode: 'TALLER',
        warehouseLabel: 'Banco de Ensamble Taller Central',
        shippingCostCents: 19900,
        etaLabel: '48-72h con Stress Test QA',
        items: [],
      };
      const lineSub = prod.retailPriceCents * line.quantity;
      subtotalCents += lineSub;
      existing.items.push({
        productId: prod.id,
        productName: prod.name,
        mpn: prod.mpn,
        quantity: line.quantity,
        unitRetailCents: prod.retailPriceCents,
        lineSubtotalCents: lineSub,
        supplierSkuSnapshot: null,
        snapshotUnitCostCents:
          prod.offers[0]?.costCents ?? Math.round(prod.retailPriceCents * 0.78),
        reservationSource: 'LOCAL',
        supplierUuid: null,
      });
      groupsMap.set(key, existing);
      continue;
    }

    if (!dropshippingEnabled) {
      throw new DomainError(
        'KILL_SWITCH_ACTIVE',
        `Dropshipping deshabilitado temporalmente y stock local insuficiente para ${prod.name}`,
        503,
      );
    }

    const bestOffer = prod.offers.find(
      (o) => !o.isKillSwitched && !o.isCircuitOpen && o.availableStock >= line.quantity,
    );
    if (!bestOffer) {
      throw new DomainError(
        'INSUFFICIENT_STOCK',
        `Stock insuficiente en inventario local y mayoristas para ${prod.name}`,
        409,
      );
    }

    const key = `DROPSHIP_SUPPLIER:${bestOffer.supplierCode}:${bestOffer.warehouseCode}`;
    const existing = groupsMap.get(key) ?? {
      groupKey: key,
      sourceType: 'DROPSHIP_SUPPLIER',
      supplierCode: bestOffer.supplierCode,
      warehouseCode: bestOffer.warehouseCode,
      warehouseLabel: bestOffer.warehouseLabel,
      shippingCostCents: bestOffer.estimatedShippingCents,
      etaLabel: `${bestOffer.etaDays} días hábiles`,
      items: [],
    };
    const lineSub = prod.retailPriceCents * line.quantity;
    subtotalCents += lineSub;
    existing.items.push({
      productId: prod.id,
      productName: prod.name,
      mpn: prod.mpn,
      quantity: line.quantity,
      unitRetailCents: prod.retailPriceCents,
      lineSubtotalCents: lineSub,
      supplierSkuSnapshot: bestOffer.supplierSku,
      snapshotUnitCostCents: bestOffer.costCents,
      reservationSource: 'DROPSHIP',
      supplierUuid: bestOffer.supplierId,
    });
    groupsMap.set(key, existing);
  }

  if (includeAssembly && !items.some((i) => byId.get(i.productId)?.category === 'SERVICE')) {
    const srv = allProducts.find((p) => p.category === 'SERVICE' && p.isSellable);
    if (srv) {
      const key = 'LOCAL_ASSEMBLY:LOCAL_TIENDA:TALLER';
      const existing = groupsMap.get(key) ?? {
        groupKey: key,
        sourceType: 'LOCAL_ASSEMBLY',
        supplierCode: 'LOCAL_TIENDA',
        warehouseCode: 'TALLER',
        warehouseLabel: 'Banco de Ensamble Taller Central',
        shippingCostCents: 19900,
        etaLabel: '48-72h con Stress Test QA',
        items: [],
      };
      subtotalCents += srv.retailPriceCents;
      existing.items.push({
        productId: srv.id,
        productName: srv.name,
        mpn: srv.mpn,
        quantity: 1,
        unitRetailCents: srv.retailPriceCents,
        lineSubtotalCents: srv.retailPriceCents,
        supplierSkuSnapshot: null,
        snapshotUnitCostCents: Math.round(srv.retailPriceCents * 0.4),
        reservationSource: null,
        supplierUuid: null,
      });
      groupsMap.set(key, existing);
    }
  }

  const groups = Array.from(groupsMap.values());
  const shippingTotalCents = groups.reduce((acc, g) => acc + g.shippingCostCents, 0);
  const borderEnabled = process.env.TAX_ENABLE_MX_BORDER_STIMULUS !== 'false';
  const isBorderZip =
    borderEnabled &&
    BORDER_POSTAL_PREFIXES.some((prefix) => shippingAddress.postalCode.startsWith(prefix));
  const taxRate = isBorderZip ? 0.08 : 0.16;
  const taxBase = subtotalCents + shippingTotalCents;
  const taxTotalCents = Math.round((taxBase * taxRate) / (1 + taxRate));
  const grandTotalCents = taxBase;

  const splitPlan: SplitOrderPlanDTO = {
    groups: groups.map((g) => ({
      groupKey: g.groupKey,
      sourceType: g.sourceType,
      supplierCode: g.supplierCode,
      warehouseCode: g.warehouseCode,
      warehouseLabel: g.warehouseLabel,
      shippingCostCents: asWebCents(g.shippingCostCents),
      etaLabel: g.etaLabel,
      items: g.items.map((it) => ({
        productId: it.productId,
        productName: it.productName,
        mpn: it.mpn,
        quantity: it.quantity,
        unitRetailCents: asWebCents(it.unitRetailCents),
        lineSubtotalCents: asWebCents(it.lineSubtotalCents),
      })),
    })),
    subtotalCents: asWebCents(subtotalCents),
    shippingTotalCents: asWebCents(shippingTotalCents),
    taxTotalCents: asWebCents(taxTotalCents),
    grandTotalCents: asWebCents(grandTotalCents),
    currency: 'MXN',
  };

  const fulfillments = groups.map((g) => ({
    id: crypto.randomUUID(),
    fulfillmentType: g.sourceType,
    supplierCode: g.supplierCode,
    warehouseCode: g.warehouseCode,
    shippingCents: g.shippingCostCents,
    routingSnapshot: {
      groupKey: g.groupKey,
      warehouseLabel: g.warehouseLabel,
      etaLabel: g.etaLabel,
    },
    items: g.items.map((it) => ({
      productId: it.productId,
      supplierSkuSnapshot: it.supplierSkuSnapshot,
      qty: it.quantity,
      unitRetailCents: it.unitRetailCents,
      snapshotUnitCostCents: it.snapshotUnitCostCents,
      reservationSource: it.reservationSource,
      supplierUuid: it.supplierUuid,
    })),
  }));

  return { splitPlan, fulfillments };
}

function assertStaffRole(user: SessionUser): void {
  if (!StaffRoleSchema.safeParse(user.appMetadata.role).success) {
    throw new DomainError('FORBIDDEN', 'Solo personal autorizado puede acceder.', 403);
  }
}

export const liveBackend = {
  catalog: {
    async list(): Promise<{ products: MasterProductDTO[]; dropshippingEnabled: boolean }> {
      const cached = await getCachedCatalog();
      return {
        products: cached.dtos,
        dropshippingEnabled: cached.dropshippingEnabled,
      };
    },
    async getBySlug(slug: string): Promise<MasterProductDTO | null> {
      const { storefrontRepo } = getLive();
      const prod = await storefrontRepo.getProductBySlug(slug);
      return prod ? mapCatalogRowToWebDto(prod) : null;
    },
  },

  pcBuilder: {
    async validate(
      componentIds: string[],
      includeAssembly = false,
    ): Promise<{
      report: CompatibilityReport;
      components: MasterProductDTO[];
      estimatedSubtotalCents: MoneyCents;
    }> {
      const { rows: products } = await getCachedCatalog();
      const selectedRows = products.filter(
        (p) => componentIds.includes(p.id) && p.category !== 'SERVICE',
      );
      const selectedDtos = selectedRows.map(mapCatalogRowToWebDto);

      const buildInputs = selectedRows.map((p) => ({
        productId: p.id,
        name: p.name,
        category: p.category,
        specs: p.specs as MasterProductDTO['specs'],
        retailPriceCents: toDomainCents(p.retailPriceCents, 'MXN'),
      }));

      const domainReport = validatePcBuildCompatibility(buildInputs);
      const assemblyRow = includeAssembly
        ? products.find((p) => p.category === 'SERVICE') ?? null
        : null;

      const total =
        selectedRows.reduce((sum, p) => sum + p.retailPriceCents, 0) +
        (assemblyRow ? assemblyRow.retailPriceCents : 0);

      return {
        report: {
          compatible: domainReport.compatible,
          blockers: domainReport.blockers.map((b) => ({
            code: b.code,
            severity: 'BLOCKER',
            categories: b.categories,
            message: b.message,
          })),
          warnings: domainReport.warnings.map((w) => ({
            code: w.code,
            severity: 'WARNING',
            categories: w.categories,
            message: w.message,
          })),
          estimatedPeakWattage: domainReport.estimatedPeakWattage,
          recommendedPsuWattage: domainReport.recommendedPsuWattage,
        },
        components: selectedDtos,
        estimatedSubtotalCents: asWebCents(total),
      };
    },
  },

  checkout: {
    async previewSplitPlan(
      items: CartItemInput[],
      shippingAddress: AddressDTO,
      includeAssembly = false,
    ): Promise<SplitOrderPlanDTO> {
      const { rows: products, dropshippingEnabled } = await getCachedCatalog();
      return computeSplitPlanFromProducts(
        products,
        items,
        shippingAddress,
        includeAssembly,
        dropshippingEnabled,
      ).splitPlan;
    },

    async prepare(
      req: PrepareCheckoutRequest,
      user: SessionUser,
      correlationId: string,
    ): Promise<PreparedCheckoutDTO> {
      const live = getLive();
      const customerId = ensureUuid(user.userId);
      const { rows: products, dropshippingEnabled } = await getCachedCatalog(true);

      if (req.isPcBuild) {
        const validation = await liveBackend.pcBuilder.validate(
          req.items.map((i) => i.productId),
          req.includeAssembly,
        );
        if (!validation.report.compatible) {
          throw new DomainError(
            'INCOMPATIBLE_BUILD',
            validation.report.blockers.map((b) => b.message).join(' | '),
            422,
            { blockers: validation.report.blockers },
          );
        }
      }

      const { splitPlan, fulfillments } = computeSplitPlanFromProducts(
        products,
        req.items,
        req.shippingAddress,
        req.includeAssembly,
        dropshippingEnabled,
      );

      const orderId = crypto.randomUUID();
      const pastOrders = await live.storefrontRepo.listOrders(customerId);
      const fraudResult = await evaluateOrderFraudRisk({
        orderId,
        amountUsdCents: Math.max(0, Math.round(splitPlan.grandTotalCents / 20)),
        isFirstOrder: pastOrders.length === 0,
        billingSameAsShipping: req.billingSameAsShipping,
        failedCardAttemptsLast30m: 0,
        customerEmail: user.email,
        distinctAccountsSameShipping24h: 1,
      });

      const normalizedAddress: Record<string, unknown> = {
        ...req.shippingAddress,
        recipientName: req.shippingAddress.fullName,
        exteriorNumber: req.shippingAddress.extNumber,
        interiorNumber: req.shippingAddress.intNumber,
        crossStreets: req.shippingAddress.references,
        countryCode: 'MX',
      };

      const { orderNumber } = await live.storefrontRepo.createOrderAndFulfillments({
        orderId,
        customerId,
        currency: 'MXN',
        subtotalCents: splitPlan.subtotalCents,
        shippingCents: splitPlan.shippingTotalCents,
        taxCents: splitPlan.taxTotalCents,
        totalCents: splitPlan.grandTotalCents,
        fraudRiskScore: fraudResult.score,
        fraudRiskLevel: fraudResult.riskLevel,
        fraudTriggeredRules: fraudResult.triggeredRules,
        shippingAddress: normalizedAddress,
        correlationId: ensureUuid(correlationId),
        fulfillments: fulfillments.map((f) => ({
          id: f.id,
          fulfillmentType: f.fulfillmentType,
          supplierCode: f.supplierCode,
          warehouseCode: f.warehouseCode,
          shippingCents: f.shippingCents,
          routingSnapshot: f.routingSnapshot,
          items: f.items.map((it) => ({
            productId: it.productId,
            supplierSkuSnapshot: it.supplierSkuSnapshot,
            qty: it.qty,
            unitRetailCents: it.unitRetailCents,
            snapshotUnitCostCents: it.snapshotUnitCostCents,
          })),
        })),
      });

      const reservationItems = fulfillments.flatMap((f) =>
        f.items
          .filter((it) => it.reservationSource !== null)
          .map((it) => ({
            masterProductId: it.productId,
            qty: it.qty,
            sourceType: it.reservationSource as 'LOCAL' | 'DROPSHIP',
            supplierId: it.supplierUuid,
          })),
      );

      let reservationExpiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
      if (reservationItems.length > 0) {
        const reserved = await reserveInventoryAtomic(live.db, {
          orderId,
          items: reservationItems,
          ttlMinutes: 15,
        });
        reservationExpiresAt = reserved.expires_at;
      }

      if (req.paymentMethodKind === 'spei' || req.paymentMethodKind === 'oxxo') {
        await live.storefrontRepo.markOrderPaymentActionRequired(orderId);
      }

      const captureMode =
        req.paymentMethodKind === 'card' &&
        (fraudResult.action !== 'AUTO_APPROVE' || req.gateway === 'stripe')
          ? 'manual'
          : 'automatic';

      const intent = await live.paymentsModule.createPaymentIntentForOrder({
        orderId,
        userId: customerId,
        userEmail: user.email,
        gateway: req.gateway,
        paymentMethodKind: req.paymentMethodKind,
        captureMode,
        correlationId: ensureUuid(correlationId),
      });

      const offlineInstructions =
        intent.offlineInstructions &&
        (intent.offlineInstructions.kind === 'spei' || intent.offlineInstructions.kind === 'oxxo')
          ? {
              kind: intent.offlineInstructions.kind,
              referenceCode: intent.offlineInstructions.referenceCode,
              clabe: intent.offlineInstructions.clabe,
              expiresAt: intent.offlineInstructions.expiresAt,
              warning: intent.offlineInstructions.warning,
            }
          : null;

      return {
        orderId,
        orderNumber,
        paymentIntentId: intent.paymentIntentId,
        clientSecret: intent.clientSecret,
        gateway: req.gateway,
        paymentMethodKind: req.paymentMethodKind,
        captureMode,
        reservationExpiresAt,
        splitPlan,
        offlineInstructions,
      };
    },

    async processVerifiedWebhook(
      payload: VerifiedWebhookEvent,
      _correlationId: string,
    ): Promise<{
      alreadyProcessed: boolean;
      order: OrderStatusDTO;
      fulfillments: FulfillmentStatusDTO[];
      ledgerEntriesCount: number;
    }> {
      const live = getLive();
      let alreadyProcessed = false;

      if (payload.eventType === 'payment_intent.succeeded') {
        const committed = await live.paymentsModule.repository.commitPaymentWebhook({
          provider: payload.provider,
          providerEventId: payload.providerEventId,
          orderId: payload.orderId,
          amountCents: toDomainCents(payload.amountCents, 'MXN'),
          currency: 'MXN',
          rawPayload: payload as unknown as Record<string, unknown>,
        });
        alreadyProcessed = committed.alreadyProcessed;
      }
      await live.queueModule.relayPendingOutboxEvents(10).catch(() => 0);

      const hydrated = await live.storefrontRepo.getOrderWithFulfillments(payload.orderId);
      if (!hydrated) {
        throw new DomainError('NOT_FOUND', 'Orden no encontrada tras webhook', 404);
      }

      await live.realtimeSignal.emitFulfillmentStatusChange({
        orderId: hydrated.order.id,
        fulfillmentOrderId: hydrated.fulfillments[0]?.id ?? hydrated.order.id,
        status: hydrated.fulfillments[0]?.status ?? 'PENDING_ROUTING',
        trackingNumber: hydrated.fulfillments[0]?.trackingNumber ?? null,
      });

      const adminData = await live.storefrontRepo.listAdminOrdersData();
      const orderLedgerCount = adminData.ledgerEntries.filter(
        (l) => l.referenceId === payload.orderId,
      ).length;

      return {
        alreadyProcessed,
        order: mapOrderRowToWebDto(hydrated.order),
        fulfillments: hydrated.fulfillments.map(mapFulfillmentRowToWebDto),
        ledgerEntriesCount: orderLedgerCount,
      };
    },
  },

  payments: {
    async handleRawGatewayWebhook(
      gateway: 'stripe' | 'mercadopago',
      rawBody: Buffer,
      headers: Record<string, string | string[] | undefined>,
    ) {
      const live = getLive();
      const result = await live.paymentsModule.handleRawGatewayWebhook(
        gateway,
        rawBody,
        headers,
      );

      if (result.orderId) {
        const hydrated = await live.storefrontRepo.getOrderWithFulfillments(result.orderId);
        if (hydrated) {
          await live.realtimeSignal.emitFulfillmentStatusChange({
            orderId: hydrated.order.id,
            fulfillmentOrderId: hydrated.fulfillments[0]?.id ?? hydrated.order.id,
            status: hydrated.fulfillments[0]?.status ?? 'PENDING_ROUTING',
            trackingNumber: hydrated.fulfillments[0]?.trackingNumber ?? null,
          });
        }
        await live.queueModule.relayPendingOutboxEvents(10).catch(() => 0);
      }

      return result;
    },
  },

  orders: {
    async getWithFulfillments(
      orderId: string,
      user: SessionUser | null,
    ): Promise<{ order: OrderStatusDTO; fulfillments: FulfillmentStatusDTO[] } | null> {
      const live = getLive();
      const hydrated = await live.storefrontRepo.getOrderWithFulfillments(orderId);
      if (!hydrated) return null;

      if (user) {
        const isStaff = StaffRoleSchema.safeParse(user.appMetadata.role).success;
        const userUuid = ensureUuid(user.userId);
        if (!isStaff && hydrated.order.customerId !== userUuid && hydrated.order.customerId !== user.userId) {
          throw new DomainError('FORBIDDEN', 'No tienes permiso para ver esta orden.', 403);
        }
      }

      return {
        order: mapOrderRowToWebDto(hydrated.order),
        fulfillments: hydrated.fulfillments.map(mapFulfillmentRowToWebDto),
      };
    },

    async listForCustomer(userId: string): Promise<OrderStatusDTO[]> {
      const { storefrontRepo } = getLive();
      const rows = await storefrontRepo.listOrders(ensureUuid(userId));
      return rows.map(mapOrderRowToWebDto);
    },
  },

  repair: {
    async listTickets(
      user: SessionUser | null,
      trackingLookup?: string,
    ): Promise<RepairTicketDTO[]> {
      const live = getLive();
      if (trackingLookup) {
        const rows = await live.storefrontRepo.listRepairTickets({ trackingCode: trackingLookup });
        const found = await Promise.all(
          rows.map((r) => live.repairTicketRepo.getTicketById(r.id)),
        );
        return found
          .filter((t): t is PkgRepairTicketDTO => t !== null)
          .map(mapPkgRepairToWebDto);
      }
      if (!user) return [];

      const isStaff = StaffRoleSchema.safeParse(user.appMetadata.role).success;
      const rows = await live.storefrontRepo.listRepairTickets({
        includeAllForStaff: isStaff,
        customerId: isStaff ? undefined : ensureUuid(user.userId),
      });
      const tickets = await Promise.all(
        rows.map((r) => live.repairTicketRepo.getTicketById(r.id)),
      );
      return tickets
        .filter((t): t is PkgRepairTicketDTO => t !== null)
        .map(mapPkgRepairToWebDto);
    },

    async getTicket(
      ticketId: string,
      user: SessionUser | null,
    ): Promise<RepairTicketDTO | null> {
      const live = getLive();
      const byCode = await live.storefrontRepo.listRepairTickets({ trackingCode: ticketId });
      const resolvedId = byCode[0]?.id ?? (UUID_REGEX.test(ticketId) ? ticketId : null);
      if (!resolvedId) return null;

      const tkt = await live.repairTicketRepo.getTicketById(resolvedId);
      if (!tkt) return null;

      if (user) {
        const isStaff = StaffRoleSchema.safeParse(user.appMetadata.role).success;
        const actorUuid = ensureUuid(user.userId);
        if (!isStaff && tkt.customerId !== actorUuid && tkt.customerId !== user.userId) {
          throw new DomainError('FORBIDDEN', 'Ticket pertenece a otro cliente.', 403);
        }
      }
      return mapPkgRepairToWebDto(tkt);
    },

    async createAppointment(
      input: CreateRepairAppointmentInput,
      user: SessionUser,
      correlationId: string,
    ): Promise<RepairTicketDTO> {
      const authUser = assertAuthenticatedSession(user);
      const live = getLive();
      const tkt = await live.repairRmaModule.intakeService.createAppointmentDraft({
        customerId: ensureUuid(authUser.userId),
        deviceType: input.deviceType,
        deviceModel: input.deviceModel,
        reportedIssue: input.reportedIssue,
        capturedSerials: input.capturedSerials,
        correlationId: ensureUuid(correlationId),
      });
      return mapPkgRepairToWebDto(tkt);
    },

    async approveQuote(
      ticketId: string,
      input: ApproveRepairQuoteRequest,
      user: SessionUser,
      correlationId: string,
    ): Promise<RepairTicketDTO> {
      const authUser = assertAuthenticatedSession(user);
      const live = getLive();
      const current = await live.repairTicketRepo.getTicketById(ticketId);
      if (!current) {
        throw new DomainError('NOT_FOUND', 'Ticket de reparación no encontrado', 404);
      }
      if (current.customerId !== ensureUuid(authUser.userId) && current.customerId !== authUser.userId) {
        throw new DomainError('FORBIDDEN', 'Solo el titular del equipo puede aprobar cotizaciones.', 403);
      }
      await live.repairRmaModule.approveRepairQuoteByCustomer(
        ticketId,
        input.quoteId,
        input.otpCode,
        input.decision,
        ensureUuid(correlationId),
      );
      const updated = await live.repairTicketRepo.getTicketById(ticketId);
      if (!updated) {
        throw new DomainError('NOT_FOUND', 'Ticket no encontrado tras aprobar cotización', 404);
      }
      return mapPkgRepairToWebDto(updated);
    },

    async listRmaClaims(user: SessionUser | null): Promise<RmaClaimDTO[]> {
      if (!user) return [];
      const live = getLive();
      const isStaff = StaffRoleSchema.safeParse(user.appMetadata.role).success;
      const ids = await live.storefrontRepo.listRmaCaseIds(
        isStaff ? undefined : ensureUuid(user.userId),
      );
      const items = await Promise.all(ids.map((id) => live.rmaRepo.getRmaById(id)));
      return items
        .filter((r): r is PkgRmaCaseDTO => r !== null)
        .map(mapPkgRmaToWebDto);
    },

    async openRmaClaim(
      input: OpenRmaClaimRequest,
      user: SessionUser,
      correlationId: string,
    ): Promise<RmaClaimDTO> {
      assertAuthenticatedSession(user);
      const live = getLive();
      const rma = await live.repairRmaModule.openRmaClaim({
        fulfillmentItemId: input.fulfillmentItemId,
        repairTicketId: input.repairTicketId,
        serialNumber: input.serialNumber,
        claimScope: input.claimScope,
        reason: input.reason,
        correlationId: ensureUuid(correlationId),
      });
      return mapPkgRmaToWebDto(rma);
    },
  },

  admin: {
    async listOrders(): Promise<{
      orders: OrderStatusDTO[];
      fulfillments: FulfillmentStatusDTO[];
      ledgerEntries: LedgerEntryDTO[];
      dlqJobs: LiveDeadLetterJobRecord[];
      auditLogs: Array<{
        id: string;
        actorId: string;
        actorRole: string;
        action: string;
        entityType: string;
        entityId: string;
        summary: string;
        correlationId: string;
        createdAt: string;
      }>;
    }> {
      const live = getLive();
      const [data, dlqDtos] = await Promise.all([
        live.storefrontRepo.listAdminOrdersData(),
        live.queueModule.deadLetterStore.list({ limit: 50 }),
      ]);
      return {
        orders: data.orders.map(mapOrderRowToWebDto),
        fulfillments: data.fulfillments.map(mapFulfillmentRowToWebDto),
        ledgerEntries: data.ledgerEntries.map((l) => ({
          id: l.id,
          transactionId: l.transactionId,
          referenceType: l.referenceType,
          referenceId: l.referenceId,
          accountCode: l.accountCode as LedgerEntryDTO['accountCode'],
          direction: l.direction,
          amountCents: Math.trunc(l.amountCents) as SignedMoneyCents,
          currency: 'MXN',
          createdAt: l.createdAt,
        })),
        dlqJobs: dlqDtos.map(mapDlqDtoToWebRecord),
        auditLogs: data.auditLogs,
      };
    },

    async reviewFraudOrder(
      orderId: string,
      decision: 'APPROVE' | 'REJECT',
      staff: SessionUser,
      correlationId: string,
    ): Promise<OrderStatusDTO> {
      assertStaffRole(staff);
      const live = getLive();
      const row = await live.storefrontRepo.reviewFraudOrder(
        orderId,
        decision,
        ensureUuid(staff.userId),
        staff.appMetadata.role,
        ensureUuid(correlationId),
      );
      await live.queueModule.relayPendingOutboxEvents(10).catch(() => 0);
      return mapOrderRowToWebDto(row);
    },

    async advanceFulfillment(
      fulfillmentId: string,
      nextStatus: FulfillmentStatus,
      staff: SessionUser,
      correlationId: string,
    ): Promise<FulfillmentStatusDTO> {
      assertStaffRole(staff);
      const live = getLive();
      const row = await live.storefrontRepo.advanceFulfillmentStatus(
        fulfillmentId,
        nextStatus,
        ensureUuid(staff.userId),
        staff.appMetadata.role,
        ensureUuid(correlationId),
      );
      await live.realtimeSignal.emitFulfillmentStatusChange({
        orderId: row.orderId,
        fulfillmentOrderId: row.id,
        status: row.status,
        trackingNumber: row.trackingNumber,
        linkedRepairTicketId: row.linkedRepairTicketId,
      });
      return mapFulfillmentRowToWebDto(row);
    },

    async replayDlq(
      dlqId: string,
      staff: SessionUser,
      correlationId: string,
    ): Promise<LiveDeadLetterJobRecord> {
      assertStaffRole(staff);
      const live = getLive();
      const replayed = await live.queueModule.dlqService.replayAndReturn(
        dlqId,
        ensureUuid(staff.userId),
        { correlationId: ensureUuid(correlationId) },
      );
      return mapDlqDtoToWebRecord(replayed);
    },

    async checkInRepairDevice(
      input: {
        ticketId: string;
        photosCount: number;
        serials: string[];
        technicianName: string;
        uploadedMedia?: Array<{ label: string; storagePath: string; sha256Hash: string }>;
      },
      _staff: SessionUser,
      correlationId: string,
    ): Promise<RepairTicketDTO> {
      const live = getLive();
      const existing = await live.repairTicketRepo.getTicketById(input.ticketId);
      if (!existing) {
        throw new DomainError('NOT_FOUND', `Ticket ${input.ticketId} no encontrado`, 404);
      }

      const media =
        input.uploadedMedia && input.uploadedMedia.length > 0
          ? input.uploadedMedia.map((m, idx) => ({
              id: `med_${crypto.randomUUID().slice(0, 8)}`,
              label: m.label || `Foto ${idx + 1}`,
              storagePath: m.storagePath,
              capturedAt: new Date().toISOString(),
              sha256Hash: m.sha256Hash,
            }))
          : Array.from({ length: Math.max(0, input.photosCount) }, (_, idx) => ({
              id: `med_${crypto.randomUUID().slice(0, 8)}`,
              label: `Evidencia Recepción #${idx + 1}`,
              storagePath: `repair-intake-media/tickets/${input.ticketId}/photo-${idx + 1}.jpg`,
              capturedAt: new Date().toISOString(),
              sha256Hash: crypto
                .createHash('sha256')
                .update(`${input.ticketId}:${idx}:${Date.now()}`)
                .digest('hex'),
            }));

      const tkt = await live.repairRmaModule.checkInRepairDevice({
        ticketId: existing.id,
        customerId: existing.customerId,
        deviceType: existing.deviceType,
        deviceModel: existing.deviceModel,
        reportedIssue: existing.reportedIssue,
        capturedSerials: input.serials,
        photos: media,
        checklist: [
          { item: 'Inspección física externa e interna', passed: true },
          { item: 'Registro de número de serie y accesorios', passed: true },
        ],
        correlationId: ensureUuid(correlationId),
      });
      return mapPkgRepairToWebDto(tkt);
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
      correlationId: string,
    ): Promise<{ ticket: RepairTicketDTO; otpDebugCode: string }> {
      assertStaffRole(staff);
      const live = getLive();
      const res = await live.repairRmaModule.createRepairQuote(
        input.ticketId,
        input.lines.map((l) => ({
          lineType: l.lineType,
          description: l.description,
          productId: l.productId ?? null,
          quantity: 1,
          unitPriceCents: toDomainCents(l.unitPriceCents, 'MXN'),
          warrantyDays: l.lineType === 'LABOR' ? 90 : 365,
        })),
        ensureUuid(staff.userId),
        ensureUuid(correlationId),
      );
      live.otpDebugCache.set(input.ticketId, res.approvalOtpToken);
      const tkt = await live.repairTicketRepo.getTicketById(input.ticketId);
      if (!tkt) {
        throw new DomainError('NOT_FOUND', 'Ticket no encontrado', 404);
      }
      return { ticket: mapPkgRepairToWebDto(tkt), otpDebugCode: res.approvalOtpToken };
    },

    async advanceRepairTicket(
      input: {
        ticketId: string;
        nextStatus: RepairStatus;
        note: string;
        qaNotes?: string;
      },
      staff: SessionUser,
      correlationId: string,
    ): Promise<RepairTicketDTO> {
      assertStaffRole(staff);
      const live = getLive();
      const actorId = ensureUuid(staff.userId);
      const corr = ensureUuid(correlationId);

      let tkt: PkgRepairTicketDTO;
      if (input.nextStatus === 'DIAGNOSING') {
        tkt = await live.repairRmaModule.intakeService.assignTechnicianAndStartDiagnosis(
          input.ticketId,
          actorId,
          corr,
        );
      } else if (input.nextStatus === 'REPAIR_IN_PROGRESS') {
        tkt = await live.repairRmaModule.intakeService.startRepairInProgress(
          input.ticketId,
          actorId,
          corr,
        );
      } else {
        tkt = await live.repairRmaModule.intakeService.recordQaStressTesting(
          input.ticketId,
          {
            maxCpuTempCelsius: 71,
            voltageRailsStable: true,
            stressTestMinutes: 20,
            passed: true,
            technicianId: actorId,
            notes: input.qaNotes ?? (input.note || 'QA aprobado'),
          },
          corr,
        );
      }
      return mapPkgRepairToWebDto(tkt);
    },

    async recordRepairQaStressTest(
      input: { ticketId: string; qa: QaStressTestInput },
      staff: SessionUser,
      correlationId: string,
    ): Promise<RepairTicketDTO> {
      assertStaffRole(staff);
      const live = getLive();
      const tkt = await live.repairRmaModule.intakeService.recordQaStressTesting(
        input.ticketId,
        {
          ...input.qa,
          technicianId: ensureUuid(staff.userId),
        },
        ensureUuid(correlationId),
      );
      return mapPkgRepairToWebDto(tkt);
    },

    async settleRepairPayment(
      ticketId: string,
      staff: SessionUser,
      correlationId: string,
    ): Promise<RepairTicketDTO> {
      assertStaffRole(staff);
      const live = getLive();
      const tkt = await live.repairRmaModule.intakeService.markRepairPaymentSettled(
        ticketId,
        ensureUuid(staff.userId),
        ensureUuid(correlationId),
      );
      return mapPkgRepairToWebDto(tkt);
    },

    async deliverRepairDevice(
      input: { ticketId: string; deliverySignatureHash: string },
      staff: SessionUser,
      correlationId: string,
    ): Promise<RepairTicketDTO> {
      assertStaffRole(staff);
      const live = getLive();
      const tkt = await live.repairRmaModule.intakeService.deliverRepairedDevice(
        input.ticketId,
        input.deliverySignatureHash,
        ensureUuid(staff.userId),
        ensureUuid(correlationId),
      );
      return mapPkgRepairToWebDto(tkt);
    },

    async registerDispatchedSerials(
      input: RegisterSerialsInput,
      staff: SessionUser,
      _correlationId: string,
    ): Promise<{ fulfillmentItemId: string; serialNumbers: string[] }> {
      assertStaffRole(staff);
      const live = getLive();
      await live.repairRmaModule.registerDispatchedSerials(
        input.fulfillmentItemId,
        input.serialNumbers,
        ensureUuid(staff.userId),
        {
          repairTicketId: input.repairTicketId ?? null,
          masterProductId: input.masterProductId ?? null,
          sourceType: input.sourceType,
          warrantyDays: input.warrantyDays,
        },
      );
      return {
        fulfillmentItemId: input.fulfillmentItemId,
        serialNumbers: input.serialNumbers,
      };
    },

    async advanceRmaClaim(
      input: { rmaId: string; nextStatus: RmaStatus; resolutionNotes?: string },
      staff: SessionUser,
      correlationId: string,
    ): Promise<RmaClaimDTO> {
      assertStaffRole(staff);
      const live = getLive();
      const updated = await live.repairRmaModule.rmaService.advanceRmaStatus(
        input.rmaId,
        input.nextStatus,
        ensureUuid(staff.userId),
        input.resolutionNotes ?? `Actualizado a ${input.nextStatus}`,
        ensureUuid(correlationId),
      );
      return mapPkgRmaToWebDto(updated);
    },

    async listWorkshopFulfillmentItems() {
      return getLive().storefrontRepo.listWorkshopFulfillmentItems();
    },

    async getRepairOtpDebug(ticketId: string): Promise<string | null> {
      return getLive().otpDebugCache.get(ticketId) ?? null;
    },

    async listSuppliersAndFlags() {
      return getLive().storefrontRepo.listSuppliersHealthAndFlags();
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
      correlationId: string,
    ) {
      assertStaffRole(staff);
      const live = getLive();
      const res = await live.storefrontRepo.updateSuppliersOrFlags(
        patch,
        ensureUuid(staff.userId),
        staff.appMetadata.role,
        ensureUuid(correlationId),
      );
      await live.queueModule.killSwitch.invalidateCache();
      invalidateLiveCatalogCache();
      return res;
    },

    async adjustLocalStock(
      productId: string,
      delta: number,
      staff: SessionUser,
      correlationId: string,
    ): Promise<MasterProductDTO> {
      assertStaffRole(staff);
      const live = getLive();
      const updated = await live.storefrontRepo.adjustLocalStock(
        productId,
        delta,
        ensureUuid(staff.userId),
        staff.appMetadata.role,
        ensureUuid(correlationId),
      );
      invalidateLiveCatalogCache();
      await live.realtimeSignal.emitCoalescedCatalogAvailabilityChanges([
        {
          masterProductId: updated.id,
          availabilityStatus:
            updated.availabilityStatus === 'OUT_OF_STOCK' ||
            updated.availabilityStatus === 'KILL_SWITCHED'
              ? 'OUT_OF_STOCK'
              : 'IN_STOCK',
          displayPriceCents: toDomainCents(updated.retailPriceCents, 'MXN'),
        },
      ]);
      return mapCatalogRowToWebDto(updated);
    },
  },

  queue: {
    getModule: (): QueueModule => getLive().queueModule,
    relayPendingOutboxEvents: (batchSize = 25): Promise<number> =>
      getLive().queueModule.relayPendingOutboxEvents(batchSize),
    replayDeadLetterJob: (
      dlqId: string,
      adminActorId: string,
      correlationId?: string,
    ) =>
      getLive().queueModule.replayDeadLetterJob(dlqId, ensureUuid(adminActorId), {
        correlationId: correlationId ? ensureUuid(correlationId) : undefined,
      }),
    getKillSwitchSnapshot: () => getLive().queueModule.killSwitch.getSnapshot(),
  },

  observability: {
    getModule: (): ObservabilityModule => getLive().observabilityModule,
    createScopedLogger,
    async getSnapshot(): Promise<WebObservabilitySnapshot> {
      const live = getLive();
      const [reconciliationReports, alerts] = await Promise.all([
        live.observabilityModule.reconciliationRepo.listReconciliationReports(10),
        live.observabilityModule.alertStore.listRecentAlerts(25),
      ]);
      return {
        reconciliationReports,
        alerts,
        lastHealthEvaluation: live.lastHealthEvaluation,
        metrics: live.observabilityModule.metrics.getSnapshot(),
        recentLogs: [...live.recentLogs],
        recentSpans: [...live.recentSpans],
      };
    },
    async runDailyReconciliation(
      input: {
        targetDateISO: string;
        currency?: 'MXN' | 'USD';
        injectDiscrepancyCents?: number;
      },
      staff: SessionUser,
      correlationId: string,
    ): Promise<ReconciliationReport> {
      assertStaffRole(staff);
      const live = getLive();
      return live.observabilityModule.reconcileDailyFinancials(input.targetDateISO, {
        currency: input.currency ?? 'MXN',
        correlationId: ensureUuid(correlationId),
      });
    },
    async evaluateSupplierHealth(
      _input: { simulateCtStockRejections?: boolean },
      staff: SessionUser,
      correlationId: string,
    ): Promise<SupplierHealthEvaluationReport> {
      assertStaffRole(staff);
      const live = getLive();
      const report = await live.observabilityModule.evaluateSupplierHealthAlerts({
        correlationId: ensureUuid(correlationId),
      });
      live.lastHealthEvaluation = report;
      return report;
    },
    async acknowledgeAlert(
      alertId: string,
      staff: SessionUser,
      correlationId: string,
    ): Promise<ObservabilityAlertRecord> {
      assertStaffRole(staff);
      const live = getLive();
      const acked = await live.observabilityModule.alertStore.acknowledgeAlert(
        alertId,
        ensureUuid(staff.userId),
        new Date().toISOString(),
      );
      if (!acked) {
        throw new DomainError('NOT_FOUND', 'Alerta de observabilidad no encontrada', 404);
      }
      await insertAuditLog(live.db, {
        actorId: ensureUuid(staff.userId),
        actorRole: staff.appMetadata.role,
        action: 'OBSERVABILITY_ALERT_ACK',
        entityType: 'observability_alert',
        entityId: alertId,
        afterState: { acknowledgedAtIso: acked.acknowledgedAtIso },
        correlationId: ensureUuid(correlationId),
      });
      return acked;
    },
    async emitTestRedactedLog(
      input: { sampleEmail: string; samplePhone: string; sampleSecretToken?: string },
      staff: SessionUser,
      correlationId: string,
    ): Promise<StructuredLogEntry | null> {
      assertStaffRole(staff);
      const live = getLive();
      const logger = live.observabilityModule.createScopedLogger({
        correlationId: ensureUuid(correlationId),
        module: 'admin.observability.pii-check',
        actorId: ensureUuid(staff.userId),
      });
      logger.info(`Prueba masking cliente ${input.sampleEmail}`, {
        phone: input.samplePhone,
        apiSecret: input.sampleSecretToken ?? 'sk_live_redacted_sample',
      });
      return live.recentLogs[0] ?? null;
    },
  },

  taxBilling: {
    getModule: (): TaxBillingModule => getLive().taxBillingModule,
    async calculateTaxes(
      lines: TaxableLineInput[],
      destinationAddress: TaxDestinationAddress,
      options?: { priceIncludesTax?: boolean; enableMxBorderStimulus?: boolean },
    ) {
      return getLive().taxBillingModule.calculateOrderTaxes(lines, destinationAddress, options);
    },
    async listCustomerProfiles(customerId: string): Promise<CustomerTaxProfileDTO[]> {
      return getLive().taxBillingModule.repository.listTaxProfilesForCustomer(
        ensureUuid(customerId),
      );
    },
    async upsertCustomerProfile(
      input: CustomerTaxProfileInput,
      staffOrCustomer: SessionUser,
      correlationId?: string,
    ): Promise<CustomerTaxProfileDTO> {
      const normalizedInput: CustomerTaxProfileInput = {
        ...input,
        customerId: ensureUuid(staffOrCustomer.userId),
      };
      return getLive().taxBillingModule.upsertCustomerTaxProfile(
        normalizedInput,
        correlationId ? ensureUuid(correlationId) : crypto.randomUUID(),
      );
    },
    async listOrderInvoices(orderId: string, actor: SessionUser | null): Promise<{
      orderId: string;
      orderNumber: string;
      invoices: InvoiceArtifactDTO[];
      archivesByInvoiceId: Record<string, FiscalDocumentArchiveDTO[]>;
      profiles: CustomerTaxProfileDTO[];
    }> {
      const live = getLive();
      const hydrated = await live.storefrontRepo.getOrderWithFulfillments(orderId);
      if (!hydrated) {
        throw new DomainError('NOT_FOUND', 'Orden no encontrada', 404);
      }
      if (actor) {
        const isStaff = StaffRoleSchema.safeParse(actor.appMetadata.role).success;
        const actorUuid = ensureUuid(actor.userId);
        if (!isStaff && hydrated.order.customerId !== actorUuid && hydrated.order.customerId !== actor.userId) {
          throw new DomainError('FORBIDDEN', 'No tienes permiso para ver facturas de esta orden.', 403);
        }
      }

      const [invoices, profiles] = await Promise.all([
        live.taxBillingModule.repository.listInvoicesByOrderId(orderId),
        live.taxBillingModule.repository.listTaxProfilesForCustomer(hydrated.order.customerId),
      ]);
      const archivesByInvoiceId: Record<string, FiscalDocumentArchiveDTO[]> = {};
      await Promise.all(
        invoices.map(async (inv) => {
          archivesByInvoiceId[inv.id] =
            await live.taxBillingModule.repository.listArchivesForInvoice(inv.id);
        }),
      );

      return {
        orderId: hydrated.order.id,
        orderNumber: hydrated.order.orderNumber,
        invoices,
        archivesByInvoiceId,
        profiles,
      };
    },
    async emitOrderInvoice(
      orderId: string,
      actor: SessionUser,
      options?: Omit<EmitElectronicInvoiceOptions, 'actorId' | 'actorRole'>,
    ): Promise<InvoiceArtifactDTO> {
      const live = getLive();
      const hydrated = await live.storefrontRepo.getOrderWithFulfillments(orderId);
      if (!hydrated) {
        throw new DomainError('NOT_FOUND', 'Orden no encontrada', 404);
      }
      const isStaff = StaffRoleSchema.safeParse(actor.appMetadata.role).success;
      const actorUuid = ensureUuid(actor.userId);
      if (!isStaff && hydrated.order.customerId !== actorUuid && hydrated.order.customerId !== actor.userId) {
        throw new DomainError('FORBIDDEN', 'No puedes facturar órdenes de otro usuario.', 403);
      }
      return live.taxBillingModule.emitElectronicInvoice(orderId, {
        ...options,
        actorId: actorUuid,
        actorRole: actor.appMetadata.role,
      });
    },
    async cancelOrderInvoice(
      input: Omit<CancelElectronicInvoiceInput, 'actorId' | 'actorRole'>,
      staff: SessionUser,
      correlationId?: string,
    ): Promise<InvoiceArtifactDTO> {
      assertStaffRole(staff);
      return getLive().taxBillingModule.cancelElectronicInvoice({
        ...input,
        actorId: ensureUuid(staff.userId),
        actorRole: staff.appMetadata.role,
        correlationId: correlationId ? ensureUuid(correlationId) : input.correlationId,
      });
    },
    async getAdminSnapshot(): Promise<WebTaxBillingSnapshot> {
      const live = getLive();
      const [orders, invoices, calcCountRes] = await Promise.all([
        live.storefrontRepo.listOrders(),
        live.taxBillingModule.repository.listRecentInvoices(40),
        live.db.query<{ cnt: string | number }>(
          `SELECT COUNT(*)::integer AS cnt FROM public.tax_calculations`,
        ),
      ]);
      const archivesByInvoiceId: Record<string, FiscalDocumentArchiveDTO[]> = {};
      await Promise.all(
        invoices.map(async (inv) => {
          archivesByInvoiceId[inv.id] =
            await live.taxBillingModule.repository.listArchivesForInvoice(inv.id);
        }),
      );
      const activeInvoiceOrderIds = new Set(
        invoices.filter((i) => i.status === 'STAMPED').map((i) => i.orderId),
      );
      return {
        invoices,
        archivesByInvoiceId,
        calculationsCount: Number(calcCountRes.rows[0]?.cnt ?? 0),
        supportedUsStates: listSupportedUsStateRules(),
        eligibleOrders: orders.slice(0, 25).map((o) => ({
          orderId: o.id,
          orderNumber: o.orderNumber,
          status: o.status,
          paymentStatus: o.paymentStatus,
          fraudRiskLevel: o.fraudRiskLevel,
          totalCents: asWebCents(o.totalCents),
          hasActiveInvoice: activeInvoiceOrderIds.has(o.id),
        })),
      };
    },
  },
};

export function createAdminSupabaseHelper() {
  const url =
    process.env.SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SECRET_KEY?.trim();
  if (!url || !key) return null;
  return createServiceWorkerClient({ supabaseUrl: url, secretKey: key });
}

export async function probeCtConnectionFromEnv(options?: {
  sampleSku?: string | undefined;
  warehouseCode?: string | undefined;
}): Promise<
  | { configured: false; missingVars: string[]; report: null }
  | { configured: true; missingVars: []; report: CtConnectivityProbeReport }
> {
  const missingVars: string[] = [];
  if (!process.env.CT_EMAIL?.trim()) missingVars.push('CT_EMAIL');
  if (!process.env.CT_CLIENTE?.trim()) missingVars.push('CT_CLIENTE');
  if (!process.env.CT_RFC?.trim()) missingVars.push('CT_RFC');

  if (missingVars.length > 0) {
    return { configured: false, missingVars, report: null };
  }

  const ctAdapter =
    globalForLive.__pcTiendaLiveContainer?.ctAdapter ??
    new CtConnectAdapter({
      config: loadCtConfig(process.env),
      cache: createDistributedCacheForWeb(),
      catalogRepo: globalForLive.__pcTiendaLiveContainer
        ? new PostgresDropshipCatalogRepository(globalForLive.__pcTiendaLiveContainer.db)
        : undefined,
    });

  const report = await ctAdapter.probeConnectivity({
    sampleSku: options?.sampleSku,
    warehouseCode: options?.warehouseCode,
  });

  if (
    globalForLive.__pcTiendaLiveContainer &&
    report.exchangeRateCheck.ok &&
    report.exchangeRateCheck.tipoCambio
  ) {
    const repo = new PostgresDropshipCatalogRepository(globalForLive.__pcTiendaLiveContainer.db);
    await repo
      .saveExchangeRate('USD_MXN', report.exchangeRateCheck.tipoCambio, new Date().toISOString())
      .catch(() => undefined);
  }

  return {
    configured: true,
    missingVars: [],
    report,
  };
}

export async function syncCtCatalogFromEnv(): Promise<
  | { configured: false; missingVars: string[]; syncReport: null }
  | { configured: true; missingVars: []; syncReport: CtCatalogSyncReport }
> {
  const missingVars: string[] = [];
  if (!process.env.CT_FTP_HOST?.trim()) missingVars.push('CT_FTP_HOST');
  if (!process.env.CT_FTP_USER?.trim()) missingVars.push('CT_FTP_USER');
  if (!process.env.CT_FTP_PASSWORD?.trim()) missingVars.push('CT_FTP_PASSWORD');

  if (missingVars.length > 0) {
    return { configured: false, missingVars, syncReport: null };
  }

  const dbPool =
    process.env.SANDBOX_MODE === 'false' && process.env.DATABASE_URL?.trim()
      ? getLive().db
      : globalForLive.__pcTiendaLiveContainer?.db;
  const snapshotFilePath =
    process.env.VERCEL === '1'
      ? undefined
      : resolveCtCatalogSnapshotPath();

  const syncReport = await syncFullCtCatalog({
    env: process.env,
    db: dbPool,
    snapshotFilePath,
  });

  invalidateLiveCatalogCache();
  refreshSandboxCtCatalogFromSnapshot();

  return {
    configured: true,
    missingVars: [],
    syncReport,
  };
}
