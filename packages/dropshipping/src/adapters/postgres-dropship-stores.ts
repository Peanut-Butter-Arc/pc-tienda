import type { DbQueryExecutor } from '@repo/db';
import {
  DomainError,
  toMoneyCents,
  type AddressDTO,
  type CurrencyISO,
  type FulfillmentOrderRecord,
  type FulfillmentSourceType,
  type FulfillmentStatus,
  type MasterProductRecord,
  type MoneyCents,
  type NormalizedSupplierOffer,
  type PlannedFulfillmentItem,
  type RoutingDecisionSnapshot,
} from '../contracts/index.js';
import type {
  DropshipCatalogRepository,
  FulfillmentRepository,
  PurchaseAttemptRecord,
  RealtimeSignalPort,
  ScopedLoggerPort,
  SupplierProfile,
} from '../ports/runtime-ports.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DEFAULT_SUPPLIER_CODE_TO_ADAPTER_ID: Record<string, string> = {
  CT_INTERNACIONAL: 'ct-online',
  CVA_BACKUP: 'mock-sandbox-b',
  LOCAL_TIENDA: 'local',
};

const DEFAULT_ADAPTER_ALIAS_TO_CODE: Record<string, string> = {
  'ct-online': 'CT_INTERNACIONAL',
  ct_internacional: 'CT_INTERNACIONAL',
  CT_INTERNACIONAL: 'CT_INTERNACIONAL',
  'mock-sandbox-a': 'CT_INTERNACIONAL',
  'mock-sandbox-b': 'CVA_BACKUP',
  'cva-backup': 'CVA_BACKUP',
  cva_backup: 'CVA_BACKUP',
  CVA_BACKUP: 'CVA_BACKUP',
  local: 'LOCAL_TIENDA',
  LOCAL_TIENDA: 'LOCAL_TIENDA',
};

interface SupplierRow {
  id: string;
  code: string;
  is_enabled: boolean;
  circuit_state?: string | null;
  rejection_rate_bps?: number | string | null;
}

class SupplierIdentityMapper {
  private readonly codeToUuid = new Map<string, string>();
  private readonly uuidToCode = new Map<string, string>();
  private readonly codeToAdapterId: Record<string, string>;
  private readonly adapterIdToCode: Record<string, string>;

  constructor(
    private readonly db: DbQueryExecutor,
    customCodeToAdapterId?: Record<string, string>,
  ) {
    this.codeToAdapterId = {
      ...DEFAULT_SUPPLIER_CODE_TO_ADAPTER_ID,
      ...customCodeToAdapterId,
    };
    this.adapterIdToCode = { ...DEFAULT_ADAPTER_ALIAS_TO_CODE };
    for (const [code, adapterId] of Object.entries(this.codeToAdapterId)) {
      this.adapterIdToCode[adapterId] = code;
      this.adapterIdToCode[code] = code;
    }
  }

  private async ensureLoaded(): Promise<void> {
    if (this.codeToUuid.size > 0) return;
    const res = await this.db.query<{ id: string; code: string }>(
      `SELECT id::text AS id, code FROM public.suppliers`,
    );
    for (const row of res.rows) {
      this.codeToUuid.set(row.code, row.id);
      this.uuidToCode.set(row.id, row.code);
    }
  }

  public async resolveSupplierUuid(supplierIdOrCode: string): Promise<string> {
    await this.ensureLoaded();
    if (UUID_REGEX.test(supplierIdOrCode)) {
      if (this.uuidToCode.has(supplierIdOrCode)) {
        return supplierIdOrCode;
      }
      const check = await this.db.query<{ id: string; code: string }>(
        `SELECT id::text AS id, code FROM public.suppliers WHERE id = $1::uuid`,
        [supplierIdOrCode],
      );
      if (check.rows[0]) {
        this.codeToUuid.set(check.rows[0].code, check.rows[0].id);
        this.uuidToCode.set(check.rows[0].id, check.rows[0].code);
        return check.rows[0].id;
      }
    }

    const mappedCode =
      this.adapterIdToCode[supplierIdOrCode] ??
      this.adapterIdToCode[supplierIdOrCode.toLowerCase()] ??
      supplierIdOrCode.toUpperCase();

    const uuid = this.codeToUuid.get(mappedCode);
    if (uuid) return uuid;

    // Reload once in case suppliers were seeded after mapper instantiation
    this.codeToUuid.clear();
    this.uuidToCode.clear();
    await this.ensureLoaded();
    const refreshed = this.codeToUuid.get(mappedCode);
    if (refreshed) return refreshed;

    throw new DomainError(
      'SUPPLIER_NOT_CONFIGURED',
      `Proveedor no encontrado en tabla public.suppliers: ${supplierIdOrCode}`,
      404,
      { supplierIdOrCode, mappedCode },
    );
  }

  public async toAdapterSupplierId(dbSupplierUuid: string, dbCode?: string | null): Promise<string> {
    if (dbCode && this.codeToAdapterId[dbCode]) {
      return this.codeToAdapterId[dbCode];
    }
    await this.ensureLoaded();
    const resolvedCode = dbCode ?? this.uuidToCode.get(dbSupplierUuid);
    if (resolvedCode && this.codeToAdapterId[resolvedCode]) {
      return this.codeToAdapterId[resolvedCode];
    }
    return dbSupplierUuid;
  }
}

function toInt(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string' && value.length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
  }
  return fallback;
}

function isHighRiskCategory(category: string): boolean {
  return ['GPU', 'MOTHERBOARD', 'CPU', 'LAPTOP'].includes(category.toUpperCase());
}

function normalizeIsoTimestamp(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value.length > 0) return value;
  return new Date().toISOString();
}

export interface PostgresDropshipStoreOptions {
  supplierCodeToAdapterId?: Record<string, string> | undefined;
}

