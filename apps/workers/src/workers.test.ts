import { describe, expect, it, vi } from 'vitest';
import {
  CtConnectAdapter,
  DefaultSsrfUrlGuard,
  DefaultStrictHtmlSanitizer,
  InMemoryDistributedCache,
  InMemoryDropshipCatalogRepository,
  InMemoryFulfillmentRepository,
  InMemoryKillSwitch,
  InMemoryOutboxPublisher,
  InMemoryPaymentRefundPort,
  InMemoryRealtimeSignal,
  InMemoryScopedLogger,
  MockSandboxAdapter,
  createDropshippingModule,
  loadCtConfig,
  loadDropshippingBusinessConfig,
  toMoneyCents,
} from '@pc-tienda/dropshipping';
import {
  InMemoryAlertSink,
  createQueueModule,
  type InMemoryQueueBroker,
} from '@repo/queue';
import {
  InMemoryAlertChannel,
  InMemoryReconciliationRepository,
  InMemorySupplierHealthRepository,
  assertSafeIntegerCents,
  createObservabilityModule,
} from '@repo/observability';
import {
  InMemoryTaxBillingRepository,
  createTaxBillingModule,
} from '@repo/tax-billing';
import type { DbQueryExecutor } from '@repo/db';
import { loadWorkersConfig } from './config.js';
import { createCatalogSyncProcessor } from './processors/catalog-sync.processor.js';
import { createDailyReconciliationProcessor } from './processors/daily-reconciliation.processor.js';
import { createOrderDispatchProcessor } from './processors/order-dispatch.processor.js';
import { registerAllOutboxTopicConsumers } from './processors/outbox-consumers.js';
import { createReservationCleanupProcessor } from './processors/reservation-cleanup.processor.js';
import { createSupplierHealthProcessor } from './processors/supplier-health.processor.js';
import { createTrackingSyncProcessor } from './processors/tracking-sync.processor.js';
import { createVolumetrySyncProcessor } from './processors/volumetry-sync.processor.js';
import {
  QUEUE_NAMES,
  calculateExponentialBackoffWithJitterMs,
  type DeadLetterJobPayload,
  type DlqSender,
} from './queues.js';
import { RedisDistributedCache, type RedisCommandClient } from './redis-cache.adapter.js';

describe('Workers Config & Backoff Exponential + Jitter (R-OPS-02)', () => {
  it('valida variables de entorno de Redis/BullMQ con defaults seguros', () => {
    const cfg = loadWorkersConfig({});
    expect(cfg.REDIS_URL).toBe('redis://localhost:6379');
    expect(cfg.WORKER_CONCURRENCY).toBe(5);
    expect(cfg.WORKER_MAX_ATTEMPTS).toBe(5);

    expect(() => loadWorkersConfig({ REDIS_URL: 'not-a-url' })).toThrow(/REDIS_URL/);
  });

  it('calcula backoff exponencial con jitter acotado', () => {
    const d1 = calculateExponentialBackoffWithJitterMs(1, 1000, 60_000, () => 0.5);
    const d2 = calculateExponentialBackoffWithJitterMs(2, 1000, 60_000, () => 0.5);
    const d3 = calculateExponentialBackoffWithJitterMs(10, 1000, 60_000, () => 0.9);

    expect(d1).toBeGreaterThanOrEqual(1000);
    expect(d2).toBeGreaterThan(d1);
    expect(d3).toBe(60_000);
  });
});

