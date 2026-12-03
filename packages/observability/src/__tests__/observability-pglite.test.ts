import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import {
  applyMigrations,
  commitPaymentAndEmitOutbox,
  type DbQueryExecutor,
  type QueryResult,
} from '@repo/db';
import {
  InMemoryAlertChannel,
  createObservabilityModule,
} from '../index.js';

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

describe('Módulo 8 (@repo/observability) — Integración Real PostgreSQL (0011, Triple Match, SLA Mayoristas, RLS)', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('ejecuta conciliación Triple Match real en Postgres (MATCHED y DISCREPANCY_FOUND -> alerta CRITICAL P1 + audit_logs)', async () => {
    pg = await createBootstrappedDb();
    const db = createPgExecutor(pg);
    const alertChannel = new InMemoryAlertChannel();

    const todayDateISO = new Date().toISOString().slice(0, 10);
    const nextDate = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

    const mod = createObservabilityModule({
      db,
      extraAlertChannels: [alertChannel],
      now: () => new Date(),
    });

    const customerId = randomUUID();
    const supplierId = randomUUID();
    const productId = randomUUID();
    const orderId = randomUUID();
    const paymentId = randomUUID();
    const foId = randomUUID();
    const corrId = randomUUID();

    await pg.query(
      `INSERT INTO public.suppliers (id, code, name, adapter_type)
       VALUES ($1, 'CT_INTERNACIONAL', 'CT Internacional', 'REST_API')`,
      [supplierId],
    );
    await pg.query(
      `INSERT INTO public.master_products (id, slug, mpn, brand, name, category, retail_price_cents, is_active)
       VALUES ($1, 'gpu-4070s', 'DUAL-RTX4070S', 'ASUS', 'ASUS RTX 4070 SUPER', 'GPU', 1389900, true)`,
      [productId],
    );
    await pg.query(
      `INSERT INTO public.orders (id, order_number, customer_id, status, currency, total_cents, shipping_address, correlation_id)
       VALUES ($1, 'ORD-PG-8001', $2, 'RESERVED_PENDING_PAYMENT', 'MXN', 1389900, '{"postalCode":"03100"}'::jsonb, $3)`,
      [orderId, customerId, corrId],
    );
    await pg.query(
      `INSERT INTO public.payments (id, order_id, gateway, gateway_payment_id, capture_mode, status, amount_cents, currency, idempotency_key)
       VALUES ($1, $2, 'stripe', 'pi_m8_1', 'automatic', 'created', 1389900, 'MXN', 'idem_m8_1')`,
      [paymentId, orderId],
    );

    await commitPaymentAndEmitOutbox(db, {
      provider: 'stripe',
      providerEventId: 'evt_m8_pg_1',
      orderId,
      amountCents: 1389900,
      currency: 'MXN',
      rawPayload: { type: 'payment_intent.succeeded' },
    });

    await pg.query(
      `UPDATE public.orders SET status = 'COMPLETED' WHERE id = $1`,
      [orderId],
    );

    await pg.query(
      `INSERT INTO public.fulfillment_orders (
         id, order_id, fulfillment_type, supplier_id, warehouse_code, supplier_order_id,
         status, shipping_cents, cost_total_cents, currency
       ) VALUES (
         $1, $2, 'DROPSHIP_SUPPLIER', $3, '01A', 'W01-8801',
         'DELIVERED', 18900, 1100000, 'MXN'
       )`,
      [foId, orderId, supplierId],
    );
    await pg.query(
      `INSERT INTO public.fulfillment_items (
         fulfillment_order_id, master_product_id, supplier_sku_snapshot, qty, unit_retail_cents, snapshot_unit_cost_cents
       ) VALUES ($1, $2, 'CT-4070S', 1, 1389900, 1100000)`,
      [foId, productId],
    );
    await pg.query(
      `INSERT INTO public.gateway_settlements (
         gateway, settlement_ref, order_id, payment_id, gateway_payment_id,
         gross_cents, fee_cents, net_cents, refunded_cents, currency, settled_at, settlement_date
       ) VALUES (
         'stripe', 'po_today_1', $1, $2, 'pi_m8_1',
         1389900, 49800, 1340100, 0, 'MXN', now(), $3::date
       )`,
      [orderId, paymentId, todayDateISO],
    );
    await pg.query(
      `INSERT INTO public.supplier_invoices (
         supplier_id, fulfillment_order_id, supplier_order_id, invoice_folio,
         billed_cents, shipping_billed_cents, tax_cents, currency, billed_at, invoice_date
       ) VALUES (
         $1, $2, 'W01-8801', 'CT-F-8801',
         1118900, 18900, 154331, 'MXN', now(), $3::date
       )`,
      [supplierId, foId, todayDateISO],
    );

    const matchedReport = await mod.reconcileDailyFinancials(todayDateISO, {
      correlationId: corrId,
    });
    expect(matchedReport.status).toBe('MATCHED');
    expect(matchedReport.discrepancyCents).toBe(0);
    expect(matchedReport.ordersPaidCount).toBe(1);
    expect(matchedReport.ordersPaidCents).toBe(1389900);
    expect(matchedReport.gatewaySettledGrossCents).toBe(1389900);
    expect(matchedReport.supplierInvoicedCents).toBe(1118900);
    expect(alertChannel.sent).toHaveLength(0);

    // Ahora simular discrepancia al día siguiente: liquidación huérfana de MercadoPago por 25,000 centavos
    await pg.query(
      `INSERT INTO public.gateway_settlements (
         gateway, settlement_ref, order_id, gross_cents, fee_cents, net_cents, refunded_cents,
         currency, settled_at, settlement_date
       ) VALUES (
         'mercadopago', 'mp_orphan_next', NULL, 25000, 1000, 24000, 0,
         'MXN', now(), $1::date
       )`,
      [nextDate],
    );

    const mismatchReport = await mod.reconcileDailyFinancials(nextDate);
    expect(mismatchReport.status).toBe('DISCREPANCY_FOUND');
    expect(mismatchReport.discrepancyCents).toBe(25000);
    expect(mismatchReport.alertTriggered).toBe(true);
    expect(alertChannel.sent).toHaveLength(1);
    expect(alertChannel.sent[0]?.severity).toBe('CRITICAL');

    const persistedReports = await mod.reconciliationRepo.listReconciliationReports(10);
    expect(persistedReports).toHaveLength(2);

    const alertsInDb = await mod.alertStore.listRecentAlerts(10);
    expect(alertsInDb).toHaveLength(1);
    expect(alertsInDb[0]?.category).toBe('RECONCILIATION_DISCREPANCY');
  });

  it('evalúa SLA de mayoristas en Postgres, abre circuito y protege tablas con RLS + inmutabilidad (R-DB-07 / R-SEC-02)', async () => {
    pg = await createBootstrappedDb();
    const db = createPgExecutor(pg);
    const alertChannel = new InMemoryAlertChannel();

    const now = new Date('2026-12-01T16:00:00.000Z');
    const mod = createObservabilityModule({
      db,
      extraAlertChannels: [alertChannel],
      now: () => now,
    });

    const ctId = randomUUID();
    const cvaId = randomUUID();
    const customerId = randomUUID();
    const orderId = randomUUID();

    await pg.query(
      `INSERT INTO public.suppliers (id, code, name, adapter_type)
       VALUES ($1, 'CT_INTERNACIONAL', 'CT Internacional', 'REST_API'),
              ($2, 'CVA_BACKUP', 'CVA Respaldo', 'SFTP_XML')`,
      [ctId, cvaId],
    );
    await pg.query(
      `INSERT INTO public.supplier_health (supplier_id, circuit_state, priority_rank, sla_score, p95_latency_ms)
       VALUES ($1, 'CLOSED', 1, 98, 450),
              ($2, 'CLOSED', 2, 95, 3100)`, // CVA supera latencia P95 > 2500ms
      [ctId, cvaId],
    );
    await pg.query(
      `INSERT INTO public.orders (id, customer_id, status, currency, total_cents, shipping_address, correlation_id)
       VALUES ($1, $2, 'FULFILLMENT_IN_PROGRESS', 'MXN', 500000, '{}'::jsonb, $3)`,
      [orderId, customerId, randomUUID()],
    );

    // 10 despachos CT: 8 aceptados + 2 rechazados post-compra por falta de stock (20% > 15% umbral)
    for (let i = 0; i < 10; i += 1) {
      const foId = randomUUID();
      const isRejected = i < 2;
      await pg.query(
        `INSERT INTO public.fulfillment_orders (
           id, order_id, fulfillment_type, supplier_id, warehouse_code, status, created_at
         ) VALUES (
           $1, $2, 'DROPSHIP_SUPPLIER', $3, '01A', $4, '2026-12-01T15:30:00.000Z'
         )`,
        [foId, orderId, ctId, isRejected ? 'FAILED_REQUIRES_REFUND' : 'SUPPLIER_ACCEPTED'],
      );
      await pg.query(
        `INSERT INTO public.supplier_purchase_attempts (
           fulfillment_order_id, idempotency_key, attempt_number, status, error_code, created_at
         ) VALUES ($1, $2, 1, $3, $4, '2026-12-01T15:31:00.000Z')`,
        [
          foId,
          `idem-ct-${i}`,
          isRejected ? 'FAILED_FINAL' : 'SUCCEEDED',
          isRejected ? 'SUPPLIER_OUT_OF_STOCK' : null,
        ],
      );
    }

    // 6 despachos CVA aceptados con latencia alta (3100ms > 2500ms) -> DEGRADED_PRIORITY
    for (let i = 0; i < 6; i += 1) {
      const foId = randomUUID();
      await pg.query(
        `INSERT INTO public.fulfillment_orders (
           id, order_id, fulfillment_type, supplier_id, warehouse_code, status, created_at
         ) VALUES (
           $1, $2, 'DROPSHIP_SUPPLIER', $3, 'GDL-01', 'SUPPLIER_ACCEPTED', '2026-12-01T15:30:00.000Z'
         )`,
        [foId, orderId, cvaId],
      );
    }

    const report = await mod.evaluateSupplierHealthAlerts({ windowMinutes: 60 });
    expect(report.alertsTriggeredCount).toBe(2);

    const ctHealthRow = await pg.query<{
      circuit_state: string;
      rejection_rate_bps: number;
      priority_rank: number;
    }>(`SELECT circuit_state, rejection_rate_bps, priority_rank FROM public.supplier_health WHERE supplier_id = $1`, [
      ctId,
    ]);
    expect(ctHealthRow.rows[0]).toEqual({
      circuit_state: 'OPEN',
      rejection_rate_bps: 2000,
      priority_rank: 51,
    });

    const cvaHealthRow = await pg.query<{
      circuit_state: string;
      priority_rank: number;
      sla_score: number;
    }>(`SELECT circuit_state, priority_rank, sla_score FROM public.supplier_health WHERE supplier_id = $1`, [
      cvaId,
    ]);
    expect(cvaHealthRow.rows[0]).toEqual({
      circuit_state: 'CLOSED',
      priority_rank: 12,
      sla_score: 80,
    });

    // Inmutabilidad R-DB-07: prohibido DELETE/UPDATE en supplier_sla_metrics y observability_alerts DELETE
    await expect(pg.query(`DELETE FROM public.supplier_sla_metrics`)).rejects.toThrow(/append-only/i);
    await expect(pg.query(`DELETE FROM public.observability_alerts`)).rejects.toThrow(
      /Physical DELETE is forbidden/i,
    );

    // RLS negativa R-SEC-02: cliente con user_metadata.role='admin' falsificado lee 0 alertas/métricas
    await pg.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE authenticated');
      await tx.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: customerId, app_metadata: {}, user_metadata: { role: 'admin' } }),
      ]);
      expect((await tx.query(`SELECT id FROM public.observability_alerts`)).rows).toHaveLength(0);
      expect((await tx.query(`SELECT id FROM public.supplier_sla_metrics`)).rows).toHaveLength(0);
      expect((await tx.query(`SELECT id FROM public.financial_reconciliation_reports`)).rows).toHaveLength(0);
    });

    // Admin real (app_metadata.role='admin') sí lee y puede hacer ack de alerta
    const recentAlerts = await mod.alertStore.listRecentAlerts(1);
    const alertId = recentAlerts[0]?.id;
    if (!alertId) throw new Error('expected alertId');
    const adminId = randomUUID();
    await pg.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE authenticated');
      await tx.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: adminId, app_metadata: { role: 'admin' } }),
      ]);
      const alerts = await tx.query(`SELECT id FROM public.observability_alerts`);
      expect(alerts.rows).toHaveLength(2);
      const ack = await tx.query<{ acknowledged_by: string }>(
        `UPDATE public.observability_alerts SET acknowledged_at = now(), acknowledged_by = $2::uuid WHERE id = $1::uuid RETURNING acknowledged_by`,
        [alertId, adminId],
      );
      expect(ack.rows[0]?.acknowledged_by).toBe(adminId);
    });
  });
});
