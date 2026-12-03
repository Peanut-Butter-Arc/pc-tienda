import crypto from 'node:crypto';
import { z } from 'zod';
import {
  DomainError,
  OutboxStatusSchema,
  OutboxTopicSchema,
  type DeadLetterJobDTO,
  type OutboxEvent,
  type OutboxStatus,
  type OutboxTopic,
} from '@repo/contracts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Preserva UUIDs válidos y convierte identificadores de texto arbitrarios
 * en UUIDs deterministas RFC 4122 para columnas `uuid` en Postgres.
 */
export function toDeterministicUuid(input: string, namespace = 'pc-tienda:queue'): string {
  if (UUID_REGEX.test(input)) {
    return input.toLowerCase();
  }
  const hash = crypto.createHash('sha256').update(`${namespace}:${input}`).digest('hex');
  const part1 = hash.slice(0, 8);
  const part2 = hash.slice(8, 12);
  const part3 = `5${hash.slice(13, 16)}`;
  const variantByte = (Number.parseInt(hash.slice(16, 18), 16) & 0x3f) | 0x80;
  const part4 = `${variantByte.toString(16).padStart(2, '0')}${hash.slice(18, 20)}`;
  const part5 = hash.slice(20, 32);
  return `${part1}-${part2}-${part3}-${part4}-${part5}`;
}

export const QueueJobEnvelopeSchema = z.object({
  jobId: z.string().min(1),
  topic: OutboxTopicSchema,
  payload: z.record(z.unknown()),
  correlationId: z.string().min(1),
  idempotencyKey: z.string().min(1),
  outboxEventId: z.string().min(1).nullable().default(null),
  replayedFromDlqId: z.string().min(1).nullable().default(null),
  enqueuedAtIso: z.string().min(1),
});

export type QueueJobEnvelope<TPayload = Record<string, unknown>> = Omit<
  z.infer<typeof QueueJobEnvelopeSchema>,
  'payload'
> & {
  payload: TPayload;
};

export interface OutboxRecord {
  id: string;
  topic: OutboxTopic;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  correlationId: string;
  status: OutboxStatus;
  attempts: number;
  availableAt: string;
  dispatchedAt: string | null;
  lastError: string | null;
  lockedUntil: string | null;
  createdAt: string;
}

export const OutboxRecordSchema = z.object({
  id: z.string().min(1),
  topic: OutboxTopicSchema,
  aggregateType: z.string().min(1),
  aggregateId: z.string().min(1),
  payload: z.record(z.unknown()),
  correlationId: z.string().min(1),
  status: OutboxStatusSchema,
  attempts: z.number().int().nonnegative(),
  availableAt: z.string().min(1),
  dispatchedAt: z.string().nullable(),
  lastError: z.string().nullable(),
  lockedUntil: z.string().nullable(),
  createdAt: z.string().min(1),
});

export interface JobContext {
  jobId: string;
  outboxEventId: string | null;
  idempotencyKey: string;
  correlationId: string;
  topic: OutboxTopic;
  attemptNumber: number;
  maxAttempts: number;
  replayedFromDlqId: string | null;
}

export interface JobExecutionMeta {
  jobId?: string | undefined;
  attemptNumber?: number | undefined;
  maxAttempts?: number | undefined;
  sourceQueue?: string | undefined;
  /** Si es false, el consumidor retorna el estado de fallo sin relanzar después de mandar a DLQ. */
  rethrowOnError?: boolean | undefined;
}

export type ConsumeOutcome =
  | {
      status: 'PROCESSED';
      idempotencyKey: string;
      dlqId?: undefined;
    }
  | {
      status: 'SKIPPED_DUPLICATE';
      idempotencyKey: string;
      dlqId?: undefined;
    }
  | {
      status: 'MOVED_TO_DLQ';
      idempotencyKey: string;
      dlqId: string;
    };

export interface WorkerHandler<TPayload = OutboxEvent> {
  readonly topic: OutboxTopic;
  process(
    envelope: QueueJobEnvelope<TPayload | Record<string, unknown>>,
    meta?: JobExecutionMeta,
  ): Promise<ConsumeOutcome>;
}

/**
 * Error de negocio no recuperable que debe enviarse directo a DLQ sin gastar reintentos.
 */
export class NonRetryableJobError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('VALIDATION_ERROR', message, 422, details, correlationId);
  }
}

/**
 * Contención concurrente temporal: otro worker ya posee el lease de ejecución de este job.
 */
export class JobExecutionInProgressError extends DomainError {
  constructor(idempotencyKey: string, correlationId?: string) {
    super(
      'CONFLICT',
      `El job ${idempotencyKey} ya está siendo ejecutado por otro worker`,
      409,
      { idempotencyKey },
      correlationId,
    );
  }
}

export class QueueConfigurationError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('VALIDATION_ERROR', message, 500, details);
  }
}

export type { DeadLetterJobDTO, OutboxEvent, OutboxStatus, OutboxTopic };
