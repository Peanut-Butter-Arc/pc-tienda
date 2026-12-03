import fs from 'node:fs/promises';
import path from 'node:path';
import type { DbQueryExecutor } from '@repo/db';
import { loadDropshippingBusinessConfig } from '../../config/dropshipping.config.js';
import type { ScopedLoggerPort } from '../../ports/runtime-ports.js';
import { InMemoryDistributedCache } from '../../testing/in-memory-runtime.js';
import { CtConnectAdapter } from './ct.adapter.js';
import { loadCtConfig } from './ct.config.js';
import { CtExchangeRateSchema } from './ct.schemas.js';
import {
  mapCtFtpCatalogProducts,
  type MappedCtCatalogProduct,
} from './ct-catalog-mapper.js';
import { CtFtpCatalogClient, loadCtFtpConfig } from './ct-ftp-catalog.client.js';

export interface CtCatalogSyncReport {
  ok: boolean;
  syncedAtIso: string;
  exchangeRateUsdMxn: number;
  exchangeRateSource: 'CT_REST_API' | 'CT_FTP_CATALOG' | 'OVERRIDE';
  totalFtpItems: number;
  mappedCount: number;
  sellableCount: number;
  oaxacaSellableCount: number;
  pcBuilderCount: number;
  categoryCounts: Record<string, number>;
  savedSnapshotPath: string | null;
  savedToPostgresCount: number;
  durationMs: number;
}

export interface CtCatalogSnapshotFile {
  version: 1;
  syncedAtIso: string;
  source: 'CT_INTERNACIONAL_FTP';
  exchangeRateUsdMxn: number;
  preferredWarehouse: string;
  products: MappedCtCatalogProduct[];
}

export interface SyncFullCtCatalogOptions {
  env?: Record<string, string | undefined> | undefined;
  db?: DbQueryExecutor | undefined;
  snapshotFilePath?: string | undefined;
  exchangeRateOverride?: number | undefined;
  customFtpDownloader?: (() => Promise<Buffer>) | undefined;
  logger?: ScopedLoggerPort | undefined;
}

async function resolveLiveUsdMxnRate(
  env: Record<string, string | undefined>,
  override?: number,
): Promise<{ rate?: number; source: 'CT_REST_API' | 'CT_FTP_CATALOG' | 'OVERRIDE' }> {
  if (override && override > 0) {
    return { rate: override, source: 'OVERRIDE' };
  }
  if (!env.CT_EMAIL || !env.CT_CLIENTE || !env.CT_RFC) {
    return { source: 'CT_FTP_CATALOG' };
  }
  try {
    const adapter = new CtConnectAdapter({
      config: loadCtConfig(env),
      cache: new InMemoryDistributedCache(),
    });
    const rate = await adapter.httpClient.request({
      method: 'GET',
      path: '/pedido/tipoCambio',
      responseSchema: CtExchangeRateSchema,
      kind: 'read',
    });
    if (rate.tipoCambio > 0) {
      return { rate: rate.tipoCambio, source: 'CT_REST_API' };
    }
  } catch {
    // Si la API REST no responde o no está whitelisteada, usa tipoCambio real de productos.json
  }
  return { source: 'CT_FTP_CATALOG' };
}