describe('RedisDistributedCache', () => {
  it('usa SET PX NX y libera lock solo si el token coincide en script Lua', async () => {
    const kv = new Map<string, string>();
    const fakeRedis: RedisCommandClient = {
      async get(key) {
        return kv.get(key) ?? null;
      },
      async set(key: string, value: string, _mode: 'EX' | 'PX', _ttl: number, condition?: 'NX') {
        if (condition === 'NX' && kv.has(key)) return null;
        kv.set(key, value);
        return 'OK';
      },
      async del(...keys) {
        let count = 0;
        for (const k of keys) {
          if (kv.delete(k)) count += 1;
        }
        return count;
      },
      async eval(_script, _numkeys, key, token) {
        const k = String(key);
        if (kv.get(k) === String(token)) {
          kv.delete(k);
          return 1;
        }
        return 0;
      },
    };

    const cache = new RedisDistributedCache(fakeRedis);
    await cache.set('ct:key', 'v1', 60);
    expect(await cache.get('ct:key')).toBe('v1');

    const lock1 = await cache.acquireLock('ct:lock', 5000);
    expect(lock1).toBeTruthy();
    const lock2 = await cache.acquireLock('ct:lock', 5000);
    expect(lock2).toBeNull();

    // Token equivocado no borra el lock
    await cache.releaseLock('ct:lock', 'wrong-token');
    expect(await cache.get('ct:lock')).toBe(lock1);

    // Token correcto sí libera el lock
    if (!lock1) throw new Error('lock1 expected');
    await cache.releaseLock('ct:lock', lock1);
    expect(await cache.get('ct:lock')).toBeNull();
  });
});

