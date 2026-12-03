import type { ConnectionOptions } from 'bullmq';
import type { OutboxEvent, OutboxTopic } from '@repo/contracts';
import type { DbQueryExecutor } from '@repo/db';
import {
  BullMqQueueBroker,
  RedisKillSwitchCache,
  mountBullMqWorker,
  type RedisCacheClientLike,
} from './adapters/bullmq-broker.js';
import {
  InMemoryDeadLetterStore,
  InMemoryIdempotencyStore,
  InMemoryKillSwitchCache,
  InMemoryKillSwitchStore,
  InMemoryOutboxStore,
  InMemoryQueueAuditWriter,
  InMemoryQueueBroker,
} from './adapters/in-memory-stores.js';
import {
  PostgresDeadLetterStore,
  PostgresIdempotencyStore,
  PostgresKillSwitchStore,
  PostgresOutboxStore,
  PostgresQueueAuditWriter,
} from './adapters/postgres-stores.js';
import {
  registerIdempotentConsumer as registerConsumerWithDeps,
  type BullMqDlqForwarder,
  type IdempotentConsumerDeps,
  type TopicEventPayload,
} from './consumer/idempotent-consumer.js';
import type {
  JobContext,
  WorkerHandler,
} from './contracts/queue-types.js';
import { QueueConfigurationError } from './contracts/queue-types.js';
import {
  AuditAlertSink,
  CompositeAlertSink,
  ConsoleStructuredAlertSink,
  WebhookAlertSink,
} from './dlq/alert-sink.js';
import {
  DeadLetterService,
  type ReplayDeadLetterOptions,
} from './dlq/dlq-service.js';
import { KillSwitchManager } from './kill-switch/kill-switch.service.js';
import { OutboxPublisher } from './outbox/outbox-publisher.js';
import {
  OutboxPoller,
  OutboxRelayService,
} from './outbox/outbox-relay.js';
import type {
  AlertSinkPort,
  DeadLetterStorePort,
  IdempotencyStorePort,
  KillSwitchCachePort,
  KillSwitchStorePort,
  OutboxStorePort,
  QueueAuditPort,
  QueueBrokerPort,
  QueueLoggerPort,
} from './ports/queue-ports.js';
import type { RetryPolicyConfig } from './retry/backoff-policy.js';

export * from './contracts/queue-types.js';
export * from './ports/queue-ports.js';
export * from './retry/backoff-policy.js';
export * from './dlq/alert-sink.js';
export * from './dlq/dlq-service.js';
export * from './outbox/outbox-publisher.js';
export * from './outbox/outbox-relay.js';
export * from './consumer/idempotent-consumer.js';
export * from './kill-switch/kill-switch.service.js';
export * from './adapters/postgres-stores.js';
export * from './adapters/bullmq-broker.js';
export * from './adapters/in-memory-stores.js';

export interface QueueModuleOptions {
  db?: DbQueryExecutor | undefined;
  redisConnection?: ConnectionOptions | undefined;
  redisCacheClient?: RedisCacheClientLike | undefined;
  queuePrefix?: string | undefined;
  alertWebhookUrl?: string | undefined;
  allowInsecureWebhookHttpInTests?: boolean | undefined;
  extraAlertSinks?: AlertSinkPort[] | undefined;
  bullMqDlq?: BullMqDlqForwarder | undefined;
  logger?: QueueLoggerPort | undefined;
  retryPolicy?: Partial<RetryPolicyConfig> | undefined;
  killSwitchCacheTtlMs?: number | undefined;
  outboxBatchSize?: number | undefined;
  outboxPollIntervalMs?: number | undefined;
  /** Sobrescrituras explícitas de puertos para tests o despliegues personalizados. */
  outboxStore?: OutboxStorePort | undefined;
  queueBroker?: QueueBrokerPort | undefined;
  idempotencyStore?: IdempotencyStorePort | undefined;
  deadLetterStore?: DeadLetterStorePort | undefined;
  killSwitchStore?: KillSwitchStorePort | undefined;
  killSwitchCache?: KillSwitchCachePort | undefined;
  auditWriter?: QueueAuditPort | undefined;
  now?: (() => Date) | undefined;
}

