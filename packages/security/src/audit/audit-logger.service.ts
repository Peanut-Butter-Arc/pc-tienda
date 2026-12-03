import { createHash } from 'node:crypto';
import { AuditLogInputSchema, ValidationError, type AuditLogInput } from '../contracts/index.js';

export interface RedactedAuditEntry {
  actorId: string | null;
  actorRole: string | null;
  action: string;
  entityType: string;
  entityId: string;
  beforeState: Record<string, unknown> | null;
  afterState: Record<string, unknown> | null;
  ipHash: string | null;
  correlationId: string;
}

export interface AuditLogWriter {
  write(entry: RedactedAuditEntry): Promise<void>;
}

const SENSITIVE_KEY_PATTERN =
  /password|secret|token|apikey|api_key|authorization|cvv|cvc|pan|card_?number|private_?key|otp_?hash|master_?key|session_?key/i;

function sanitizeStateValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeStateValue(item));
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '***REDACTED***';
      } else {
        out[k] = sanitizeStateValue(v);
      }
    }
    return out;
  }
  return value;
}

export function redactSensitiveAuditData(
  state: Record<string, unknown> | null | undefined
): Record<string, unknown> | null {
  if (!state) {
    return null;
  }
  return sanitizeStateValue(state) as Record<string, unknown>;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Convierte identificadores legacy/sandbox (ej. 'usr_admin_1' o 'corr-1') a un UUID v5 determinista
 * cuando se requiere persistir en columnas uuid de Postgres, preservando UUIDs válidos sin cambio.
 */
export function toDeterministicAuditUuid(rawId: string): string {
  const trimmed = rawId.trim();
  if (UUID_REGEX.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  const digest = createHash('sha256').update(`audit-uuid:${trimmed}`).digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function hashIpAddress(ipAddress: string, salt?: string): string {
  const effectiveSalt = salt ?? process.env['AUDIT_IP_HASH_SALT'] ?? 'pc-tienda-audit-default-salt';
  return createHash('sha256').update(`${effectiveSalt}:${ipAddress.trim()}`).digest('hex');
}

export class InMemoryAuditLogWriter implements AuditLogWriter {
  public readonly entries: RedactedAuditEntry[] = [];

  async write(entry: RedactedAuditEntry): Promise<void> {
    this.entries.push(entry);
  }
}

/**
 * Registra un evento forense inmutable en audit_logs (R-SEC-08).
 * Enmascara secretos/tokens en diffs before/after y hashea la IP del cliente.
 */
export async function writeAuditLog(
  rawEntry: AuditLogInput,
  options?: { writer?: AuditLogWriter; ipHashSalt?: string }
): Promise<RedactedAuditEntry> {
  const parsed = AuditLogInputSchema.safeParse(rawEntry);
  if (!parsed.success) {
    throw new ValidationError('Entrada de audit_logs inválida', {
      issues: parsed.error.issues,
    });
  }

  const data = parsed.data;
  const redacted: RedactedAuditEntry = {
    actorId: data.actorId ?? null,
    actorRole: data.actorRole ?? null,
    action: data.action,
    entityType: data.entityType,
    entityId: data.entityId,
    beforeState: redactSensitiveAuditData(data.beforeState),
    afterState: redactSensitiveAuditData(data.afterState),
    ipHash: data.ipAddress ? hashIpAddress(data.ipAddress, options?.ipHashSalt) : null,
    correlationId: data.correlationId,
  };

  if (options?.writer) {
    await options.writer.write(redacted);
  }

  return redacted;
}