interface MasterProductDbRow {
  id: string;
  slug: string;
  mpn: string;
  brand: string;
  upc: string | null;
  ean: string | null;
  name: string;
  category: string;
  codigo_sat: string;
  retail_price_cents: string | number;
}

interface SupplierOfferDbRow {
  supplier_uuid: string;
  supplier_code: string;
  supplier_sku: string;
  master_product_id: string;
  mpn: string;
  brand: string;
  upc: string | null;
  ean: string | null;
  codigo_sat: string;
  description_sanitized: string;
  cost_cents: string | number;
  currency: 'MXN' | 'USD';
  raw_stock: number;
  safety_buffer: number;
  virtual_available_qty: number;
  warehouse_code: string;
  floor_price_cents: string | number;
  retail_price_cents: string | number;
  is_sellable: boolean;
  updated_at: string | Date;
}

/**
 * Implementación PostgreSQL real de `DropshipCatalogRepository` sobre `public.master_products`,
 * `public.local_inventory`, `public.supplier_offers`, `public.suppliers` y `public.system_currency_rates`.
 */
export class PostgresDropshipCatalogRepository implements DropshipCatalogRepository {
  private readonly identity: SupplierIdentityMapper;

  constructor(
    private readonly db: DbQueryExecutor,
    options?: PostgresDropshipStoreOptions,
  ) {
    this.identity = new SupplierIdentityMapper(db, options?.supplierCodeToAdapterId);
  }

  private mapMasterProduct(row: MasterProductDbRow): MasterProductRecord {
    return {
      id: row.id,
      slug: row.slug,
      mpn: row.mpn,
      brandNormalized: row.brand,
      upc: row.upc,
      ean: row.ean,
      name: row.name,
      category: row.category,
      isHighRiskCategory: isHighRiskCategory(row.category),
      codigoSat: row.codigo_sat,
    };
  }

  private async mapOfferRow(row: SupplierOfferDbRow): Promise<NormalizedSupplierOffer> {
    const currency: CurrencyISO = row.currency === 'USD' ? 'USD' : 'MXN';
    const costCents = toMoneyCents(toInt(row.cost_cents), currency);
    const floorPriceCents = toMoneyCents(toInt(row.floor_price_cents), 'MXN');
    const retailPriceCents = toMoneyCents(toInt(row.retail_price_cents), 'MXN');
    const adapterSupplierId = await this.identity.toAdapterSupplierId(
      row.supplier_uuid,
      row.supplier_code,
    );
    const estimatedShippingCents = toMoneyCents(
      row.supplier_code === 'CT_INTERNACIONAL' ? 14900 : 18900,
      'MXN',
    );
    const marginBps =
      retailPriceCents > 0
        ? Math.round(((retailPriceCents - toInt(row.cost_cents)) / retailPriceCents) * 10000)
        : 0;

    return {
      supplierId: adapterSupplierId,
      supplierSku: row.supplier_sku,
      masterProductId: row.master_product_id,
      mpn: row.mpn,
      brandNormalized: row.brand,
      upc: row.upc,
      ean: row.ean,
      codigoSat: row.codigo_sat,
      sanitizedDescriptionHtml: row.description_sanitized ?? '',
      validatedImageUrls: [],
      supplierCostCents: costCents,
      originalCurrency: currency,
      exchangeRateUsed: null,
      rawStock: row.raw_stock,
      safetyBufferApplied: row.safety_buffer,
      publishableStock: row.virtual_available_qty,
      warehouseStocks: [{ warehouseCode: row.warehouse_code, stock: row.raw_stock }],
      preferredWarehouseCode: row.warehouse_code,
      estimatedShippingCents,
      floorPriceCents,
      retailPriceCents,
      projectedMarginBps: Math.max(0, marginBps),
      isSellable: row.is_sellable,
      updatedAtIso: normalizeIsoTimestamp(row.updated_at),
    };
  }

  public async findMasterProductByIdentifiers(query: {
    mpn: string;
    brandNormalized: string;
    upc?: string | null | undefined;
    ean?: string | null | undefined;
  }): Promise<MasterProductRecord | null> {
    const res = await this.db.query<MasterProductDbRow>(
      `SELECT id::text AS id, slug, mpn, brand, upc, ean, name, category, codigo_sat, retail_price_cents
       FROM public.master_products
       WHERE is_active = true
         AND (
           (UPPER(brand) = UPPER($1::text) AND UPPER(mpn) = UPPER($2::text))
           OR ($3::text IS NOT NULL AND upc = $3::text)
           OR ($4::text IS NOT NULL AND ean = $4::text)
         )
       ORDER BY CASE WHEN UPPER(mpn) = UPPER($2::text) THEN 0 ELSE 1 END
       LIMIT 1`,
      [query.brandNormalized, query.mpn, query.upc ?? null, query.ean ?? null],
    );
    const row = res.rows[0];
    return row ? this.mapMasterProduct(row) : null;
  }

  public async getMasterProductById(masterProductId: string): Promise<MasterProductRecord | null> {
    if (!UUID_REGEX.test(masterProductId)) return null;
    const res = await this.db.query<MasterProductDbRow>(
      `SELECT id::text AS id, slug, mpn, brand, upc, ean, name, category, codigo_sat, retail_price_cents
       FROM public.master_products
       WHERE id = $1::uuid
       LIMIT 1`,
      [masterProductId],
    );
    const row = res.rows[0];
    return row ? this.mapMasterProduct(row) : null;
  }

  public async getLocalAvailableQuantity(masterProductId: string): Promise<number> {
    if (!UUID_REGEX.test(masterProductId)) return 0;
    const res = await this.db.query<{ avail: number }>(
      `SELECT GREATEST(stock_on_hand - stock_reserved, 0)::integer AS avail
       FROM public.local_inventory
       WHERE master_product_id = $1::uuid
       LIMIT 1`,
      [masterProductId],
    );
    return toInt(res.rows[0]?.avail, 0);
  }