describe('BullMQ Processors (Catalog, Order Dispatch, DLQ, Tracking, Volumetry)', () => {
  function setupModule() {
    const cache = new InMemoryDistributedCache();
    const catalogRepo = new InMemoryDropshipCatalogRepository();
    const fulfillmentRepo = new InMemoryFulfillmentRepository();
    const outbox = new InMemoryOutboxPublisher();
    const realtime = new InMemoryRealtimeSignal();
    const killSwitch = new InMemoryKillSwitch();
    const logger = new InMemoryScopedLogger();

    const mockAdapter = new MockSandboxAdapter({
      supplierId: 'supplier-a',
      seedItems: [
        {
          supplierSku: 'SKU-CPU-1',
          mpn: 'CPU-MPN-1',
          brand: 'AMD',
          title: 'Ryzen 5 7600',
          category: 'CPU',
          costCentsMxn: toMoneyCents(300_000, 'MXN'),
          stock: 10,
          warehouseCode: 'CDMX',
        },
      ],
    });
    catalogRepo.seedSupplierProfile({
      supplierId: 'supplier-a',
      priorityRank: 1,
      slaScore: 95,
      rmaRiskBps: 150,
      estimatedShippingCents: toMoneyCents(15000, 'MXN'),
      isActive: true,
    });
    catalogRepo.seedMasterProduct({
      id: 'mp-cpu-1',
      mpn: 'CPU-MPN-1',
      brandNormalized: 'AMD',
      name: 'AMD Ryzen 5 7600',
      category: 'CPU',
    });

    const module = createDropshippingModule({
      adapters: [mockAdapter],
      catalogRepo,
      fulfillmentRepo,
      cache,
      paymentRefund: new InMemoryPaymentRefundPort(fulfillmentRepo),
      outbox,
      realtime,
      killSwitch,
      htmlSanitizer: new DefaultStrictHtmlSanitizer(),
      urlGuard: new DefaultSsrfUrlGuard(),
      config: loadDropshippingBusinessConfig({}),
      logger,
    });

    return { module, mockAdapter, fulfillmentRepo, cache, catalogRepo, logger };
  }

  it('procesa catalog-sync, order-dispatch idempotente y tracking-sync', async () => {
    const { module, mockAdapter, fulfillmentRepo, logger } = setupModule();

    const dlqRecords: Array<{ name: string; data: DeadLetterJobPayload }> = [];
    const dlq: DlqSender = {
      async add(name, data) {
        dlqRecords.push({ name, data });
      },
    };

    const runCatalog = createCatalogSyncProcessor({ module, logger });
    const catRes = await runCatalog({ supplierId: 'supplier-a', correlationId: 'corr-cat-1' });
    expect(catRes.summary.matchedCount).toBe(1);

    const address = {
      recipientName: 'Ana',
      street: 'Reforma',
      exteriorNumber: '10',
      neighborhood: 'Centro',
      city: 'CDMX',
      state: 'CDMX',
      postalCode: '06600',
      phone: '5511223344',
    };
    const plan = await module.planSplitFulfillmentOrders(
      'ord-w-1',
      [
        {
          orderItemId: 'oi-1',
          masterProductId: 'mp-cpu-1',
          skuName: 'Ryzen 5 7600',
          category: 'CPU',
          qty: 1,
          unitRetailPriceCents: toMoneyCents(450_000, 'MXN'),
          taxBps: 1600,
        },
      ],
      address,
    );
    const plannedOrder = plan.fulfillmentOrders[0];
    if (!plannedOrder) throw new Error('plannedOrder expected');
    const fo = fulfillmentRepo.createFromPlannedOrder({
      id: 'fo-w-1',
      orderId: 'ord-w-1',
      planned: plannedOrder,
      shippingAddress: address,
    });

    const runDispatch = createOrderDispatchProcessor({ module, dlq, logger });
    const dispatchRes = await runDispatch(
      {
        topic: 'ORDER_PAID_DISPATCH',
        fulfillmentOrderIds: [fo.id],
        correlationId: 'corr-disp-1',
      },
      { jobId: 'job-1', jobName: 'ORDER_PAID_DISPATCH', attemptsMade: 0, maxAttempts: 5 },
    );
    expect(dispatchRes[0]?.outcome).toBe('SUPPLIER_ACCEPTED');
    expect(dlqRecords).toHaveLength(0);

    // Avanza tracking y ejecuta tracking processor
    const supplierOrderId = dispatchRes[0]?.supplierOrderId;
    if (!supplierOrderId) throw new Error('supplierOrderId expected');
    mockAdapter.advanceOrderStatus(supplierOrderId, 'IN_TRANSIT', 'TRK-W-1');
    const runTracking = createTrackingSyncProcessor({ module, logger });
    const trackRes = await runTracking({ batchLimit: 25, correlationId: 'corr-trk-1' });
    expect(trackRes.updatedCount).toBe(1);
  });

  it('envía job a DLQ cuando agota los reintentos máximos (R-OPS-02)', async () => {
    const dlqRecords: Array<{ name: string; data: DeadLetterJobPayload }> = [];
    const dlq: DlqSender = {
      async add(name, data) {
        dlqRecords.push({ name, data });
      },
    };
    const fakeModule = {
      workerHandlers: {
        onOrderPaidDispatch: vi.fn().mockRejectedValue(new Error('DB connection lost')),
        onFulfillmentRetry: vi.fn(),
        onCatalogSyncCron: vi.fn(),
        onTrackingSyncCron: vi.fn(),
      },
    };

    const runDispatch = createOrderDispatchProcessor({ module: fakeModule, dlq });

    // Intento 1 de 3 -> NO manda a DLQ todavía
    await expect(
      runDispatch(
        { topic: 'ORDER_PAID_DISPATCH', fulfillmentOrderIds: ['fo-x'], correlationId: 'corr-x' },
        { jobId: 'j-1', jobName: 'ORDER_PAID_DISPATCH', attemptsMade: 0, maxAttempts: 3 },
      ),
    ).rejects.toThrow('DB connection lost');
    expect(dlqRecords).toHaveLength(0);

    // Intento 3 de 3 (attemptsMade = 2) -> SÍ manda a DLQ
    await expect(
      runDispatch(
        { topic: 'ORDER_PAID_DISPATCH', fulfillmentOrderIds: ['fo-x'], correlationId: 'corr-x' },
        { jobId: 'j-1', jobName: 'ORDER_PAID_DISPATCH', attemptsMade: 2, maxAttempts: 3 },
      ),
    ).rejects.toThrow('DB connection lost');
    expect(dlqRecords).toHaveLength(1);
    expect(dlqRecords[0]?.data.sourceQueue).toBe(QUEUE_NAMES.ORDER_DISPATCH);
    expect(dlqRecords[0]?.data.attemptsMade).toBe(3);
  });

  it('sincroniza volumetría CT bajo demanda en volumetry-sync processor', async () => {
    const cache = new InMemoryDistributedCache();
    const ctAdapter = new CtConnectAdapter({
      config: loadCtConfig({
        CT_BASE_URL: 'http://sandbox.ctonline.mx',
        CT_EMAIL: 'dev@pctienda.mx',
        CT_CLIENTE: 'HMO0000',
        CT_RFC: 'XAXX010101000',
      }),
      cache,
      fetcher: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === '/cliente/token') {
          return new Response(JSON.stringify({ token: 'jwt', time: '2026-12-01T00:00:00Z' }), { status: 200 });
        }
        if (path === '/paqueteria/volumetria/MON123') {
          return new Response(
            JSON.stringify({
              peso: 4.2,
              largo: 50,
              alto: 35,
              ancho: 15,
              UPC: 123456789012,
              EAN: 9876543210987,
            }),
            { status: 200 },
          );
        }
        return new Response('{}', { status: 404 });
      },
    });

    const runVolumetry = createVolumetrySyncProcessor({ ctAdapter });
    const res = await runVolumetry({ codigoCt: 'MON123', correlationId: 'corr-vol-1' });
    expect(res.upc).toBe('123456789012');
    expect(res.weightKg).toBe(4.2);
  });

  it('Módulo 6: valida configuración Outbox/KillSwitch, releva eventos a consumidores idempotentes y ejecuta cleanup de reservas', async () => {
    const cfg = loadWorkersConfig({});
    expect(cfg.OUTBOX_POLL_INTERVAL_MS).toBe(2000);
    expect(cfg.KILL_SWITCH_CACHE_TTL_MS).toBe(5000);
    expect(() => loadWorkersConfig({ KILL_SWITCH_CACHE_TTL_MS: '6000' })).toThrow(/KILL_SWITCH_CACHE_TTL_MS/);

    const { module, fulfillmentRepo } = setupModule();
    await module.syncSupplierCatalogBatch('supplier-a', 'corr-cat-m6');
    const alertSink = new InMemoryAlertSink();
    const queueModule = createQueueModule({ extraAlertSinks: [alertSink] });

    const address = {
      recipientName: 'Luis',
      street: 'Insurgentes',
      exteriorNumber: '200',
      neighborhood: 'Roma',
      city: 'CDMX',
      state: 'CDMX',
      postalCode: '06700',
      phone: '5599887766',
    };
    const plan = await module.planSplitFulfillmentOrders(
      'ord-m6-1',
      [
        {
          orderItemId: 'oi-m6-1',
          masterProductId: 'mp-cpu-1',
          skuName: 'Ryzen 5 7600',
          category: 'CPU',
          qty: 1,
          unitRetailPriceCents: toMoneyCents(450_000, 'MXN'),
          taxBps: 1600,
        },
      ],
      address,
    );
    const firstPlanned = plan.fulfillmentOrders[0];
    if (!firstPlanned) throw new Error('planned fulfillment expected');
    const fo = fulfillmentRepo.createFromPlannedOrder({
      id: 'fo-m6-1',
      orderId: 'ord-m6-1',
      planned: firstPlanned,
      shippingAddress: address,
    });

    registerAllOutboxTopicConsumers({
      queueModule,
      dropshippingModule: module,
    });

    await queueModule.outboxPublisher.publish({
      topic: 'ORDER_PAID_DISPATCH',
      orderId: 'ord-m6-1',
      fulfillmentOrderIds: [fo.id],
      correlationId: 'corr-m6-1',
    });
    await queueModule.outboxPublisher.publish({
      topic: 'SUPPLIER_CIRCUIT_OPENED',
      supplierId: 'supplier-a',
      reason: '503 en sandbox',
      correlationId: 'corr-m6-2',
    });

    expect(await queueModule.relayPendingOutboxEvents(10)).toBe(2);
    const broker = queueModule.queueBroker as InMemoryQueueBroker;
    expect(await broker.drainAll()).toBe(2);

    const updatedFo = await fulfillmentRepo.getFulfillmentOrderById(fo.id);
    expect(updatedFo?.status).toBe('SUPPLIER_ACCEPTED');
    expect(alertSink.alerts.some((a) => a.topic === 'SUPPLIER_CIRCUIT_OPENED')).toBe(true);

    // Reservation cleanup processor
    const fakeDb: DbQueryExecutor = {
      async query() {
        return { rows: [] };
      },
      async rpc<T>() {
        return 4 as unknown as T;
      },
    };
    const cleanup = createReservationCleanupProcessor({ db: fakeDb });
    expect(await cleanup({ batchLimit: 100, correlationId: 'corr-clean-1' })).toEqual({
      releasedCount: 4,
    });
  });

  it('Módulo 7 en workers: consume REPAIR_PARTS_ARRIVED idempotente y actualiza ticket en taller', async () => {
    const { module } = setupModule();
    const queueModule = createQueueModule();
    const recordPartsArrived = vi.fn().mockResolvedValue(undefined);

    registerAllOutboxTopicConsumers({
      queueModule,
      dropshippingModule: module,
      repairRmaModule: {
        intakeService: {
          recordPartsArrived,
        } as unknown as Parameters<typeof registerAllOutboxTopicConsumers>[0]['repairRmaModule'] extends
          | { intakeService: infer S }
          | undefined
          ? S
          : never,
      },
    });

    await queueModule.outboxPublisher.publish({
      topic: 'REPAIR_PARTS_ARRIVED',
      repairTicketId: 'rep-ticket-77',
      fulfillmentOrderId: 'fo-rep-77',
      correlationId: 'corr-rep-arrived-1',
    });

    expect(await queueModule.relayPendingOutboxEvents(10)).toBe(1);
    const broker = queueModule.queueBroker as InMemoryQueueBroker;
    expect(await broker.drainAll()).toBe(1);
    expect(recordPartsArrived).toHaveBeenCalledTimes(1);
    expect(recordPartsArrived).toHaveBeenCalledWith(
      'rep-ticket-77',
      'fo-rep-77',
      'worker:outbox',
      'corr-rep-arrived-1',
    );
  });

  it('Módulo 8 en workers: ejecuta daily-reconciliation (R-PAY-07) y supplier-health-monitor', async () => {
    const reconRepo = new InMemoryReconciliationRepository();
    const healthRepo = new InMemorySupplierHealthRepository();
    const alertChannel = new InMemoryAlertChannel();

    reconRepo.seedPaidOrder({
      orderId: 'ord-w8-1',
      orderNumber: 'ORD-W8-1',
      totalCents: assertSafeIntegerCents(250_000, 'total'),
      refundedCents: assertSafeIntegerCents(0, 'refund'),
      currency: 'MXN',
      status: 'COMPLETED',
      paidAtIso: '2026-12-01T12:00:00.000Z',
    });
    reconRepo.seedGatewaySettlement({
      id: 'set-w8-1',
      gateway: 'stripe',
      settlementRef: 'po_w8_1',
      orderId: 'ord-w8-1',
      grossCents: assertSafeIntegerCents(250_000, 'gross'),
      feeCents: assertSafeIntegerCents(9_000, 'fee'),
      netCents: assertSafeIntegerCents(241_000, 'net'),
      refundedCents: assertSafeIntegerCents(0, 'refund'),
      currency: 'MXN',
      settledAtIso: '2026-12-01T20:00:00.000Z',
    });
    reconRepo.seedLedgerTransaction(
      {
        transactionId: 'ltx-w8-1',
        referenceType: 'ORDER_PAYMENT_CAPTURE',
        referenceId: 'ord-w8-1',
        currency: 'MXN',
        debitCents: 250_000,
        creditCents: 250_000,
        cashClearingDebitCents: 250_000,
        revenueCreditCents: 250_000,
        gatewayFeesDebitCents: 0,
        cogsSupplierDebitCents: 0,
        refundsDebitCents: 0,
      },
      '2026-12-01',
    );

    healthRepo.seedSupplierSample({
      supplierId: 'sup-ct',
      supplierCode: 'CT_INTERNACIONAL',
      supplierName: 'CT Internacional',
      isEnabled: true,
      totalDispatches: 10,
      acceptedDispatches: 8,
      postPurchaseStockRejections: 2,
      http5xxOrTimeouts: 0,
      p95LatencyMs: 600,
      currentPriorityRank: 1,
      currentSlaScore: 98,
      currentCircuitState: 'CLOSED',
    });

    const obs = createObservabilityModule({
      reconciliationRepo: reconRepo,
      supplierHealthRepo: healthRepo,
      extraAlertChannels: [alertChannel],
    });

    const runReconcile = createDailyReconciliationProcessor({ observability: obs });
    const reconReport = await runReconcile({
      targetDateISO: '2026-12-01',
      currency: 'MXN',
      correlationId: 'corr-w8-recon-1',
    });
    expect(reconReport.status).toBe('MATCHED');
    expect(reconReport.discrepancyCents).toBe(0);

    const runHealth = createSupplierHealthProcessor({ observability: obs });
    const healthReport = await runHealth({
      windowMinutes: 60,
      correlationId: 'corr-w8-health-1',
    });
    expect(healthReport.alertsTriggeredCount).toBe(1);
    expect(healthReport.suppliers[0]?.actionTaken).toBe('OPENED_CIRCUIT');
    expect(alertChannel.sent[0]?.category).toBe('SUPPLIER_HEALTH');
  });

  it('Módulo 9 en workers: consume INVOICE_REQUESTED idempotente y timbra CFDI 4.0 tras captura', async () => {
    const { module } = setupModule();
    const queueModule = createQueueModule();
    const taxRepo = new InMemoryTaxBillingRepository();
    const taxBillingModule = createTaxBillingModule({ repository: taxRepo });

    taxRepo.seedOrderContext({
      orderId: 'ord-w9-1',
      orderNumber: 'ORD-W9-1',
      customerId: 'usr-w9-1',
      status: 'FULFILLMENT_IN_PROGRESS',
      currency: 'MXN',
      subtotalCents: toMoneyCents(849_900, 'MXN'),
      shippingTotalCents: toMoneyCents(0, 'MXN'),
      taxTotalCents: toMoneyCents(117_228, 'MXN'),
      totalCents: toMoneyCents(849_900, 'MXN'),
      fraudRiskScore: 5,
      fraudRiskLevel: 'LOW',
      shippingAddress: {
        countryCode: 'MX',
        state: 'CDMX',
        postalCode: '03100',
      },
      payment: {
        paymentId: 'pay-w9-1',
        gateway: 'stripe',
        paymentMethodKind: 'card',
        status: 'captured',
        capturedCents: toMoneyCents(849_900, 'MXN'),
        refundedCents: toMoneyCents(0, 'MXN'),
      },
      items: [
        {
          productId: 'mp-cpu-1',
          mpn: '100-100000910WOF',
          productName: 'AMD Ryzen 7 7800X3D',
          category: 'CPU',
          satCode: '43201503',
          quantity: 1,
          unitRetailCents: toMoneyCents(849_900, 'MXN'),
          isService: false,
        },
      ],
      supplierCfdiRefs: [],
      defaultTaxProfile: null,
    });

    registerAllOutboxTopicConsumers({
      queueModule,
      dropshippingModule: module,
      taxBillingModule,
    });

    await queueModule.outboxPublisher.publish({
      topic: 'INVOICE_REQUESTED',
      orderId: 'ord-w9-1',
      correlationId: 'corr-w9-invoice-1',
    });

    expect(await queueModule.relayPendingOutboxEvents(10)).toBe(1);
    const broker = queueModule.queueBroker as InMemoryQueueBroker;
    expect(await broker.drainAll()).toBe(1);

    const invoices = await taxRepo.listInvoicesByOrderId('ord-w9-1');
    expect(invoices).toHaveLength(1);
    expect(invoices[0]?.status).toBe('STAMPED');
    expect(invoices[0]?.xmlContent).toContain('Version="4.0"');
  });
});
