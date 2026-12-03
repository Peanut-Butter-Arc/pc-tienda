import type {
  DeadLetterJobDTO,
  DeadLetterStatus,
  OutboxTopic,
} from '@repo/contracts';
import type {
  OutboxRecord,
  QueueJobEnvelope,
} from '../contracts/queue-types.js';

export interface InsertOutboxEventInput {
  id?: string | undefined;
  topic: OutboxTopic;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  correlationId: string;
  availableAtIso?: string | undefined;
}

export interface OutboxStorePort {
  insertPending(input: InsertOutboxEventInput): Promise<OutboxRecord>;
  claimPending(batchSize: number, leaseSeconds: number): Promise<OutboxRecord[]>;
  markDispatched(outboxId: string): Promise<boolean>;
  markRetryOrFailed(
    outboxId: string,
    errorMessage: string,
    retryDelaySeconds: number,
    maxAttempts: number,
  ): Promise<'PENDING' | 'FAILED'>;
  getById(outboxId: string): Promise<OutboxRecord | null>;
}

export interface EnqueueOptions {
  jobId?: string | undefined;
  delaySeconds?: number | undefined;
  maxAttempts?: number | undefined;
}

export interface QueueBrokerPort {
  enqueue(
    topic: OutboxTopic,
    envelope: QueueJobEnvelope,
    options?: EnqueueOptions,
  ): Promise<void>;
  close?(): Promise<void>;
}

export type IdempotencyClaimResult = 'ACQUIRED' | 'ALREADY_PROCESSED' | 'IN_PROGRESS';

export interface IdempotencyStorePort {
  claimExecution(
    idempotencyKey: string,
    topic: OutboxTopic,
    correlationId: string,
    leaseSeconds: number,
  ): Promise<IdempotencyClaimResult>;
  markCompleted(idempotencyKey: string): Promise<boolean>;
  releaseClaim(idempotencyKey: string): Promise<boolean>;
}

export interface MoveToDeadLetterInput {
  id?: string | undefined;
  outboxEventId: string | null;
  topic: OutboxTopic;
  payload: Record<string, unknown>;
  errorMessage: string;
  attempts: number;
  idempotencyKey: string | null;
  correlationId: string;
  sourceQueue: string | null;
  alertSentAtIso: string | null;
}

export interface DeadLetterStorePort {
  moveToDeadLetter(input: MoveToDeadLetterInput): Promise<string>;
  getById(dlqId: string): Promise<DeadLetterJobDTO | null>;
  list(filter?: { status?: DeadLetterStatus | undefined; limit?: number | undefined }): Promise<DeadLetterJobDTO[]>;
  markReplayedAndAudit(
    dlqId: string,
    adminActorId: string,
    correlationId: string,
  ): Promise<DeadLetterJobDTO>;
}

export interface AlertPayload {
  severity: 'CRITICAL' | 'WARNING';
  title: string;
  message: string;
  topic: OutboxTopic | string;
  dlqId?: string | undefined;
  correlationId: string;
  attempts: number;
  errorMessage: string;
  occurredAtIso: string;
  metadata?: Record<string, unknown> | undefined;
}

export interface AlertSinkPort {
  sendAlert(payload: AlertPayload): Promise<void>;
}

export interface RuntimeFlagRecord {
  flagKey: string;
  flagValue: Record<string, unknown>;
  updatedBy: string | null;
  updatedAtIso: string;
}

export interface KillSwitchStorePort {
  getFlag(flagKey: string): Promise<RuntimeFlagRecord | null>;
  listFlagsByPrefix(prefix: string): Promise<RuntimeFlagRecord[]>;
  upsertFlag(
    flagKey: string,
    flagValue: Record<string, unknown>,
    actorId: string,
  ): Promise<RuntimeFlagRecord>;
}

export interface KillSwitchCachePort {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
}

export interface QueueAuditPort {
  writeAuditLog(entry: {
    actorId: string | null;
    actorRole: string | null;
    action: string;
    entityType: string;
    entityId: string;
    beforeState?: Record<string, unknown> | null | undefined;
    afterState?: Record<string, unknown> | null | undefined;
    correlationId: string;
  }): Promise<void>;
}

export interface QueueLoggerPort {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
  debug(message: string, meta?: Record<string, unknown>): void;
}
