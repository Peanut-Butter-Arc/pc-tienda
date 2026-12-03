import fs from 'node:fs';
import path from 'node:path';
import { createPostgresPoolExecutor } from '@repo/db';
import { CtConnectAdapter } from '../adapters/ct-online/ct.adapter.js';
import { loadCtConfig } from '../adapters/ct-online/ct.config.js';
import { PostgresDropshipCatalogRepository } from '../adapters/postgres-dropship-stores.js';
import { InMemoryDistributedCache } from '../testing/in-memory-runtime.js';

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

function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***';
  return `${local.slice(0, 2)}***@${domain}`;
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

  const baseUrlOverride = parseArg('--base-url=');
  const sampleSku = parseArg('--sku=');
  const warehouseCode = parseArg('--warehouse=');
  const saveDb = process.argv.includes('--save-db');

  const envSnapshot: Record<string, string | undefined> = {
    ...process.env,
    ...(baseUrlOverride ? { CT_BASE_URL: baseUrlOverride } : {}),
  };

  const missing: string[] = [];
  if (!envSnapshot['CT_EMAIL']) missing.push('CT_EMAIL');
  if (!envSnapshot['CT_CLIENTE']) missing.push('CT_CLIENTE');
  if (!envSnapshot['CT_RFC']) missing.push('CT_RFC');

  if (missing.length > 0) {
    process.stderr.write(
      JSON.stringify(
        {
          ok: false,
          reason: 'MISSING_CT_CREDENTIALS',
          missingVars: missing,
          message:
            'Faltan credenciales de CT Internacional en .env o variables de entorno para probar /cliente/token.',
        },
        null,
        2,
      ) + '\n',
    );
    process.exitCode = 1;
    return;
  }

  const config = loadCtConfig(envSnapshot);
  const pool =
    saveDb && envSnapshot['DATABASE_URL']
      ? createPostgresPoolExecutor(envSnapshot['DATABASE_URL'])
      : undefined;
  const catalogRepo = pool ? new PostgresDropshipCatalogRepository(pool) : undefined;

  const adapter = new CtConnectAdapter({
    config,
    cache: new InMemoryDistributedCache(),
    catalogRepo,
  });

  try {
    const report = await adapter.probeConnectivity({
      sampleSku,
      warehouseCode,
    });

    if (pool && catalogRepo && report.exchangeRateCheck.ok && report.exchangeRateCheck.tipoCambio) {
      await catalogRepo.saveExchangeRate(
        'USD_MXN',
        report.exchangeRateCheck.tipoCambio,
        new Date().toISOString(),
      );
    }

    process.stdout.write(
      JSON.stringify(
        {
          connectionSummary: {
            baseUrl: config.CT_BASE_URL,
            cliente: config.CT_CLIENTE,
            emailMasked: maskEmail(config.CT_EMAIL),
            egressProxyConfigured: Boolean(config.CT_EGRESS_PROXY_URL),
            savedRateToDb: Boolean(pool && report.exchangeRateCheck.ok),
          },
          report,
        },
        null,
        2,
      ) + '\n',
    );

    if (!report.ok) {
      process.exitCode = 1;
    }
  } finally {
    if (pool) {
      await pool.close();
    }
  }
}

void main();