  public async getLocalUnitCostCents(masterProductId: string): Promise<MoneyCents | null> {
    if (!UUID_REGEX.test(masterProductId)) return null;
    const res = await this.db.query<{ unit_cost_cents: string | number | null }>(
      `SELECT COALESCE(
         (SELECT MIN(so.cost_cents)
          FROM public.supplier_offers so
          WHERE so.master_product_id = mp.id AND so.currency = 'MXN'),
         ROUND(mp.retail_price_cents * 0.78)::bigint
       ) AS unit_cost_cents
       FROM public.master_products mp
       INNER JOIN public.local_inventory li ON li.master_product_id = mp.id
       WHERE mp.id = $1::uuid
         AND (li.stock_on_hand - li.stock_reserved) > 0
       LIMIT 1`,
      [masterProductId],
    );
    const row = res.rows[0];
    if (!row || row.unit_cost_cents === null) return null;
    return toMoneyCents(toInt(row.unit_cost_cents), 'MXN');
  }

  public async listOffersForProduct(masterProductId: string): Promise<NormalizedSupplierOffer[]> {
    if (!UUID_REGEX.test(masterProductId)) return [];
    const res = await this.db.query<SupplierOfferDbRow>(
      `SELECT
         so.supplier_id::text AS supplier_uuid,
         s.code AS supplier_code,
         so.supplier_sku,
         so.master_product_id::text AS master_product_id,
         mp.mpn,
         mp.brand,
         mp.upc,
         mp.ean,
         mp.codigo_sat,
         mp.description_sanitized,
         so.cost_cents,
         so.currency,
         so.raw_stock,
         so.safety_buffer,
         so.virtual_available_qty,
         so.warehouse_code,
         so.floor_price_cents,
         so.retail_price_cents,
         so.is_sellable,
         so.updated_at
       FROM public.supplier_offers so
       INNER JOIN public.suppliers s ON s.id = so.supplier_id
       INNER JOIN public.master_products mp ON mp.id = so.master_product_id
       WHERE so.master_product_id = $1::uuid
         AND s.is_enabled = true
       ORDER BY so.is_sellable DESC, so.virtual_available_qty DESC, so.retail_price_cents ASC`,
      [masterProductId],
    );
    return Promise.all(res.rows.map((r) => this.mapOfferRow(r)));
  }

  public async getOfferBySupplierAndMasterProduct(
    supplierId: string,
    masterProductId: string,
  ): Promise<NormalizedSupplierOffer | null> {
    if (!UUID_REGEX.test(masterProductId)) return null;
    const dbSupplierId = await this.identity.resolveSupplierUuid(supplierId);
    const res = await this.db.query<SupplierOfferDbRow>(
      `SELECT
         so.supplier_id::text AS supplier_uuid,
         s.code AS supplier_code,
         so.supplier_sku,
         so.master_product_id::text AS master_product_id,
         mp.mpn,
         mp.brand,
         mp.upc,
         mp.ean,
         mp.codigo_sat,
         mp.description_sanitized,
         so.cost_cents,
         so.currency,
         so.raw_stock,
         so.safety_buffer,
         so.virtual_available_qty,
         so.warehouse_code,
         so.floor_price_cents,
         so.retail_price_cents,
         so.is_sellable,
         so.updated_at
       FROM public.supplier_offers so
       INNER JOIN public.suppliers s ON s.id = so.supplier_id
       INNER JOIN public.master_products mp ON mp.id = so.master_product_id
       WHERE so.supplier_id = $1::uuid
         AND so.master_product_id = $2::uuid
       ORDER BY so.is_sellable DESC, so.virtual_available_qty DESC, so.retail_price_cents ASC
       LIMIT 1`,
      [dbSupplierId, masterProductId],
    );
    const row = res.rows[0];
    return row ? this.mapOfferRow(row) : null;
  }

  public async listActiveSuppliers(): Promise<SupplierProfile[]> {
    const res = await this.db.query<SupplierRow>(
      `SELECT
         s.id::text AS id,
         s.code,
         s.is_enabled,
         sh.circuit_state,
         sh.rejection_rate_bps
       FROM public.suppliers s
       LEFT JOIN public.supplier_health sh ON sh.supplier_id = s.id
       WHERE s.is_enabled = true
         AND s.code <> 'LOCAL_TIENDA'
       ORDER BY CASE s.code WHEN 'CT_INTERNACIONAL' THEN 1 WHEN 'CVA_BACKUP' THEN 2 ELSE 9 END`,
    );

    const profiles: SupplierProfile[] = [];
    for (const row of res.rows) {
      const adapterId = await this.identity.toAdapterSupplierId(row.id, row.code);
      const rmaRiskBps = toInt(row.rejection_rate_bps, row.code === 'CT_INTERNACIONAL' ? 120 : 180);
      const priorityRank = row.code === 'CT_INTERNACIONAL' ? 1 : row.code === 'CVA_BACKUP' ? 2 : 5;
      profiles.push({
        supplierId: adapterId,
        priorityRank,
        slaScore: Math.max(0, Math.min(100, 100 - Math.round(rmaRiskBps / 50))),
        rmaRiskBps,
        estimatedShippingCents: toMoneyCents(
          row.code === 'CT_INTERNACIONAL' ? 14900 : 18900,
          'MXN',
        ),
        isActive: row.circuit_state !== 'OPEN',
      });
    }
    return profiles;
  }

