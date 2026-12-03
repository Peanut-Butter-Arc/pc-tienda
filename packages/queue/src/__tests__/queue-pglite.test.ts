import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { ConflictError, NotFoundError } from '@repo/contracts';
import {
  applyMigrations,
  commitPaymentAndEmitOutbox,
  type DbQueryExecutor,
  type QueryResult,
} from '@repo/db';
import {
  createQueueModule,
  resolveOrderDispatchTargets,
  type InMemoryQueueBroker,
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

describe('Módulo 6 (@repo/queue) — Integración Real PostgreSQL (0009, SKIP LOCKED, DLQ, RLS)', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('commit_payment_and_emit_outbox -> relayPendingOutboxEvents -> puente ORDER_PAID_DISPATCH -> consumidor idempotente', async () => {
    pg = await createBootstrappedDb();
    const db = createPgExecutor(pg);
    const mod = createQueueModule({ db });

    const customerId = randomUUID();
    const orderId = randomUUID();
    const foDropshipId = randomUUID();
    const foLocalId = randomUUID();
    const supplierId = randomUUID();
    const corrId = randomUUID();

    await pg.query(
      `INSERT INTO public.suppliers (id, code, name, adapter_type)
       VALUES ($1, 'CT_INTERNACIONAL', 'CT Internacional', 'REST_API')`,
      [supplierId],
    );
    await pg.query(
      `INSERT INTO public.orders (id, customer_id, status, currency, total_cents, shipping_address, correlation_id)
       VALUES ($1, $2, 'RESERVED_PENDING_PAYMENT', 'MXN', 150000, '{"postalCode":"06600"}'::jsonb, $3)`,
      [orderId, customerId, corrId],
    );
    await pg.query(
      `INSERT INTO public.payments (order_id, gateway, gateway_payment_id, capture_mode, status, amount_cents, currency, idempotency_key)
       VALUES ($1, 'stripe', 'pi_q_test_1', 'automatic', 'created', 150000, 'MXN', 'idem_q_pay_1')`,
      [orderId],
    );
    await pg.query(
      `INSERT INTO public.fulfillment_orders (id, order_id, fulfillment_type, supplier_id, warehouse_code, status)
       VALUES ($1, $2, 'DROPSHIP_SUPPLIER', $3, '01A', 'PENDING_ROUTING'),
              ($4, $2, 'LOCAL_WAREHOUSE', NULL, 'LOCAL', 'PENDING_ROUTING')`,
      [foDropshipId, orderId, supplierId, foLocalId],
    );

    const commitRes = await commitPaymentAndEmitOutbox(db, {
      provider: 'stripe',
      providerEventId: 'evt_m6_001',
      orderId,
      amountCents: 150000,
      currency: 'MXN',
      rawPayload: { type: 'payment_intent.succeeded' },
    });
    expect(commitRes.already_processed).toBe(false);
    expect(commitRes.outbox_event_id).toBeTruthy();

    const dispatchedIds: string[] = [];
    mod.registerIdempotentConsumer('ORDER_PAID_DISPATCH', async (msg) => {
      const resolution = await resolveOrderDispatchTargets(
        db,
        msg.orderId,
        msg.fulfillmentOrderIds,
      );
      dispatchedIds.push(...resolution.fulfillmentOrderIds);
    });

    // Dos pollers concurrentes relevando el mismo evento -> exactamente 1 releva
    const [r1, r2] = await Promise.all([
      mod.relayPendingOutboxEvents(10),
      mod.relayPendingOutboxEvents(10),
    ]);
    expect(r1 + r2).toBe(1);

    const broker = mod.queueBroker as InMemoryQueueBroker;
    expect(await broker.drainAll()).toBe(1);
    expect(dispatchedIds).toEqual([foDropshipId]);

    const orderRow = await pg.query<{ status: string }>(
      `SELECT status FROM public.orders WHERE id = $1`,
      [orderId],
    );
    expect(orderRow.rows[0]?.status).toBe('FULFILLMENT_IN_PROGRESS');

    // Re-encolar exactamente el mismo envelope -> ignorado por processed_queue_jobs en Postgres
    if (!commitRes.outbox_event_id) throw new Error('outbox_event_id expected');
    const outboxRow = await mod.outboxStore.getById(commitRes.outbox_event_id);
    expect(outboxRow?.status).toBe('DISPATCHED');

    const processedRows = await pg.query<{ status: string }>(
      `SELECT status FROM public.processed_queue_jobs WHERE idempotency_key = $1`,
      [`outbox:${commitRes.outbox_event_id}`],
    );
    expect(processedRows.rows[0]?.status).toBe('COMPLETED');
  });

  it('pausa ORDER_PAID_DISPATCH cuando la orden está en MANUAL_FRAUD_REVIEW (R-SEC-05)', async () => {
    pg = await createBootstrappedDb();
    const db = createPgExecutor(pg);
    const orderId = randomUUID();
    const foId = randomUUID();
    const corrId = randomUUID();

    await pg.query(
      `INSERT INTO public.orders (id, customer_id, status, currency, total_cents, fraud_risk_level, shipping_address, correlation_id)
       VALUES ($1, $2, 'MANUAL_FRAUD_REVIEW', 'MXN', 4500000, 'HIGH', '{}'::jsonb, $3)`,
      [orderId, randomUUID(), corrId],
    );
    await pg.query(
      `INSERT INTO public.fulfillment_orders (id, order_id, fulfillment_type, warehouse_code, status)
       VALUES ($1, $2, 'DROPSHIP_SUPPLIER', '01A', 'PENDING_ROUTING')`,
      [foId, orderId],
    );

    const res = await resolveOrderDispatchTargets(db, orderId);
    expect(res.skippedReason).toBe('MANUAL_FRAUD_REVIEW');
    expect(res.fulfillmentOrderIds).toEqual([]);
  });

  it('persiste DLQ en dead_letter_jobs, escribe audit_logs y previene doble replay en Postgres', async () => {
    pg = await createBootstrappedDb();
    const db = createPgExecutor(pg);
    const mod = createQueueModule({ db, retryPolicy: { maxAttempts: 2, jitterRatio: 0 } });

    const corrId = randomUUID();
    const outboxRec = await mod.outboxPublisher.publish({
      topic: 'SUBORDER_FAILED_REFUND',
      fulfillmentOrderId: randomUUID(),
      reason: 'SUPPLIER_OUT_OF_STOCK',
      correlationId: corrId,
    });

    let fail = true;
    let runCount = 0;
    const consumer = mod.registerIdempotentConsumer('SUBORDER_FAILED_REFUND', async () => {
      runCount += 1;
      if (fail) throw new Error('Webhook timeout');
    });

    // Intento 1 (falla pero no manda a DLQ aún)
    await expect(
      consumer.process(
        {
          jobId: outboxRec.id,
          topic: 'SUBORDER_FAILED_REFUND',
          payload: outboxRec.payload,
          correlationId: corrId,
          idempotencyKey: `outbox:${outboxRec.id}`,
          outboxEventId: outboxRec.id,
          replayedFromDlqId: null,
          enqueuedAtIso: new Date().toISOString(),
        },
        { attemptNumber: 1, maxAttempts: 2 },
      ),
    ).rejects.toThrow('Webhook timeout');

    // Intento 2 (agota maxAttempts=2 -> mueve a dead_letter_jobs + marca outbox FAILED + alerta en audit_logs)
    await expect(
      consumer.process(
        {
          jobId: outboxRec.id,
          topic: 'SUBORDER_FAILED_REFUND',
          payload: outboxRec.payload,
          correlationId: corrId,
          idempotencyKey: `outbox:${outboxRec.id}`,
          outboxEventId: outboxRec.id,
          replayedFromDlqId: null,
          enqueuedAtIso: new Date().toISOString(),
        },
        { attemptNumber: 2, maxAttempts: 2 },
      ),
    ).rejects.toThrow('Webhook timeout');

    const pendingDlq = await mod.dlqService.listDeadLetters({ status: 'PENDING_REPLAY' });
    expect(pendingDlq).toHaveLength(1);
    const firstDlq = pendingDlq[0];
    if (!firstDlq) throw new Error('pendingDlq[0] expected');
    const dlqId = firstDlq.id;
    expect(firstDlq.alertSentAt).toBeTruthy();

    const updatedOutbox = await mod.outboxStore.getById(outboxRec.id);
    expect(updatedOutbox?.status).toBe('FAILED');

    // Replay por admin
    const adminId = randomUUID();
    fail = false;
    await mod.replayDeadLetterJob(dlqId, adminId, { correlationId: corrId });

    // Doble replay -> ConflictError
    await expect(mod.replayDeadLetterJob(dlqId, adminId, { correlationId: corrId })).rejects.toBeInstanceOf(
      ConflictError,
    );
    await expect(mod.replayDeadLetterJob(randomUUID(), adminId)).rejects.toBeInstanceOf(
      NotFoundError,
    );

    // Drenar re-encolado ejecuta handler con éxito
    const broker = mod.queueBroker as InMemoryQueueBroker;
    expect(await broker.drainAll()).toBe(1);
    expect(runCount).toBe(3);

    const audits = await pg.query<{ action: string }>(
      `SELECT action FROM public.audit_logs ORDER BY id ASC`,
    );
    expect(audits.rows.map((r) => r.action)).toContain('DLQ_CRITICAL_ALERT');
    expect(audits.rows.map((r) => r.action)).toContain('DLQ_JOB_CREATED');
    expect(audits.rows.map((r) => r.action)).toContain('DLQ_JOB_REPLAYED');
  });

  it('persiste KillSwitch en system_runtime_flags y bloquea acceso de anon/authenticated a RPCs de Módulo 6 (R-SEC-02)', async () => {
    pg = await createBootstrappedDb();
    const db = createPgExecutor(pg);
    const mod = createQueueModule({ db, killSwitchCacheTtlMs: 3000 });

    const adminId = randomUUID();
    const corrId = randomUUID();
    await mod.killSwitch.setSupplierEnabled('CT_INTERNACIONAL', false, adminId, corrId, 'Mantenimiento');
    expect(await mod.killSwitch.isSupplierEnabled('CT_INTERNACIONAL')).toBe(false);

    const flagRow = await pg.query<{ flag_value: { enabled: boolean } }>(
      `SELECT flag_value FROM public.system_runtime_flags WHERE flag_key = 'supplier.CT_INTERNACIONAL.enabled'`,
    );
    expect(flagRow.rows[0]?.flag_value.enabled).toBe(false);

    // Prueba negativa RLS/privilegios: authenticated normal NO puede llamar RPCs de colas ni leer outbox/dlq
    await pg.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE authenticated');
      await tx.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: randomUUID(), app_metadata: { role: 'customer' } }),
      ]);

      await tx.exec('SAVEPOINT sp_1');
      await expect(tx.query('SELECT * FROM public.claim_pending_outbox_events(10, 30)')).rejects.toThrow(
        /permission denied/i,
      );
      await tx.exec('ROLLBACK TO SAVEPOINT sp_1');

      await tx.exec('SAVEPOINT sp_2');
      await expect(
        tx.query(`SELECT public.claim_queue_job_execution('k', 'ORDER_PAID_DISPATCH', NULL, 60)`),
      ).rejects.toThrow(/permission denied/i);
      await tx.exec('ROLLBACK TO SAVEPOINT sp_2');

      const outboxSelect = await tx.query('SELECT id FROM public.outbox_events');
      expect(outboxSelect.rows).toHaveLength(0);

      const dlqSelect = await tx.query('SELECT id FROM public.dead_letter_jobs');
      expect(dlqSelect.rows).toHaveLength(0);
    });
  });
});
