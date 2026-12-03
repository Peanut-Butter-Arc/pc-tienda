import crypto from 'node:crypto';
import {
  ConflictError,
  DeadLetterJobDTOSchema,
  NotFoundError,
  OutboxStatusSchema,
  OutboxTopicSchema,
  ValidationError,
  type DeadLetterJobDTO,
  type DeadLetterStatus,
  type OutboxTopic,
} from '@repo/contracts';
import { insertAuditLog, type DbQueryExecutor } from '@repo/db';
import {
  toDeterministicUuid,
  type OutboxRecord,
} from '../contracts/queue-types.js';
import type {
  DeadLetterStorePort,
  IdempotencyClaimResult,
  IdempotencyStorePort,
  InsertOutboxEventInput,
  KillSwitchStorePort,
  MoveToDeadLetterInput,
  OutboxStorePort,
  QueueAuditPort,
  RuntimeFlagRecord,
} from '../ports/queue-ports.js';

interface RawOutboxRow {
  id: string;
  topic: string;
  aggregate_type: string;
  aggregate_id: string;
  payload: unknown;
  correlation_id: string;
  status: string;
  attempts: number;
  available_at: string | Date;
  dispatched_at: string | Date | null;
  last_error: string | null;
  locked_until: string | Date | null;
  created_at: string | Date;
}

interface RawDlqRow {
  id: string;
  outbox_event_id: string | null;
  topic: string;
  payload: unknown;
  error_message: string;
  attempts: number;
  idempotency_key: string | null;
  correlation_id: string | null;
  source_queue: string | null;
  status: string;
  alert_sent_at: string | Date | null;
  replayed_at: string | Date | null;
  replayed_by: string | null;
  created_at: string | Date;
}

function toIso(value: string | Date | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function parseJsonObject(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    return JSON.parse(value) as Record<string, unknown>;
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function mapOutboxRow(row: RawOutboxRow): OutboxRecord {
  return {
    id: row.id,
    topic: OutboxTopicSchema.parse(row.topic),
    aggregateType: row.aggregate_type,
    aggregateId: row.aggregate_id,
    payload: parseJsonObject(row.payload),
    correlationId: row.correlation_id,
    status: OutboxStatusSchema.parse(row.status),
    attempts: Number(row.attempts),
    availableAt: toIso(row.available_at) ?? new Date().toISOString(),
    dispatchedAt: toIso(row.dispatched_at),
    lastError: row.last_error ?? null,
    lockedUntil: toIso(row.locked_until),
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
  };
}

function mapDlqRow(row: RawDlqRow): DeadLetterJobDTO {
  return DeadLetterJobDTOSchema.parse({
    id: row.id,
    outboxEventId: row.outbox_event_id,
    topic: OutboxTopicSchema.parse(row.topic),
    payload: parseJsonObject(row.payload),
    errorMessage: row.error_message,
    attempts: Number(row.attempts),
    idempotencyKey: row.idempotency_key,
    correlationId: row.correlation_id,
    sourceQueue: row.source_queue,
    status: row.status,
    alertSentAt: toIso(row.alert_sent_at),
    replayedAt: toIso(row.replayed_at),
    replayedBy: row.replayed_by,
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
  });
}

function extractErrMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    return String((err as { message: unknown }).message);
  }
  return String(err);
}

/**
 * Implementación PostgreSQL del Outbox usando `FOR UPDATE SKIP LOCKED` vía RPCs de `0009`.
 */
export class PostgresOutboxStore implements OutboxStorePort {
  constructor(private readonly db: DbQueryExecutor) {}

  public async insertPending(input: InsertOutboxEventInput): Promise<OutboxRecord> {
    const id = input.id ? toDeterministicUuid(input.id, 'pc-tienda:outbox') : crypto.randomUUID();
    const aggregateId = toDeterministicUuid(input.aggregateId, 'pc-tienda:aggregate');
    const correlationId = toDeterministicUuid(input.correlationId, 'pc-tienda:correlation');
    const availableAt = input.availableAtIso ?? new Date().toISOString();

    const { rows } = await this.db.query<RawOutboxRow>(
      `INSERT INTO public.outbox_events (
         id, topic, aggregate_type, aggregate_id, payload, correlation_id, status, available_at
       ) VALUES ($1::uuid, $2::text, $3::text, $4::uuid, $5::jsonb, $6::uuid, 'PENDING', $7::timestamptz)
       RETURNING *`,
      [
        id,
        input.topic,
        input.aggregateType,
        aggregateId,
        JSON.stringify(input.payload),
        correlationId,
        availableAt,
      ],
    );

    const row = rows[0];
    if (!row) {
      throw new Error('Fallo al insertar evento Outbox en Postgres');
    }
    return mapOutboxRow(row);
  }