  public async upsertNormalizedOffers(offers: NormalizedSupplierOffer[]): Promise<{
    changedOffers: Array<{
      masterProductId: string;
      supplierId: string;
      isSellable: boolean;
      retailPriceCents: MoneyCents;
      publishableStock: number;
    }>;
  }> {
    const changedOffers: Array<{
      masterProductId: string;
      supplierId: string;
      isSellable: boolean;
      retailPriceCents: MoneyCents;
      publishableStock: number;
    }> = [];

    for (const offer of offers) {
      const dbSupplierId = await this.identity.resolveSupplierUuid(offer.supplierId);
      const warehouseCode = offer.preferredWarehouseCode ?? '01A';
      const safeRetail = Math.max(offer.retailPriceCents, offer.floorPriceCents);
      const effectiveRetail = offer.isSellable ? safeRetail : offer.retailPriceCents;

      const prevRes = await this.db.query<{
        is_sellable: boolean;
        retail_price_cents: string | number;
        virtual_available_qty: number;
      }>(
        `SELECT is_sellable, retail_price_cents, virtual_available_qty
         FROM public.supplier_offers
         WHERE supplier_id = $1::uuid AND supplier_sku = $2::text AND warehouse_code = $3::text
         LIMIT 1`,
        [dbSupplierId, offer.supplierSku, warehouseCode],
      );
      const prev = prevRes.rows[0];

      await this.db.query(
        `INSERT INTO public.supplier_offers (
           supplier_id, master_product_id, supplier_sku, warehouse_code,
           cost_cents, currency, raw_stock, safety_buffer,
           floor_price_cents, retail_price_cents, is_sellable, last_synced_at
         )
         VALUES ($1::uuid, $2::uuid, $3::text, $4::text, $5::bigint, $6::text, $7::integer, $8::integer, $9::bigint, $10::bigint, $11::boolean, pg_catalog.now())
         ON CONFLICT (supplier_id, supplier_sku, warehouse_code) DO UPDATE
         SET master_product_id = EXCLUDED.master_product_id,
             cost_cents = EXCLUDED.cost_cents,
             currency = EXCLUDED.currency,
             raw_stock = EXCLUDED.raw_stock,
             safety_buffer = EXCLUDED.safety_buffer,
             floor_price_cents = EXCLUDED.floor_price_cents,
             retail_price_cents = EXCLUDED.retail_price_cents,
             is_sellable = EXCLUDED.is_sellable,
             last_synced_at = pg_catalog.now()`,
        [
          dbSupplierId,
          offer.masterProductId,
          offer.supplierSku,
          warehouseCode,
          offer.supplierCostCents,
          offer.originalCurrency,
          offer.rawStock,
          offer.safetyBufferApplied,
          offer.floorPriceCents,
          effectiveRetail,
          offer.isSellable,
        ],
      );

      await this.db.query(
        `UPDATE public.master_products mp
         SET dropship_available_qty = COALESCE((
               SELECT SUM(so.virtual_available_qty)::integer
               FROM public.supplier_offers so
               WHERE so.master_product_id = mp.id AND so.is_sellable = true
             ), 0),
             retail_price_cents = COALESCE((
               SELECT MIN(so.retail_price_cents)
               FROM public.supplier_offers so
               WHERE so.master_product_id = mp.id AND so.is_sellable = true AND so.virtual_available_qty > 0
             ), mp.retail_price_cents),
             is_sellable = (
               EXISTS (SELECT 1 FROM public.local_inventory li WHERE li.master_product_id = mp.id AND (li.stock_on_hand - li.stock_reserved) > 0)
               OR EXISTS (SELECT 1 FROM public.supplier_offers so WHERE so.master_product_id = mp.id AND so.is_sellable = true AND so.virtual_available_qty > 0)
             ),
             description_sanitized = CASE
               WHEN LENGTH(COALESCE($2::text, '')) > 0 THEN $2::text
               ELSE mp.description_sanitized
             END,
             codigo_sat = COALESCE($3::text, mp.codigo_sat),
             upc = COALESCE($4::text, mp.upc),
             ean = COALESCE($5::text, mp.ean)
         WHERE mp.id = $1::uuid`,
        [
          offer.masterProductId,
          offer.sanitizedDescriptionHtml,
          offer.codigoSat,
          offer.upc,
          offer.ean,
        ],
      );

      const changed =
        !prev ||
        prev.is_sellable !== offer.isSellable ||
        toInt(prev.retail_price_cents) !== effectiveRetail ||
        prev.virtual_available_qty !== offer.publishableStock;

      if (changed) {
        changedOffers.push({
          masterProductId: offer.masterProductId,
          supplierId: offer.supplierId,
          isSellable: offer.isSellable,
          retailPriceCents: toMoneyCents(effectiveRetail, 'MXN'),
          publishableStock: offer.publishableStock,
        });
      }
    }

    return { changedOffers };
  }

  public async saveProductVolumetryAndBarcodes(input: {
    supplierId: string;
    supplierSku: string;
    weightKg: number;
    lengthCm: number;
    heightCm: number;
    widthCm: number;
    upc: string | null;
    ean: string | null;
  }): Promise<void> {
    const dbSupplierId = await this.identity.resolveSupplierUuid(input.supplierId);
    const weightGrams = Math.max(0, Math.round(input.weightKg * 1000));
    const found = await this.db.query<{ master_product_id: string }>(
      `SELECT master_product_id::text AS master_product_id
       FROM public.supplier_offers
       WHERE supplier_id = $1::uuid AND supplier_sku = $2::text
       LIMIT 1`,
      [dbSupplierId, input.supplierSku],
    );
    const productId = found.rows[0]?.master_product_id;
    if (!productId) return;

    await this.db.query(
      `UPDATE public.master_products
       SET weight_grams = CASE WHEN $2::integer > 0 THEN $2::integer ELSE weight_grams END,
           upc = COALESCE($3::text, upc),
           ean = COALESCE($4::text, ean)
       WHERE id = $1::uuid`,
      [productId, weightGrams, input.upc, input.ean],
    );

    await this.db.query(
      `UPDATE public.pc_component_specs
       SET specs = specs || jsonb_build_object(
         'volumetry',
         jsonb_build_object(
           'weightKg', $2::numeric,
           'lengthCm', $3::numeric,
           'heightCm', $4::numeric,
           'widthCm', $5::numeric
         )
       )
       WHERE master_product_id = $1::uuid`,
      [productId, input.weightKg, input.lengthCm, input.heightCm, input.widthCm],
    );
  }