export interface QueueModule {
  readonly mode: 'postgres+bullmq' | 'postgres+in-memory' | 'in-memory';
  readonly outboxStore: OutboxStorePort;
  readonly queueBroker: QueueBrokerPort;
  readonly idempotencyStore: IdempotencyStorePort;
  readonly deadLetterStore: DeadLetterStorePort;
  readonly killSwitchStore: KillSwitchStorePort;
  readonly alertSink: AlertSinkPort;
  readonly auditWriter: QueueAuditPort;
  readonly outboxPublisher: OutboxPublisher;
  readonly outboxRelay: OutboxRelayService;
  readonly outboxPoller: OutboxPoller;
  readonly dlqService: DeadLetterService;
  readonly killSwitch: KillSwitchManager;
  relayPendingOutboxEvents(batchSize: number): Promise<number>;
  registerIdempotentConsumer<TTopic extends OutboxTopic>(
    topic: TTopic,
    handler: (msg: TopicEventPayload<TTopic>, ctx: JobContext) => Promise<void>,
    overrides?: Partial<IdempotentConsumerDeps>,
  ): WorkerHandler<TopicEventPayload<TTopic>>;
  replayDeadLetterJob(
    dlqId: string,
    adminActorId: string,
    options?: ReplayDeadLetterOptions,
  ): Promise<void>;
  close(): Promise<void>;
}

/**
 * Ensambla el Módulo 6 (`@repo/queue`) adaptándose automáticamente a Postgres+BullMQ
 * en producción o a adaptadores InMemory/Híbridos en sandbox y pruebas sin Redis/DB.
 */
export function createQueueModule(options: QueueModuleOptions = {}): QueueModule {
  const logger = options.logger;
  const auditWriter: QueueAuditPort =
    options.auditWriter ??
    (options.db ? new PostgresQueueAuditWriter(options.db) : new InMemoryQueueAuditWriter());

  const outboxStore: OutboxStorePort =
    options.outboxStore ??
    (options.db ? new PostgresOutboxStore(options.db) : new InMemoryOutboxStore());

  const idempotencyStore: IdempotencyStorePort =
    options.idempotencyStore ??
    (options.db ? new PostgresIdempotencyStore(options.db) : new InMemoryIdempotencyStore());

  const deadLetterStore: DeadLetterStorePort =
    options.deadLetterStore ??
    (options.db
      ? new PostgresDeadLetterStore(options.db)
      : new InMemoryDeadLetterStore(auditWriter));

  const killSwitchStore: KillSwitchStorePort =
    options.killSwitchStore ??
    (options.db ? new PostgresKillSwitchStore(options.db) : new InMemoryKillSwitchStore());

  const killSwitchCache: KillSwitchCachePort =
    options.killSwitchCache ??
    (options.redisCacheClient
      ? new RedisKillSwitchCache(options.redisCacheClient)
      : new InMemoryKillSwitchCache());

  const queueBroker: QueueBrokerPort =
    options.queueBroker ??
    (options.redisConnection
      ? new BullMqQueueBroker({
          connection: options.redisConnection,
          prefix: options.queuePrefix,
          defaultMaxAttempts: options.retryPolicy?.maxAttempts,
        })
      : new InMemoryQueueBroker());

  const sinks: AlertSinkPort[] = [
    new ConsoleStructuredAlertSink(logger),
    new AuditAlertSink(auditWriter),
    ...(options.extraAlertSinks ?? []),
  ];
  if (options.alertWebhookUrl) {
    sinks.push(
      new WebhookAlertSink({
        webhookUrl: options.alertWebhookUrl,
        allowHttpInTests: options.allowInsecureWebhookHttpInTests,
      }),
    );
  }
  const alertSink = new CompositeAlertSink(sinks, logger);

  const outboxPublisher = new OutboxPublisher(outboxStore, options.now);
  const outboxRelay = new OutboxRelayService({
    outboxStore,
    queueBroker,
    deadLetterStore,
    alertSink,
    logger,
    maxRelayAttempts: options.retryPolicy?.maxAttempts,
    retryPolicy: options.retryPolicy,
  });
  const outboxPoller = new OutboxPoller({
    relayService: outboxRelay,
    batchSize: options.outboxBatchSize,
    pollIntervalMs: options.outboxPollIntervalMs,
    logger,
  });
  const dlqService = new DeadLetterService({
    deadLetterStore,
    queueBroker,
    logger,
  });
  const killSwitch = new KillSwitchManager({
    store: killSwitchStore,
    cache: killSwitchCache,
    audit: auditWriter,
    cacheTtlMs: options.killSwitchCacheTtlMs,
  });

  const mode: QueueModule['mode'] = options.db
    ? options.redisConnection
      ? 'postgres+bullmq'
      : 'postgres+in-memory'
    : 'in-memory';

  return {
    mode,
    outboxStore,
    queueBroker,
    idempotencyStore,
    deadLetterStore,
    killSwitchStore,
    alertSink,
    auditWriter,
    outboxPublisher,
    outboxRelay,
    outboxPoller,
    dlqService,
    killSwitch,
    relayPendingOutboxEvents(batchSize: number) {
      return outboxRelay.relayPendingOutboxEvents(batchSize);
    },
    registerIdempotentConsumer<TTopic extends OutboxTopic>(
      topic: TTopic,
      handler: (msg: TopicEventPayload<TTopic>, ctx: JobContext) => Promise<void>,
      overrides: Partial<IdempotentConsumerDeps> = {},
    ) {
      const consumer = registerConsumerWithDeps(topic, handler, {
        idempotencyStore,
        deadLetterStore,
        alertSink,
        bullMqDlq: options.bullMqDlq,
        logger,
        retryPolicy: options.retryPolicy,
        ...overrides,
      });
      if (queueBroker instanceof InMemoryQueueBroker) {
        queueBroker.registerHandler(consumer);
      }
      return consumer;
    },
    replayDeadLetterJob(
      dlqId: string,
      adminActorId: string,
      replayOptions?: ReplayDeadLetterOptions,
    ) {
      return dlqService.replayDeadLetterJob(dlqId, adminActorId, replayOptions);
    },
    async close() {
      await outboxPoller.stop();
      if (queueBroker.close) {
        await queueBroker.close();
      }
    },
  };
}

