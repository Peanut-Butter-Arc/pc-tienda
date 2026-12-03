import crypto from 'node:crypto';
import { Worker, type ConnectionOptions, type Job } from 'bullmq';
import type {
  CtConnectAdapter,
  DropshippingModule,
  ScopedLoggerPort,
} from '@pc-tienda/dropshipping';
import type { DbQueryExecutor } from '@repo/db';
import type { ObservabilityModule } from '@repo/observability';
import {
  mountBullMqWorker,
  type QueueModule,
  type WorkerHandler,
} from '@repo/queue';
import type { RepairRmaModule } from '@repo/repair-rma';
import type { TaxBillingModule } from '@repo/tax-billing';
import type { WorkersConfig } from './config.js';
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
  createDropshipQueues,
  createModule6BullMqBackoffStrategy,
  type CatalogSyncJobPayload,
  type DailyReconciliationJobPayload,
  type DropshipQueues,
  type OrderDispatchJobPayload,
  type ReservationCleanupJobPayload,
  type SupplierHealthMonitorJobPayload,
  type TrackingSyncJobPayload,
  type VolumetrySyncJobPayload,
} from './queues.js';

export interface DropshipWorkerRuntimeDeps {
  config: WorkersConfig;
  connection: ConnectionOptions;
  module: DropshippingModule;
  queueModule?: QueueModule | undefined;
  repairRmaModule?: Pick<RepairRmaModule, 'intakeService'> | undefined;
  observabilityModule?: ObservabilityModule | undefined;
  taxBillingModule?: Pick<TaxBillingModule, 'emitElectronicInvoice'> | undefined;
  db?: DbQueryExecutor | undefined;
  ctAdapter?: CtConnectAdapter | undefined;
  logger?: ScopedLoggerPort | undefined;
}

export interface DropshipWorkerRuntime {
  queues: DropshipQueues;
  workers: Worker[];
  outboxConsumers: WorkerHandler<Record<string, unknown>>[];
  registerSchedules(): Promise<void>;
  startOutboxPoller(): void;
  shutdown(): Promise<void>;
}

/**
 * Monta los workers BullMQ de Equipo 2 y el motor Outbox/Idempotencia/DLQ de Módulo 6.
 */
