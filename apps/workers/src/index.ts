import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Redis } from 'ioredis';
import type { ConnectionOptions } from 'bullmq';
import {
  CtConnectAdapter,
  DefaultSsrfUrlGuard,
  DefaultStrictHtmlSanitizer,
  DomainError,
  HttpShippingCarrierAdapter,
  InMemoryDropshipCatalogRepository,
  InMemoryFulfillmentRepository,
  InMemoryPaymentRefundPort,
  MockSandboxAdapter,
  PostgresDropshipCatalogRepository,
  PostgresFulfillmentRepository,
  SupabaseRealtimeSignal,
  createDropshippingModule,
  loadCtConfig,
  loadDropshippingBusinessConfig,
  type OutboxPublisherPort,
  type ScopedLoggerPort,
} from '@pc-tienda/dropshipping';
import {
  createPostgresPoolExecutor,
  type DbQueryExecutor,
  type PostgresPoolExecutor,
} from '@repo/db';
import { createPaymentsModule } from '@repo/payments';
import {
  configureDefaultObservabilityModule,
  createObservabilityModule,
  createScopedLogger,
} from '@repo/observability';
import {
  configureDefaultQueueModule,
  createQueueModule,
  type BullMqDlqForwarder,
} from '@repo/queue';
import {
  DropshippingModuleRepairBridge,
  createIntegratedRepairRmaModule,
} from '@repo/repair-rma';
import {
  configureDefaultTaxBillingModule,
  createTaxBillingModule,
  type SatRegimenFiscal,
} from '@repo/tax-billing';
import { loadWorkersConfig } from './config.js';
import { PaymentsModuleRefundBridge } from './payment-refund.adapter.js';
import { RedisDistributedCache } from './redis-cache.adapter.js';
import { createDropshipWorkerRuntime } from './worker-runtime.js';

export * from './config.js';
export * from './queues.js';
export * from './redis-cache.adapter.js';
export * from './worker-runtime.js';
export * from './processors/catalog-sync.processor.js';
export * from './processors/daily-reconciliation.processor.js';
export * from './processors/order-dispatch.processor.js';
export * from './processors/outbox-consumers.js';
export * from './processors/reservation-cleanup.processor.js';
export * from './processors/supplier-health.processor.js';
export * from './processors/tracking-sync.processor.js';
export * from './processors/volumetry-sync.processor.js';