  public async claimPending(batchSize: number, leaseSeconds: number): Promise<OutboxRecord[]> {
    if (this.db.rpc) {
      const rows = await this.db.rpc<RawOutboxRow[]>('claim_pending_outbox_events', {
        p_batch_size: batchSize,
        p_lease_seconds: leaseSeconds,
      });
      return Array.isArray(rows) ? rows.map(mapOutboxRow) : [];
    }

    const { rows } = await this.db.query<RawOutboxRow>(
      'SELECT * FROM public.claim_pending_outbox_events($1::integer, $2::integer)',
      [batchSize, leaseSeconds],
    );
    return rows.map(mapOutboxRow);
  }

  public async markDispatched(outboxId: string): Promise<boolean> {
    if (this.db.rpc) {
      return Boolean(
        await this.db.rpc<boolean>('mark_outbox_event_dispatched', {
          p_outbox_id: outboxId,
        }),
      );
    }

    const { rows } = await this.db.query<{ ok: boolean }>(
      'SELECT public.mark_outbox_event_dispatched($1::uuid) AS ok',
      [outboxId],
    );
    return Boolean(rows[0]?.ok);
  }

  public async markRetryOrFailed(
    outboxId: string,
    errorMessage: string,
    retryDelaySeconds: number,
    maxAttempts: number,
  ): Promise<'PENDING' | 'FAILED'> {
    if (this.db.rpc) {
      const status = await this.db.rpc<string>('mark_outbox_event_retry_or_failed', {
        p_outbox_id: outboxId,
        p_error_message: errorMessage,
        p_retry_delay_seconds: retryDelaySeconds,
        p_max_attempts: maxAttempts,
      });
      return status === 'FAILED' ? 'FAILED' : 'PENDING';
    }

    const { rows } = await this.db.query<{ status: string }>(
      'SELECT public.mark_outbox_event_retry_or_failed($1::uuid, $2::text, $3::integer, $4::integer) AS status',
      [outboxId, errorMessage, retryDelaySeconds, maxAttempts],
    );
    return rows[0]?.status === 'FAILED' ? 'FAILED' : 'PENDING';
  }

  public async getById(outboxId: string): Promise<OutboxRecord | null> {
    const { rows } = await this.db.query<RawOutboxRow>(
      'SELECT * FROM public.outbox_events WHERE id = $1::uuid',
      [outboxId],
    );
    return rows[0] ? mapOutboxRow(rows[0]) : null;
  }
}

/**
 * Implementación PostgreSQL de `processed_queue_jobs` con lock de ejecución concurrente (R-OPS-01).
 */
export class PostgresIdempotencyStore implements IdempotencyStorePort {
  constructor(private readonly db: DbQueryExecutor) {}

  public async claimExecution(
    idempotencyKey: string,
    topic: OutboxTopic,
    correlationId: string,
    leaseSeconds: number,
  ): Promise<IdempotencyClaimResult> {
    const corrUuid = toDeterministicUuid(correlationId, 'pc-tienda:correlation');
    let result: string | undefined;

    if (this.db.rpc) {
      result = await this.db.rpc<string>('claim_queue_job_execution', {
        p_idempotency_key: idempotencyKey,
        p_topic: topic,
        p_correlation_id: corrUuid,
        p_lease_seconds: leaseSeconds,
      });
    } else {
      const { rows } = await this.db.query<{ status: string }>(
        'SELECT public.claim_queue_job_execution($1::text, $2::text, $3::uuid, $4::integer) AS status',
        [idempotencyKey, topic, corrUuid, leaseSeconds],
      );
      result = rows[0]?.status;
    }

    if (result === 'ALREADY_PROCESSED' || result === 'IN_PROGRESS') {
      return result;
    }
    return 'ACQUIRED';
  }