export function createDropshipWorkerRuntime(
  deps: DropshipWorkerRuntimeDeps,
): DropshipWorkerRuntime {
  const {
    config,
    connection,
    module,
    queueModule,
    repairRmaModule,
    observabilityModule,
    taxBillingModule,
    db,
    ctAdapter,
    logger,
  } = deps;
  const queues = createDropshipQueues(
    connection,
    config.WORKER_QUEUE_PREFIX,
    config.WORKER_MAX_ATTEMPTS,
  );

  const processCatalogSync = createCatalogSyncProcessor({ module, ctAdapter, logger });
  const processOrderDispatch = createOrderDispatchProcessor({
    module,
    dlq: queues.deadLetter,
    logger,
  });
  const processTrackingSync = createTrackingSyncProcessor({ module, logger });
  const processVolumetrySync = ctAdapter
    ? createVolumetrySyncProcessor({ ctAdapter, logger })
    : null;
  const processReservationCleanup = db
    ? createReservationCleanupProcessor({ db, logger })
    : null;
  const processDailyReconciliation = observabilityModule
    ? createDailyReconciliationProcessor({ observability: observabilityModule, logger })
    : null;
  const processSupplierHealth = observabilityModule
    ? createSupplierHealthProcessor({ observability: observabilityModule, logger })
    : null;

  // R-OPS-02 / Módulo 6: Escalonamiento 1m, 5m, 15m, 1h + jitter
  const backoffStrategy = createModule6BullMqBackoffStrategy({
    maxAttempts: config.WORKER_MAX_ATTEMPTS,
  });

  const catalogWorker = new Worker<CatalogSyncJobPayload>(
    QUEUE_NAMES.CATALOG_SYNC,
    async (job: Job<CatalogSyncJobPayload>) => processCatalogSync(job.data),
    {
      connection,
      prefix: config.WORKER_QUEUE_PREFIX,
      concurrency: 1, // Anti-429: solo 1 sync masivo de catálogo a la vez
      settings: { backoffStrategy },
    },
  );

  const dispatchWorker = new Worker<OrderDispatchJobPayload>(
    QUEUE_NAMES.ORDER_DISPATCH,
    async (job: Job<OrderDispatchJobPayload>) =>
      processOrderDispatch(job.data, {
        jobId: job.id,
        jobName: job.name,
        attemptsMade: job.attemptsMade,
        maxAttempts: job.opts.attempts ?? config.WORKER_MAX_ATTEMPTS,
      }),
    {
      connection,
      prefix: config.WORKER_QUEUE_PREFIX,
      concurrency: config.WORKER_CONCURRENCY,
      settings: { backoffStrategy },
    },
  );

  const trackingWorker = new Worker<TrackingSyncJobPayload>(
    QUEUE_NAMES.TRACKING_SYNC,
    async (job: Job<TrackingSyncJobPayload>) => processTrackingSync(job.data),
    {
      connection,
      prefix: config.WORKER_QUEUE_PREFIX,
      concurrency: 2,
      settings: { backoffStrategy },
    },
  );

  const workers: Worker[] = [catalogWorker, dispatchWorker, trackingWorker];

  if (processVolumetrySync) {
    const volumetryWorker = new Worker<VolumetrySyncJobPayload>(
      QUEUE_NAMES.VOLUMETRY_SYNC,
      async (job: Job<VolumetrySyncJobPayload>) => processVolumetrySync(job.data),
      {
        connection,
        prefix: config.WORKER_QUEUE_PREFIX,
        concurrency: 2,
        settings: { backoffStrategy },
      },
    );
    workers.push(volumetryWorker);
  }

  if (processReservationCleanup) {
    const cleanupWorker = new Worker<ReservationCleanupJobPayload>(
      QUEUE_NAMES.RESERVATION_CLEANUP,
      async (job: Job<ReservationCleanupJobPayload>) => processReservationCleanup(job.data),
      {
        connection,
        prefix: config.WORKER_QUEUE_PREFIX,
        concurrency: 1,
        settings: { backoffStrategy },
      },
    );
    workers.push(cleanupWorker);
  }

  if (processDailyReconciliation) {
    const reconWorker = new Worker<DailyReconciliationJobPayload>(
      QUEUE_NAMES.DAILY_RECONCILIATION,
      async (job: Job<DailyReconciliationJobPayload>) => processDailyReconciliation(job.data),
      {
        connection,
        prefix: config.WORKER_QUEUE_PREFIX,
        concurrency: 1,
        settings: { backoffStrategy },
      },
    );
    workers.push(reconWorker);
  }

  if (processSupplierHealth) {
    const healthWorker = new Worker<SupplierHealthMonitorJobPayload>(
      QUEUE_NAMES.SUPPLIER_HEALTH_MONITOR,
      async (job: Job<SupplierHealthMonitorJobPayload>) => processSupplierHealth(job.data),
      {
        connection,
        prefix: config.WORKER_QUEUE_PREFIX,
        concurrency: 1,
        settings: { backoffStrategy },
      },
    );
    workers.push(healthWorker);
  }

  let outboxConsumers: WorkerHandler<Record<string, unknown>>[] = [];
  if (queueModule) {
    outboxConsumers = registerAllOutboxTopicConsumers({
      queueModule,
      dropshippingModule: module,
      repairRmaModule,
      taxBillingModule,
      db,
      logger,
    });
    for (const consumer of outboxConsumers) {
      const w = mountBullMqWorker(consumer, {
        connection,
        prefix: config.WORKER_QUEUE_PREFIX,
        concurrency: config.WORKER_CONCURRENCY,
        retryPolicy: { maxAttempts: config.WORKER_MAX_ATTEMPTS },
        logger,
      });
      workers.push(w as unknown as Worker);
    }
  }

  for (const w of workers) {
    w.on('failed', (job, err) => {
      logger?.error(`Worker ${w.name} falló en job ${job?.id ?? 'unknown'}`, {
        queue: w.name,
        jobId: job?.id,
        attemptsMade: job?.attemptsMade,
        error: err.message,
      });
    });
  }

  return {
    queues,
    workers,
    outboxConsumers,
    async registerSchedules() {
      if (!config.WORKER_ENABLE_SCHEDULES) return;

      await queues.catalogSync.upsertJobScheduler(
        'ct-online-catalog-sync',
        { pattern: config.WORKER_CATALOG_SYNC_CRON },
        {
          name: 'catalog-sync:ct-online',
          data: {
            supplierId: 'ct-online',
            correlationId: `cron-catalog-${crypto.randomUUID()}`,
          },
        },
      );

      await queues.trackingSync.upsertJobScheduler(
        'active-shipments-tracking-sync',
        { pattern: config.WORKER_TRACKING_SYNC_CRON },
        {
          name: 'tracking-sync:active',
          data: {
            batchLimit: config.WORKER_TRACKING_BATCH_LIMIT,
            correlationId: `cron-tracking-${crypto.randomUUID()}`,
          },
        },
      );

      if (db) {
        await queues.reservationCleanup.upsertJobScheduler(
          'release-expired-reservations-60s',
          { pattern: config.RESERVATION_CLEANUP_CRON },
          {
            name: 'reservation-cleanup:expired',
            data: {
              batchLimit: config.RESERVATION_CLEANUP_BATCH_LIMIT,
              correlationId: `cron-reservations-${crypto.randomUUID()}`,
            },
          },
        );
      }

      if (observabilityModule) {
        await queues.dailyReconciliation.upsertJobScheduler(
          'daily-financial-reconciliation-24h',
          { pattern: config.WORKER_RECONCILIATION_CRON },
          {
            name: 'observability:reconcile-daily',
            data: {
              currency: 'MXN',
              correlationId: `cron-reconcile-${crypto.randomUUID()}`,
            },
          },
        );

        await queues.supplierHealthMonitor.upsertJobScheduler(
          'supplier-health-sla-monitor',
          { pattern: config.WORKER_SUPPLIER_HEALTH_CRON },
          {
            name: 'observability:supplier-health',
            data: {
              windowMinutes: 60,
              correlationId: `cron-supplier-sla-${crypto.randomUUID()}`,
            },
          },
        );
      }
    },
    startOutboxPoller() {
      queueModule?.outboxPoller.start();
    },
    async shutdown() {
      if (queueModule) {
        await queueModule.close();
      }
      await Promise.all(workers.map((w) => w.close()));
      await queues.closeAll();
    },
  };
}
