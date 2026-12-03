import crypto from 'node:crypto';
import {
  ConflictError,
  NotFoundError,
  type DeadLetterJobDTO,
  type DeadLetterStatus,
  type OutboxTopic,
} from '@repo/contracts';
import type {
  OutboxRecord,
  QueueJobEnvelope,
  WorkerHandler,
} from '../contracts/queue-types.js';
import type {
  EnqueueOptions,
  IdempotencyClaimResult,
  IdempotencyStorePort,
  InsertOutboxEventInput,
  KillSwitchCachePort,
  KillSwitchStorePort,
  MoveToDeadLetterInput,
  OutboxStorePort,
  QueueAuditPort,
  QueueBrokerPort,
  RuntimeFlagRecord,
  DeadLetterStorePort,
} from '../ports/queue-ports.js';
import { executeWithRetrySchedule } from '../consumer/idempotent-consumer.js';

export class InMemoryOutboxStore implements OutboxStorePort {
  public readonly records = new Map<string, OutboxRecord>();

  constructor(private readonly nowMs: () => number = () => Date.now()) {}

  public async insertPending(input: InsertOutboxEventInput): Promise<OutboxRecord> {
    const id = input.id ?? crypto.randomUUID();
    const nowIso = new Date(this.nowMs()).toISOString();
    const rec: OutboxRecord = {
      id,
      topic: input.topic,
      aggregateType: input.aggregateType,
      aggregateId: input.aggregateId,
      payload: structuredClone(input.payload),
      correlationId: input.correlationId,
      status: 'PENDING',
      attempts: 0,
      availableAt: input.availableAtIso ?? nowIso,
      dispatchedAt: null,
      lastError: null,
      lockedUntil: null,
      createdAt: nowIso,
    };
    this.records.set(id, rec);
    return structuredClone(rec);
  }

  public async claimPending(batchSize: number, leaseSeconds: number): Promise<OutboxRecord[]> {
    const now = this.nowMs();
    const leaseIso = new Date(now + leaseSeconds * 1000).toISOString();

    const eligible = Array.from(this.records.values())
      .filter((r) => {
        if (r.status === 'PENDING') {
          return Date.parse(r.availableAt) <= now;
        }
        if (r.status === 'PROCESSING' && r.lockedUntil) {
          return Date.parse(r.lockedUntil) <= now;
        }
        return false;
      })
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(0, batchSize);

    for (const row of eligible) {
      row.status = 'PROCESSING';
      row.lockedUntil = leaseIso;
      row.attempts += 1;
    }

    return eligible.map((r) => structuredClone(r));
  }

  public async markDispatched(outboxId: string): Promise<boolean> {
    const row = this.records.get(outboxId);
    if (!row || (row.status !== 'PENDING' && row.status !== 'PROCESSING')) {
      return false;
    }
    row.status = 'DISPATCHED';
    row.dispatchedAt = new Date(this.nowMs()).toISOString();
    row.lockedUntil = null;
    row.lastError = null;
    return true;
  }

  public async markRetryOrFailed(
    outboxId: string,
    errorMessage: string,
    retryDelaySeconds: number,
    maxAttempts: number,
  ): Promise<'PENDING' | 'FAILED'> {
    const row = this.records.get(outboxId);
    if (!row) throw new NotFoundError(`Outbox ${outboxId} no encontrado`);

    row.lockedUntil = null;
    row.lastError = errorMessage;
    if (row.attempts >= maxAttempts) {
      row.status = 'FAILED';
      return 'FAILED';
    }

    row.status = 'PENDING';
    row.availableAt = new Date(this.nowMs() + Math.max(1, retryDelaySeconds) * 1000).toISOString();
    return 'PENDING';
  }

  public async getById(outboxId: string): Promise<OutboxRecord | null> {
    const row = this.records.get(outboxId);
    return row ? structuredClone(row) : null;
  }
}

export class InMemoryQueueBroker implements QueueBrokerPort {
  public readonly enqueued: Array<{
    topic: OutboxTopic;
    envelope: QueueJobEnvelope;
    options: EnqueueOptions;
  }> = [];

  private readonly handlers = new Map<OutboxTopic, WorkerHandler<Record<string, unknown>>>();

