import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import type { DbQueryExecutor, QueryResult } from '../client';
import { applyMigrations } from '../migrations';

const SHIM_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  './fixtures/supabase-auth-shim.sql'
);

export async function createMigratedTestDb(): Promise<PGlite> {
  const pg = new PGlite();
  const shimSql = await readFile(SHIM_PATH, 'utf8');
  await pg.exec(shimSql);
  await applyMigrations(pg);
  return pg;
}

export function createPgliteExecutor(pg: PGlite): DbQueryExecutor {
  return {
    async query<TRow = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[]
    ): Promise<QueryResult<TRow>> {
      const res = await pg.query<TRow>(sql, params ? [...params] : undefined);
      return { rows: res.rows };
    },
  };
}

export interface SimulatedJwtSession {
  role: 'anon' | 'authenticated' | 'service_role';
  userId?: string;
  appMetadata?: Record<string, unknown>;
  userMetadata?: Record<string, unknown>;
  realtimeTopic?: string;
}

export async function runAsSession<T>(
  pg: PGlite,
  session: SimulatedJwtSession,
  fn: (exec: DbQueryExecutor) => Promise<T>
): Promise<T> {
  const claims = {
    ...(session.userId ? { sub: session.userId } : {}),
    app_metadata: session.appMetadata ?? {},
    user_metadata: session.userMetadata ?? {},
  };

  return pg.transaction(async (tx) => {
    await tx.exec(`SET LOCAL ROLE ${session.role}`);
    await tx.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    if (session.realtimeTopic !== undefined) {
      await tx.query(`SELECT set_config('realtime.topic', $1, true)`, [session.realtimeTopic]);
    }
    const exec: DbQueryExecutor = {
      async query<TRow = Record<string, unknown>>(
        sql: string,
        params?: readonly unknown[]
      ): Promise<QueryResult<TRow>> {
        await tx.exec('SAVEPOINT sp_rls_test');
        try {
          const res = await tx.query<TRow>(sql, params ? [...params] : undefined);
          await tx.exec('RELEASE SAVEPOINT sp_rls_test');
          return { rows: res.rows };
        } catch (err) {
          await tx.exec('ROLLBACK TO SAVEPOINT sp_rls_test');
          await tx.exec('RELEASE SAVEPOINT sp_rls_test');
          throw err;
        }
      },
    };
    return fn(exec);
  });
}
