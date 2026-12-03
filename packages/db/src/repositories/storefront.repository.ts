import crypto from 'node:crypto';
import type { DbQueryExecutor } from '../client.js';
import {
  DomainError,
  InvalidStateTransitionError,
  type FulfillmentStatus,
  type OrderStatus,
} from '../contracts/index.js';
import { insertAuditLog } from './audit.repository.js';

export interface StorefrontOfferRow {
  offerId: string;
  supplierId: string;
  supplierCode: 'CT_INTERNACIONAL' | 'CVA_BACKUP' | 'LOCAL_TIENDA';
  supplierName: string;
  warehouseCode: string;
  warehouseLabel: string;
  supplierSku: string;
  costCents: number;
  currency: 'MXN' | 'USD';
  stockRaw: number;
  safetyBuffer: number;
  availableStock: number;
  estimatedShippingCents: number;
  etaDays: number;
  isCircuitOpen: boolean;
  isKillSwitched: boolean;
  updatedAt: string;
}

export interface StorefrontCatalogProductRow {
  id: string;
  slug: string;
  mpn: string;
  ean: string | null;
  upc: string | null;
  satCode: string;
  name: string;
  brand: string;
  category:
    | 'CPU'
    | 'MOTHERBOARD'
    | 'RAM'
    | 'GPU'
    | 'STORAGE'
    | 'PSU'
    | 'CASE'
    | 'COOLER'
    | 'MONITOR'
    | 'LAPTOP'
    | 'PERIPHERAL'
    | 'SERVICE';
  shortDescription: string;
  descriptionSafe: string;
  imageUrl: string | null;
  ctCategory: string | null;
  ctSubcategory: string | null;
  specs: Record<string, unknown>;
  localStockOnHand: number;
  localStockReserved: number;
  localAvailableQty: number;
  dropshipAvailableQty: number;
  retailPriceCents: number;
  floorPriceCents: number;
  currency: 'MXN' | 'USD';
  isSellable: boolean;
  availabilityStatus:
    | 'IN_STOCK_LOCAL'
    | 'IN_STOCK_DROPSHIP'
    | 'LOW_STOCK'
    | 'OUT_OF_STOCK'
    | 'KILL_SWITCHED';
  bestFulfillmentSource: 'LOCAL' | 'DROPSHIP' | 'UNAVAILABLE';
  warrantyMonths: number;
  weightKg: number;
  offers: StorefrontOfferRow[];
  updatedAt: string;
}

export interface StorefrontOrderRow {
  id: string;
  orderNumber: string;
  customerId: string;
  status: OrderStatus;
  paymentStatus:
    | 'created'
    | 'requires_action'
    | 'authorized'
    | 'captured'
    | 'partially_refunded'
    | 'refunded'
    | 'disputed';
  gateway: 'stripe' | 'mercadopago';
  paymentMethodKind: 'card' | 'spei' | 'oxxo';
  fraudRiskScore: number;
  fraudRiskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  fraudTriggeredRules: string[];
  subtotalCents: number;
  shippingTotalCents: number;
  taxTotalCents: number;
  totalCents: number;
  currency: 'MXN' | 'USD';
  reservationExpiresAt: string;
  shippingCityState: string;
  createdAt: string;
  updatedAt: string;
}

export interface StorefrontFulfillmentRow {
  id: string;
  orderId: string;
  sourceType: 'LOCAL_WAREHOUSE' | 'DROPSHIP_SUPPLIER' | 'LOCAL_ASSEMBLY';
  supplierCode: 'LOCAL_TIENDA' | 'CT_INTERNACIONAL' | 'CVA_BACKUP';
  warehouseCode: string;
  warehouseLabel: string;
  supplierNumericRef: number | null;
  supplierOrderFolio: string | null;
  status: FulfillmentStatus;
  shippingCostCents: number;
  carrier: string | null;
  trackingNumber: string | null;
  etaLabel: string;
  linkedRepairTicketId: string | null;
  items: Array<{
    id: string;
    productId: string;
    productName: string;
    mpn: string;
    quantity: number;
    unitRetailCents: number;
    supplierSkuSnapshot: string | null;
    serialNumbers: string[];
  }>;
  updatedAt: string;
}

function toInt(value: string | number | bigint | null | undefined): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number') return Math.trunc(value);
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function toIso(value: string | Date | null | undefined): string {
  if (!value) return new Date().toISOString();
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return value as T;
}

function warehouseLabelFor(supplierCode: string, warehouseCode: string): string {
  if (supplierCode === 'LOCAL_TIENDA') return 'Sin inventario físico local';
  if (supplierCode === 'CVA_BACKUP') return `CVA (${warehouseCode})`;
  if (warehouseCode === '27A') return 'CT Oaxaca (27A)';
  if (warehouseCode === '01A') return 'CT Hermosillo Matriz (01A)';
  if (warehouseCode === '13A') return 'CT Guadalajara (13A)';
  if (warehouseCode === '21A') return 'CT Puebla (21A)';
  if (warehouseCode === '24A') return 'CT Monterrey (24A)';
  if (warehouseCode === '35A') return 'CT CDMX Azcapotzalco (35A)';
  if (warehouseCode === '40A') return 'CT CDMX Tlalnepantla (40A)';
  if (warehouseCode === '53A') return 'CT CEDIS CMT (53A)';
  if (warehouseCode === 'D2A') return 'CT Distribución Central (D2A)';
  return `CT Internacional (${warehouseCode})`;
}

/**
 * Repositorio SQL completo para el BFF de apps/web sobre PostgreSQL real (Módulos 1, 2, 3, 4 y 6).
 */
export class PostgresStorefrontRepository {
  constructor(private readonly db: DbQueryExecutor) {}

  public async getRuntimeFlags(): Promise<{
    dropshippingEnabled: boolean;
    defaultSafetyBuffer: number;
    gpuSafetyBuffer: number;
    minMarginBps: number;
    usdToMxnRate: number;
    currencySpreadBps: number;
  }> {
    const flagsRes = await this.db.query<{ flag_key: string; flag_value: unknown }>(
      `SELECT flag_key, flag_value FROM public.system_runtime_flags`
    );
    const rateRes = await this.db.query<{ rate_micros: string | number; spread_bps: number }>(
      `SELECT rate_micros, spread_bps
       FROM public.system_currency_rates
       WHERE base_currency = 'USD' AND quote_currency = 'MXN'
       LIMIT 1`
    );

    const flagsMap = new Map<string, Record<string, unknown>>();
    for (const row of flagsRes.rows) {
      flagsMap.set(row.flag_key, parseJson<Record<string, unknown>>(row.flag_value, {}));
    }

    const dropshipFlag = flagsMap.get('dropshipping.enabled');
    const buffersFlag = flagsMap.get('dropshipping.safety_buffers');
    const marginFlag = flagsMap.get('dropshipping.margin_policy');
    const rateRow = rateRes.rows[0];

    return {
      dropshippingEnabled: dropshipFlag?.enabled !== false,
      defaultSafetyBuffer: typeof buffersFlag?.default === 'number' ? buffersFlag.default : 2,
      gpuSafetyBuffer: typeof buffersFlag?.gpu === 'number' ? buffersFlag.gpu : 3,
      minMarginBps: typeof marginFlag?.minMarginBps === 'number' ? marginFlag.minMarginBps : 800,
      usdToMxnRate: rateRow ? toInt(rateRow.rate_micros) / 1_000_000 : 19.8,
      currencySpreadBps: rateRow ? toInt(rateRow.spread_bps) : 150,
    };
  }