  public async saveExchangeRate(pair: string, rate: number, updatedAtIso: string): Promise<void> {
    const normalized = pair.toUpperCase().replace(/[^A-Z]/g, '');
    const baseCurrency = normalized.startsWith('USD') ? 'USD' : 'MXN';
    const quoteCurrency = normalized.endsWith('MXN') ? 'MXN' : 'USD';
    const rateMicros = Math.max(1, Math.round(rate * 1_000_000));

    await this.db.query(
      `INSERT INTO public.system_currency_rates (
         base_currency, quote_currency, rate_micros, spread_bps, source, fetched_at
       )
       VALUES ($1::text, $2::text, $3::bigint, 150, 'CT_CONNECT', $4::timestamptz)
       ON CONFLICT (base_currency, quote_currency) DO UPDATE
       SET rate_micros = EXCLUDED.rate_micros,
           fetched_at = EXCLUDED.fetched_at,
           source = EXCLUDED.source`,
      [baseCurrency, quoteCurrency, rateMicros, updatedAtIso],
    );
  }
}

interface FulfillmentDbRow {
  id: string;
  order_id: string;
  supplier_numeric_ref: string | number;
  fulfillment_type: 'LOCAL_WAREHOUSE' | 'DROPSHIP_SUPPLIER' | 'LOCAL_ASSEMBLY';
  supplier_id: string | null;
  supplier_code: string | null;
  warehouse_code: string;
  status: FulfillmentStatus;
  supplier_order_id: string | null;
  linked_repair_ticket_id: string | null;
  routing_decision_snapshot: Record<string, unknown> | null;
  shipping_cents: string | number;
  shipping_address: AddressDTO;
  tracking_number: string | null;
  carrier: string | null;
  attempt_count: string | number;
  created_at: string | Date;
  updated_at: string | Date;
}

interface FulfillmentItemDbRow {
  id: string;
  master_product_id: string;
  sku_name: string;
  supplier_sku_snapshot: string | null;
  qty: number;
  unit_retail_cents: string | number;
  snapshot_unit_cost_cents: string | number;
  snapshot_currency: 'MXN' | 'USD';
  codigo_sat: string | null;
}

function mapSourceTypeFromDb(
  dbType: 'LOCAL_WAREHOUSE' | 'DROPSHIP_SUPPLIER' | 'LOCAL_ASSEMBLY',
): FulfillmentSourceType {
  if (dbType === 'LOCAL_ASSEMBLY') return 'LOCAL_WORKSHOP';
  return dbType;
}

function mapAttemptStatusToDb(
  status: PurchaseAttemptRecord['status'],
): 'STARTED' | 'SUCCEEDED' | 'FAILED_RETRYABLE' | 'FAILED_FINAL' {
  switch (status) {
    case 'IN_FLIGHT':
      return 'STARTED';
    case 'ACCEPTED':
      return 'SUCCEEDED';
    case 'FAILED_RETRYABLE':
      return 'FAILED_RETRYABLE';
    case 'FAILED_TERMINAL':
      return 'FAILED_FINAL';
  }
}

function mapAttemptStatusFromDb(dbStatus: string): PurchaseAttemptRecord['status'] {
  switch (dbStatus) {
    case 'SUCCEEDED':
      return 'ACCEPTED';
    case 'FAILED_RETRYABLE':
      return 'FAILED_RETRYABLE';
    case 'FAILED_FINAL':
      return 'FAILED_TERMINAL';
    default:
      return 'IN_FLIGHT';
  }
}

/**
 * Implementación PostgreSQL real de `FulfillmentRepository` sobre `public.fulfillment_orders`,
 * `public.fulfillment_items`, `public.supplier_purchase_attempts`, `public.shipment_trackings`
 * y `public.item_serial_numbers`.
 */
export class PostgresFulfillmentRepository implements FulfillmentRepository {
  private readonly identity: SupplierIdentityMapper;

  constructor(
    private readonly db: DbQueryExecutor,
    options?: PostgresDropshipStoreOptions,
  ) {
    this.identity = new SupplierIdentityMapper(db, options?.supplierCodeToAdapterId);
  }