let defaultQueueModule: QueueModule | null = null;

export function configureDefaultQueueModule(module: QueueModule): void {
  defaultQueueModule = module;
}

export function getDefaultQueueModule(): QueueModule {
  if (!defaultQueueModule) {
    throw new QueueConfigurationError(
      'Módulo @repo/queue no inicializado. Llama configureDefaultQueueModule() o pasa dependencias explícitas.',
    );
  }
  return defaultQueueModule;
}

/**
 * Firma contractual #1 del Paper Maestro (Módulo 6):
 * Lee `outbox_events WHERE status = 'PENDING' FOR UPDATE SKIP LOCKED`,
 * publica al bus de colas y marca `DISPATCHED`.
 */
export async function relayPendingOutboxEvents(
  batchSize: number,
  relayService?: Pick<OutboxRelayService, 'relayPendingOutboxEvents'>,
): Promise<number> {
  const target = relayService ?? getDefaultQueueModule().outboxRelay;
  return target.relayPendingOutboxEvents(batchSize);
}

/**
 * Firma contractual #2 del Paper Maestro (Módulo 6):
 * Registra clave de procesamiento en `processed_queue_jobs`, maneja reintentos
 * (1m, 5m, 15m, 1h + jitter) y envía a `dead_letter_jobs` tras agotar intentos disparando alerta.
 */
export function registerIdempotentConsumer<TTopic extends OutboxTopic>(
  topic: TTopic,
  handler: (msg: TopicEventPayload<TTopic>, ctx: JobContext) => Promise<void>,
  deps?: IdempotentConsumerDeps,
): WorkerHandler<TopicEventPayload<TTopic>>;
export function registerIdempotentConsumer<TPayload extends Record<string, unknown>>(
  topic: OutboxTopic,
  handler: (msg: TPayload, ctx: JobContext) => Promise<void>,
  deps?: IdempotentConsumerDeps,
): WorkerHandler<TPayload>;
export function registerIdempotentConsumer<TPayload extends Record<string, unknown>>(
  topic: OutboxTopic,
  handler: (msg: TPayload, ctx: JobContext) => Promise<void>,
  deps?: IdempotentConsumerDeps,
): WorkerHandler<TPayload> {
  if (deps) {
    return registerConsumerWithDeps(topic, handler, deps);
  }
  const mod = getDefaultQueueModule();
  return registerConsumerWithDeps(topic, handler, {
    idempotencyStore: mod.idempotencyStore,
    deadLetterStore: mod.deadLetterStore,
    alertSink: mod.alertSink,
  }) as WorkerHandler<TPayload>;
}

/**
 * Firma contractual #3 del Paper Maestro (Módulo 6):
 * Permite a operaciones reintentar una orden fallida tras corregir el problema.
 */
export async function replayDeadLetterJob(
  dlqId: string,
  adminActorId: string,
  options?: ReplayDeadLetterOptions & {
    dlqService?: Pick<DeadLetterService, 'replayDeadLetterJob'> | undefined;
  },
): Promise<void> {
  const target = options?.dlqService ?? getDefaultQueueModule().dlqService;
  await target.replayDeadLetterJob(dlqId, adminActorId, options);
}

export { mountBullMqWorker };
export type { OutboxEvent };
