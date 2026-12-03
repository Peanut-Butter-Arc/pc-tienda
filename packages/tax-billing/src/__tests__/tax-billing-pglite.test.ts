import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import {
  applyMigrations,
  commitPaymentAndEmitOutbox,
  type DbQueryExecutor,
  type QueryResult,
} from '@repo/db';
import { createTaxBillingModule } from '../index.js';

const SUPABASE_TEST_SHIM_SQL = `
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
  END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS realtime;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA realtime TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
$$;

CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT NULLIF(auth.jwt() ->> 'sub', '')::uuid;
$$;

CREATE TABLE IF NOT EXISTS realtime.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  topic text NOT NULL,
  extension text NOT NULL DEFAULT 'broadcast',
  payload jsonb,
  event text,
  private boolean DEFAULT true,
  inserted_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON realtime.messages TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION realtime.topic() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('realtime.topic', true), '');
$$;
`;

function createPgExecutor(pg: PGlite): DbQueryExecutor {
  return {
    async query<TRow = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<QueryResult<TRow>> {
      const res = await pg.query<TRow>(sql, params ? [...params] : undefined);
      return { rows: res.rows };
    },
  };
}

async function createBootstrappedDb(): Promise<PGlite> {
  const pg = new PGlite();
  await pg.exec(SUPABASE_TEST_SHIM_SQL);
  await applyMigrations(pg);
  return pg;
}