  public async listCatalog(): Promise<{
    products: StorefrontCatalogProductRow[];
    dropshippingEnabled: boolean;
  }> {
    const flags = await this.getRuntimeFlags();

    const prodRes = await this.db.query<{
      id: string;
      slug: string;
      mpn: string;
      ean: string | null;
      upc: string | null;
      codigo_sat: string;
      name: string;
      brand: string;
      category: StorefrontCatalogProductRow['category'];
      short_description: string;
      description_sanitized: string;
      image_url: string | null;
      ct_category: string | null;
      ct_subcategory: string | null;
      retail_price_cents: string | number;
      currency: 'MXN' | 'USD';
      dropship_available_qty: number;
      is_sellable: boolean;
      warranty_months: number;
      weight_grams: number;
      updated_at: string | Date;
      specs: unknown;
      stock_on_hand: number | null;
      stock_reserved: number | null;
    }>(
      `SELECT
         mp.id, mp.slug, mp.mpn, mp.ean, mp.upc, mp.codigo_sat, mp.name, mp.brand,
         mp.category, mp.short_description, mp.description_sanitized,
         mp.image_url, mp.ct_category, mp.ct_subcategory,
         mp.retail_price_cents, mp.currency, mp.dropship_available_qty,
         mp.is_sellable, mp.warranty_months, mp.weight_grams, mp.updated_at,
         COALESCE(pcs.specs, '{}'::jsonb) AS specs,
         COALESCE(li.stock_on_hand, 0) AS stock_on_hand,
         COALESCE(li.stock_reserved, 0) AS stock_reserved
       FROM public.master_products mp
       LEFT JOIN public.pc_component_specs pcs ON pcs.master_product_id = mp.id
       LEFT JOIN public.local_inventory li ON li.master_product_id = mp.id
       WHERE mp.is_active = true
       ORDER BY mp.created_at ASC`
    );

    const offersRes = await this.db.query<{
      id: string;
      supplier_id: string;
      master_product_id: string;
      supplier_sku: string;
      warehouse_code: string;
      cost_cents: string | number;
      currency: 'MXN' | 'USD';
      raw_stock: number;
      safety_buffer: number;
      virtual_available_qty: number;
      floor_price_cents: string | number;
      retail_price_cents: string | number;
      is_sellable: boolean;
      updated_at: string | Date;
      supplier_code: 'LOCAL_TIENDA' | 'CT_INTERNACIONAL' | 'CVA_BACKUP';
      supplier_name: string;
      supplier_enabled: boolean;
      circuit_state: string | null;
    }>(
      `SELECT
         so.id, so.supplier_id, so.master_product_id, so.supplier_sku, so.warehouse_code,
         so.cost_cents, so.currency, so.raw_stock, so.safety_buffer, so.virtual_available_qty,
         so.floor_price_cents, so.retail_price_cents, so.is_sellable, so.updated_at,
         s.code AS supplier_code, s.name AS supplier_name, s.is_enabled AS supplier_enabled,
         sh.circuit_state
       FROM public.supplier_offers so
       JOIN public.suppliers s ON s.id = so.supplier_id
       LEFT JOIN public.supplier_health sh ON sh.supplier_id = s.id`
    );

    const offersByProd = new Map<string, StorefrontOfferRow[]>();
    const floorByProd = new Map<string, number>();

    for (const o of offersRes.rows) {
      const isCircuitOpen = o.circuit_state === 'OPEN';
      const isKillSwitched = !flags.dropshippingEnabled || !o.supplier_enabled;
      const effAvail =
        isCircuitOpen || isKillSwitched
          ? 0
          : Math.max(0, toInt(o.raw_stock) - toInt(o.safety_buffer));

      const mapped: StorefrontOfferRow = {
        offerId: o.id,
        supplierId: o.supplier_id,
        supplierCode: o.supplier_code,
        supplierName: o.supplier_name,
        warehouseCode: o.warehouse_code,
        warehouseLabel: warehouseLabelFor(o.supplier_code, o.warehouse_code),
        supplierSku: o.supplier_sku,
        costCents: toInt(o.cost_cents),
        currency: o.currency,
        stockRaw: toInt(o.raw_stock),
        safetyBuffer: toInt(o.safety_buffer),
        availableStock: effAvail,
        estimatedShippingCents: o.supplier_code === 'CVA_BACKUP' ? 21900 : 18900,
        etaDays: o.supplier_code === 'CVA_BACKUP' ? 3 : 2,
        isCircuitOpen,
        isKillSwitched,
        updatedAt: toIso(o.updated_at),
      };

      const list = offersByProd.get(o.master_product_id) ?? [];
      list.push(mapped);
      offersByProd.set(o.master_product_id, list);

      const floor = toInt(o.floor_price_cents);
      const prevFloor = floorByProd.get(o.master_product_id) ?? 0;
      if (floor > prevFloor) {
        floorByProd.set(o.master_product_id, floor);
      }
    }

    const products: StorefrontCatalogProductRow[] = prodRes.rows.map((p) => {
      const onHand = toInt(p.stock_on_hand);
      const reserved = toInt(p.stock_reserved);
      const localAvailable = Math.max(0, onHand - reserved);
      const offers = offersByProd.get(p.id) ?? [];
      const dropshipAvailable =
        p.category === 'SERVICE'
          ? 0
          : offers.reduce((acc, of) => acc + of.availableStock, 0);

      let bestSource: StorefrontCatalogProductRow['bestFulfillmentSource'] = 'UNAVAILABLE';
      let status: StorefrontCatalogProductRow['availabilityStatus'] = 'OUT_OF_STOCK';

      if (p.category === 'SERVICE') {
        bestSource = 'LOCAL';
        status = 'IN_STOCK_LOCAL';
      } else if (localAvailable > 0) {
        bestSource = 'LOCAL';
        status = localAvailable <= 2 ? 'LOW_STOCK' : 'IN_STOCK_LOCAL';
      } else if (dropshipAvailable > 0) {
        bestSource = 'DROPSHIP';
        status = 'IN_STOCK_DROPSHIP';
      } else if (!flags.dropshippingEnabled && offers.length > 0) {
        bestSource = 'UNAVAILABLE';
        status = 'KILL_SWITCHED';
      }

      const retailCents = toInt(p.retail_price_cents);
      const floorCents = floorByProd.get(p.id) ?? 0;

      return {
        id: p.id,
        slug: p.slug,
        mpn: p.mpn,
        ean: p.ean,
        upc: p.upc,
        satCode: p.codigo_sat,
        name: p.name,
        brand: p.brand,
        category: p.category,
        shortDescription: p.short_description,
        descriptionSafe: p.description_sanitized,
        imageUrl: p.image_url,
        ctCategory: p.ct_category,
        ctSubcategory: p.ct_subcategory,
        specs: parseJson<Record<string, unknown>>(p.specs, {}),
        localStockOnHand: onHand,
        localStockReserved: reserved,
        localAvailableQty: localAvailable,
        dropshipAvailableQty: dropshipAvailable,
        retailPriceCents: retailCents,
        floorPriceCents: floorCents,
        currency: p.currency,
        isSellable: p.category === 'SERVICE' || (bestSource !== 'UNAVAILABLE' && retailCents >= floorCents),
        availabilityStatus: status,
        bestFulfillmentSource: bestSource,
        warrantyMonths: toInt(p.warranty_months),
        weightKg: Math.round((toInt(p.weight_grams) / 1000) * 100) / 100,
        offers,
        updatedAt: toIso(p.updated_at),
      };
    });

    return {
      products,
      dropshippingEnabled: flags.dropshippingEnabled,
    };
  }

