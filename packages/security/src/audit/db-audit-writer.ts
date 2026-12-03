import {
  createServiceWorkerClient,
  insertAuditLog,
  type DbQueryExecutor,
  type TypedServiceDbClient,
} from '@repo/db';
import { ValidationError } from '../contracts/index.js';
import {
  InMemoryAuditLogWriter,
  type AuditLogWriter,
  type RedactedAuditEntry,
} from './audit-logger.service.js';

/**
 * Writer de auditoría forense inmutable sobre PostgreSQL / PGlite vía @repo/db (R-SEC-08).
 */
export class PostgresAuditLogWriter implements AuditLogWriter {
  constructor(private readonly executor: DbQueryExecutor) {}

  async write(entry: RedactedAuditEntry): Promise<void> {
    await insertAuditLog(this.executor, {
      actorId: entry.actorId,
      actorRole: entry.actorRole,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      beforeState: entry.beforeState,
      afterState: entry.afterState,
      ipHash: entry.ipHash,
      correlationId: entry.correlationId,
    });
  }
}

/**
 * Writer de auditoría forense sobre Supabase PostgREST usando cliente service_role (R-SEC-08).
 */
export class SupabaseAuditLogWriter implements AuditLogWriter {
  constructor(private readonly client: TypedServiceDbClient) {}

  async write(entry: RedactedAuditEntry): Promise<void> {
    const { error } = await this.client.from('audit_logs').insert({
      actor_id: entry.actorId,
      actor_role: entry.actorRole,
      action: entry.action,
      entity_type: entry.entityType,
      entity_id: entry.entityId,
      before_state: entry.beforeState,
      after_state: entry.afterState,
      ip_hash: entry.ipHash,
      correlation_id: entry.correlationId,
    });

    if (error) {
      throw new ValidationError(`Fallo al persistir audit_logs en Supabase: ${error.message}`, {
        code: error.code,
      });
    }
  }
}

export interface HybridAuditLogWriterOptions {
  dbExecutor?: DbQueryExecutor;
  supabaseClient?: TypedServiceDbClient;
  fallbackWriter?: AuditLogWriter;
  supabaseUrl?: string;
  supabaseSecretKey?: string;
  sandboxMode?: boolean;
}

/**
 * Resuelve el writer de auditoría en modo híbrido:
 * - Si hay executor SQL o cliente Supabase service_role (o variables de entorno reales), persiste en DB.
 * - En local/sandbox/tests sin DB configurada, usa fallbackWriter / InMemoryAuditLogWriter.
 * - En producción estricta (SANDBOX_MODE=false) sin DB configurada ni fallback explícito, falla cerrado.
 */
export function createHybridAuditLogWriter(
  options: HybridAuditLogWriterOptions = {}
): AuditLogWriter {
  if (options.dbExecutor) {
    return new PostgresAuditLogWriter(options.dbExecutor);
  }

  if (options.supabaseClient) {
    return new SupabaseAuditLogWriter(options.supabaseClient);
  }

  const supabaseUrl = options.supabaseUrl ?? process.env['SUPABASE_URL'];
  const supabaseSecretKey = options.supabaseSecretKey ?? process.env['SUPABASE_SECRET_KEY'];
  const isSandbox = options.sandboxMode ?? process.env['SANDBOX_MODE'] !== 'false';

  if (supabaseUrl && supabaseSecretKey && !isSandbox) {
    const client = createServiceWorkerClient({
      supabaseUrl,
      secretKey: supabaseSecretKey,
    });
    return new SupabaseAuditLogWriter(client);
  }

  if (!isSandbox && !options.fallbackWriter) {
    throw new ValidationError(
      'Modo producción sin SANDBOX_MODE requiere dbExecutor o SUPABASE_URL + SUPABASE_SECRET_KEY para audit_logs'
    );
  }

  return options.fallbackWriter ?? new InMemoryAuditLogWriter();
}