export async function bootstrapWorkers(
  env: Record<string, string | undefined> = process.env,
) {
  const workersConfig = loadWorkersConfig(env);
  const dropshipConfig = loadDropshippingBusinessConfig(env);

  const redis = new Redis(workersConfig.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    ...(workersConfig.REDIS_URL.startsWith('rediss://') ? { tls: {} } : {}),
  });

  if (!workersConfig.SANDBOX_MODE && !workersConfig.DATABASE_URL) {
    throw new DomainError(
      'WORKERS_CONFIG_INVALID',
      'DATABASE_URL es obligatorio en workers cuando SANDBOX_MODE=false',
      500,
    );
  }

  const pgPool: PostgresPoolExecutor | undefined = workersConfig.DATABASE_URL
    ? createPostgresPoolExecutor(workersConfig.DATABASE_URL)
    : undefined;
  const db: DbQueryExecutor | undefined = pgPool;

  const bullMqConnection = redis as unknown as ConnectionOptions;
  const cache = new RedisDistributedCache(redis);
  const fallbackCatalogRepo = new InMemoryDropshipCatalogRepository();
  const fallbackFulfillmentRepo = new InMemoryFulfillmentRepository();
  const catalogRepo = db
    ? new PostgresDropshipCatalogRepository(db)
    : fallbackCatalogRepo;
  const fulfillmentRepo = db
    ? new PostgresFulfillmentRepository(db)
    : fallbackFulfillmentRepo;

  let runtimeRef: ReturnType<typeof createDropshipWorkerRuntime> | null = null;
  const bullMqDlqForwarder: BullMqDlqForwarder = {
    async add(name, data) {
      if (!runtimeRef) return null;
      return runtimeRef.queues.deadLetter.add(name, data as never);
    },
  };

  const logger = createScopedLogger(
    {
      correlationId: 'workers-bootstrap',
      module: 'workers.bootstrap',
    },
    {
      serviceName: workersConfig.OTEL_SERVICE_NAME,
    },
  ) as unknown as ScopedLoggerPort;

  const queueModule = createQueueModule({
    db,
    redisConnection: bullMqConnection,
    redisCacheClient: redis,
    queuePrefix: workersConfig.WORKER_QUEUE_PREFIX,
    alertWebhookUrl: workersConfig.DLQ_ALERT_WEBHOOK_URL,
    killSwitchCacheTtlMs: workersConfig.KILL_SWITCH_CACHE_TTL_MS,
    outboxBatchSize: workersConfig.OUTBOX_BATCH_SIZE,
    outboxPollIntervalMs: workersConfig.OUTBOX_POLL_INTERVAL_MS,
    bullMqDlq: bullMqDlqForwarder,
    retryPolicy: { maxAttempts: workersConfig.WORKER_MAX_ATTEMPTS },
    logger,
  });
  configureDefaultQueueModule(queueModule);

  const emailRecipients = workersConfig.OBS_ALERT_EMAIL_RECIPIENTS
    ? workersConfig.OBS_ALERT_EMAIL_RECIPIENTS.split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;

  const observabilityModule = createObservabilityModule({
    db,
    serviceName: workersConfig.OTEL_SERVICE_NAME,
    otlpEndpointUrl: workersConfig.OTEL_EXPORTER_OTLP_ENDPOINT,
    slackWebhookUrl: workersConfig.OBS_ALERT_SLACK_WEBHOOK_URL,
    discordWebhookUrl: workersConfig.OBS_ALERT_DISCORD_WEBHOOK_URL,
    emailWebhookUrl: workersConfig.OBS_ALERT_EMAIL_WEBHOOK_URL,
    emailRecipients,
    circuitSync: {
      async syncOpenCircuit({ supplierId, supplierCode, reason, errorRateBps, correlationId }) {
        const payload = JSON.stringify({ state: 'OPEN', openedAtMs: Date.now(), events: [] });
        await cache.set(`dropship:circuit:${supplierId}`, payload, 300);
        await cache.set(`dropship:circuit:${supplierCode}`, payload, 300);
        await queueModule.outboxPublisher.publish({
          topic: 'SUPPLIER_CIRCUIT_OPENED',
          supplierId: supplierCode,
          reason,
          errorRateBps,
          correlationId,
        });
      },
    },
  });
  configureDefaultObservabilityModule(observabilityModule);

  const ctAdapter =
    env.CT_EMAIL && env.CT_CLIENTE && env.CT_RFC
      ? new CtConnectAdapter({
          config: loadCtConfig(env),
          cache,
          catalogRepo,
          logger,
        })
      : undefined;

  const primarySupplierFallback = new MockSandboxAdapter({
    supplierId: 'ct-online',
    displayName: 'CT Internacional (Sandbox Simulado)',
  });

  const mockBackup = new MockSandboxAdapter({
    supplierId: 'mock-sandbox-b',
    displayName: 'Backup Sandbox Mayorista',
  });

  const adapters = ctAdapter
    ? [ctAdapter, mockBackup]
    : [primarySupplierFallback, mockBackup];

  const paymentsModule = createPaymentsModule({
    db,
    stripe: workersConfig.STRIPE_SECRET_KEY
      ? {
          secretKey: workersConfig.STRIPE_SECRET_KEY,
          webhookSecret: workersConfig.STRIPE_WEBHOOK_SECRET ?? 'whsec_unconfigured',
        }
      : undefined,
    mercadopago: workersConfig.MERCADOPAGO_ACCESS_TOKEN
      ? {
          accessToken: workersConfig.MERCADOPAGO_ACCESS_TOKEN,
          webhookSecret: workersConfig.MERCADOPAGO_WEBHOOK_SECRET,
        }
      : undefined,
    sandboxMode: workersConfig.SANDBOX_MODE,
  });

  const urlGuard = new DefaultSsrfUrlGuard();
  const shippingCarrier = new HttpShippingCarrierAdapter(
    {
      providerName: workersConfig.CARRIER_PROVIDER,
      apiUrl: workersConfig.CARRIER_API_URL,
      apiKey: workersConfig.CARRIER_API_KEY,
      allowSandboxFallbackWhenUnconfigured: true,
    },
    urlGuard,
    logger,
  );

  const realtimeSignal = new SupabaseRealtimeSignal({
    supabaseUrl: workersConfig.SUPABASE_URL,
    serviceRoleKey: workersConfig.SUPABASE_SECRET_KEY,
    logger,
  });

  const paymentRefund = db
    ? new PaymentsModuleRefundBridge(paymentsModule, db, logger)
    : new InMemoryPaymentRefundPort(fallbackFulfillmentRepo);

  const module = createDropshippingModule({
    adapters,
    shippingCarrier,
    catalogRepo,
    fulfillmentRepo,
    cache,
    paymentRefund,
    outbox: queueModule.outboxPublisher as unknown as OutboxPublisherPort,
    realtime: realtimeSignal,
    killSwitch: queueModule.killSwitch,
    htmlSanitizer: new DefaultStrictHtmlSanitizer(),
    urlGuard,
    config: dropshipConfig,
    logger,
  });

  const repairBridge = new DropshippingModuleRepairBridge({
    dropshippingModule: module,
    fulfillmentRepo,
    adapters,
    storeShippingAddress: {
      recipientName: env.STORE_NAME || 'PC Tienda y Reparación - Taller Central',
      street: env.STORE_STREET || 'Av. Universidad',
      crossStreets: env.STORE_CROSS_STREETS || 'Eje 7 Sur',
      exteriorNumber: env.STORE_EXT_NUMBER || '1200',
      neighborhood: env.STORE_NEIGHBORHOOD || 'Del Valle',
      state: env.STORE_STATE || 'CDMX',
      city: env.STORE_CITY || 'Benito Juárez',
      postalCode: env.STORE_POSTAL_CODE || '03100',
      phone: env.STORE_PHONE || '5512345678',
    },
  });

  const repairRmaModule = createIntegratedRepairRmaModule({
    db,
    outboxPublisher: queueModule.outboxPublisher,
    dropshipProcurement: repairBridge,
    supplierRma: repairBridge,
    otpSecret: env.REPAIR_OTP_SECRET,
    sandboxMode: env.SANDBOX_MODE !== 'false',
  });

  const taxBillingModule = createTaxBillingModule({
    db,
    emitterConfig: {
      rfc: workersConfig.FISCAL_EMITTER_RFC,
      legalName: workersConfig.FISCAL_EMITTER_NAME,
      taxRegime: workersConfig.FISCAL_EMITTER_REGIME as SatRegimenFiscal,
      postalCode: workersConfig.FISCAL_EMITTER_POSTAL_CODE,
      invoiceSeries: workersConfig.FISCAL_INVOICE_SERIES,
      retentionYears: workersConfig.FISCAL_RETENTION_YEARS,
    },
    jurisdictionPolicy: {
      enableMxBorderStimulus: workersConfig.TAX_ENABLE_MX_BORDER_STIMULUS,
    },
    ...(workersConfig.FISCAL_PAC_ENDPOINT_URL
      ? {
          httpPacConfig: {
            endpointUrl: workersConfig.FISCAL_PAC_ENDPOINT_URL,
            plainApiKey: workersConfig.FISCAL_PAC_API_KEY,
          },
        }
      : {}),
  });
  configureDefaultTaxBillingModule(taxBillingModule);

  const runtime = createDropshipWorkerRuntime({
    config: workersConfig,
    connection: bullMqConnection,
    module,
    queueModule,
    repairRmaModule,
    observabilityModule,
    taxBillingModule,
    db,
    ctAdapter,
    logger,
  });
  runtimeRef = runtime;

  await runtime.registerSchedules();
  runtime.startOutboxPoller();
  logger.info('BullMQ dropshipping workers + Módulo 6 + Módulo 7 + Módulo 8 + Módulo 9 (Fiscalidad/CFDI 4.0) iniciados', {
    prefix: workersConfig.WORKER_QUEUE_PREFIX,
    concurrency: workersConfig.WORKER_CONCURRENCY,
    queueMode: queueModule.mode,
    observabilityMode: observabilityModule.mode,
    taxBillingMode: taxBillingModule.mode,
    ctAdapterEnabled: Boolean(ctAdapter),
  });

  const gracefulShutdown = async () => {
    logger.info('Apagando workers BullMQ y OutboxPoller...');
    await runtime.shutdown();
    await redis.quit();
    if (pgPool) {
      await pgPool.close();
    }
  };

  return {
    runtime,
    queueModule,
    paymentsModule,
    repairRmaModule,
    observabilityModule,
    taxBillingModule,
    redis,
    pgPool,
    gracefulShutdown,
  };
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  bootstrapWorkers()
    .then(({ gracefulShutdown }) => {
      process.once('SIGTERM', () => void gracefulShutdown().finally(() => process.exit(0)));
      process.once('SIGINT', () => void gracefulShutdown().finally(() => process.exit(0)));
    })
    .catch((err) => {
      process.stderr.write(`Fatal worker bootstrap error: ${err instanceof Error ? err.stack : String(err)}\n`);
      process.exit(1);
    });
}