  public async markCompleted(idempotencyKey: string): Promise<boolean> {
    if (this.db.rpc) {
      return Boolean(
        await this.db.rpc<boolean>('complete_queue_job_execution', {
          p_idempotency_key: idempotencyKey,
        }),
      );
    }

    const { rows } = await this.db.query<{ ok: boolean }>(
      'SELECT public.complete_queue_job_execution($1::text) AS ok',
      [idempotencyKey],
    );
    return Boolean(rows[0]?.ok);
  }

  public async releaseClaim(idempotencyKey: string): Promise<boolean> {
    if (this.db.rpc) {
      return Boolean(
        await this.db.rpc<boolean>('release_queue_job_claim', {
          p_idempotency_key: idempotencyKey,
        }),
      );
    }

    const { rows } = await this.db.query<{ ok: boolean }>(
      'SELECT public.release_queue_job_claim($1::text) AS ok',
      [idempotencyKey],
    );
    return Boolean(rows[0]?.ok);
  }
}

/**
 * Implementación PostgreSQL de `dead_letter_jobs` + replay auditado.
 */
export class PostgresDeadLetterStore implements DeadLetterStorePort {
  constructor(private readonly db: DbQueryExecutor) {}

  public async moveToDeadLetter(input: MoveToDeadLetterInput): Promise<string> {
    const corrUuid = toDeterministicUuid(input.correlationId, 'pc-tienda:correlation');
    if (this.db.rpc) {
      const dlqId = await this.db.rpc<string>('move_job_to_dlq', {
        p_outbox_event_id: input.outboxEventId,
        p_topic: input.topic,
        p_payload: input.payload,
        p_error_message: input.errorMessage,
        p_attempts: input.attempts,
        p_idempotency_key: input.idempotencyKey,
        p_correlation_id: corrUuid,
        p_source_queue: input.sourceQueue,
        p_alert_sent_at: input.alertSentAtIso,
      });
      return String(dlqId);
    }

    const { rows } = await this.db.query<{ dlq_id: string }>(
      `SELECT public.move_job_to_dlq(
         $1::uuid, $2::text, $3::jsonb, $4::text, $5::integer,
         $6::text, $7::uuid, $8::text, $9::timestamptz
       ) AS dlq_id`,
      [
        input.outboxEventId,
        input.topic,
        JSON.stringify(input.payload),
        input.errorMessage,
        input.attempts,
        input.idempotencyKey,
        corrUuid,
        input.sourceQueue,
        input.alertSentAtIso,
      ],
    );
    const dlqId = rows[0]?.dlq_id;
    if (!dlqId) throw new Error('move_job_to_dlq no retornó ID');
    return dlqId;
  }

  public async getById(dlqId: string): Promise<DeadLetterJobDTO | null> {
    const { rows } = await this.db.query<RawDlqRow>(
      'SELECT * FROM public.dead_letter_jobs WHERE id = $1::uuid',
      [dlqId],
    );
    return rows[0] ? mapDlqRow(rows[0]) : null;
  }

  public async list(
    filter: { status?: DeadLetterStatus | undefined; limit?: number | undefined } = {},
  ): Promise<DeadLetterJobDTO[]> {
    const limit = Math.min(100, Math.max(1, filter.limit ?? 50));
    if (filter.status) {
      const { rows } = await this.db.query<RawDlqRow>(
        `SELECT * FROM public.dead_letter_jobs
         WHERE status = $1::text
         ORDER BY created_at DESC
         LIMIT $2::integer`,
        [filter.status, limit],
      );
      return rows.map(mapDlqRow);
    }

    const { rows } = await this.db.query<RawDlqRow>(
      `SELECT * FROM public.dead_letter_jobs
       ORDER BY created_at DESC
       LIMIT $1::integer`,
      [limit],
    );
    return rows.map(mapDlqRow);
  }

