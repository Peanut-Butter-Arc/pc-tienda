import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import {
  applyMigrations,
  type DbQueryExecutor,
  type QueryResult,
} from '@repo/db';
import { createQueueModule } from '@repo/queue';
import {
  IncompatiblePcBuildError,
  InvalidOtpError,
  RepairDomainError,
  SerialMismatchError,
  createIntegratedRepairRmaModule,
  toMoneyCents,
  type DropshipProcurementPort,
  type SupplierRmaPort,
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

const VALID_SHA_A = 'a'.repeat(64);
const VALID_SHA_B = 'b'.repeat(64);

describe('Módulo 7 (@repo/repair-rma) — Integración Real PostgreSQL (0010, OTP atómico, RMA, Armado, RLS)', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('flujo completo Postgres: cita web -> check-in -> cotización versionada -> OTP atómico sin replay -> Outbox -> QA -> entrega -> RMA -> anti-DELETE', async () => {
    pg = await createBootstrappedDb();
    const db = createPgExecutor(pg);
    const queueMod = createQueueModule({ db });

    const customerA = randomUUID();
    const customerB = randomUUID();
    const techId = randomUUID();
    const supplierId = randomUUID();
    const productPartId = randomUUID();
    const orderId = randomUUID();
    const linkedFoId = randomUUID();
    const linkedFoItemId = randomUUID();
    const corrId = randomUUID();

    await pg.query(
      `INSERT INTO public.suppliers (id, code, name, adapter_type)
       VALUES ($1, 'CT_INTERNACIONAL', 'CT Internacional', 'REST_API')`,
      [supplierId],
    );
    await pg.query(
      `INSERT INTO public.master_products (id, slug, mpn, brand, name, category, retail_price_cents, is_active)
       VALUES ($1, 'psu-rm850e', 'CP-9020263-NA', 'Corsair', 'Corsair RM850e 850W', 'PSU', 255200, true)`,
      [productPartId],
    );
    await pg.query(
      `INSERT INTO public.orders (id, customer_id, status, currency, total_cents, shipping_address, correlation_id)
       VALUES ($1, $2, 'FULFILLMENT_IN_PROGRESS', 'MXN', 255200, '{"postalCode":"06600"}'::jsonb, $3)`,
      [orderId, customerA, corrId],
    );

    const activePg = pg;
    const dropshipBridge: DropshipProcurementPort = {
      async createLinkedDropshipOrder({ repairTicketId }) {
        await activePg.query(
          `INSERT INTO public.fulfillment_orders (
             id, order_id, fulfillment_type, supplier_id, warehouse_code, supplier_order_id, linked_repair_ticket_id, status
           ) VALUES ($1, $2, 'DROPSHIP_SUPPLIER', $3, '01A', 'W01-778899', $4, 'SUPPLIER_ACCEPTED')`,
          [linkedFoId, orderId, supplierId, repairTicketId],
        );
        await activePg.query(
          `INSERT INTO public.fulfillment_items (
             id, fulfillment_order_id, master_product_id, supplier_sku_snapshot, qty, unit_retail_cents, snapshot_unit_cost_cents
           ) VALUES ($1, $2, $3, 'CT-RM850E', 1, 220000, 170000)`,
          [linkedFoItemId, linkedFoId, productPartId],
        );
        return { fulfillmentOrderId: linkedFoId };
      },
    };

    const supplierRmaBridge: SupplierRmaPort = {
      async requestSupplierRma(input) {
        return {
          accepted: true,
          supplierRmaId: `CT-RMA-${input.supplierOrderId}-${input.serialNumber}`,
          returnCarrier: 'estafeta',
          returnTrackingNumber: `RET-${input.serialNumber}`,
          instructions: 'Enviar a centro de garantías CT CDMX',
        };
      },
    };

    const mod = createIntegratedRepairRmaModule({
      db,
      outboxPublisher: queueMod.outboxPublisher,
      dropshipProcurement: dropshipBridge,
      supplierRma: supplierRmaBridge,
      otpSecret: 'super-secret-module7-integration-test-key',
      sandboxMode: false,
    });

    // 1. Cita web (INTAKE_DRAFT) -> Check-In con >= 2 fotos SHA-256 (R-REP-01)
    const draft = await mod.intakeService.createAppointmentDraft({
      customerId: customerA,
      deviceType: 'CUSTOM_PC_BUILD',
      deviceModel: 'Workstation Ryzen 9 <script>alert(1)</script>',
      reportedIssue: 'Fuente dañada y throttling térmico',
      capturedSerials: ['CASE-SN-771'],
      correlationId: corrId,
    });
    expect(draft.status).toBe('INTAKE_DRAFT');
    expect(draft.deviceModel).not.toContain('<script>');

    const checkedIn = await mod.checkInRepairDevice({
      ticketId: draft.id,
      customerId: customerA,
      deviceType: 'CUSTOM_PC_BUILD',
      deviceModel: draft.deviceModel,
      reportedIssue: draft.reportedIssue,
      capturedSerials: ['CASE-SN-771'],
      checklist: [{ item: 'Gabinete sin daños físicos', passed: true }],
      photos: [
        {
          id: randomUUID(),
          storagePath: 'intake/front.jpg',
          label: 'Frontal',
          sha256Hash: VALID_SHA_A,
          capturedAt: '2026-12-01T10:00:00.000Z',
        },
        {
          id: randomUUID(),
          storagePath: 'intake/inside.jpg',
          label: 'Interior',
          sha256Hash: VALID_SHA_B,
          capturedAt: '2026-12-01T10:01:00.000Z',
        },
      ],
      correlationId: corrId,
    });
    expect(checkedIn.status).toBe('CHECKED_IN');

    // 2. Diagnóstico -> Cotización v1 reemplazada por v2 (versionado inmutable)
    await mod.intakeService.assignTechnicianAndStartDiagnosis(checkedIn.id, techId, corrId);
    const q1 = await mod.createRepairQuote(
      checkedIn.id,
      [
        {
          lineType: 'LABOR',
          description: 'Diagnóstico preliminar',
          productId: null,
          quantity: 1,
          unitPriceCents: toMoneyCents(30_000),
          warrantyDays: 30,
        },
      ],
      techId,
      corrId,
    );
    const q2 = await mod.createRepairQuote(
      checkedIn.id,
      [
        {
          lineType: 'PART_DROPSHIP',
          description: 'Corsair RM850e 850W',
          productId: productPartId,
          supplierSku: 'CT-RM850E',
          quantity: 1,
          unitPriceCents: toMoneyCents(220_000),
          warrantyDays: 365,
        },
        {
          lineType: 'LABOR',
          description: 'Instalación + Stress Test 4h',
          productId: null,
          quantity: 1,
          unitPriceCents: toMoneyCents(60_000),
          warrantyDays: 90,
        },
      ],
      techId,
      corrId,
    );
    expect(q2.quoteVersion).toBe(2);

    const quoteStatuses = await pg.query<{ version: number; status: string }>(
      `SELECT version, status FROM public.repair_quotes WHERE repair_ticket_id = $1 ORDER BY version ASC`,
      [checkedIn.id],
    );
    expect(quoteStatuses.rows).toEqual([
      { version: 1, status: 'SUPERSEDED' },
      { version: 2, status: 'PENDING_APPROVAL' },
    ]);

    // 3. Aprobación atómica OTP (concurrencia doble: solo 1 aprueba, la 2a falla; sin replay)
    await expect(
      mod.approveRepairQuoteByCustomer(checkedIn.id, q1.quoteId, q1.approvalOtpToken, 'APPROVE'),
    ).rejects.toThrow(RepairDomainError);

    await expect(
      mod.approveRepairQuoteByCustomer(checkedIn.id, q2.quoteId, '000000', 'APPROVE'),
    ).rejects.toThrow(InvalidOtpError);

    const approval = await mod.approveRepairQuoteByCustomer(
      checkedIn.id,
      q2.quoteId,
      q2.approvalOtpToken,
      'APPROVE',
      corrId,
    );
    expect(approval.newTicketStatus).toBe('WAITING_PARTS');
    expect(approval.linkedFulfillmentOrderId).toBe(linkedFoId);

    // Segundo intento con el mismo OTP (anti-replay en Postgres)
    await expect(
      mod.approveRepairQuoteByCustomer(checkedIn.id, q2.quoteId, q2.approvalOtpToken, 'APPROVE'),
    ).rejects.toThrow(RepairDomainError);

    // Outbox REPAIR_PART_REQUESTED persistido en Postgres
    const outboxRows = await pg.query<{ topic: string; aggregate_id: string }>(
      `SELECT topic, aggregate_id FROM public.outbox_events WHERE topic = 'REPAIR_PART_REQUESTED'`,
    );
    expect(outboxRows.rows).toHaveLength(1);

    // 4. Llegada de refacción -> Reparación -> QA Fail -> QA Pass -> Pago -> Entrega
    await mod.intakeService.recordPartsArrived(checkedIn.id, linkedFoId, 'worker:tracking', corrId);
    await mod.intakeService.startRepairInProgress(checkedIn.id, techId, corrId);

    const afterFailQa = await mod.intakeService.recordQaStressTesting(
      checkedIn.id,
      {
        maxCpuTempCelsius: 97,
        voltageRailsStable: true,
        stressTestMinutes: 20,
        passed: false,
        technicianId: techId,
        notes: 'Reaplicar pasta térmica',
      },
      corrId,
    );
    expect(afterFailQa.status).toBe('REPAIR_IN_PROGRESS');

    const afterPassQa = await mod.intakeService.recordQaStressTesting(
      checkedIn.id,
      {
        maxCpuTempCelsius: 71,
        maxGpuTempCelsius: 69,
        voltageRailsStable: true,
        stressTestMinutes: 30,
        passed: true,
        technicianId: techId,
      },
      corrId,
    );
    expect(afterPassQa.status).toBe('READY_FOR_PAYMENT_AND_PICKUP');

    await mod.intakeService.markRepairPaymentSettled(checkedIn.id, 'cashier-1', corrId);
    // Error Mortal #10: bloqueado re-cotizar tras pago liquidado
    await expect(
      mod.createRepairQuote(
        checkedIn.id,
        [
          {
            lineType: 'LABOR',
            description: 'Extra',
            productId: null,
            quantity: 1,
            unitPriceCents: toMoneyCents(10_000),
            warrantyDays: 30,
          },
        ],
        techId,
      ),
    ).rejects.toThrow(RepairDomainError);

    const delivered = await mod.intakeService.deliverRepairedDevice(
      checkedIn.id,
      'sig_sha256_entrega_validada',
      techId,
      corrId,
    );
    expect(delivered.status).toBe('DELIVERED_UNDER_WARRANTY');

    // 5. Registro de seriales + anti-duplicado + RMA dropship + anti-DELETE (R-REP-03 / R-DB-07)
    await mod.registerDispatchedSerials(linkedFoItemId, ['SN-RM850E-REAL-01'], techId, {
      repairTicketId: checkedIn.id,
      masterProductId: productPartId,
      sourceType: 'DROPSHIP',
      supplierId,
      supplierOrderId: 'W01-778899',
      supplierSku: 'CT-RM850E',
      warrantyDays: 365,
      correlationId: corrId,
    });

    await expect(
      mod.registerDispatchedSerials(linkedFoItemId, ['SN-RM850E-REAL-01'], techId, {
        masterProductId: productPartId,
      }),
    ).rejects.toThrow(RepairDomainError);

    await expect(
      mod.openRmaClaim({
        fulfillmentItemId: linkedFoItemId,
        repairTicketId: checkedIn.id,
        serialNumber: 'SN-FALSA-CAMBIADA',
        claimScope: 'SUPPLIER_DOA',
        reason: 'Intento de intercambio fraudulento',
      }),
    ).rejects.toThrow(SerialMismatchError);

    const rma = await mod.openRmaClaim({
      fulfillmentItemId: linkedFoItemId,
      repairTicketId: checkedIn.id,
      serialNumber: 'SN-RM850E-REAL-01',
      claimScope: 'SUPPLIER_DOA',
      reason: 'Ventilador de fuente no gira al encender',
      correlationId: corrId,
    });
    expect(rma.resolutionChannel).toBe('DROPSHIP_SUPPLIER');
    expect(rma.status).toBe('RETURN_LABEL_ISSUED');

    const resolvedRma = await mod.rmaService.advanceRmaStatus(
      rma.id,
      'RESOLVED_REPLACEMENT',
      techId,
      'Nota de crédito y reemplazo entregado al cliente',
      corrId,
    );
    expect(resolvedRma.status).toBe('RESOLVED_REPLACEMENT');

    // Physical DELETE bloqueado en repair_quotes y rma_cases (R-DB-07)
    await expect(
      pg.query(`DELETE FROM public.rma_cases WHERE id = $1`, [rma.id]),
    ).rejects.toThrow(/Physical DELETE is forbidden/i);
    await expect(
      pg.query(`DELETE FROM public.repair_quotes WHERE id = $1`, [q2.quoteId]),
    ).rejects.toThrow(/Physical DELETE is forbidden/i);

    // Realtime & Audit logs escritos en Postgres
    const rtRows = await pg.query<{ topic: string }>(
      `SELECT topic FROM realtime.messages WHERE topic = $1`,
      [`repair:${checkedIn.id}:status`],
    );
    expect(rtRows.rows.length).toBeGreaterThanOrEqual(4);

    const auditRows = await pg.query<{ action: string }>(
      `SELECT action FROM public.audit_logs`,
    );
    expect(auditRows.rows.some((r) => r.action === 'REPAIR_QUOTE_APPROVED_BY_CUSTOMER')).toBe(true);
    expect(auditRows.rows.some((r) => r.action === 'RMA_CLAIM_OPENED')).toBe(true);

    // 6. Seguridad RLS negativa: Customer B no ve expediente de Customer A ni OTP hashes
    await pg.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE authenticated');
      await tx.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: customerB, app_metadata: {}, user_metadata: { role: 'admin' } }),
      ]);
      const stolenTickets = await tx.query(`SELECT id FROM public.repair_tickets`);
      const stolenRmas = await tx.query(`SELECT id FROM public.rma_cases`);
      expect(stolenTickets.rows).toHaveLength(0);
      expect(stolenRmas.rows).toHaveLength(0);
    });
  });

  it('WorkshopAssemblyService en Postgres: valida compatibilidad @repo/domain, pasa QA y avanza WAITING_BUILD_BENCH -> READY_FOR_PICKUP_OR_COURIER', async () => {
    pg = await createBootstrappedDb();
    const db = createPgExecutor(pg);

    const customerId = randomUUID();
    const techId = randomUUID();
    const orderId = randomUUID();
    const foId = randomUUID();
    const foItemId = randomUUID();
    const cpuId = randomUUID();
    const moboId = randomUUID();
    const corrId = randomUUID();

    await pg.query(
      `INSERT INTO public.master_products (id, slug, mpn, brand, name, category, retail_price_cents, is_active)
       VALUES ($1, 'ryzen-7-7800x3d', '100-100000910WOF', 'AMD', 'Ryzen 7 7800X3D', 'CPU', 849900, true),
              ($2, 'asus-b650', 'B650-PLUS', 'ASUS', 'ASUS B650-PLUS', 'MOTHERBOARD', 449900, true)`,
      [cpuId, moboId],
    );
    await pg.query(
      `INSERT INTO public.orders (id, customer_id, status, currency, total_cents, shipping_address, correlation_id)
       VALUES ($1, $2, 'FULFILLMENT_IN_PROGRESS', 'MXN', 1299800, '{"postalCode":"03100"}'::jsonb, $3)`,
      [orderId, customerId, corrId],
    );
    await pg.query(
      `INSERT INTO public.fulfillment_orders (id, order_id, fulfillment_type, warehouse_code, status)
       VALUES ($1, $2, 'LOCAL_ASSEMBLY', 'LOCAL', 'WAITING_BUILD_BENCH')`,
      [foId, orderId],
    );
    await pg.query(
      `INSERT INTO public.fulfillment_items (id, fulfillment_order_id, master_product_id, qty, unit_retail_cents, snapshot_unit_cost_cents)
       VALUES ($1, $2, $3, 1, 849900, 680000)`,
      [foItemId, foId, cpuId],
    );

    const mod = createIntegratedRepairRmaModule({ db });

    // Bloquea ensamble incompatible antes de crear job
    await expect(
      mod.assemblyService.createAssemblyJob({
        fulfillmentOrderId: foId,
        orderId,
        components: [
          { productId: cpuId, name: 'Ryzen 7 7800X3D', category: 'CPU', specs: { socket: 'AM5', tdpWatts: 120 } },
          { productId: moboId, name: 'MSI B550', category: 'MOTHERBOARD', specs: { socket: 'AM4', ramType: 'DDR4' } },
        ],
        technicianId: techId,
      }),
    ).rejects.toThrow(IncompatiblePcBuildError);

    const job = await mod.assemblyService.createAssemblyJob({
      fulfillmentOrderId: foId,
      orderId,
      components: [
        { productId: cpuId, name: 'Ryzen 7 7800X3D', category: 'CPU', specs: { socket: 'AM5', tdpWatts: 120 } },
        { productId: moboId, name: 'ASUS B650', category: 'MOTHERBOARD', specs: { socket: 'AM5', ramType: 'DDR5' } },
      ],
      technicianId: techId,
      correlationId: corrId,
    });
    expect(job.status).toBe('ASSEMBLING');

    const completed = await mod.assemblyService.completeAssemblyAndQa({
      jobId: job.id,
      fulfillmentItemId: foItemId,
      componentSerials: ['SN-BUILD-CPU-01', 'SN-BUILD-MB-02'],
      qaResult: {
        maxCpuTempCelsius: 72,
        voltageRailsStable: true,
        stressTestMinutes: 45,
        passed: true,
        technicianId: techId,
      },
      technicianId: techId,
      correlationId: corrId,
    });
    expect(completed.status).toBe('READY_FOR_PICKUP_OR_COURIER');
    expect(completed.assembledSerials).toEqual(['SN-BUILD-CPU-01', 'SN-BUILD-MB-02']);

    const foStatus = await pg.query<{ status: string }>(
      `SELECT status FROM public.fulfillment_orders WHERE id = $1`,
      [foId],
    );
    expect(foStatus.rows[0]?.status).toBe('READY_FOR_PICKUP_OR_COURIER');
  });
});