describe('Módulo 9 (@repo/tax-billing) — Integración Real PostgreSQL (0012, CFDI 4.0, Retención, RLS, Anti-DELETE)', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('persiste perfil fiscal, emite CFDI 4.0 solo tras captura, vincula CFDI proveedor CT y protege con RLS e inmutabilidad', async () => {
    pg = await createBootstrappedDb();
    const db = createPgExecutor(pg);
    const mod = createTaxBillingModule({
      db,
      now: () => new Date('2026-12-01T19:00:00.000Z'),
    });

    const customerA = randomUUID();
    const customerB = randomUUID();
    const adminId = randomUUID();
    const supplierId = randomUUID();
    const gpuId = randomUUID();
    const srvId = randomUUID();
    const orderId = randomUUID();
    const paymentId = randomUUID();
    const foHardwareId = randomUUID();
    const foAssemblyId = randomUUID();
    const corrId = randomUUID();

    await pg.query(
      `INSERT INTO public.suppliers (id, code, name, adapter_type)
       VALUES ($1, 'CT_INTERNACIONAL', 'CT Internacional', 'REST_API')`,
      [supplierId],
    );
    await pg.query(
      `INSERT INTO public.master_products (id, slug, mpn, brand, codigo_sat, name, category, retail_price_cents, is_active)
       VALUES
         ($1, 'rtx-4070s-pg', 'DUAL-RTX4070S', 'ASUS', '43201401', 'ASUS Dual RTX 4070 SUPER', 'GPU', 1389900, true),
         ($2, 'srv-armado-pg', 'SRV-PC-ASSEMBLY', 'PC Tienda', '81111800', 'Servicio Armado PC + QA', 'SERVICE', 149900, true)`,
      [gpuId, srvId],
    );
    await pg.query(
      `INSERT INTO public.orders (
         id, order_number, customer_id, status, currency,
         subtotal_cents, shipping_cents, tax_cents, total_cents,
         fraud_risk_score, fraud_risk_level, shipping_address, correlation_id
       ) VALUES (
         $1, 'ORD-PG-9001', $2, 'RESERVED_PENDING_PAYMENT', 'MXN',
         1539800, 24900, 215821, 1564700,
         10, 'LOW', '{"countryCode":"MX","state":"CDMX","postalCode":"03230"}'::jsonb, $3
       )`,
      [orderId, customerA, corrId],
    );
    await pg.query(
      `INSERT INTO public.payments (
         id, order_id, gateway, gateway_payment_id, payment_method_kind,
         capture_mode, status, amount_cents, idempotency_key
       ) VALUES (
         $1, $2, 'stripe', 'pi_pg_m9_1', 'card',
         'manual', 'authorized', 1564700, 'idem_pg_m9_1'
       )`,
      [paymentId, orderId],
    );
    await pg.query(
      `INSERT INTO public.fulfillment_orders (
         id, order_id, fulfillment_type, supplier_id, warehouse_code, supplier_order_id,
         status, shipping_cents, cost_total_cents, currency
       ) VALUES
         ($1, $2, 'DROPSHIP_SUPPLIER', $3, '01A', 'W01-9901', 'SUPPLIER_ACCEPTED', 24900, 1100000, 'MXN'),
         ($4, $2, 'LOCAL_ASSEMBLY', NULL, 'LOCAL', NULL, 'WAITING_BUILD_BENCH', 0, 0, 'MXN')`,
      [foHardwareId, orderId, supplierId, foAssemblyId],
    );
    await pg.query(
      `INSERT INTO public.fulfillment_items (
         fulfillment_order_id, master_product_id, supplier_sku_snapshot, qty, unit_retail_cents, snapshot_unit_cost_cents
       ) VALUES
         ($1, $2, 'CT-DUAL-RTX4070S', 1, 1389900, 1100000),
         ($3, $4, 'SRV-PC-ASSEMBLY', 1, 149900, 45000)`,
      [foHardwareId, gpuId, foAssemblyId, srvId],
    );
    await pg.query(
      `INSERT INTO public.supplier_invoices (
         supplier_id, fulfillment_order_id, supplier_order_id, invoice_folio, cfdi_uuid,
         billed_cents, shipping_billed_cents, tax_cents, currency, billed_at, invoice_date
       ) VALUES (
         $1, $2, 'W01-9901', 'CT-FAC-9901', 'CT-UUID-PG-4455',
         1124900, 24900, 155159, 'MXN', now(), '2026-12-01'
       )`,
      [supplierId, foHardwareId],
    );

    // 1. Pre-autorización no debe permitir timbrar
    await expect(mod.emitElectronicInvoice(orderId)).rejects.toThrow(/no es elegible|captura/i);

    // 2. Confirmar pago vía webhook idempotente -> captura + PAID_VERIFYING_FRAUD -> avanzar a FULFILLMENT_IN_PROGRESS
    await commitPaymentAndEmitOutbox(db, {
      provider: 'stripe',
      providerEventId: 'evt_pg_m9_1',
      orderId,
      amountCents: 1564700,
      currency: 'MXN',
      rawPayload: { type: 'payment_intent.succeeded' },
    });
    await pg.query(
      `UPDATE public.orders SET status = 'FULFILLMENT_IN_PROGRESS' WHERE id = $1`,
      [orderId],
    );

    // 3. Guardar perfil fiscal de Customer A
    const taxProfile = await mod.upsertCustomerTaxProfile(
      {
        customerId: customerA,
        countryCode: 'MX',
        taxId: 'MEGC9204151B2',
        legalName: 'CARLOS MENDOZA GARCIA',
        taxRegime: '612',
        defaultUsoCfdi: 'G01',
        fiscalPostalCode: '03230',
        fiscalState: 'CDMX',
        isDefault: true,
      },
      corrId,
    );

    // 4. Emitir CFDI 4.0 real en Postgres
    const invoice = await mod.emitElectronicInvoice(orderId, {
      taxProfileId: taxProfile.id,
      correlationId: corrId,
    });
    expect(invoice.status).toBe('STAMPED');
    expect(invoice.grandTotalCents).toBe(1564700);
    expect(invoice.hardwareTaxCents).toBeGreaterThan(0);
    expect(invoice.laborTaxCents).toBeGreaterThan(0);
    expect(invoice.supplierCfdiRefs).toEqual(['CT-UUID-PG-4455']);

    // Idempotencia real en DB
    const secondCall = await mod.emitElectronicInvoice(orderId, {
      idempotencyKey: `other-key-${orderId}`,
      correlationId: corrId,
    });
    expect(secondCall.alreadyIssued).toBe(true);
    expect(secondCall.fiscalUuid).toBe(invoice.fiscalUuid);

    // 5. Verificar vista security_invoker y archivos retenidos en DB
    const summaryRes = await pg.query<{ fiscal_uuid: string; grand_total_cents: string | number }>(
      `SELECT fiscal_uuid, grand_total_cents FROM public.v_order_fiscal_summary WHERE order_id = $1`,
      [orderId],
    );
    expect(summaryRes.rows[0]?.fiscal_uuid).toBe(invoice.fiscalUuid);
    expect(Number(summaryRes.rows[0]?.grand_total_cents)).toBe(1564700);

    // 6. Inmutabilidad R-DB-07: prohibido DELETE/UPDATE en archivos y tax_calculations, prohibido DELETE en fiscal_invoices
    await expect(pg.query(`DELETE FROM public.fiscal_document_archives`)).rejects.toThrow(
      /append-only/i,
    );
    await expect(
      pg.query(`UPDATE public.fiscal_document_archives SET content_text = 'tampered'`),
    ).rejects.toThrow(/append-only/i);
    await expect(pg.query(`DELETE FROM public.tax_calculations`)).rejects.toThrow(/append-only/i);
    await expect(pg.query(`DELETE FROM public.fiscal_invoices WHERE id = $1`, [invoice.id])).rejects.toThrow(
      /Physical DELETE is forbidden/i,
    );

    // 7. RLS Negativa R-SEC-02: Customer B (incluso con user_metadata falsificado) lee 0 filas; Customer A sí lee sus datos; Admin lee todo
    await pg.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE authenticated');
      await tx.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: customerB, app_metadata: {}, user_metadata: { role: 'admin' } }),
      ]);
      expect((await tx.query(`SELECT id FROM public.customer_tax_profiles`)).rows).toHaveLength(0);
      expect((await tx.query(`SELECT id FROM public.tax_calculations`)).rows).toHaveLength(0);
      expect((await tx.query(`SELECT id FROM public.fiscal_invoices`)).rows).toHaveLength(0);
      expect((await tx.query(`SELECT id FROM public.fiscal_document_archives`)).rows).toHaveLength(0);
      expect((await tx.query(`SELECT invoice_id FROM public.v_order_fiscal_summary`)).rows).toHaveLength(0);
    });

    await pg.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE authenticated');
      await tx.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: customerA, app_metadata: { role: 'customer' } }),
      ]);
      expect((await tx.query(`SELECT id FROM public.customer_tax_profiles`)).rows).toHaveLength(1);
      expect((await tx.query(`SELECT id FROM public.fiscal_invoices`)).rows).toHaveLength(1);
      expect((await tx.query(`SELECT id FROM public.fiscal_document_archives`)).rows).toHaveLength(4);
    });

    await pg.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE authenticated');
      await tx.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: adminId, app_metadata: { role: 'admin' } }),
      ]);
      expect((await tx.query(`SELECT id FROM public.fiscal_invoices`)).rows).toHaveLength(1);
      expect((await tx.query(`SELECT id FROM public.tax_calculations`)).rows).toHaveLength(1);
    });
  });
});
