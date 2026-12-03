import {
  OutboxEventSchema,
  type OutboxEvent,
  type OutboxTopic,
} from '@repo/contracts';
import {
  JobExecutionInProgressError,
  NonRetryableJobError,
  type ConsumeOutcome,
  type JobContext,
  type JobExecutionMeta,
  type QueueJobEnvelope,
  type WorkerHandler,
} from '../contracts/queue-types.js';
import type {
  AlertSinkPort,
  DeadLetterStorePort,
  IdempotencyStorePort,
  QueueLoggerPort,
} from '../ports/queue-ports.js';
import {
  calculateStaggeredRetryDelayMs,
  DEFAULT_MAX_ATTEMPTS,
  type RetryPolicyConfig,
} from '../retry/backoff-policy.js';

export interface BullMqDlqForwarder {
  add(name: string, data: Record<string, unknown>): Promise<unknown>;
}

export interface IdempotentConsumerDeps {
  idempotencyStore: IdempotencyStorePort;
  deadLetterStore: DeadLetterStorePort;
  alertSink?: AlertSinkPort | undefined;
  bullMqDlq?: BullMqDlqForwarder | undefined;
  logger?: QueueLoggerPort | undefined;
  retryPolicy?: Partial<RetryPolicyConfig> | undefined;
  leaseSeconds?: number | undefined;
  sourceQueue?: string | undefined;
  validatePayload?: boolean | undefined;
}

export type TopicEventPayload<TTopic extends OutboxTopic> = Extract<OutboxEvent, { topic: TTopic }>;

/**
 * R-OPS-01 & R-OPS-02:
 * Envuelve un consumidor de cola con idempotencia en `processed_queue_jobs`,
 * validación Zod de frontera, reintentos (1m, 5m, 15m, 1h + jitter) y
 * transferencia automática a `dead_letter_jobs` + alerta crítica al agotar intentos.
 */