async function upsertCatalogIntoPostgres(
  db: DbQueryExecutor,
  products: readonly MappedCtCatalogProduct[],
  usdMxnRate: number,
  spreadBps: number,
): Promise<number> {
  await db.query(
    `INSERT INTO public.suppliers (code, name, adapter_type, is_enabled)
     VALUES ('CT_INTERNACIONAL', 'CT Internacional (CT-Connect + FTP)', 'REST_API', true)
     ON CONFLICT (code) DO UPDATE
     SET name = EXCLUDED.name,
         is_enabled = true`,
  );

  const supRes = await db.query<{ id: string }>(
    `SELECT id::text AS id FROM public.suppliers WHERE code = 'CT_INTERNACIONAL' LIMIT 1`,
  );
  const ctSupplierUuid = supRes.rows[0]?.id;
  if (!ctSupplierUuid) {
    throw new Error('No se pudo resolver supplier_id para CT_INTERNACIONAL en PostgreSQL');
  }

  await db.query(
    `INSERT INTO public.system_currency_rates (base_currency, quote_currency, rate_micros, spread_bps, source, fetched_at)
     VALUES ('USD', 'MXN', $1::bigint, $2::integer, 'CT_SYNC', pg_catalog.now())
     ON CONFLICT (base_currency, quote_currency) DO UPDATE
     SET rate_micros = EXCLUDED.rate_micros,
         spread_bps = EXCLUDED.spread_bps,
         source = 'CT_SYNC',
         fetched_at = pg_catalog.now()`,
    [Math.round(usdMxnRate * 1_000_000), spreadBps],
  );

  // Asegura inventario físico propio en 0 para hardware real (solo dropshipping CT)
  await db.query(
    `UPDATE public.suppliers
     SET is_enabled = false
     WHERE code = 'CVA_BACKUP'`,
  );

  const existingRes = await db.query<{
    id: string;
    brand: string;
    mpn: string;
    slug: string;
  }>(
    `SELECT id::text AS id, UPPER(brand) AS brand, UPPER(mpn) AS mpn, slug
     FROM public.master_products`,
  );
  const existingIdByBrandMpn = new Map<string, string>();
  const existingIdBySlug = new Map<string, string>();
  for (const row of existingRes.rows) {
    existingIdByBrandMpn.set(`${row.brand}::${row.mpn}`, row.id);
    existingIdBySlug.set(row.slug, row.id);
  }

  const BATCH_SIZE = 200;
  let savedCount = 0;

  for (let i = 0; i < products.length; i += BATCH_SIZE) {
    const batch = products.slice(i, i + BATCH_SIZE).map((p) => {
      const upperBrand = p.brand.toUpperCase();
      let safeMpn = p.mpn;
      let bmKey = `${upperBrand}::${safeMpn.toUpperCase()}`;
      const ownerOfBm = existingIdByBrandMpn.get(bmKey);
      if (ownerOfBm && ownerOfBm !== p.id) {
        safeMpn = `${p.mpn}-${p.ctSku}`;
        bmKey = `${upperBrand}::${safeMpn.toUpperCase()}`;
        const secondOwner = existingIdByBrandMpn.get(bmKey);
        if (secondOwner && secondOwner !== p.id) {
          safeMpn = `${p.ctSku}-${p.id.slice(0, 6)}`;
          bmKey = `${upperBrand}::${safeMpn.toUpperCase()}`;
        }
      }
      existingIdByBrandMpn.set(bmKey, p.id);

      let safeSlug = p.slug;
      const ownerOfSlug = existingIdBySlug.get(safeSlug);
      if (ownerOfSlug && ownerOfSlug !== p.id) {
        safeSlug = `${p.slug}-${p.id.slice(0, 6)}`;
      }
      existingIdBySlug.set(safeSlug, p.id);

      return safeMpn === p.mpn && safeSlug === p.slug
        ? p
        : { ...p, mpn: safeMpn, slug: safeSlug };
    });

    const masterRows = batch.map((p) => ({
      id: p.id,
      slug: p.slug,
      mpn: p.mpn,
      brand: p.brand,
      ean: p.ean,
      upc: p.upc,
      codigo_sat: p.satCode,
      name: p.name,
      category: p.category,
      short_description: p.shortDescription,
      description_sanitized: p.descriptionSafe,
      image_url: p.imageUrl,
      ct_category: p.ctCategory,
      ct_subcategory: p.ctSubcategory,
      retail_price_cents: p.retailPriceCents,
      dropship_available_qty: p.dropshipAvailableQty,
      is_sellable: p.isSellable,
      warranty_months: p.warrantyMonths,
      weight_grams: Math.round(p.weightKg * 1000),
    }));

    const specRows = batch.map((p) => ({
      id: p.id,
      ctype: p.category,
      specs: p.specs,
      tdp: p.tdpWatts,
    }));

    const offerRows: Array<{
      mp_id: string;
      sku: string;
      wh: string;
      cost: number;
      raw_stock: number;
      buf: number;
      floor: number;
      retail: number;
      sellable: boolean;
    }> = [];

    for (const p of batch) {
      const offersToPersist =
        p.offers.length > 0
          ? p.offers
          : [
              {
                warehouseCode: p.preferredWarehouseCode,
                supplierSku: p.ctSku,
                costCents: p.supplierCostCentsMxn,
                stockRaw: 0,
                safetyBuffer: p.safetyBuffer,
                availableStock: 0,
              },
            ];

      for (const ofItem of offersToPersist) {
        offerRows.push({
          mp_id: p.id,
          sku: p.ctSku,
          wh: ofItem.warehouseCode,
          cost: ofItem.costCents,
          raw_stock: ofItem.stockRaw,
          buf: ofItem.safetyBuffer,
          floor: p.floorPriceCents,
          retail: p.retailPriceCents,
          sellable: p.isSellable && ofItem.availableStock > 0,
        });
      }
    }

    await db.query(
      `INSERT INTO public.master_products (
         id, slug, mpn, brand, ean, upc, codigo_sat, name, category,
         short_description, description_sanitized, image_url, ct_category, ct_subcategory,
         retail_price_cents, currency, dropship_available_qty, is_sellable, is_active,
         warranty_months, weight_grams
       )
       SELECT
         t.id, t.slug, t.mpn, t.brand, t.ean, t.upc, t.codigo_sat, t.name, t.category,
         t.short_description, t.description_sanitized, t.image_url, t.ct_category, t.ct_subcategory,
         t.retail_price_cents, 'MXN', t.dropship_available_qty, t.is_sellable, true,
         t.warranty_months, t.weight_grams
       FROM pg_catalog.jsonb_to_recordset($1::jsonb) AS t(
         id uuid, slug text, mpn text, brand text, ean text, upc text, codigo_sat text,
         name text, category text, short_description text, description_sanitized text,
         image_url text, ct_category text, ct_subcategory text,
         retail_price_cents bigint, dropship_available_qty integer, is_sellable boolean,
         warranty_months integer, weight_grams integer
       )
       ON CONFLICT (id) DO UPDATE
       SET slug = EXCLUDED.slug,
           mpn = EXCLUDED.mpn,
           brand = EXCLUDED.brand,
           ean = EXCLUDED.ean,
           upc = EXCLUDED.upc,
           name = EXCLUDED.name,
           category = EXCLUDED.category,
           short_description = EXCLUDED.short_description,
           description_sanitized = EXCLUDED.description_sanitized,
           image_url = EXCLUDED.image_url,
           ct_category = EXCLUDED.ct_category,
           ct_subcategory = EXCLUDED.ct_subcategory,
           retail_price_cents = EXCLUDED.retail_price_cents,
           dropship_available_qty = EXCLUDED.dropship_available_qty,
           is_sellable = EXCLUDED.is_sellable,
           updated_at = pg_catalog.now()`,
      [JSON.stringify(masterRows)],
    );

    await db.query(
      `INSERT INTO public.pc_component_specs (master_product_id, component_type, specs, tdp_watts)
       SELECT t.id, t.ctype, t.specs, t.tdp
       FROM pg_catalog.jsonb_to_recordset($1::jsonb)
         AS t(id uuid, ctype text, specs jsonb, tdp integer)
       ON CONFLICT (master_product_id) DO UPDATE
       SET component_type = EXCLUDED.component_type,
           specs = EXCLUDED.specs,
           tdp_watts = EXCLUDED.tdp_watts,
           updated_at = pg_catalog.now()`,
      [JSON.stringify(specRows)],
    );

    await db.query(
      `INSERT INTO public.local_inventory (master_product_id, stock_on_hand, stock_reserved, reorder_point)
       SELECT t.id, 0, 0, 0
       FROM pg_catalog.jsonb_to_recordset($1::jsonb) AS t(id uuid)
       ON CONFLICT (master_product_id) DO UPDATE
       SET stock_on_hand = 0,
           updated_at = pg_catalog.now()`,
      [JSON.stringify(batch.map((p) => ({ id: p.id })))],
    );

    if (offerRows.length > 0) {
      await db.query(
        `INSERT INTO public.supplier_offers (
           supplier_id, master_product_id, supplier_sku, warehouse_code,
           cost_cents, currency, raw_stock, safety_buffer,
           floor_price_cents, retail_price_cents, is_sellable, last_synced_at
         )
         SELECT
           $1::uuid, t.mp_id, t.sku, t.wh,
           t.cost, 'MXN', t.raw_stock, t.buf,
           t.floor, t.retail, t.sellable, pg_catalog.now()
         FROM pg_catalog.jsonb_to_recordset($2::jsonb)
           AS t(mp_id uuid, sku text, wh text, cost bigint, raw_stock integer, buf integer, floor bigint, retail bigint, sellable boolean)
         ON CONFLICT (supplier_id, supplier_sku, warehouse_code) DO UPDATE
         SET master_product_id = EXCLUDED.master_product_id,
             cost_cents = EXCLUDED.cost_cents,
             raw_stock = EXCLUDED.raw_stock,
             safety_buffer = EXCLUDED.safety_buffer,
             floor_price_cents = EXCLUDED.floor_price_cents,
             retail_price_cents = EXCLUDED.retail_price_cents,
             is_sellable = EXCLUDED.is_sellable,
             last_synced_at = pg_catalog.now()`,
        [ctSupplierUuid, JSON.stringify(offerRows)],
      );
    }

    savedCount += batch.length;
  }

  // Cualquier SKU que dejó de aparecer en el JSON de CT (sin existencia actual) pasa a OUT_OF_STOCK
  const syncedIds = products.map((p) => p.id);
  if (syncedIds.length > 0) {
    await db.query(
      `UPDATE public.master_products
       SET dropship_available_qty = 0,
           is_sellable = false,
           updated_at = pg_catalog.now()
       WHERE category <> 'SERVICE'
         AND id <> ALL($1::uuid[])
         AND (is_sellable = true OR dropship_available_qty > 0)`,
      [syncedIds],
    );
    await db.query(
      `UPDATE public.supplier_offers
       SET raw_stock = 0,
           is_sellable = false,
           last_synced_at = pg_catalog.now()
       WHERE supplier_id = $1::uuid
         AND master_product_id <> ALL($2::uuid[])
         AND (is_sellable = true OR raw_stock > 0)`,
      [ctSupplierUuid, syncedIds],
    );
  }

  return savedCount;
}