  private async hydrateFulfillmentRow(row: FulfillmentDbRow): Promise<FulfillmentOrderRecord> {
    const itemsRes = await this.db.query<FulfillmentItemDbRow>(
      `SELECT
         fi.id::text AS id,
         fi.master_product_id::text AS master_product_id,
         mp.name AS sku_name,
         fi.supplier_sku_snapshot,
         fi.qty,
         fi.unit_retail_cents,
         fi.snapshot_unit_cost_cents,
         fi.snapshot_currency,
         mp.codigo_sat
       FROM public.fulfillment_items fi
       INNER JOIN public.master_products mp ON mp.id = fi.master_product_id
       WHERE fi.fulfillment_order_id = $1::uuid
       ORDER BY fi.created_at ASC`,
      [row.id],
    );

    const adapterSupplierId =
      row.supplier_id !== null
        ? await this.identity.toAdapterSupplierId(row.supplier_id, row.supplier_code)
        : null;

    const snap = row.routing_decision_snapshot ?? {};
    const snapshotAttemptCount = toInt(snap['_attemptCount'], 0);
    const attemptCount = Math.max(snapshotAttemptCount, toInt(row.attempt_count, 0));
    const cfdiUuid = typeof snap['cfdiUuid'] === 'string' ? snap['cfdiUuid'] : null;
    const paymentMode =
      snap['paymentMode'] === 'AUTH_THEN_CAPTURE' ? 'AUTH_THEN_CAPTURE' : 'INSTANT_CAPTURED';

    const items: PlannedFulfillmentItem[] = itemsRes.rows.map((it) => {
      const unitRetail = toMoneyCents(toInt(it.unit_retail_cents), 'MXN');
      const unitCostCurrency: CurrencyISO = it.snapshot_currency === 'USD' ? 'USD' : 'MXN';
      const unitCost = toMoneyCents(toInt(it.snapshot_unit_cost_cents), unitCostCurrency);
      const routingSnapshot: RoutingDecisionSnapshot = {
        masterProductId: it.master_product_id,
        chosenSourceType: mapSourceTypeFromDb(row.fulfillment_type),
        chosenSupplierId: adapterSupplierId,
        chosenWarehouseCode: row.warehouse_code,
        landedCostCents: unitCost,
        estimatedShippingShareCents: toMoneyCents(0, 'MXN'),
        slaScore: 95,
        rmaRiskBps: 150,
        candidatesEvaluated: [],
        decidedAtIso: normalizeIsoTimestamp(row.created_at),
      };
      return {
        orderItemId: it.id,
        masterProductId: it.master_product_id,
        skuName: it.sku_name,
        qty: it.qty,
        supplierSku: it.supplier_sku_snapshot,
        unitCostCents: unitCost,
        unitRetailPriceCents: unitRetail,
        taxCents: toMoneyCents(0, 'MXN'),
        originalCurrency: unitCostCurrency,
        exchangeRateUsed:
          typeof snap['exchangeRateUsed'] === 'number' ? snap['exchangeRateUsed'] : null,
        codigoSat: it.codigo_sat,
        routingSnapshot,
      };
    });

    return {
      id: row.id,
      orderId: row.order_id,
      supplierNumericRef: toInt(row.supplier_numeric_ref, 1),
      sourceType: mapSourceTypeFromDb(row.fulfillment_type),
      supplierId: adapterSupplierId,
      warehouseCode: row.warehouse_code,
      status: row.status,
      attemptCount,
      supplierOrderId: row.supplier_order_id,
      cfdiUuid,
      shippingAddress: row.shipping_address,
      shippingCostCents: toMoneyCents(toInt(row.shipping_cents), 'MXN'),
      linkedRepairTicketId: row.linked_repair_ticket_id,
      paymentMode,
      items,
      trackingNumber: row.tracking_number,
      carrierName: row.carrier,
      createdAtIso: normalizeIsoTimestamp(row.created_at),
      updatedAtIso: normalizeIsoTimestamp(row.updated_at),
    };
  }

  public async getFulfillmentOrderById(
    fulfillmentOrderId: string,
  ): Promise<FulfillmentOrderRecord | null> {
    if (!UUID_REGEX.test(fulfillmentOrderId)) return null;
    const res = await this.db.query<FulfillmentDbRow>(
      `SELECT
         fo.id::text AS id,
         fo.order_id::text AS order_id,
         fo.supplier_numeric_ref,
         fo.fulfillment_type,
         fo.supplier_id::text AS supplier_id,
         s.code AS supplier_code,
         fo.warehouse_code,
         fo.status,
         fo.supplier_order_id,
         fo.linked_repair_ticket_id::text AS linked_repair_ticket_id,
         fo.routing_decision_snapshot,
         fo.shipping_cents,
         o.shipping_address,
         st.tracking_number,
         st.carrier,
         COALESCE((
           SELECT COUNT(*) FROM public.supplier_purchase_attempts spa
           WHERE spa.fulfillment_order_id = fo.id
         ), 0) AS attempt_count,
         fo.created_at,
         fo.updated_at
       FROM public.fulfillment_orders fo
       INNER JOIN public.orders o ON o.id = fo.order_id
       LEFT JOIN public.suppliers s ON s.id = fo.supplier_id
       LEFT JOIN LATERAL (
         SELECT tracking_number, carrier
         FROM public.shipment_trackings
         WHERE fulfillment_order_id = fo.id
         ORDER BY created_at DESC
         LIMIT 1
       ) st ON true
       WHERE fo.id = $1::uuid
       LIMIT 1`,
      [fulfillmentOrderId],
    );
    const row = res.rows[0];
    return row ? this.hydrateFulfillmentRow(row) : null;
  }

  public async listActiveSupplierShipments(limit: number): Promise<FulfillmentOrderRecord[]> {
    const res = await this.db.query<FulfillmentDbRow>(
      `SELECT
         fo.id::text AS id,
         fo.order_id::text AS order_id,
         fo.supplier_numeric_ref,
         fo.fulfillment_type,
         fo.supplier_id::text AS supplier_id,
         s.code AS supplier_code,
         fo.warehouse_code,
         fo.status,
         fo.supplier_order_id,
         fo.linked_repair_ticket_id::text AS linked_repair_ticket_id,
         fo.routing_decision_snapshot,
         fo.shipping_cents,
         o.shipping_address,
         st.tracking_number,
         st.carrier,
         0 AS attempt_count,
         fo.created_at,
         fo.updated_at
       FROM public.fulfillment_orders fo
       INNER JOIN public.orders o ON o.id = fo.order_id
       LEFT JOIN public.suppliers s ON s.id = fo.supplier_id
       LEFT JOIN LATERAL (
         SELECT tracking_number, carrier
         FROM public.shipment_trackings
         WHERE fulfillment_order_id = fo.id
         ORDER BY created_at DESC
         LIMIT 1
       ) st ON true
       WHERE fo.fulfillment_type = 'DROPSHIP_SUPPLIER'
         AND fo.supplier_order_id IS NOT NULL
         AND fo.status IN ('SUPPLIER_ACCEPTED', 'READY_FOR_PICKUP_OR_COURIER', 'IN_TRANSIT')
       ORDER BY fo.updated_at ASC
       LIMIT $1::integer`,
      [Math.max(1, limit)],
    );
    return Promise.all(res.rows.map((row) => this.hydrateFulfillmentRow(row)));
  }