  public async getProductBySlug(slug: string): Promise<StorefrontCatalogProductRow | null> {
    const { products } = await this.listCatalog();
    return products.find((p) => p.slug === slug) ?? null;
  }

  public async getSupplierIdByCode(
    code: 'LOCAL_TIENDA' | 'CT_INTERNACIONAL' | 'CVA_BACKUP'
  ): Promise<string | null> {
    const res = await this.db.query<{ id: string }>(
      `SELECT id FROM public.suppliers WHERE code = $1::text LIMIT 1`,
      [code]
    );
    return res.rows[0]?.id ?? null;
  }

  public async createOrderAndFulfillments(input: {
    orderId: string;
    customerId: string;
    currency: 'MXN' | 'USD';
    subtotalCents: number;
    shippingCents: number;
    taxCents: number;
    totalCents: number;
    fraudRiskScore: number;
    fraudRiskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
    fraudTriggeredRules: string[];
    shippingAddress: Record<string, unknown>;
    correlationId: string;
    fulfillments: Array<{
      id: string;
      fulfillmentType: 'LOCAL_WAREHOUSE' | 'DROPSHIP_SUPPLIER' | 'LOCAL_ASSEMBLY';
      supplierCode: 'LOCAL_TIENDA' | 'CT_INTERNACIONAL' | 'CVA_BACKUP';
      warehouseCode: string;
      shippingCents: number;
      routingSnapshot: Record<string, unknown>;
      items: Array<{
        productId: string;
        supplierSkuSnapshot: string | null;
        qty: number;
        unitRetailCents: number;
        snapshotUnitCostCents: number;
      }>;
    }>;
  }): Promise<{ orderId: string; orderNumber: string }> {
    const orderRes = await this.db.query<{ id: string; order_number: string }>(
      `INSERT INTO public.orders (
         id, customer_id, status, currency, subtotal_cents, shipping_cents,
         tax_cents, total_cents, fraud_risk_score, fraud_risk_level,
         fraud_triggered_rules, shipping_address, correlation_id
       )
       VALUES (
         $1::uuid, $2::uuid, 'DRAFT_CART', $3::text, $4::bigint, $5::bigint,
         $6::bigint, $7::bigint, $8::integer, $9::text,
         $10::jsonb, $11::jsonb, $12::uuid
       )
       RETURNING id, order_number`,
      [
        input.orderId,
        input.customerId,
        input.currency,
        input.subtotalCents,
        input.shippingCents,
        input.taxCents,
        input.totalCents,
        input.fraudRiskScore,
        input.fraudRiskLevel,
        JSON.stringify(input.fraudTriggeredRules),
        JSON.stringify(input.shippingAddress),
        input.correlationId,
      ]
    );

    const row = orderRes.rows[0];
    if (!row) {
      throw new DomainError('CONFLICT', 'No se pudo insertar la orden en PostgreSQL', 500);
    }

    for (const fo of input.fulfillments) {
      const supplierId = await this.getSupplierIdByCode(fo.supplierCode);
      const costTotal = fo.items.reduce(
        (acc, it) => acc + it.snapshotUnitCostCents * it.qty,
        0
      );

      await this.db.query(
        `INSERT INTO public.fulfillment_orders (
           id, order_id, fulfillment_type, supplier_id, warehouse_code,
           status, routing_decision_snapshot, shipping_cents, cost_total_cents, currency
         )
         VALUES (
           $1::uuid, $2::uuid, $3::text, $4::uuid, $5::text,
           'PENDING_ROUTING', $6::jsonb, $7::bigint, $8::bigint, $9::text
         )`,
        [
          fo.id,
          input.orderId,
          fo.fulfillmentType,
          supplierId,
          fo.warehouseCode,
          JSON.stringify(fo.routingSnapshot),
          fo.shippingCents,
          costTotal,
          input.currency,
        ]
      );

      for (const item of fo.items) {
        await this.db.query(
          `INSERT INTO public.fulfillment_items (
             fulfillment_order_id, master_product_id, supplier_sku_snapshot,
             qty, unit_retail_cents, snapshot_unit_cost_cents, snapshot_currency
           )
           VALUES ($1::uuid, $2::uuid, $3::text, $4::integer, $5::bigint, $6::bigint, $7::text)`,
          [
            fo.id,
            item.productId,
            item.supplierSkuSnapshot,
            item.qty,
            item.unitRetailCents,
            item.snapshotUnitCostCents,
            input.currency,
          ]
        );
      }
    }

    return { orderId: row.id, orderNumber: row.order_number };
  }

  public async markOrderPaymentActionRequired(orderId: string): Promise<void> {
    await this.db.query(
      `UPDATE public.orders
       SET status = 'PAYMENT_ACTION_REQUIRED', updated_at = pg_catalog.now()
       WHERE id = $1::uuid AND status = 'RESERVED_PENDING_PAYMENT'`,
      [orderId]
    );
  }

