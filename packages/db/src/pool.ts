import { Pool, type PoolClient, type PoolConfig } from 'pg';
import type { DbQueryExecutor, QueryResult } from './client.js';
import { ValidationError } from './contracts/index.js';

export interface PostgresPoolExecutor extends DbQueryExecutor {
  readonly pool: Pool;
  withTransaction<T>(fn: (txExecutor: DbQueryExecutor) => Promise<T>): Promise<T>;
  healthCheck(): Promise<boolean>;
  close(): Promise<void>;
}

export interface PostgresPoolOptions {
  connectionString: string;
  max?: number | undefined;
  idleTimeoutMillis?: number | undefined;
  connectionTimeoutMillis?: number | undefined;
  sslRejectUnauthorized?: boolean | undefined;
}

function shouldUseSsl(connectionString: string): boolean {
  try {
    const parsed = new URL(connectionString);
    const sslMode = parsed.searchParams.get('sslmode')?.toLowerCase();
    if (sslMode === 'disable') return false;
    if (sslMode === 'require' || sslMode === 'verify-ca' || sslMode === 'verify-full') {
      return true;
    }
    const host = parsed.hostname.toLowerCase();
    return host !== 'localhost' && host !== '127.0.0.1' && host !== '::1';
  } catch {
    return connectionString.includes('supabase.co') || connectionString.includes('sslmode=require');
  }
}

function normalizeConnectionString(connectionString: string): string {
  try {
    const parsed = new URL(connectionString);
    // Evitar conflicto con sslmode=require de pg v8 cuando pasamos ssl explícito
    if (parsed.searchParams.has('sslmode') && parsed.searchParams.get('sslmode') !== 'disable') {
      parsed.searchParams.delete('sslmode');
    }
    return parsed.toString();
  } catch {
    return connectionString;
  }
}

function wrapPoolClient(client: PoolClient): DbQueryExecutor {
  return {
    async query<TRow = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[]
    ): Promise<QueryResult<TRow>> {
      const res = await client.query(sql, params ? [...params] : undefined);
      return { rows: res.rows as TRow[] };
    },
  };
}

/**
 * Crea un ejecutor PostgreSQL real basado en pg.Pool para servidor (Next.js BFF y BullMQ workers).
 * Nunca debe importarse en navegador ni exponerse al cliente (R-SEC-03).
 */
export function createPostgresPoolExecutor(
  input: string | PostgresPoolOptions
): PostgresPoolExecutor {
  if (
    typeof globalThis !== 'undefined' &&
    'window' in globalThis &&
    (globalThis as { window?: unknown }).window !== undefined
  ) {
    throw new ValidationError('createPostgresPoolExecutor solo puede ejecutarse en servidor');
  }

  const opts: PostgresPoolOptions =
    typeof input === 'string' ? { connectionString: input } : input;

  if (!opts.connectionString || opts.connectionString.trim().length < 10) {
    throw new ValidationError('DATABASE_URL inválido o vacío para createPostgresPoolExecutor');
  }

  const useSsl = shouldUseSsl(opts.connectionString);
  const poolConfig: PoolConfig = {
    connectionString: normalizeConnectionString(opts.connectionString),
    max: opts.max ?? 10,
    idleTimeoutMillis: opts.idleTimeoutMillis ?? 30_000,
    connectionTimeoutMillis: opts.connectionTimeoutMillis ?? 8_000,
    ...(useSsl
      ? {
          ssl: {
            rejectUnauthorized: opts.sslRejectUnauthorized ?? false,
          },
        }
      : {}),
  };

  const pool = new Pool(poolConfig);

  return {
    pool,
    async query<TRow = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[]
    ): Promise<QueryResult<TRow>> {
      const res = await pool.query(sql, params ? [...params] : undefined);
      return { rows: res.rows as TRow[] };
    },
    async withTransaction<T>(fn: (txExecutor: DbQueryExecutor) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const txExec = wrapPoolClient(client);
        const result = await fn(txExec);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
    async healthCheck(): Promise<boolean> {
      try {
        await pool.query('SELECT 1');
        return true;
      } catch {
        return false;
      }
    },
    async close(): Promise<void> {
      await pool.end();
    },
  };
}