  public async acquirePurchaseAttempt(input: {
    idempotencyKey: string;
    fulfillmentOrderId: string;
    supplierId: string;
  }): Promise<{ acquired: boolean; existing?: PurchaseAttemptRecord | undefined }> {
    const existingRes = await this.db.query<{
      idempotency_key: string;
      fulfillment_order_id: string;
      status: string;
      response_payload: { supplierOrderId?: string | null; errorMessage?: string | null } | null;
    }>(
      `SELECT idempotency_key, fulfillment_order_id::text AS fulfillment_order_id, status, response_payload
       FROM public.supplier_purchase_attempts
       WHERE idempotency_key = $1::text
       LIMIT 1`,
      [input.idempotencyKey],
    );

    const existingRow = existingRes.rows[0];
    if (existingRow) {
      if (existingRow.status === 'FAILED_RETRYABLE') {
        await this.db.query(
          `UPDATE public.supplier_purchase_attempts
           SET status = 'STARTED',
               attempt_number = attempt_number + 1
           WHERE idempotency_key = $1::text`,
          [input.idempotencyKey],
        );
        return { acquired: true };
      }

      return {
        acquired: false,
        existing: {
          idempotencyKey: existingRow.idempotency_key,
          fulfillmentOrderId: existingRow.fulfillment_order_id,
          supplierId: input.supplierId,
          status: mapAttemptStatusFromDb(existingRow.status),
          supplierOrderId: existingRow.response_payload?.supplierOrderId ?? null,
          errorMessage: existingRow.response_payload?.errorMessage ?? null,
        },
      };
    }

    const inserted = await this.db.query<{ id: string }>(
      `INSERT INTO public.supplier_purchase_attempts (
         fulfillment_order_id, idempotency_key, attempt_number, status, request_payload
       )
       VALUES (
         $1::uuid,
         $2::text,
         (SELECT COALESCE(MAX(attempt_number), 0) + 1 FROM public.supplier_purchase_attempts WHERE fulfillment_order_id = $1::uuid),
         'STARTED',
         jsonb_build_object('supplierId', $3::text)
       )
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING id::text AS id`,
      [input.fulfillmentOrderId, input.idempotencyKey, input.supplierId],
    );

    if (inserted.rows[0]) {
      return { acquired: true };
    }

    // Concurrent race won by another worker
    return this.acquirePurchaseAttempt(input);
  }

  public async completePurchaseAttempt(input: {
    idempotencyKey: string;
    status: PurchaseAttemptRecord['status'];
    supplierOrderId?: string | null | undefined;
    errorMessage?: string | null | undefined;
  }): Promise<void> {
    const dbStatus = mapAttemptStatusToDb(input.status);
    await this.db.query(
      `UPDATE public.supplier_purchase_attempts
       SET status = $2::text,
           response_payload = jsonb_build_object(
             'supplierOrderId', $3::text,
             'errorMessage', $4::text
           ),
           error_code = CASE WHEN $4::text IS NOT NULL THEN 'SUPPLIER_ERROR' ELSE error_code END
       WHERE idempotency_key = $1::text`,
      [
        input.idempotencyKey,
        dbStatus,
        input.supplierOrderId ?? null,
        input.errorMessage ?? null,
      ],
    );
  }

  public async markSupplierAccepted(input: {
    fulfillmentOrderId: string;
    supplierId: string;
    warehouseCode: string;
    supplierOrderId: string;
    exchangeRateUsed: number | null;
    frozenItems: PlannedFulfillmentItem[];
  }): Promise<void> {
    const dbSupplierId = await this.identity.resolveSupplierUuid(input.supplierId);
    await this.db.query(
      `UPDATE public.fulfillment_orders
       SET status = 'SUPPLIER_ACCEPTED',
           supplier_id = $2::uuid,
           warehouse_code = $3::text,
           supplier_order_id = $4::text,
           routing_decision_snapshot = COALESCE(routing_decision_snapshot, '{}'::jsonb) ||
             jsonb_build_object('exchangeRateUsed', $5::numeric)
       WHERE id = $1::uuid`,
      [
        input.fulfillmentOrderId,
        dbSupplierId,
        input.warehouseCode,
        input.supplierOrderId,
        input.exchangeRateUsed,
      ],
    );

    for (const item of input.frozenItems) {
      await this.db.query(
        `UPDATE public.fulfillment_items
         SET supplier_sku_snapshot = COALESCE($3::text, supplier_sku_snapshot),
             snapshot_unit_cost_cents = $4::bigint,
             snapshot_currency = $5::text
         WHERE fulfillment_order_id = $1::uuid
           AND master_product_id = $2::uuid`,
        [
          input.fulfillmentOrderId,
          item.masterProductId,
          item.supplierSku,
          item.unitCostCents,
          item.originalCurrency,
        ],
      );
    }
  }

