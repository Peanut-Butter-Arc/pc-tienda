import {
  Queue,
  Worker,
  type ConnectionOptions,
  type Job,
  type JobsOptions,
} from 'bullmq';
import type { OutboxTopic } from '@repo/contracts';
import type {
  QueueJobEnvelope,
  WorkerHandler,
} from '../contracts/queue-types.js';
import type {
  EnqueueOptions,
  KillSwitchCachePort,
  QueueBrokerPort,
  QueueLoggerPort,
} from '../ports/queue-ports.js';
import {
  createModule6BullMqBackoffStrategy,
  DEFAULT_MAX_ATTEMPTS,
  type RetryPolicyConfig,
} from '../retry/backoff-policy.js';

export const OUTBOX_TOPIC_QUEUE_NAMES: Record<OutboxTopic, string> = {
  ORDER_PAID_DISPATCH: 'outbox-order-paid-dispatch',
  FULFILLMENT_RETRY_DISPATCH: 'outbox-fulfillment-retry-dispatch',
  FULFILLMENT_DISPATCHED: 'outbox-fulfillment-dispatched',
  SUBORDER_FAILED_REFUND: 'outbox-suborder-failed-refund',
  REPAIR_PART_REQUESTED: 'outbox-repair-part-requested',
  REPAIR_PARTS_ARRIVED: 'outbox-repair-parts-arrived',
  INVOICE_REQUESTED: 'outbox-invoice-requested',
  CATALOG_AVAILABILITY_CHANGED: 'outbox-catalog-availability-changed',
  SHIPMENT_TRACKING_UPDATED: 'outbox-shipment-tracking-updated',
  SUPPLIER_CIRCUIT_OPENED: 'outbox-supplier-circuit-opened',
};

export interface BullMqQueueBrokerOptions {
  connection: ConnectionOptions;
  prefix?: string | undefined;
  defaultMaxAttempts?: number | undefined;
  queueNameMap?: Partial<Record<OutboxTopic, string>> | undefined;
}

/**
 * Adaptador BullMQ sobre Redis para transportar eventos Outbox y jobs duraderos (`R-OPS-02`).
 */
export class BullMqQueueBroker implements QueueBrokerPort {
  private readonly prefix: string;
  private readonly defaultMaxAttempts: number;
  private readonly queues = new Map<string, Queue<QueueJobEnvelope>>();
  private readonly queueNameMap: Record<OutboxTopic, string>;

  constructor(private readonly options: BullMqQueueBrokerOptions) {
    this.prefix = options.prefix ?? 'pc-tienda';
    this.defaultMaxAttempts = options.defaultMaxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.queueNameMap = {
      ...OUTBOX_TOPIC_QUEUE_NAMES,
      ...options.queueNameMap,
    };
  }

  public getQueueNameForTopic(topic: OutboxTopic): string {
    return this.queueNameMap[topic];
  }

  public getQueue(topic: OutboxTopic): Queue<QueueJobEnvelope> {
    const queueName = this.getQueueNameForTopic(topic);
    const existing = this.queues.get(queueName);
    if (existing) return existing;

    const defaultJobOptions: JobsOptions = {
      attempts: this.defaultMaxAttempts,
      backoff: { type: 'module6-staggered' },
      removeOnComplete: { count: 500, age: 24 * 3600 },
      removeOnFail: { count: 1000 },
    };

    const queue = new Queue<QueueJobEnvelope>(queueName, {
      connection: this.options.connection,
      prefix: this.prefix,
      defaultJobOptions,
    });
    this.queues.set(queueName, queue);
    return queue;
  }

  public async enqueue(
    topic: OutboxTopic,
    envelope: QueueJobEnvelope,
    options: EnqueueOptions = {},
  ): Promise<void> {
    const queue = this.getQueue(topic);
    const jobOptions: JobsOptions = {
      jobId: options.jobId ?? envelope.jobId,
      attempts: options.maxAttempts ?? this.defaultMaxAttempts,
      backoff: { type: 'module6-staggered' },
      ...(options.delaySeconds && options.delaySeconds > 0
        ? { delay: Math.floor(options.delaySeconds * 1000) }
        : {}),
    };
    await queue.add(topic, envelope, jobOptions);
  }

  public async close(): Promise<void> {
    await Promise.all(Array.from(this.queues.values()).map((q) => q.close()));
    this.queues.clear();
  }
}

export interface MountBullMqWorkerOptions {
  connection: ConnectionOptions;
  prefix?: string | undefined;
  queueName?: string | undefined;
  concurrency?: number | undefined;
  retryPolicy?: Partial<RetryPolicyConfig> | undefined;
  logger?: QueueLoggerPort | undefined;
}

/**
 * Monta un `Worker` de BullMQ sobre un `WorkerHandler` idempotente de `@repo/queue`
 * aplicando el escalonamiento oficial 1m, 5m, 15m, 1h + jitter.
 */
export function mountBullMqWorker<TPayload>(
  handler: WorkerHandler<TPayload>,
  options: MountBullMqWorkerOptions,
): Worker<QueueJobEnvelope<TPayload | Record<string, unknown>>> {
  const queueName = options.queueName ?? OUTBOX_TOPIC_QUEUE_NAMES[handler.topic];
  const backoffStrategy = createModule6BullMqBackoffStrategy(options.retryPolicy);

  const worker = new Worker<QueueJobEnvelope<TPayload | Record<string, unknown>>>(
    queueName,
    async (job: Job<QueueJobEnvelope<TPayload | Record<string, unknown>>>) => {
      await handler.process(job.data, {
        jobId: job.id,
        attemptNumber: job.attemptsMade + 1,
        maxAttempts: job.opts.attempts ?? options.retryPolicy?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
        sourceQueue: queueName,
        rethrowOnError: true,
      });
    },
    {
      connection: options.connection,
      prefix: options.prefix ?? 'pc-tienda',
      concurrency: options.concurrency ?? 5,
      settings: { backoffStrategy },
    },
  );

  worker.on('failed', (job, err) => {
    options.logger?.error(`BullMQ worker ${queueName} falló en job ${job?.id ?? 'unknown'}`, {
      topic: handler.topic,
      jobId: job?.id,
      attemptsMade: job?.attemptsMade,
      error: err.message,
    });
  });

  return worker;
}

export interface RedisCacheClientLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, expiryMode: 'EX', seconds: number): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
}

/**
 * Adaptador Redis (`ioredis`) para caché distribuida de Kill-Switches con TTL <= 5s.
 */
export class RedisKillSwitchCache implements KillSwitchCachePort {
  constructor(private readonly redis: RedisCacheClientLike) {}

  public async get(key: string): Promise<string | null> {
    return this.redis.get(key);
  }

  public async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    const bounded = Math.min(5, Math.max(1, Math.floor(ttlSeconds)));
    await this.redis.set(key, value, 'EX', bounded);
  }

  public async del(key: string): Promise<void> {
    await this.redis.del(key);
  }
}