  public async markReplayedAndAudit(
    dlqId: string,
    adminActorId: string,
    correlationId: string,
  ): Promise<DeadLetterJobDTO> {
    const dlqUuid = toDeterministicUuid(dlqId, 'pc-tienda:dlq');
    const actorUuid = toDeterministicUuid(adminActorId, 'pc-tienda:actor');
    const corrUuid = toDeterministicUuid(correlationId, 'pc-tienda:correlation');

    try {
      let raw: unknown;
      if (this.db.rpc) {
        raw = await this.db.rpc<unknown>('replay_dead_letter_job', {
          p_dlq_id: dlqUuid,
          p_admin_actor_id: actorUuid,
          p_correlation_id: corrUuid,
        });
      } else {
        const { rows } = await this.db.query<{ res: unknown }>(
          'SELECT public.replay_dead_letter_job($1::uuid, $2::uuid, $3::uuid) AS res',
          [dlqUuid, actorUuid, corrUuid],
        );
        raw = rows[0]?.res;
      }

      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      return DeadLetterJobDTOSchema.parse(parsed);
    } catch (err) {
      const msg = extractErrMessage(err);
      if (msg.includes('DLQ_JOB_NOT_FOUND')) {
        throw new NotFoundError(`Trabajo DLQ no encontrado: ${dlqId}`, { dlqId }, correlationId);
      }
      if (msg.includes('DLQ_JOB_ALREADY_REPLAYED')) {
        throw new ConflictError(`El trabajo DLQ ${dlqId} ya fue re-procesado`, { dlqId }, correlationId);
      }
      throw err;
    }
  }
}

export class PostgresKillSwitchStore implements KillSwitchStorePort {
  constructor(private readonly db: DbQueryExecutor) {}

  public async getFlag(flagKey: string): Promise<RuntimeFlagRecord | null> {
    const { rows } = await this.db.query<{
      flag_key: string;
      flag_value: unknown;
      updated_by: string | null;
      updated_at: string | Date;
    }>('SELECT flag_key, flag_value, updated_by, updated_at FROM public.system_runtime_flags WHERE flag_key = $1::text', [
      flagKey,
    ]);
    const row = rows[0];
    if (!row) return null;
    return {
      flagKey: row.flag_key,
      flagValue: parseJsonObject(row.flag_value),
      updatedBy: row.updated_by,
      updatedAtIso: toIso(row.updated_at) ?? new Date().toISOString(),
    };
  }

  public async listFlagsByPrefix(prefix: string): Promise<RuntimeFlagRecord[]> {
    const { rows } = await this.db.query<{
      flag_key: string;
      flag_value: unknown;
      updated_by: string | null;
      updated_at: string | Date;
    }>(
      `SELECT flag_key, flag_value, updated_by, updated_at
       FROM public.system_runtime_flags
       WHERE flag_key LIKE $1::text
       ORDER BY flag_key ASC
       LIMIT 100`,
      [`${prefix}%`],
    );
    return rows.map((row) => ({
      flagKey: row.flag_key,
      flagValue: parseJsonObject(row.flag_value),
      updatedBy: row.updated_by,
      updatedAtIso: toIso(row.updated_at) ?? new Date().toISOString(),
    }));
  }

  public async upsertFlag(
    flagKey: string,
    flagValue: Record<string, unknown>,
    actorId: string,
  ): Promise<RuntimeFlagRecord> {
    if (!flagKey.trim()) {
      throw new ValidationError('flagKey no puede ser vacío');
    }
    const actorUuid = toDeterministicUuid(actorId, 'pc-tienda:actor');
    const { rows } = await this.db.query<{
      flag_key: string;
      flag_value: unknown;
      updated_by: string | null;
      updated_at: string | Date;
    }>(
      `INSERT INTO public.system_runtime_flags (flag_key, flag_value, updated_by, updated_at)
       VALUES ($1::text, $2::jsonb, $3::uuid, pg_catalog.now())
       ON CONFLICT (flag_key) DO UPDATE
       SET flag_value = EXCLUDED.flag_value,
           updated_by = EXCLUDED.updated_by,
           updated_at = pg_catalog.now()
       RETURNING flag_key, flag_value, updated_by, updated_at`,
      [flagKey, JSON.stringify(flagValue), actorUuid],
    );
    const row = rows[0];
    if (!row) throw new Error('No se pudo persistir system_runtime_flags');
    return {
      flagKey: row.flag_key,
      flagValue: parseJsonObject(row.flag_value),
      updatedBy: row.updated_by,
      updatedAtIso: toIso(row.updated_at) ?? new Date().toISOString(),
    };
  }
}

export class PostgresQueueAuditWriter implements QueueAuditPort {
  constructor(private readonly db: DbQueryExecutor) {}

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
    await insertAuditLog(this.db, {
      actorId: entry.actorId ? toDeterministicUuid(entry.actorId, 'pc-tienda:actor') : null,
      actorRole: entry.actorRole,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      beforeState: entry.beforeState ?? null,
      afterState: entry.afterState ?? null,
      correlationId: toDeterministicUuid(entry.correlationId, 'pc-tienda:correlation'),
    });
  }
}
