import { z } from 'zod';
import type { DbQueryExecutor } from '../client.js';
import { ValidationError } from '../contracts/index.js';

export const PersistedAuditLogSchema = z.object({
  actorId: z.string().uuid().nullable().optional(),
  actorRole: z.string().nullable().optional(),
  action: z.string().min(1),
  entityType: z.string().min(1),
  entityId: z.string().min(1),
  beforeState: z.record(z.unknown()).nullable().optional(),
  afterState: z.record(z.unknown()).nullable().optional(),
  ipHash: z.string().nullable().optional(),
  correlationId: z.string().uuid(),
});

export type PersistedAuditLogRecord = z.input<typeof PersistedAuditLogSchema>;

export async function insertAuditLog(
  executor: DbQueryExecutor,
  rawRecord: PersistedAuditLogRecord
): Promise<void> {
  const parsed = PersistedAuditLogSchema.safeParse(rawRecord);
  if (!parsed.success) {
    throw new ValidationError('Registro de auditoría inválido', {
      issues: parsed.error.issues,
    });
  }

  const record = parsed.data;
  await executor.query(
    `INSERT INTO public.audit_logs (
       actor_id,
       actor_role,
       action,
       entity_type,
       entity_id,
       before_state,
       after_state,
       ip_hash,
       correlation_id
     ) VALUES ($1::uuid, $2::text, $3::text, $4::text, $5::text, $6::jsonb, $7::jsonb, $8::text, $9::uuid)`,
    [
      record.actorId ?? null,
      record.actorRole ?? null,
      record.action,
      record.entityType,
      record.entityId,
      record.beforeState ? JSON.stringify(record.beforeState) : null,
      record.afterState ? JSON.stringify(record.afterState) : null,
      record.ipHash ?? null,
      record.correlationId,
    ]
  );
}