export async function syncFullCtCatalog(
  options: SyncFullCtCatalogOptions = {},
): Promise<CtCatalogSyncReport> {
  const startedAt = Date.now();
  const env = options.env ?? process.env;
  const dropshipConfig = loadDropshippingBusinessConfig({
    ...env,
    STORE_PREFERRED_CT_WAREHOUSE:
      env.STORE_PREFERRED_CT_WAREHOUSE || env.CT_PREFERRED_WAREHOUSE || '27A',
  });
  const ftpConfig = loadCtFtpConfig(env);
  const ftpClient = new CtFtpCatalogClient(ftpConfig, options.customFtpDownloader);

  const [fxInfo, rawProducts] = await Promise.all([
    resolveLiveUsdMxnRate(env, options.exchangeRateOverride),
    ftpClient.fetchCatalogProducts(),
  ]);

  const syncedAtIso = new Date().toISOString();
  const mappedProducts = mapCtFtpCatalogProducts(rawProducts, {
    config: dropshipConfig,
    exchangeRateUsdMxn: fxInfo.rate,
    nowIso: syncedAtIso,
  });

  const effectiveRate =
    fxInfo.rate ??
    mappedProducts.find((p) => p.originalCurrency === 'USD')?.exchangeRateUsed ??
    19.82;

  const preferredWh = dropshipConfig.preferredCtWarehouse.toUpperCase();
  const categoryCounts: Record<string, number> = {};
  let sellableCount = 0;
  let oaxacaSellableCount = 0;
  let pcBuilderCount = 0;

  const pcCats = new Set(['CPU', 'MOTHERBOARD', 'RAM', 'GPU', 'STORAGE', 'PSU', 'CASE', 'COOLER']);

  for (const p of mappedProducts) {
    categoryCounts[p.category] = (categoryCounts[p.category] ?? 0) + 1;
    if (p.isSellable) sellableCount += 1;
    if (pcCats.has(p.category) && p.isSellable) pcBuilderCount += 1;
    if (p.offers.some((o) => o.warehouseCode === preferredWh && o.availableStock > 0)) {
      oaxacaSellableCount += 1;
    }
  }

  let savedSnapshotPath: string | null = null;
  if (options.snapshotFilePath) {
    const absPath = path.resolve(options.snapshotFilePath);
    await fs.mkdir(path.dirname(absPath), { recursive: true });
    const snapshot: CtCatalogSnapshotFile = {
      version: 1,
      syncedAtIso,
      source: 'CT_INTERNACIONAL_FTP',
      exchangeRateUsdMxn: effectiveRate,
      preferredWarehouse: preferredWh,
      products: mappedProducts,
    };
    const tmpPath = `${absPath}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(snapshot), 'utf8');
    await fs.rename(tmpPath, absPath);
    savedSnapshotPath = absPath;
  }

  let savedToPostgresCount = 0;
  if (options.db) {
    savedToPostgresCount = await upsertCatalogIntoPostgres(
      options.db,
      mappedProducts,
      effectiveRate,
      dropshipConfig.fxSpreadBps,
    );
  }

  options.logger?.info('Sincronización completa del catálogo CT FTP finalizada', {
    totalFtpItems: rawProducts.length,
    mappedCount: mappedProducts.length,
    sellableCount,
    oaxacaSellableCount,
    pcBuilderCount,
    savedToPostgresCount,
    savedSnapshotPath,
  });

  return {
    ok: true,
    syncedAtIso,
    exchangeRateUsdMxn: effectiveRate,
    exchangeRateSource: fxInfo.source,
    totalFtpItems: rawProducts.length,
    mappedCount: mappedProducts.length,
    sellableCount,
    oaxacaSellableCount,
    pcBuilderCount,
    categoryCounts,
    savedSnapshotPath,
    savedToPostgresCount,
    durationMs: Date.now() - startedAt,
  };
}
