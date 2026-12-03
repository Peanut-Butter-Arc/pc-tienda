import crypto from 'node:crypto';
import type { DbQueryExecutor, TypedServiceDbClient } from '@repo/db';
import {
  createHybridAuditLogWriter,
  hashOtpChallenge,
  InMemoryAuditLogWriter,
  toDeterministicAuditUuid,
  writeAuditLog,
  type AuditLogWriter,
} from '@repo/security';
import { RepairDomainError } from '../contracts/index.js';
import type { OtpSecurityPort, RepairAuditPort } from '../ports/repair-ports.js';

export interface SecurityOtpAdapterOptions {
  secret?: string | undefined;
  sandboxMode?: boolean | undefined;
}

/**
 * Adaptador de OTP de un solo uso para aprobación de cotizaciones de taller (R-REP-02).
 * Usa el mismo esquema HMAC-SHA256 de @repo/security + crypto.randomInt + timingSafeEqual.
 */
export class SecurityOtpAdapter implements OtpSecurityPort {
  private readonly secret: string;

  constructor(options: SecurityOtpAdapterOptions = {}) {
    const isSandbox = options.sandboxMode ?? process.env['SANDBOX_MODE'] !== 'false';
    const configured =
      options.secret ??
      process.env['REPAIR_OTP_SECRET'] ??
      process.env['SESSION_SIGNING_SECRET'];

    if (!configured || configured.length < 16) {
      if (!isSandbox) {
        throw new RepairDomainError(
          'INVALID_SECURITY_CONFIG',
          'REPAIR_OTP_SECRET o SESSION_SIGNING_SECRET (>= 16 chars) obligatorio en producción',
          500,
        );
      }
      this.secret = 'pc-tienda-repair-otp-sandbox-secret-key';
    } else {
      this.secret = configured;
    }
  }

  public generateNumericOtpAndHash(subjectId = 'repair-quote'): {
    rawOtp: string;
    otpHash: string;
  } {
    const num = crypto.randomInt(0, 1_000_000);
    const rawOtp = String(num).padStart(6, '0');
    const otpHash = hashOtpChallenge(rawOtp, subjectId, this.secret);
    return { rawOtp, otpHash };
  }

  public computeOtpHash(rawOtp: string, subjectId = 'repair-quote'): string {
    return hashOtpChallenge(rawOtp.trim(), subjectId, this.secret);
  }

  public verifyOtpConstantTime(
    rawOtp: string,
    storedHash: string,
    subjectId = 'repair-quote',
  ): boolean {
    const cleaned = rawOtp.trim();
    if (!/^\d{6}$/.test(cleaned)) {
      return false;
    }
    const candidateHex = hashOtpChallenge(cleaned, subjectId, this.secret);
    const a = Buffer.from(candidateHex, 'hex');
    const b = Buffer.from(storedHash, 'hex');
    if (a.length === 0 || a.length !== b.length) {
      return false;
    }
    return crypto.timingSafeEqual(a, b);
  }
}

export interface SecurityRepairAuditAdapterOptions {
  dbExecutor?: DbQueryExecutor | undefined;
  supabaseClient?: TypedServiceDbClient | undefined;
  fallbackWriter?: AuditLogWriter | undefined;
  sandboxMode?: boolean | undefined;
  ipHashSalt?: string | undefined;
}

/**
 * Conecta RepairAuditPort con la bitácora forense inmutable de @repo/security (`public.audit_logs`, R-SEC-08).
 */
export class SecurityRepairAuditAdapter implements RepairAuditPort {
  private readonly writer: AuditLogWriter;
  private readonly ipHashSalt: string | undefined;

  constructor(options: SecurityRepairAuditAdapterOptions = {}) {
    this.writer = createHybridAuditLogWriter({
      dbExecutor: options.dbExecutor,
      supabaseClient: options.supabaseClient,
      fallbackWriter: options.fallbackWriter ?? new InMemoryAuditLogWriter(),
      sandboxMode: options.sandboxMode,
    });
    this.ipHashSalt = options.ipHashSalt;
  }

  public async writeAuditLog(entry: Parameters<RepairAuditPort['writeAuditLog']>[0]): Promise<void> {
    await writeAuditLog(
      {
        actorId: toDeterministicAuditUuid(entry.actorId),
        actorRole: entry.actorRole ?? 'system',
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        beforeState: entry.before ?? null,
        afterState: entry.after ?? null,
        correlationId: toDeterministicAuditUuid(entry.correlationId),
      },
      {
        writer: this.writer,
        ipHashSalt: this.ipHashSalt,
      },
    );
  }
}