  private async hydrateFulfillmentsForOrderIds(
    orderIds: string[]
  ): Promise<StorefrontFulfillmentRow[]> {
    if (orderIds.length === 0) return [];

    const foRes = await this.db.query<{
      id: string;
      order_id: string;
      fulfillment_type: StorefrontFulfillmentRow['sourceType'];
      warehouse_code: string;
      supplier_numeric_ref: string | number | null;
      supplier_order_id: string | null;
      status: FulfillmentStatus;
      shipping_cents: string | number;
      linked_repair_ticket_id: string | null;
      updated_at: string | Date;
      supplier_code: 'LOCAL_TIENDA' | 'CT_INTERNACIONAL' | 'CVA_BACKUP' | null;
      carrier: string | null;
      tracking_number: string | null;
    }>(
      `SELECT
         fo.id, fo.order_id, fo.fulfillment_type, fo.warehouse_code,
         fo.supplier_numeric_ref, fo.supplier_order_id, fo.status,
         fo.shipping_cents, fo.linked_repair_ticket_id, fo.updated_at,
         s.code AS supplier_code,
         st.carrier, st.tracking_number
       FROM public.fulfillment_orders fo
       LEFT JOIN public.suppliers s ON s.id = fo.supplier_id
       LEFT JOIN LATERAL (
         SELECT carrier, tracking_number
         FROM public.shipment_trackings
         WHERE fulfillment_order_id = fo.id
         ORDER BY last_synced_at DESC
         LIMIT 1
       ) st ON true
       WHERE fo.order_id = ANY($1::uuid[])
       ORDER BY fo.created_at ASC`,
      [orderIds]
    );

    const foIds = foRes.rows.map((r) => r.id);
    if (foIds.length === 0) return [];

    const itemsRes = await this.db.query<{
      id: string;
      fulfillment_order_id: string;
      master_product_id: string;
      supplier_sku_snapshot: string | null;
      qty: number;
      unit_retail_cents: string | number;
      product_name: string;
      mpn: string;
    }>(
      `SELECT
         fi.id, fi.fulfillment_order_id, fi.master_product_id,
         fi.supplier_sku_snapshot, fi.qty, fi.unit_retail_cents,
         mp.name AS product_name, mp.mpn
       FROM public.fulfillment_items fi
       JOIN public.master_products mp ON mp.id = fi.master_product_id
       WHERE fi.fulfillment_order_id = ANY($1::uuid[])
       ORDER BY fi.created_at ASC`,
      [foIds]
    );

    const itemIds = itemsRes.rows.map((i) => i.id);
    const serialsMap = new Map<string, string[]>();
    if (itemIds.length > 0) {
      const serRes = await this.db.query<{
        fulfillment_item_id: string;
        serial_number: string;
      }>(
        `SELECT fulfillment_item_id, serial_number
         FROM public.item_serial_numbers
         WHERE fulfillment_item_id = ANY($1::uuid[])
         ORDER BY created_at ASC`,
        [itemIds]
      );
      for (const s of serRes.rows) {
        const list = serialsMap.get(s.fulfillment_item_id) ?? [];
        list.push(s.serial_number);
        serialsMap.set(s.fulfillment_item_id, list);
      }
    }

    const itemsByFo = new Map<string, StorefrontFulfillmentRow['items']>();
    for (const it of itemsRes.rows) {
      const arr = itemsByFo.get(it.fulfillment_order_id) ?? [];
      arr.push({
        id: it.id,
        productId: it.master_product_id,
        productName: it.product_name,
        mpn: it.mpn,
        quantity: toInt(it.qty),
        unitRetailCents: toInt(it.unit_retail_cents),
        supplierSkuSnapshot: it.supplier_sku_snapshot,
        serialNumbers: serialsMap.get(it.id) ?? [],
      });
      itemsByFo.set(it.fulfillment_order_id, arr);
    }

    return foRes.rows.map((fo) => {
      const supCode = fo.supplier_code ?? 'LOCAL_TIENDA';
      return {
        id: fo.id,
        orderId: fo.order_id,
        sourceType: fo.fulfillment_type,
        supplierCode: supCode,
        warehouseCode: fo.warehouse_code,
        warehouseLabel:
          fo.fulfillment_type === 'LOCAL_ASSEMBLY'
            ? 'Banco Técnico y QA Local'
            : warehouseLabelFor(supCode, fo.warehouse_code),
        supplierNumericRef: fo.supplier_numeric_ref ? toInt(fo.supplier_numeric_ref) : null,
        supplierOrderFolio: fo.supplier_order_id,
        status: fo.status,
        shippingCostCents: toInt(fo.shipping_cents),
        carrier: fo.carrier,
        trackingNumber: fo.tracking_number,
        etaLabel:
          fo.fulfillment_type === 'LOCAL_ASSEMBLY'
            ? '24–48h tras llegada de piezas'
            : fo.fulfillment_type === 'LOCAL_WAREHOUSE'
              ? '1–2 días hábiles'
              : '2–3 días hábiles',
        linkedRepairTicketId: fo.linked_repair_ticket_id,
        items: itemsByFo.get(fo.id) ?? [],
        updatedAt: toIso(fo.updated_at),
      };
    });
  }

  private mapOrderRow(row: {
    id: string;
    order_number: string;
    customer_id: string;
    status: OrderStatus;
    currency: 'MXN' | 'USD';
    subtotal_cents: string | number;
    shipping_cents: string | number;
    tax_cents: string | number;
    total_cents: string | number;
    fraud_risk_score: number;
    fraud_risk_level: 'LOW' | 'MEDIUM' | 'HIGH';
    fraud_triggered_rules: unknown;
    shipping_address: unknown;
    created_at: string | Date;
    updated_at: string | Date;
    payment_status: StorefrontOrderRow['paymentStatus'] | null;
    gateway: 'stripe' | 'mercadopago' | null;
    payment_method_kind: 'card' | 'spei' | 'oxxo' | null;
    reservation_expires_at: string | Date | null;
  }): StorefrontOrderRow {
    const addr = parseJson<Record<string, unknown>>(row.shipping_address, {});
    const city = typeof addr.city === 'string' ? addr.city : 'CDMX';
    const state = typeof addr.state === 'string' ? addr.state : 'MX';
    const zip = typeof addr.postalCode === 'string' ? addr.postalCode : '00000';

    return {
      id: row.id,
      orderNumber: row.order_number,
      customerId: row.customer_id,
      status: row.status,
      paymentStatus: row.payment_status ?? 'created',
      gateway: row.gateway ?? 'stripe',
      paymentMethodKind: row.payment_method_kind ?? 'card',
      fraudRiskScore: toInt(row.fraud_risk_score),
      fraudRiskLevel: row.fraud_risk_level,
      fraudTriggeredRules: parseJson<string[]>(row.fraud_triggered_rules, []),
      subtotalCents: toInt(row.subtotal_cents),
      shippingTotalCents: toInt(row.shipping_cents),
      taxTotalCents: toInt(row.tax_cents),
      totalCents: toInt(row.total_cents),
      currency: row.currency,
      reservationExpiresAt: toIso(row.reservation_expires_at ?? row.created_at),
      shippingCityState: `${city}, ${state} (CP ${zip})`,
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
    };
  }

