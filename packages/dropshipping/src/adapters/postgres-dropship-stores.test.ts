import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import {
  applyMigrations,
  seedInitialCatalogAndFlags,
  type DbQueryExecutor,
} from '@repo/db';
import { DefaultSsrfUrlGuard } from '../ports/runtime-ports.js';
import { toMoneyCents } from '../contracts/money.js';
import { HttpShippingCarrierAdapter } from './http-shipping-carrier.adapter.js';
import {
  PostgresDropshipCatalogRepository,
  PostgresFulfillmentRepository,
} from './postgres-dropship-stores.js';

async function createDropshipPglite(): Promise<{ pg: PGlite; exec: DbQueryExecutor }> {
  const pg = new PGlite();
  await pg.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS realtime;
    CREATE TABLE IF NOT EXISTS realtime.messages (
      id bigserial PRIMARY KEY,
      topic text NOT NULL,
      extension text NOT NULL DEFAULT 'broadcast',
      payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      event text,
      private boolean NOT NULL DEFAULT true,
      inserted_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(pg_catalog.current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')::uuid;
    $$;
    CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
    $$;
    CREATE OR REPLACE FUNCTION realtime.topic() RETURNS text LANGUAGE sql STABLE AS $$
      SELECT COALESCE(pg_catalog.current_setting('realtime.topic', true), '');
    $$;
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
    END $$;
  `);
  await applyMigrations(pg);
  const exec: DbQueryExecutor = {
    async query<TRow = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const res = await pg.query<TRow>(sql, params ? [...params] : undefined);
      return { rows: res.rows };
    },
  };
  await seedInitialCatalogAndFlags(exec);
  return { pg, exec };
}

describe('@pc-tienda/dropshipping Postgres stores & HttpShippingCarrierAdapter', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('consulta catálogo, inventario local, ofertas de proveedores y guarda TC USD/MXN en Postgres', async () => {
    const db = await createDropshipPglite();
    pg = db.pg;

    const catalogRepo = new PostgresDropshipCatalogRepository(db.exec);
    const product = await catalogRepo.findMasterProductByIdentifiers({
      mpn: '100-100000910WOF',
      brandNormalized: 'AMD',
    });

    expect(product).not.toBeNull();
    if (!product) return;

    const localAvail = await catalogRepo.getLocalAvailableQuantity(product.id);
    expect(localAvail).toBe(4);

    const offers = await catalogRepo.listOffersForProduct(product.id);
    expect(offers.length).toBeGreaterThanOrEqual(1);
    expect(offers.some((o) => o.supplierId === 'ct-online')).toBe(true);

    const suppliers = await catalogRepo.listActiveSuppliers();
    expect(suppliers.map((s) => s.supplierId)).toContain('ct-online');
    expect(suppliers.map((s) => s.supplierId)).toContain('mock-sandbox-b');

    await catalogRepo.saveExchangeRate('USD/MXN', 18.45, new Date().toISOString());
    const rateRow = await db.exec.query<{ rate_micros: string | number }>(
      `SELECT rate_micros FROM public.system_currency_rates WHERE base_currency = 'USD' AND quote_currency = 'MXN'`,
    );
    expect(Number(rateRow.rows[0]?.rate_micros)).toBe(18450000);
  });

  it('gestiona idempotencia de intentos, aceptación de mayorista, tracking y seriales en Postgres', async () => {
    const db = await createDropshipPglite();
    pg = db.pg;

    const catalogRepo = new PostgresDropshipCatalogRepository(db.exec);
    const fulfillmentRepo = new PostgresFulfillmentRepository(db.exec);

    const product = await catalogRepo.findMasterProductByIdentifiers({
      mpn: '100-100000910WOF',
      brandNormalized: 'AMD',
    });
    expect(product).not.toBeNull();
    if (!product) return;

    const orderId = randomUUID();
    const foId = randomUUID();
    const customerId = randomUUID();
    const corrId = randomUUID();

    await db.exec.query(
      `INSERT INTO public.orders (
         id, customer_id, status, currency, subtotal_cents, shipping_cents, tax_cents, total_cents,
         shipping_address, correlation_id
       ) VALUES (
         $1::uuid, $2::uuid, 'FULFILLMENT_IN_PROGRESS', 'MXN', 849900, 14900, 117228, 864800,
         $3::jsonb, $4::uuid
       )`,
      [
        orderId,
        customerId,
        JSON.stringify({
          recipientName: 'Carlos Mendoza',
          street: 'Av. Reforma',
          exteriorNumber: '250',
          neighborhood: 'Centro',
          city: 'Hermosillo',
          state: 'Sonora',
          postalCode: '83000',
          phone: '6621234567',
        }),
        corrId,
      ],
    );

    const ctUuid = await db.exec.query<{ id: string }>(
      `SELECT id::text AS id FROM public.suppliers WHERE code = 'CT_INTERNACIONAL'`,
    );

    await db.exec.query(
      `INSERT INTO public.fulfillment_orders (
         id, order_id, fulfillment_type, supplier_id, warehouse_code, status, shipping_cents, cost_total_cents
       ) VALUES ($1::uuid, $2::uuid, 'DROPSHIP_SUPPLIER', $3::uuid, '01A', 'QUEUED_FOR_SUPPLIER', 14900, 615000)`,
      [foId, orderId, ctUuid.rows[0]?.id],
    );

    await db.exec.query(
      `INSERT INTO public.fulfillment_items (
         fulfillment_order_id, master_product_id, supplier_sku_snapshot, qty, unit_retail_cents, snapshot_unit_cost_cents, snapshot_currency
       ) VALUES ($1::uuid, $2::uuid, '100-100000910WOF', 1, 849900, 615000, 'MXN')`,
      [foId, product.id],
    );

    const idemKey = `attempt:${foId}:1`;
    const firstLock = await fulfillmentRepo.acquirePurchaseAttempt({
      idempotencyKey: idemKey,
      fulfillmentOrderId: foId,
      supplierId: 'ct-online',
    });
    expect(firstLock.acquired).toBe(true);

    // Concurrent lock must be rejected
    const secondLock = await fulfillmentRepo.acquirePurchaseAttempt({
      idempotencyKey: idemKey,
      fulfillmentOrderId: foId,
      supplierId: 'ct-online',
    });
    expect(secondLock.acquired).toBe(false);

    await fulfillmentRepo.completePurchaseAttempt({
      idempotencyKey: idemKey,
      status: 'ACCEPTED',
      supplierOrderId: 'CT-PED-9001',
    });

    const foBefore = await fulfillmentRepo.getFulfillmentOrderById(foId);
    expect(foBefore).not.toBeNull();
    if (!foBefore) return;

    await fulfillmentRepo.markSupplierAccepted({
      fulfillmentOrderId: foId,
      supplierId: 'ct-online',
      warehouseCode: '01A',
      supplierOrderId: 'CT-PED-9001',
      exchangeRateUsed: null,
      frozenItems: foBefore.items,
    });

    await fulfillmentRepo.updateFulfillmentState({
      fulfillmentOrderId: foId,
      status: 'IN_TRANSIT',
      trackingNumber: 'EST99887766',
      carrierName: 'estafeta',
    });

    const countSerials = await fulfillmentRepo.recordSupplierSerials({
      fulfillmentOrderId: foId,
      invoiceNumber: 'FAC-1001',
      items: [{ supplierSku: '100-100000910WOF', series: ['SN-RYZEN-001', 'SN-RYZEN-002'] }],
    });
    expect(countSerials).toBe(2);

    const hydrated = await fulfillmentRepo.getFulfillmentOrderById(foId);
    expect(hydrated?.status).toBe('IN_TRANSIT');
    expect(hydrated?.supplierOrderId).toBe('CT-PED-9001');
    expect(hydrated?.trackingNumber).toBe('EST99887766');
    expect(hydrated?.supplierId).toBe('ct-online');
  });

  it('HttpShippingCarrierAdapter cotiza, genera guía PDF y bloquea IPs privadas (anti-SSRF)', async () => {
    const ssrfGuard = new DefaultSsrfUrlGuard({
      resolver: async () => [{ address: '151.101.1.69', family: 4 }],
    });

    const adapter = new HttpShippingCarrierAdapter(
      {
        providerName: 'skydropx',
        apiUrl: 'https://api.skydropx.example.com/v1',
        apiKey: 'sky_test_key',
      },
      ssrfGuard,
      undefined,
      async (url) => {
        if (String(url).endsWith('/rates')) {
          return new Response(
            JSON.stringify({ carrier: 'estafeta', total_pricing: 165.5, estimated_days: 2 }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            carrier: 'estafeta',
            tracking_number: 'SKY-123456789',
            label_pdf_base64: Buffer.from('%PDF-1.4 test').toString('base64'),
            amount: 165.5,
          }),
          { status: 200 },
        );
      },
    );

    const quote = await adapter.quoteShippingRate({
      originZip: '83000',
      destZip: '06700',
      weightKg: 2,
      lengthCm: 30,
      widthCm: 25,
      heightCm: 15,
    });
    expect(quote.costCents).toBe(toMoneyCents(16550, 'MXN'));

    const label = await adapter.createShippingLabel({
      fulfillmentOrderId: randomUUID(),
      referenceFolio: 'REF-1001',
      originZip: '83000',
      destination: {
        recipientName: 'Ana Pérez',
        street: 'Insurgentes',
        exteriorNumber: '100',
        neighborhood: 'Roma',
        city: 'CDMX',
        state: 'CDMX',
        postalCode: '06700',
        phone: '5511223344',
      },
      packages: [{ weightKg: 2, lengthCm: 30, widthCm: 25, heightCm: 15 }],
    });
    expect(label.trackingNumber).toBe('SKY-123456789');
    expect(Buffer.from(label.labelPdfBase64, 'base64').toString('utf8')).toContain('%PDF-1.4');

    const unsafeAdapter = new HttpShippingCarrierAdapter(
      {
        providerName: 'skydropx',
        apiUrl: 'https://127.0.0.1/internal',
        apiKey: 'sky_test_key',
      },
      ssrfGuard,
    );
    await expect(
      unsafeAdapter.quoteShippingRate({
        originZip: '83000',
        destZip: '06700',
        weightKg: 1,
        lengthCm: 20,
        widthCm: 20,
        heightCm: 20,
      }),
    ).rejects.toThrow();
  });
});
