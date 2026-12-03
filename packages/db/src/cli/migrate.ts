import fs from 'node:fs';
import path from 'node:path';
import { applyPendingMigrations } from '../migrations.js';
import { createPostgresPoolExecutor } from '../pool.js';
import { seedInitialCatalogAndFlags } from '../seed.js';

function loadDotEnvIfPresent(): void {
  const candidates = [
    path.resolve(process.cwd(), '.env.local'),
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '../../.env.local'),
    path.resolve(process.cwd(), '../../.env'),
  ];
  for (const file of candidates) {
    if (fs.existsSync(file) && typeof process.loadEnvFile === 'function') {
      try {
        process.loadEnvFile(file);
      } catch {
        // Ignorar si ya está cargada o malformada
      }
    }
  }
}

async function main() {
  loadDotEnvIfPresent();
  const mode = process.argv[2] ?? 'all';
  const databaseUrl = process.env['DATABASE_URL'];
  if (!databaseUrl) {
    process.stderr.write('Error: DATABASE_URL no configurado en entorno ni .env\n');
    process.exit(1);
  }

  const executor = createPostgresPoolExecutor(databaseUrl);
  try {
    if (mode === 'migrate' || mode === 'all') {
      const migResult = await applyPendingMigrations(executor);
      process.stdout.write(
        `Migraciones aplicadas ahora (${migResult.appliedNow.length}): ${migResult.appliedNow.join(', ') || 'ninguna'}\n`
      );
      process.stdout.write(`Migraciones previas: ${migResult.alreadyApplied.length}\n`);
    }

    if (mode === 'seed' || mode === 'all') {
      const includeDemoProducts = process.argv.includes('--demo');
      const seedResult = await seedInitialCatalogAndFlags(executor, { includeDemoProducts });
      process.stdout.write(
        `Seed completado (${includeDemoProducts ? 'demo+real' : 'solo producción sin inventario local'}): ${seedResult.suppliersSeeded} proveedores, ${seedResult.productsSeeded} productos.\n`
      );
    }
  } finally {
    await executor.close();
  }
}

main().catch((err) => {
  process.stderr.write(`DB CLI error: ${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