  public async getOrderWithFulfillments(orderId: string): Promise<{
    order: StorefrontOrderRow;
    fulfillments: StorefrontFulfillmentRow[];
  } | null> {
    const res = await this.db.query<{
      id: string;
      order_number: string;
      customer_id: string;
      status: OrderStatus;
      currency: 'MXN' | 'USD';
      subtotal_cents: string | number;
      shipping_cents: string | number;
      tax_cents: string | number;
      total_cents: string | number;
      fraud_risk_score: number;
      fraud_risk_level: 'LOW' | 'MEDIUM' | 'HIGH';
      fraud_triggered_rules: unknown;
      shipping_address: unknown;
      created_at: string | Date;
      updated_at: string | Date;
      payment_status: StorefrontOrderRow['paymentStatus'] | null;
      gateway: 'stripe' | 'mercadopago' | null;
      payment_method_kind: 'card' | 'spei' | 'oxxo' | null;
      reservation_expires_at: string | Date | null;
    }>(
      `SELECT
         o.*,
         p.status AS payment_status,
         p.gateway,
         p.payment_method_kind,
         ir.expires_at AS reservation_expires_at
       FROM public.orders o
       LEFT JOIN LATERAL (
         SELECT status, gateway, payment_method_kind
         FROM public.payments
         WHERE order_id = o.id
         ORDER BY created_at DESC
         LIMIT 1
       ) p ON true
       LEFT JOIN LATERAL (
         SELECT expires_at
         FROM public.inventory_reservations
         WHERE order_id = o.id
         ORDER BY created_at DESC
         LIMIT 1
       ) ir ON true
       WHERE o.id = $1::uuid
       LIMIT 1`,
      [orderId]
    );

    const row = res.rows[0];
    if (!row) return null;

    const fulfillments = await this.hydrateFulfillmentsForOrderIds([row.id]);
    return {
      order: this.mapOrderRow(row),
      fulfillments,
    };
  }

  public async listOrders(customerId?: string): Promise<StorefrontOrderRow[]> {
    const res = await this.db.query<{
      id: string;
      order_number: string;
      customer_id: string;
      status: OrderStatus;
      currency: 'MXN' | 'USD';
      subtotal_cents: string | number;
      shipping_cents: string | number;
      tax_cents: string | number;
      total_cents: string | number;
      fraud_risk_score: number;
      fraud_risk_level: 'LOW' | 'MEDIUM' | 'HIGH';
      fraud_triggered_rules: unknown;
      shipping_address: unknown;
      created_at: string | Date;
      updated_at: string | Date;
      payment_status: StorefrontOrderRow['paymentStatus'] | null;
      gateway: 'stripe' | 'mercadopago' | null;
      payment_method_kind: 'card' | 'spei' | 'oxxo' | null;
      reservation_expires_at: string | Date | null;
    }>(
      customerId
        ? `SELECT
             o.*,
             p.status AS payment_status,
             p.gateway,
             p.payment_method_kind,
             ir.expires_at AS reservation_expires_at
           FROM public.orders o
           LEFT JOIN LATERAL (
             SELECT status, gateway, payment_method_kind
             FROM public.payments
             WHERE order_id = o.id
             ORDER BY created_at DESC
             LIMIT 1
           ) p ON true
           LEFT JOIN LATERAL (
             SELECT expires_at
             FROM public.inventory_reservations
             WHERE order_id = o.id
             ORDER BY created_at DESC
             LIMIT 1
           ) ir ON true
           WHERE o.customer_id = $1::uuid
           ORDER BY o.created_at DESC
           LIMIT 50`
        : `SELECT
             o.*,
             p.status AS payment_status,
             p.gateway,
             p.payment_method_kind,
             ir.expires_at AS reservation_expires_at
           FROM public.orders o
           LEFT JOIN LATERAL (
             SELECT status, gateway, payment_method_kind
             FROM public.payments
             WHERE order_id = o.id
             ORDER BY created_at DESC
             LIMIT 1
           ) p ON true
           LEFT JOIN LATERAL (
             SELECT expires_at
             FROM public.inventory_reservations
             WHERE order_id = o.id
             ORDER BY created_at DESC
             LIMIT 1
           ) ir ON true
           ORDER BY o.created_at DESC
           LIMIT 100`,
      customerId ? [customerId] : []
    );

    return res.rows.map((r) => this.mapOrderRow(r));
  }

  public async listAdminOrdersData(): Promise<{
    orders: StorefrontOrderRow[];
    fulfillments: StorefrontFulfillmentRow[];
    ledgerEntries: Array<{
      id: string;
      transactionId: string;
      referenceType: string;
      referenceId: string;
      accountCode: string;
      direction: 'DEBIT' | 'CREDIT';
      amountCents: number;
      currency: 'MXN' | 'USD';
      createdAt: string;
    }>;
    auditLogs: Array<{
      id: string;
      actorId: string;
      actorRole: string;
      action: string;
      entityType: string;
      entityId: string;
      summary: string;
      correlationId: string;
      createdAt: string;
    }>;
  }> {
    const orders = await this.listOrders();
    const fulfillments = await this.hydrateFulfillmentsForOrderIds(orders.map((o) => o.id));

    const ledgerRes = await this.db.query<{
      id: string | number;
      transaction_id: string;
      reference_type: string;
      reference_id: string;
      account_code: string;
      direction: 'DEBIT' | 'CREDIT';
      amount_cents: string | number;
      currency: 'MXN' | 'USD';
      created_at: string | Date;
    }>(
      `SELECT
         le.id, le.transaction_id, lt.reference_type, lt.reference_id,
         le.account_code, le.direction, le.amount_cents, le.currency, le.created_at
       FROM public.ledger_entries le
       JOIN public.ledger_transactions lt ON lt.id = le.transaction_id
       ORDER BY le.id DESC
       LIMIT 30`
    );

    const auditRes = await this.db.query<{
      id: string | number;
      actor_id: string | null;
      actor_role: string | null;
      action: string;
      entity_type: string;
      entity_id: string;
      correlation_id: string;
      created_at: string | Date;
    }>(
      `SELECT id, actor_id, actor_role, action, entity_type, entity_id, correlation_id, created_at
       FROM public.audit_logs
       ORDER BY id DESC
       LIMIT 30`
    );

    return {
      orders,
      fulfillments,
      ledgerEntries: ledgerRes.rows.map((l) => ({
        id: String(l.id),
        transactionId: l.transaction_id,
        referenceType: l.reference_type,
        referenceId: l.reference_id,
        accountCode: l.account_code,
        direction: l.direction,
        amountCents: toInt(l.amount_cents),
        currency: l.currency,
        createdAt: toIso(l.created_at),
      })),
      auditLogs: auditRes.rows.map((a) => ({
        id: String(a.id),
        actorId: a.actor_id ?? 'system',
        actorRole: a.actor_role ?? 'system',
        action: a.action,
        entityType: a.entity_type,
        entityId: a.entity_id,
        summary: `${a.action} sobre ${a.entity_type} (${a.entity_id})`,
        correlationId: a.correlation_id,
        createdAt: toIso(a.created_at),
      })),
    };
  }

