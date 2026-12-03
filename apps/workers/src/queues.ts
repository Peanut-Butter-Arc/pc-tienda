import { Queue, type ConnectionOptions, type JobsOptions } from 'bullmq';
import {
  calculateStaggeredRetryDelayMs,
  createModule6BullMqBackoffStrategy,
} from '@repo/queue';

export const QUEUE_NAMES = {
  CATALOG_SYNC: 'dropship-catalog-sync',
  ORDER_DISPATCH: 'dropship-order-dispatch',
  TRACKING_SYNC: 'dropship-tracking-sync',
  VOLUMETRY_SYNC: 'dropship-volumetry-sync',
  RESERVATION_CLEANUP: 'reservation-cleanup',
  DAILY_RECONCILIATION: 'daily-financial-reconciliation',
  SUPPLIER_HEALTH_MONITOR: 'supplier-health-monitor',
  DEAD_LETTER: 'dropship-dlq',
} as const;

export interface DailyReconciliationJobPayload {
  targetDateISO?: string | undefined;
  currency?: 'MXN' | 'USD' | undefined;
  correlationId: string;
}

export interface SupplierHealthMonitorJobPayload {
  windowMinutes?: number | undefined;
  correlationId: string;
}

export interface ReservationCleanupJobPayload {
  batchLimit: number;
  correlationId: string;
}

export interface CatalogSyncJobPayload {
  supplierId: string;
  correlationId: string;
}

export type OrderDispatchJobPayload =
  | {
      topic: 'ORDER_PAID_DISPATCH';
      fulfillmentOrderIds: string[];
      correlationId: string;
    }
  | {
      topic: 'FULFILLMENT_RETRY_DISPATCH';
      fulfillmentOrderId: string;
      correlationId: string;
    };

export interface TrackingSyncJobPayload {
  batchLimit: number;
  correlationId: string;
}

export interface VolumetrySyncJobPayload {
  codigoCt: string;
  correlationId: string;
}

export interface DeadLetterJobPayload {
  sourceQueue: string;
  originalJobId: string | undefined;
  jobName: string;
  payload: unknown;
  errorMessage: string;
  attemptsMade: number;
  failedAtIso: string;
}

/**
 * R-OPS-02: Backoff exponencial con jitter aleatorio acotado (evita thundering herd).
 */
export function calculateExponentialBackoffWithJitterMs(
  attemptsMade: number,
  baseMs = 30_000,
  maxMs = 3_600_000,
  randomFn: () => number = Math.random,
): number {
  const safeAttempt = Math.max(1, attemptsMade);
  const expDelay = Math.min(maxMs, baseMs * 2 ** (safeAttempt - 1));
  const jitter = Math.floor(randomFn() * Math.min(15_000, Math.max(500, Math.floor(expDelay * 0.25))));
  return Math.min(maxMs, expDelay + jitter);
}

export function buildDefaultJobOptions(maxAttempts: number): JobsOptions {
  return {
    attempts: maxAttempts,
    backoff: {
      type: 'module6-staggered',
    },
    removeOnComplete: {
      count: 500,
      age: 24 * 3600,
    },
    removeOnFail: {
      count: 1000,
    },
  };
}

export { calculateStaggeredRetryDelayMs, createModule6BullMqBackoffStrategy };

export interface DropshipQueues {
  catalogSync: Queue<CatalogSyncJobPayload>;
  orderDispatch: Queue<OrderDispatchJobPayload>;
  trackingSync: Queue<TrackingSyncJobPayload>;
  volumetrySync: Queue<VolumetrySyncJobPayload>;
  reservationCleanup: Queue<ReservationCleanupJobPayload>;
  dailyReconciliation: Queue<DailyReconciliationJobPayload>;
  supplierHealthMonitor: Queue<SupplierHealthMonitorJobPayload>;
  deadLetter: Queue<DeadLetterJobPayload>;
  closeAll(): Promise<void>;
}

export interface DlqSender {
  add(name: string, data: DeadLetterJobPayload): Promise<unknown>;
}

export async function forwardFailedJobToDlq(
  dlq: DlqSender,
  input: DeadLetterJobPayload,
): Promise<void> {
  await dlq.add(`dlq:${input.sourceQueue}:${input.jobName}`, input);
}

export function createDropshipQueues(
  connection: ConnectionOptions,
  prefix: string,
  maxAttempts: number,
): DropshipQueues {
  const defaultJobOptions = buildDefaultJobOptions(maxAttempts);

  const catalogSync = new Queue<CatalogSyncJobPayload>(QUEUE_NAMES.CATALOG_SYNC, {
    connection,
    prefix,
    defaultJobOptions: { ...defaultJobOptions, attempts: 3 },
  });

  const orderDispatch = new Queue<OrderDispatchJobPayload>(QUEUE_NAMES.ORDER_DISPATCH, {
    connection,
    prefix,
    defaultJobOptions,
  });

  const trackingSync = new Queue<TrackingSyncJobPayload>(QUEUE_NAMES.TRACKING_SYNC, {
    connection,
    prefix,
    defaultJobOptions: { ...defaultJobOptions, attempts: 3 },
  });

  const volumetrySync = new Queue<VolumetrySyncJobPayload>(QUEUE_NAMES.VOLUMETRY_SYNC, {
    connection,
    prefix,
    defaultJobOptions: { ...defaultJobOptions, attempts: 3 },
  });

  const reservationCleanup = new Queue<ReservationCleanupJobPayload>(
    QUEUE_NAMES.RESERVATION_CLEANUP,
    {
      connection,
      prefix,
      defaultJobOptions: { ...defaultJobOptions, attempts: 3 },
    },
  );

  const dailyReconciliation = new Queue<DailyReconciliationJobPayload>(
    QUEUE_NAMES.DAILY_RECONCILIATION,
    {
      connection,
      prefix,
      defaultJobOptions: { ...defaultJobOptions, attempts: 3 },
    },
  );

  const supplierHealthMonitor = new Queue<SupplierHealthMonitorJobPayload>(
    QUEUE_NAMES.SUPPLIER_HEALTH_MONITOR,
    {
      connection,
      prefix,
      defaultJobOptions: { ...defaultJobOptions, attempts: 3 },
    },
  );

  const deadLetter = new Queue<DeadLetterJobPayload>(QUEUE_NAMES.DEAD_LETTER, {
    connection,
    prefix,
    defaultJobOptions: {
      attempts: 1,
      removeOnComplete: false,
      removeOnFail: false,
    },
  });

  return {
    catalogSync,
    orderDispatch,
    trackingSync,
    volumetrySync,
    reservationCleanup,
    dailyReconciliation,
    supplierHealthMonitor,
    deadLetter,
    async closeAll() {
      await Promise.all([
        catalogSync.close(),
        orderDispatch.close(),
        trackingSync.close(),
        volumetrySync.close(),
        reservationCleanup.close(),
        dailyReconciliation.close(),
        supplierHealthMonitor.close(),
        deadLetter.close(),
      ]);
    },
  };
}