  public registerHandler<TPayload extends Record<string, unknown>>(
    handler: WorkerHandler<TPayload>,
  ): void {
    this.handlers.set(handler.topic, handler as unknown as WorkerHandler<Record<string, unknown>>);
  }

  public async enqueue(
    topic: OutboxTopic,
    envelope: QueueJobEnvelope,
    options: EnqueueOptions = {},
  ): Promise<void> {
    this.enqueued.push({
      topic,
      envelope: structuredClone(envelope),
      options: { ...options },
    });
  }

  public async drainAll(sleepFn: (ms: number) => Promise<void> = async () => {}): Promise<number> {
    let processed = 0;
    while (this.enqueued.length > 0) {
      const next = this.enqueued.shift();
      if (!next) break;
      const handler = this.handlers.get(next.topic);
      if (!handler) continue;
      await executeWithRetrySchedule(handler, next.envelope, {
        sleepFn,
        retryPolicy: next.options.maxAttempts
          ? { maxAttempts: next.options.maxAttempts }
          : undefined,
      });
      processed += 1;
    }
    return processed;
  }
}

export class InMemoryIdempotencyStore implements IdempotencyStorePort {
  private readonly entries = new Map<
    string,
    {
      topic: OutboxTopic;
      status: 'IN_PROGRESS' | 'COMPLETED';
      lockedUntilMs: number | null;
      correlationId: string;
    }
  >();

  constructor(private readonly nowMs: () => number = () => Date.now()) {}

  public async claimExecution(
    idempotencyKey: string,
    topic: OutboxTopic,
    correlationId: string,
    leaseSeconds: number,
  ): Promise<IdempotencyClaimResult> {
    const now = this.nowMs();
    const existing = this.entries.get(idempotencyKey);
    if (!existing) {
      this.entries.set(idempotencyKey, {
        topic,
        status: 'IN_PROGRESS',
        lockedUntilMs: now + leaseSeconds * 1000,
        correlationId,
      });
      return 'ACQUIRED';
    }

    if (existing.status === 'COMPLETED') {
      return 'ALREADY_PROCESSED';
    }

    if (existing.lockedUntilMs !== null && existing.lockedUntilMs <= now) {
      existing.lockedUntilMs = now + leaseSeconds * 1000;
      existing.correlationId = correlationId;
      return 'ACQUIRED';
    }

    return 'IN_PROGRESS';
  }

  public async markCompleted(idempotencyKey: string): Promise<boolean> {
    const existing = this.entries.get(idempotencyKey);
    if (!existing) return false;
    existing.status = 'COMPLETED';
    existing.lockedUntilMs = null;
    return true;
  }

  public async releaseClaim(idempotencyKey: string): Promise<boolean> {
    const existing = this.entries.get(idempotencyKey);
    if (!existing || existing.status !== 'IN_PROGRESS') return false;
    this.entries.delete(idempotencyKey);
    return true;
  }

  public hasCompleted(idempotencyKey: string): boolean {
    return this.entries.get(idempotencyKey)?.status === 'COMPLETED';
  }
}

export class InMemoryDeadLetterStore implements DeadLetterStorePort {
  public readonly jobs = new Map<string, DeadLetterJobDTO>();

  constructor(
    private readonly audit?: QueueAuditPort | undefined,
    private readonly nowMs: () => number = () => Date.now(),
  ) {}

  public async moveToDeadLetter(input: MoveToDeadLetterInput): Promise<string> {
    const id = input.id ?? crypto.randomUUID();
    const record: DeadLetterJobDTO = {
      id,
      outboxEventId: input.outboxEventId,
      topic: input.topic,
      payload: structuredClone(input.payload),
      errorMessage: input.errorMessage,
      attempts: input.attempts,
      idempotencyKey: input.idempotencyKey,
      correlationId: input.correlationId,
      sourceQueue: input.sourceQueue,
      status: 'PENDING_REPLAY',
      alertSentAt: input.alertSentAtIso,
      replayedAt: null,
      replayedBy: null,
      createdAt: new Date(this.nowMs()).toISOString(),
    };
    this.jobs.set(id, record);
    return id;
  }