  public async adjustLocalStock(
    productId: string,
    delta: number,
    actorId: string,
    actorRole: string,
    correlationId: string
  ): Promise<StorefrontCatalogProductRow> {
    const current = await this.db.query<{ stock_on_hand: number; stock_reserved: number; name: string }>(
      `SELECT li.stock_on_hand, li.stock_reserved, mp.name
       FROM public.local_inventory li
       JOIN public.master_products mp ON mp.id = li.master_product_id
       WHERE li.master_product_id = $1::uuid
       LIMIT 1`,
      [productId]
    );
    const row = current.rows[0];
    if (!row) {
      throw new DomainError('NOT_FOUND', 'Producto o inventario local no encontrado', 404);
    }

    const nextOnHand = row.stock_on_hand + delta;
    if (nextOnHand < row.stock_reserved) {
      throw new DomainError(
        'CONFLICT',
        `R-DB-02: stock_on_hand (${nextOnHand}) no puede ser menor a stock_reserved (${row.stock_reserved}).`,
        409
      );
    }

    await this.db.query(
      `UPDATE public.local_inventory
       SET stock_on_hand = $2::integer, updated_at = pg_catalog.now()
       WHERE master_product_id = $1::uuid`,
      [productId, nextOnHand]
    );

    await insertAuditLog(this.db, {
      actorId: /^[0-9a-f-]{36}$/i.test(actorId) ? actorId : null,
      actorRole,
      action: 'LOCAL_INVENTORY_ADJUSTED',
      entityType: 'local_inventory',
      entityId: productId,
      beforeState: { stockOnHand: row.stock_on_hand },
      afterState: { stockOnHand: nextOnHand },
      correlationId,
    });

    const { products } = await this.listCatalog();
    const updated = products.find((p) => p.id === productId);
    if (!updated) {
      throw new DomainError('NOT_FOUND', 'Producto no encontrado tras actualizar', 404);
    }
    return updated;
  }

  public async listSuppliersHealthAndFlags(): Promise<{
    suppliers: Array<{
      supplierCode: 'CT_INTERNACIONAL' | 'CVA_BACKUP';
      supplierName: string;
      healthScore: number;
      rejectionRatePct: number;
      avgLatencyMs: number;
      circuitOpen: boolean;
      killSwitchActive: boolean;
      warehouses: Array<{ code: string; label: string; active: boolean }>;
      lastSyncAt: string;
    }>;
    runtimeFlags: {
      dropshippingEnabled: boolean;
      defaultSafetyBuffer: number;
      gpuSafetyBuffer: number;
      minMarginBps: number;
      usdToMxnRate: number;
      currencySpreadBps: number;
      simulateSupplierOutage: boolean;
      simulatePriceSpikePct: number;
    };
  }> {
    const flags = await this.getRuntimeFlags();
    const supRes = await this.db.query<{
      code: 'CT_INTERNACIONAL' | 'CVA_BACKUP';
      name: string;
      is_enabled: boolean;
      circuit_state: string | null;
      rejection_rate_bps: number | null;
      sla_score: number | null;
      p95_latency_ms: number | null;
      updated_at: string | Date;
    }>(
      `SELECT
         s.code, s.name, s.is_enabled,
         sh.circuit_state, sh.rejection_rate_bps, sh.sla_score, sh.p95_latency_ms,
         COALESCE(sh.updated_at, s.updated_at) AS updated_at
       FROM public.suppliers s
       LEFT JOIN public.supplier_health sh ON sh.supplier_id = s.id
       WHERE s.code IN ('CT_INTERNACIONAL', 'CVA_BACKUP')
       ORDER BY COALESCE(sh.priority_rank, 10) ASC`
    );

    return {
      suppliers: supRes.rows.map((s) => ({
        supplierCode: s.code,
        supplierName: s.name,
        healthScore: toInt(s.sla_score ?? 100),
        rejectionRatePct: Math.round((toInt(s.rejection_rate_bps ?? 0) / 100) * 10) / 10,
        avgLatencyMs: toInt(s.p95_latency_ms ?? 320),
        circuitOpen: s.circuit_state === 'OPEN',
        killSwitchActive: !s.is_enabled,
        warehouses:
          s.code === 'CT_INTERNACIONAL'
            ? [
                { code: '01A', label: 'CDMX', active: true },
                { code: '09A', label: 'Guadalajara', active: true },
                { code: '14A', label: 'Monterrey', active: true },
              ]
            : [{ code: 'GDL-01', label: 'Guadalajara Respaldo', active: true }],
        lastSyncAt: toIso(s.updated_at),
      })),
      runtimeFlags: {
        ...flags,
        simulateSupplierOutage: false,
        simulatePriceSpikePct: 0,
      },
    };
  }