  public async updateFulfillmentState(input: {
    fulfillmentOrderId: string;
    status: FulfillmentStatus;
    supplierId?: string | null | undefined;
    warehouseCode?: string | null | undefined;
    incrementAttempt?: boolean | undefined;
    trackingNumber?: string | null | undefined;
    carrierName?: string | null | undefined;
    cfdiUuid?: string | null | undefined;
  }): Promise<void> {
    const dbSupplierId =
      input.supplierId !== undefined && input.supplierId !== null
        ? await this.identity.resolveSupplierUuid(input.supplierId)
        : null;

    await this.db.query(
      `UPDATE public.fulfillment_orders
       SET status = $2::text,
           supplier_id = COALESCE($3::uuid, supplier_id),
           warehouse_code = COALESCE($4::text, warehouse_code),
           routing_decision_snapshot = CASE
             WHEN $5::boolean OR $6::text IS NOT NULL THEN
               COALESCE(routing_decision_snapshot, '{}'::jsonb)
               || CASE
                    WHEN $5::boolean THEN jsonb_build_object(
                      '_attemptCount',
                      COALESCE((routing_decision_snapshot->>'_attemptCount')::int, 0) + 1
                    )
                    ELSE '{}'::jsonb
                  END
               || CASE
                    WHEN $6::text IS NOT NULL THEN jsonb_build_object('cfdiUuid', $6::text)
                    ELSE '{}'::jsonb
                  END
             ELSE routing_decision_snapshot
           END
       WHERE id = $1::uuid`,
      [
        input.fulfillmentOrderId,
        input.status,
        dbSupplierId,
        input.warehouseCode ?? null,
        Boolean(input.incrementAttempt),
        input.cfdiUuid ?? null,
      ],
    );

    if (input.trackingNumber) {
      const carrier = input.carrierName ?? 'ESTAFETA';
      await this.db.query(
        `INSERT INTO public.shipment_trackings (
           fulfillment_order_id, carrier, tracking_number, label_status, last_synced_at
         )
         VALUES ($1::uuid, $2::text, $3::text, $4::text, pg_catalog.now())
         ON CONFLICT (carrier, tracking_number) DO UPDATE
         SET label_status = EXCLUDED.label_status,
             last_synced_at = pg_catalog.now()`,
        [input.fulfillmentOrderId, carrier, input.trackingNumber, input.status],
      );
    }
  }

  public async recordSupplierSerials(input: {
    fulfillmentOrderId: string;
    invoiceNumber: string;
    items: Array<{ supplierSku: string; series: string[] }>;
  }): Promise<number> {
    const foItemsRes = await this.db.query<{
      id: string;
      master_product_id: string;
      supplier_sku_snapshot: string | null;
    }>(
      `SELECT id::text AS id, master_product_id::text AS master_product_id, supplier_sku_snapshot
       FROM public.fulfillment_items
       WHERE fulfillment_order_id = $1::uuid`,
      [input.fulfillmentOrderId],
    );

    let recorded = 0;
    for (const item of input.items) {
      const matched =
        foItemsRes.rows.find((row) => row.supplier_sku_snapshot === item.supplierSku) ??
        foItemsRes.rows[0];
      if (!matched) continue;

      for (const serial of item.series) {
        const res = await this.db.query<{ id: string }>(
          `INSERT INTO public.item_serial_numbers (
             fulfillment_item_id, master_product_id, serial_number, invoice_folio
           )
           VALUES ($1::uuid, $2::uuid, $3::text, $4::text)
           ON CONFLICT (master_product_id, serial_number) DO NOTHING
           RETURNING id::text AS id`,
          [matched.id, matched.master_product_id, serial, input.invoiceNumber],
        );
        if (res.rows[0]) {
          recorded += 1;
        }
      }
    }
    return recorded;
  }
}

/**
 * Emisor Realtime hacia Supabase Realtime HTTP Broadcast API para clientes WebSocket en vivo.
 * Si no hay credenciales de Supabase configuradas, degrada limpiamente a no-op con log debug.
 */
export class SupabaseRealtimeSignal implements RealtimeSignalPort {
  private readonly supabaseUrl: string | undefined;
  private readonly serviceRoleKey: string | undefined;
  private readonly logger: ScopedLoggerPort | undefined;

  constructor(options: {
    supabaseUrl?: string | undefined;
    serviceRoleKey?: string | undefined;
    logger?: ScopedLoggerPort | undefined;
  }) {
    this.supabaseUrl = options.supabaseUrl?.replace(/\/+$/, '');
    this.serviceRoleKey = options.serviceRoleKey;
    this.logger = options.logger;
  }

  private async broadcast(
    topic: string,
    event: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (!this.supabaseUrl || !this.serviceRoleKey) {
      this.logger?.debug('SupabaseRealtimeSignal no-op (credenciales ausentes)', {
        topic,
        event,
      });
      return;
    }

    try {
      const response = await fetch(`${this.supabaseUrl}/realtime/v1/api/broadcast`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: this.serviceRoleKey,
          Authorization: `Bearer ${this.serviceRoleKey}`,
        },
        body: JSON.stringify({
          messages: [
            {
              topic,
              event,
              payload,
              private: topic.startsWith('private:'),
            },
          ],
        }),
        signal: AbortSignal.timeout(3000),
      });

      if (!response.ok) {
        this.logger?.warn('Error al emitir broadcast en Supabase Realtime', {
          topic,
          event,
          status: response.status,
        });
      }
    } catch (error) {
      this.logger?.warn('Excepción en broadcast de Supabase Realtime', {
        topic,
        event,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  public async emitCoalescedCatalogAvailabilityChanges(
    events: Array<{
      masterProductId: string;
      availabilityStatus: 'IN_STOCK' | 'OUT_OF_STOCK';
      displayPriceCents: MoneyCents;
    }>,
  ): Promise<void> {
    if (events.length === 0) return;
    await this.broadcast('public:catalog-availability', 'catalog_availability_batch', {
      events,
      emittedAtIso: new Date().toISOString(),
    });
  }

  public async emitFulfillmentStatusChange(input: {
    orderId: string;
    fulfillmentOrderId: string;
    status: FulfillmentStatus;
    trackingNumber?: string | null | undefined;
    linkedRepairTicketId?: string | null | undefined;
  }): Promise<void> {
    await this.broadcast(`private:orders:${input.orderId}`, 'fulfillment_status_changed', {
      ...input,
      emittedAtIso: new Date().toISOString(),
    });

    if (input.linkedRepairTicketId) {
      await this.broadcast(
        `private:repairs:${input.linkedRepairTicketId}`,
        'repair_parts_updated',
        {
          ...input,
          emittedAtIso: new Date().toISOString(),
        },
      );
    }
  }
}