  public async getById(dlqId: string): Promise<DeadLetterJobDTO | null> {
    const job = this.jobs.get(dlqId);
    return job ? structuredClone(job) : null;
  }

  public async list(
    filter: { status?: DeadLetterStatus | undefined; limit?: number | undefined } = {},
  ): Promise<DeadLetterJobDTO[]> {
    const limit = filter.limit ?? 50;
    return Array.from(this.jobs.values())
      .filter((j) => (!filter.status ? true : j.status === filter.status))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((j) => structuredClone(j));
  }

  public async markReplayedAndAudit(
    dlqId: string,
    adminActorId: string,
    correlationId: string,
  ): Promise<DeadLetterJobDTO> {
    const job = this.jobs.get(dlqId);
    if (!job) {
      throw new NotFoundError(`Trabajo DLQ no encontrado: ${dlqId}`, { dlqId }, correlationId);
    }
    if (job.status === 'REPLAYED' || job.replayedAt !== null) {
      throw new ConflictError(`El trabajo DLQ ${dlqId} ya fue re-procesado`, { dlqId }, correlationId);
    }

    job.status = 'REPLAYED';
    job.replayedAt = new Date(this.nowMs()).toISOString();
    job.replayedBy = adminActorId;

    if (this.audit) {
      await this.audit.writeAuditLog({
        actorId: adminActorId,
        actorRole: 'admin',
        action: 'DLQ_JOB_REPLAYED',
        entityType: 'dead_letter_job',
        entityId: dlqId,
        beforeState: { status: 'PENDING_REPLAY' },
        afterState: { status: 'REPLAYED', replayedBy: adminActorId },
        correlationId,
      });
    }

    return structuredClone(job);
  }
}

export class InMemoryKillSwitchStore implements KillSwitchStorePort {
  private readonly flags = new Map<string, RuntimeFlagRecord>();

  constructor(private readonly nowMs: () => number = () => Date.now()) {}

  public async getFlag(flagKey: string): Promise<RuntimeFlagRecord | null> {
    const rec = this.flags.get(flagKey);
    return rec ? structuredClone(rec) : null;
  }

  public async listFlagsByPrefix(prefix: string): Promise<RuntimeFlagRecord[]> {
    return Array.from(this.flags.values())
      .filter((f) => f.flagKey.startsWith(prefix))
      .sort((a, b) => a.flagKey.localeCompare(b.flagKey))
      .map((f) => structuredClone(f));
  }

  public async upsertFlag(
    flagKey: string,
    flagValue: Record<string, unknown>,
    actorId: string,
  ): Promise<RuntimeFlagRecord> {
    const rec: RuntimeFlagRecord = {
      flagKey,
      flagValue: structuredClone(flagValue),
      updatedBy: actorId,
      updatedAtIso: new Date(this.nowMs()).toISOString(),
    };
    this.flags.set(flagKey, rec);
    return structuredClone(rec);
  }
}

export class InMemoryKillSwitchCache implements KillSwitchCachePort {
  private readonly store = new Map<string, { value: string; expiresAtMs: number }>();

  constructor(private readonly nowMs: () => number = () => Date.now()) {}

  public async get(key: string): Promise<string | null> {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (this.nowMs() >= entry.expiresAtMs) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  public async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.store.set(key, {
      value,
      expiresAtMs: this.nowMs() + ttlSeconds * 1000,
    });
  }

  public async del(key: string): Promise<void> {
    this.store.delete(key);
  }
}

export class InMemoryQueueAuditWriter implements QueueAuditPort {
  public readonly entries: Array<{
    actorId: string | null;
    actorRole: string | null;
    action: string;
    entityType: string;
    entityId: string;
    beforeState?: Record<string, unknown> | null | undefined;
    afterState?: Record<string, unknown> | null | undefined;
    correlationId: string;
  }> = [];

  public async writeAuditLog(entry: {
    actorId: string | null;
    actorRole: string | null;
    action: string;
    entityType: string;
    entityId: string;
    beforeState?: Record<string, unknown> | null | undefined;
    afterState?: Record<string, unknown> | null | undefined;
    correlationId: string;
  }): Promise<void> {
    this.entries.push(structuredClone(entry));
  }
}