  public async updateSuppliersOrFlags(
    patch: {
      dropshippingEnabled?: boolean | undefined;
      minMarginBps?: number | undefined;
      defaultSafetyBuffer?: number | undefined;
      toggleSupplierCode?: 'CT_INTERNACIONAL' | 'CVA_BACKUP' | undefined;
      supplierKillSwitch?: boolean | undefined;
      supplierCircuitOpen?: boolean | undefined;
    },
    actorId: string,
    actorRole: string,
    correlationId: string
  ) {
    if (typeof patch.dropshippingEnabled === 'boolean') {
      await this.db.query(
        `INSERT INTO public.system_runtime_flags (flag_key, flag_value)
         VALUES ('dropshipping.enabled', $1::jsonb)
         ON CONFLICT (flag_key) DO UPDATE SET flag_value = EXCLUDED.flag_value, updated_at = pg_catalog.now()`,
        [JSON.stringify({ enabled: patch.dropshippingEnabled })]
      );
    }

    if (typeof patch.defaultSafetyBuffer === 'number') {
      const current = await this.getRuntimeFlags();
      await this.db.query(
        `INSERT INTO public.system_runtime_flags (flag_key, flag_value)
         VALUES ('dropshipping.safety_buffers', $1::jsonb)
         ON CONFLICT (flag_key) DO UPDATE SET flag_value = EXCLUDED.flag_value, updated_at = pg_catalog.now()`,
        [JSON.stringify({ default: patch.defaultSafetyBuffer, gpu: current.gpuSafetyBuffer })]
      );
    }

    if (typeof patch.minMarginBps === 'number') {
      await this.db.query(
        `INSERT INTO public.system_runtime_flags (flag_key, flag_value)
         VALUES ('dropshipping.margin_policy', $1::jsonb)
         ON CONFLICT (flag_key) DO UPDATE SET flag_value = EXCLUDED.flag_value, updated_at = pg_catalog.now()`,
        [JSON.stringify({ minMarginBps: patch.minMarginBps, targetMarginBps: 1400 })]
      );
    }

    if (patch.toggleSupplierCode) {
      if (typeof patch.supplierKillSwitch === 'boolean') {
        await this.db.query(
          `UPDATE public.suppliers
           SET is_enabled = $2::boolean, updated_at = pg_catalog.now()
           WHERE code = $1::text`,
          [patch.toggleSupplierCode, !patch.supplierKillSwitch]
        );
      }
      if (typeof patch.supplierCircuitOpen === 'boolean') {
        await this.db.query(
          `UPDATE public.supplier_health sh
           SET circuit_state = $2::text,
               last_opened_at = CASE WHEN $2::text = 'OPEN' THEN pg_catalog.now() ELSE last_opened_at END,
               updated_at = pg_catalog.now()
           FROM public.suppliers s
           WHERE sh.supplier_id = s.id AND s.code = $1::text`,
          [patch.toggleSupplierCode, patch.supplierCircuitOpen ? 'OPEN' : 'CLOSED']
        );
      }
    }

    await insertAuditLog(this.db, {
      actorId: /^[0-9a-f-]{36}$/i.test(actorId) ? actorId : null,
      actorRole,
      action: 'RUNTIME_FLAGS_OR_KILL_SWITCH_UPDATED',
      entityType: 'system_runtime_flags',
      entityId: patch.toggleSupplierCode ?? 'global',
      afterState: patch as Record<string, unknown>,
      correlationId,
    });

    return this.listSuppliersHealthAndFlags();
  }

  public async advanceFulfillmentStatus(
    fulfillmentId: string,
    nextStatus: FulfillmentStatus,
    actorId: string,
    actorRole: string,
    correlationId: string
  ): Promise<StorefrontFulfillmentRow> {
    const existingRes = await this.db.query<{
      id: string;
      order_id: string;
      status: FulfillmentStatus;
    }>(
      `SELECT id, order_id, status FROM public.fulfillment_orders WHERE id = $1::uuid LIMIT 1`,
      [fulfillmentId]
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new DomainError('NOT_FOUND', 'Sub-orden no encontrada', 404);
    }

    await this.db.query(
      `UPDATE public.fulfillment_orders
       SET status = $2::text, updated_at = pg_catalog.now()
       WHERE id = $1::uuid`,
      [fulfillmentId, nextStatus]
    );

    if (nextStatus === 'READY_FOR_PICKUP_OR_COURIER' || nextStatus === 'IN_TRANSIT') {
      const trackNum =
        nextStatus === 'READY_FOR_PICKUP_OR_COURIER'
          ? `LOC-${fulfillmentId.slice(-5).toUpperCase()}`
          : `EST-${Date.now().toString().slice(-8)}`;
      const carrier =
        nextStatus === 'READY_FOR_PICKUP_OR_COURIER' ? 'local_courier' : 'estafeta';
      await this.db.query(
        `INSERT INTO public.shipment_trackings (fulfillment_order_id, carrier, tracking_number, label_status)
         VALUES ($1::uuid, $2::text, $3::text, $4::text)
         ON CONFLICT (carrier, tracking_number) DO NOTHING`,
        [fulfillmentId, carrier, trackNum, nextStatus]
      );
    }

    // Recomputar estado de la Orden Padre
    const siblingsRes = await this.db.query<{ status: FulfillmentStatus }>(
      `SELECT status FROM public.fulfillment_orders WHERE order_id = $1::uuid`,
      [existing.order_id]
    );
    const siblings = siblingsRes.rows;
    if (siblings.length > 0) {
      const allDelivered = siblings.every((s) => s.status === 'DELIVERED');
      const someShipped = siblings.some((s) =>
        ['READY_FOR_PICKUP_OR_COURIER', 'IN_TRANSIT', 'DELIVERED'].includes(s.status)
      );
      if (allDelivered) {
        await this.db.query(
          `UPDATE public.orders SET status = 'COMPLETED', updated_at = pg_catalog.now() WHERE id = $1::uuid`,
          [existing.order_id]
        );
      } else if (someShipped) {
        await this.db.query(
          `UPDATE public.orders
           SET status = 'PARTIALLY_FULFILLED', updated_at = pg_catalog.now()
           WHERE id = $1::uuid AND status = 'FULFILLMENT_IN_PROGRESS'`,
          [existing.order_id]
        );
      }
    }

    await insertAuditLog(this.db, {
      actorId: /^[0-9a-f-]{36}$/i.test(actorId) ? actorId : null,
      actorRole,
      action: 'FULFILLMENT_STATUS_ADVANCED',
      entityType: 'fulfillment_order',
      entityId: fulfillmentId,
      beforeState: { status: existing.status },
      afterState: { status: nextStatus },
      correlationId,
    });

    const hydrated = await this.hydrateFulfillmentsForOrderIds([existing.order_id]);
    const found = hydrated.find((f) => f.id === fulfillmentId);
    if (!found) {
      throw new DomainError('NOT_FOUND', 'Sub-orden no encontrada', 404);
    }
    return found;
  }

