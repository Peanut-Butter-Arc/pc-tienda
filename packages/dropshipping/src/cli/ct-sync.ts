import fs from 'node:fs';
import path from 'node:path';
import { createPostgresPoolExecutor } from '@repo/db';
import { syncFullCtCatalog } from '../adapters/ct-online/ct-catalog-sync.js';

function loadEnvFileIfExists(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  const raw = fs.readFileSync(filePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    let val = trimmed.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key && process.env[key] === undefined && val !== '') {
      process.env[key] = val;
    }
  }
}

function parseArg(prefix: string): string | undefined {
  const hit = process.argv.slice(2).find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length).trim() || undefined : undefined;
}

async function main(): Promise<void> {
  const cwd = process.cwd();
  const repoRoot = fs.existsSync(path.resolve(cwd, 'pnpm-workspace.yaml'))
    ? cwd
    : path.resolve(cwd, '../..');

  loadEnvFileIfExists(path.join(repoRoot, '.env'));
  loadEnvFileIfExists(path.join(repoRoot, '.env.local'));
  loadEnvFileIfExists(path.join(repoRoot, 'apps/web/.env.local'));

  const snapshotArg = parseArg('--snapshot=');
  const defaultSnapshotPath = path.join(repoRoot, 'apps/web/.sandbox-data/ct-catalog.json');
  const snapshotFilePath = snapshotArg ?? defaultSnapshotPath;
  const saveDb = process.argv.includes('--save-db');
  const databaseUrl = process.env['DATABASE_URL'];

  const missing: string[] = [];
  if (!process.env['CT_FTP_HOST']) missing.push('CT_FTP_HOST');
  if (!process.env['CT_FTP_USER']) missing.push('CT_FTP_USER');
  if (!process.env['CT_FTP_PASSWORD']) missing.push('CT_FTP_PASSWORD');

  if (missing.length > 0) {
    process.stderr.write(
      JSON.stringify(
        {
          ok: false,
          reason: 'MISSING_CT_FTP_CREDENTIALS',
          missingVars: missing,
        },
        null,
        2,
      ) + '\n',
    );
    process.exitCode = 1;
    return;
  }

  const pool =
    saveDb && databaseUrl ? createPostgresPoolExecutor(databaseUrl) : undefined;

  try {
    const report = await syncFullCtCatalog({
      env: process.env,
      db: pool,
      snapshotFilePath,
    });
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } finally {
    if (pool) {
      await pool.close();
    }
  }
}

void main();
