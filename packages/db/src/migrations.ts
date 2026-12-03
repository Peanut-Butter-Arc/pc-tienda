import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DbQueryExecutor } from './client.js';

export interface SqlMigration {
  filename: string;
  sql: string;
}

const DEFAULT_MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../migrations'
);

export async function loadOrderedMigrations(
  migrationsDir = DEFAULT_MIGRATIONS_DIR
): Promise<SqlMigration[]> {
  const entries = await readdir(migrationsDir, { withFileTypes: true });
  const sqlFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const migrations: SqlMigration[] = [];
  for (const filename of sqlFiles) {
    const sql = await readFile(path.join(migrationsDir, filename), 'utf8');
    migrations.push({ filename, sql });
  }
  return migrations;
}

export async function applyMigrations(
  executor: { exec(sql: string): Promise<unknown> },
  migrationsDir = DEFAULT_MIGRATIONS_DIR
): Promise<string[]> {
  const migrations = await loadOrderedMigrations(migrationsDir);
  const applied: string[] = [];
  for (const migration of migrations) {
    await executor.exec(migration.sql);
    applied.push(migration.filename);
  }
  return applied;
}

export interface MigrationApplySummary {
  appliedNow: string[];
  alreadyApplied: string[];
}

/**
 * Aplica únicamente migraciones pendientes en un PostgreSQL real / Supabase
 * llevando registro transaccional en `private.schema_migrations` (R-OPS-05).
 */
export async function applyPendingMigrations(
  executor: DbQueryExecutor & {
    withTransaction?: <T>(fn: (tx: DbQueryExecutor) => Promise<T>) => Promise<T>;
  },
  migrationsDir = DEFAULT_MIGRATIONS_DIR
): Promise<MigrationApplySummary> {
  await executor.query('CREATE SCHEMA IF NOT EXISTS private');
  await executor.query(`
    CREATE TABLE IF NOT EXISTS private.schema_migrations (
      filename text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT pg_catalog.now()
    )
  `);

  const existing = await executor.query<{ filename: string }>(
    'SELECT filename FROM private.schema_migrations ORDER BY filename ASC'
  );
  const appliedSet = new Set(existing.rows.map((r) => r.filename));
  const migrations = await loadOrderedMigrations(migrationsDir);

  const appliedNow: string[] = [];
  const alreadyApplied: string[] = [];

  for (const migration of migrations) {
    if (appliedSet.has(migration.filename)) {
      alreadyApplied.push(migration.filename);
      continue;
    }

    const runOne = async (db: DbQueryExecutor) => {
      await db.query(migration.sql);
      await db.query(
        'INSERT INTO private.schema_migrations (filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING',
        [migration.filename]
      );
    };

    if (executor.withTransaction) {
      await executor.withTransaction(runOne);
    } else {
      await runOne(executor);
    }
    appliedNow.push(migration.filename);
  }

  return { appliedNow, alreadyApplied };
}