export function registerIdempotentConsumer<TTopic extends OutboxTopic>(
  topic: TTopic,
  handler: (msg: TopicEventPayload<TTopic>, ctx: JobContext) => Promise<void>,
  deps: IdempotentConsumerDeps,
): WorkerHandler<TopicEventPayload<TTopic>>;
export function registerIdempotentConsumer<TPayload extends Record<string, unknown>>(
  topic: OutboxTopic,
  handler: (msg: TPayload, ctx: JobContext) => Promise<void>,
  deps: IdempotentConsumerDeps,
): WorkerHandler<TPayload>;
export function registerIdempotentConsumer<TPayload extends Record<string, unknown>>(
  topic: OutboxTopic,
  handler: (msg: TPayload, ctx: JobContext) => Promise<void>,
  deps: IdempotentConsumerDeps,
): WorkerHandler<TPayload> {
  const leaseSeconds = deps.leaseSeconds ?? 120;
  const defaultMaxAttempts = deps.retryPolicy?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const shouldValidate = deps.validatePayload ?? true;
  const sourceQueue = deps.sourceQueue ?? `queue:${topic}`;

  return {
    topic,
    async process(
      envelope: QueueJobEnvelope<TPayload | Record<string, unknown>>,
      meta: JobExecutionMeta = {},
    ): Promise<ConsumeOutcome> {
      const attemptNumber = Math.max(1, meta.attemptNumber ?? 1);
      const maxAttempts = Math.max(1, meta.maxAttempts ?? defaultMaxAttempts);
      const idempotencyKey =
        envelope.idempotencyKey ||
        (envelope.outboxEventId
          ? `outbox:${envelope.outboxEventId}`
          : `${topic}:${envelope.jobId}`);

      const claim = await deps.idempotencyStore.claimExecution(
        idempotencyKey,
        topic,
        envelope.correlationId,
        leaseSeconds,
      );

      if (claim === 'ALREADY_PROCESSED') {
        deps.logger?.info('Job duplicado ignorado por idempotencia (R-OPS-01)', {
          topic,
          jobId: envelope.jobId,
          idempotencyKey,
          correlationId: envelope.correlationId,
        });
        return { status: 'SKIPPED_DUPLICATE', idempotencyKey };
      }

      if (claim === 'IN_PROGRESS') {
        throw new JobExecutionInProgressError(idempotencyKey, envelope.correlationId);
      }

      const ctx: JobContext = {
        jobId: envelope.jobId,
        outboxEventId: envelope.outboxEventId,
        idempotencyKey,
        correlationId: envelope.correlationId,
        topic,
        attemptNumber,
        maxAttempts,
        replayedFromDlqId: envelope.replayedFromDlqId,
      };

      try {
        let messageToHandle = envelope.payload as TPayload;
        if (shouldValidate) {
          const candidate = {
            ...envelope.payload,
            topic,
            correlationId: envelope.correlationId,
          };
          const parsed = OutboxEventSchema.safeParse(candidate);
          if (!parsed.success) {
            throw new NonRetryableJobError(
              `Payload inválido para tópico ${topic}`,
              { issues: parsed.error.issues },
              envelope.correlationId,
            );
          }
          messageToHandle = parsed.data as unknown as TPayload;
        }

        await handler(messageToHandle, ctx);
        await deps.idempotencyStore.markCompleted(idempotencyKey);

        deps.logger?.info('Job consumido e idempotencia confirmada', {
          topic,
          jobId: envelope.jobId,
          idempotencyKey,
          attemptNumber,
          correlationId: envelope.correlationId,
        });

        return { status: 'PROCESSED', idempotencyKey };
      } catch (err) {
        await deps.idempotencyStore.releaseClaim(idempotencyKey);

        const errorMessage = err instanceof Error ? err.message : String(err);
        const isFinalAttempt = err instanceof NonRetryableJobError || attemptNumber >= maxAttempts;

        deps.logger?.error('Fallo ejecutando consumidor de cola', {
          topic,
          jobId: envelope.jobId,
          idempotencyKey,
          attemptNumber,
          maxAttempts,
          isFinalAttempt,
          correlationId: envelope.correlationId,
          error: errorMessage,
        });

        if (isFinalAttempt) {
          const occurredAtIso = new Date().toISOString();
          let alertSentAtIso: string | null = null;

          if (deps.alertSink) {
            try {
              await deps.alertSink.sendAlert({
                severity: 'CRITICAL',
                title: `Job ${topic} enviado a Dead Letter Queue`,
                message: `El consumidor ${meta.sourceQueue ?? sourceQueue} agotó ${attemptNumber}/${maxAttempts} intentos.`,
                topic,
                correlationId: envelope.correlationId,
                attempts: attemptNumber,
                errorMessage,
                occurredAtIso,
                metadata: {
                  jobId: envelope.jobId,
                  outboxEventId: envelope.outboxEventId,
                  idempotencyKey,
                },
              });
              alertSentAtIso = occurredAtIso;
            } catch {
              alertSentAtIso = null;
            }
          }

          const dlqId = await deps.deadLetterStore.moveToDeadLetter({
            outboxEventId: envelope.outboxEventId,
            topic,
            payload: envelope.payload,
            errorMessage,
            attempts: attemptNumber,
            idempotencyKey,
            correlationId: envelope.correlationId,
            sourceQueue: meta.sourceQueue ?? sourceQueue,
            alertSentAtIso,
          });

          if (deps.bullMqDlq) {
            try {
              await deps.bullMqDlq.add(`dlq:${sourceQueue}:${topic}`, {
                dlqId,
                sourceQueue: meta.sourceQueue ?? sourceQueue,
                originalJobId: envelope.jobId,
                jobName: topic,
                payload: envelope.payload,
                errorMessage,
                attemptsMade: attemptNumber,
                failedAtIso: occurredAtIso,
              });
            } catch (dlqErr) {
              deps.logger?.warn('Error enviando copia a cola BullMQ DLQ', {
                dlqId,
                error: dlqErr instanceof Error ? dlqErr.message : String(dlqErr),
              });
            }
          }

          if (meta.rethrowOnError === false) {
            return { status: 'MOVED_TO_DLQ', idempotencyKey, dlqId };
          }
        }

        throw err;
      }
    },
  };
}

export interface RetryExecutionOptions {
  retryPolicy?: Partial<RetryPolicyConfig> | undefined;
  sleepFn?: ((delayMs: number) => Promise<void>) | undefined;
  sourceQueue?: string | undefined;
}

/**
 * Ejecutor en proceso que aplica los reintentos escalonados (1m, 5m, 15m, 1h + jitter)
 * hasta completar o mover a DLQ. Útil para modo sin Redis y tests deterministas.
 */
export async function executeWithRetrySchedule<TPayload>(
  workerHandler: WorkerHandler<TPayload>,
  envelope: QueueJobEnvelope<TPayload | Record<string, unknown>>,
  options: RetryExecutionOptions = {},
): Promise<ConsumeOutcome> {
  const maxAttempts = options.retryPolicy?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const sleep =
    options.sleepFn ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await workerHandler.process(envelope, {
        attemptNumber: attempt,
        maxAttempts,
        sourceQueue: options.sourceQueue,
        rethrowOnError: false,
      });
    } catch (err) {
      if (err instanceof NonRetryableJobError || attempt >= maxAttempts) {
        throw err;
      }
      const delayMs = calculateStaggeredRetryDelayMs(attempt, options.retryPolicy);
      await sleep(delayMs);
    }
  }

  throw new Error('Estado inalcanzable en executeWithRetrySchedule');
}