  public async reviewFraudOrder(
    orderId: string,
    decision: 'APPROVE' | 'REJECT',
    actorId: string,
    actorRole: string,
    correlationId: string
  ): Promise<StorefrontOrderRow> {
    const current = await this.getOrderWithFulfillments(orderId);
    if (!current) {
      throw new DomainError('NOT_FOUND', 'Orden no encontrada', 404);
    }
    if (current.order.status !== 'MANUAL_FRAUD_REVIEW' && current.order.status !== 'PAID_VERIFYING_FRAUD') {
      throw new InvalidStateTransitionError(
        `No se puede ejecutar revisión antifraude sobre orden en estado ${current.order.status}`
      );
    }

    if (decision === 'APPROVE') {
      await this.db.query(
        `UPDATE public.orders
         SET status = 'FULFILLMENT_IN_PROGRESS', updated_at = pg_catalog.now()
         WHERE id = $1::uuid`,
        [orderId]
      );
      const dropshipIds = current.fulfillments
        .filter((f) => f.sourceType === 'DROPSHIP_SUPPLIER')
        .map((f) => f.id);
      if (dropshipIds.length > 0) {
        await this.db.query(
          `INSERT INTO public.outbox_events (topic, aggregate_type, aggregate_id, payload, correlation_id)
           VALUES ('ORDER_PAID_DISPATCH', 'order', $1::uuid, $2::jsonb, $3::uuid)`,
          [
            orderId,
            JSON.stringify({
              topic: 'ORDER_PAID_DISPATCH',
              orderId,
              fulfillmentOrderIds: dropshipIds,
              correlationId,
            }),
            correlationId,
          ]
        );
      }
      await this.db.query(
        `UPDATE public.fulfillment_orders
         SET status = CASE
           WHEN fulfillment_type = 'LOCAL_WAREHOUSE' THEN 'PICKING_LOCAL'
           WHEN fulfillment_type = 'LOCAL_ASSEMBLY' THEN 'WAITING_BUILD_BENCH'
           ELSE 'QUEUED_FOR_SUPPLIER'
         END,
         updated_at = pg_catalog.now()
         WHERE order_id = $1::uuid AND status = 'PENDING_ROUTING'`,
        [orderId]
      );
    } else {
      await this.db.query(
        `UPDATE public.orders
         SET status = 'CANCELLED_REFUNDED', updated_at = pg_catalog.now()
         WHERE id = $1::uuid`,
        [orderId]
      );
    }

    await insertAuditLog(this.db, {
      actorId: /^[0-9a-f-]{36}$/i.test(actorId) ? actorId : null,
      actorRole,
      action: `FRAUD_REVIEW_${decision}`,
      entityType: 'order',
      entityId: orderId,
      beforeState: { status: current.order.status },
      afterState: { decision },
      correlationId,
    });

    const refreshed = await this.getOrderWithFulfillments(orderId);
    return refreshed?.order ?? current.order;
  }

  public async listWorkshopFulfillmentItems(): Promise<
    Array<{
      fulfillmentItemId: string;
      fulfillmentOrderId: string;
      productName: string;
      sourceType: string;
      serialNumbers: string[];
    }>
  > {
    const res = await this.db.query<{
      fulfillment_item_id: string;
      fulfillment_order_id: string;
      product_name: string;
      fulfillment_type: string;
      serial_numbers: unknown;
    }>(
      `SELECT
         fi.id AS fulfillment_item_id,
         fo.id AS fulfillment_order_id,
         mp.name AS product_name,
         fo.fulfillment_type,
         COALESCE(
           (SELECT pg_catalog.jsonb_agg(isn.serial_number ORDER BY isn.created_at)
            FROM public.item_serial_numbers isn
            WHERE isn.fulfillment_item_id = fi.id),
           '[]'::jsonb
         ) AS serial_numbers
       FROM public.fulfillment_items fi
       JOIN public.fulfillment_orders fo ON fo.id = fi.fulfillment_order_id
       JOIN public.master_products mp ON mp.id = fi.master_product_id
       ORDER BY fi.created_at DESC
       LIMIT 60`
    );

    return res.rows.map((r) => ({
      fulfillmentItemId: r.fulfillment_item_id,
      fulfillmentOrderId: r.fulfillment_order_id,
      productName: r.product_name,
      sourceType: r.fulfillment_type,
      serialNumbers: parseJson<string[]>(r.serial_numbers, []),
    }));
  }

  public async listRepairTickets(filter: {
    customerId?: string | undefined;
    trackingCode?: string | undefined;
    includeAllForStaff?: boolean | undefined;
  }): Promise<Array<{ id: string; trackingCode: string; customerId: string }>> {
    if (filter.trackingCode) {
      const clean = filter.trackingCode.trim().toUpperCase();
      const res = await this.db.query<{ id: string; tracking_code: string; customer_id: string }>(
        `SELECT id, tracking_code, customer_id
         FROM public.repair_tickets
         WHERE UPPER(tracking_code) = $1::text OR id::text = $2::text
         LIMIT 5`,
        [clean, filter.trackingCode.trim()]
      );
      return res.rows.map((r) => ({
        id: r.id,
        trackingCode: r.tracking_code,
        customerId: r.customer_id,
      }));
    }

    if (filter.includeAllForStaff) {
      const res = await this.db.query<{ id: string; tracking_code: string; customer_id: string }>(
        `SELECT id, tracking_code, customer_id
         FROM public.repair_tickets
         ORDER BY created_at DESC
         LIMIT 50`
      );
      return res.rows.map((r) => ({
        id: r.id,
        trackingCode: r.tracking_code,
        customerId: r.customer_id,
      }));
    }

    if (!filter.customerId) return [];

    const res = await this.db.query<{ id: string; tracking_code: string; customer_id: string }>(
      `SELECT id, tracking_code, customer_id
       FROM public.repair_tickets
       WHERE customer_id = $1::uuid
       ORDER BY created_at DESC
       LIMIT 30`,
      [filter.customerId]
    );
    return res.rows.map((r) => ({
      id: r.id,
      trackingCode: r.tracking_code,
      customerId: r.customer_id,
    }));
  }

  public async listRmaCaseIds(customerId?: string): Promise<string[]> {
    const res = customerId
      ? await this.db.query<{ id: string }>(
          `SELECT id FROM public.rma_cases WHERE customer_id = $1::uuid ORDER BY created_at DESC LIMIT 30`,
          [customerId]
        )
      : await this.db.query<{ id: string }>(
          `SELECT id FROM public.rma_cases ORDER BY created_at DESC LIMIT 50`
        );
    return res.rows.map((r) => r.id);
  }

  public async setRepairPaymentSettled(ticketId: string): Promise<void> {
    await this.db.query(
      `UPDATE public.repair_tickets
       SET payment_settled = true, updated_at = pg_catalog.now()
       WHERE id = $1::uuid`,
      [ticketId]
    );
  }

  public async generateSyntheticUuid(): Promise<string> {
    return crypto.randomUUID();
  }
}
