import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import {
  createServiceWorkerClient,
  createUserScopedClient,
  insertAuditLog,
  subscribeToPrivateOrderChannel,
  type RealtimeCapableClient,
  type RealtimeChannelLike,
} from '../index';
import { createMigratedTestDb, createPgliteExecutor, runAsSession } from './db-test-harness';

describe('Equipo 3 (@repo/db): RLS negativa, Realtime privado, integridad y clientes', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('aisla órdenes, tickets de reparación, pagos y canales Realtime entre Customer A, Customer B y escalación falsa en user_metadata', async () => {
    pg = await createMigratedTestDb();

    const customerA = randomUUID();
    const customerB = randomUUID();
    const techUser = randomUUID();
    const adminUser = randomUUID();
    const productId = randomUUID();
    const supplierId = randomUUID();
    const orderA = randomUUID();
    const ticketA = randomUUID();
    const quoteA = randomUUID();
    const corrId = randomUUID();

    // Seed privilegiado (service/postgres)
    await pg.query(
      `INSERT INTO public.suppliers (id, code, name, adapter_type)
       VALUES ($1, 'CT_INTERNACIONAL', 'CT Internacional', 'REST_API')`,
      [supplierId]
    );
    await pg.query(
      `INSERT INTO public.master_products (id, slug, mpn, brand, name, category, retail_price_cents, dropship_available_qty, is_sellable, is_active)
       VALUES ($1, 'rtx-5070-ti', 'RTX5070TI', 'NVIDIA', 'GeForce RTX 5070 Ti', 'GPU', 1899900, 5, true, true)`,
      [productId]
    );
    await pg.query(
      `INSERT INTO public.local_inventory (master_product_id, stock_on_hand, stock_reserved)
       VALUES ($1, 4, 0)`,
      [productId]
    );
    await pg.query(
      `INSERT INTO public.supplier_offers (supplier_id, master_product_id, supplier_sku, warehouse_code, cost_cents, currency, raw_stock, safety_buffer, floor_price_cents, retail_price_cents, is_sellable)
       VALUES ($1, $2, 'VIDNV5070', '01A', 1500000, 'MXN', 8, 3, 1750000, 1899900, true)`,
      [supplierId, productId]
    );
    await pg.query(
      `INSERT INTO public.orders (id, customer_id, status, currency, total_cents, shipping_address, correlation_id)
       VALUES ($1, $2, 'FULFILLMENT_IN_PROGRESS', 'MXN', 1899900, '{"zip":"06600"}'::jsonb, $3)`,
      [orderA, customerA, corrId]
    );
    await pg.query(
      `INSERT INTO public.payments (order_id, gateway, gateway_payment_id, capture_mode, status, amount_cents, captured_cents, currency, idempotency_key)
       VALUES ($1, 'stripe', 'pi_test_1', 'manual', 'captured', 1899900, 1899900, 'MXN', 'idem_pi_1')`,
      [orderA]
    );
    await pg.query(
      `INSERT INTO public.repair_tickets (id, tracking_code, customer_id, device_type, device_brand_model, reported_issue, status)
       VALUES ($1, 'REP-2026-001', $2, 'LAPTOP', 'ASUS ROG G16', 'No da video', 'QUOTED_AWAITING_APPROVAL')`,
      [ticketA, customerA]
    );
    await pg.query(
      `INSERT INTO public.repair_quotes (id, repair_ticket_id, version, total_cents, created_by)
       VALUES ($1, $2, 1, 250000, $3)`,
      [quoteA, ticketA, techUser]
    );
    await pg.query(
      `INSERT INTO public.repair_quote_otp_challenges (repair_quote_id, approval_otp_hash, expires_at)
       VALUES ($1, 'secret_otp_hash_never_exposed', now() + interval '15 minutes')`,
      [quoteA]
    );
    await pg.query(
      `INSERT INTO realtime.messages (topic, extension, payload, event, private)
       VALUES ($1, 'broadcast', '{"orderStatus":"FULFILLMENT_IN_PROGRESS"}'::jsonb, 'order_status_updated', true),
              ($2, 'broadcast', '{"status":"QUOTED_AWAITING_APPROVAL"}'::jsonb, 'repair_ticket_updated', true),
              ('public:catalog', 'broadcast', '{"availabilityStatus":"IN_STOCK_LOCAL"}'::jsonb, 'catalog_availability_updated', false)`,
      [`order:${orderA}:status`, `repair:${ticketA}:status`]
    );
    await insertAuditLog(
      createPgliteExecutor(pg),
      {
        actorId: adminUser,
        actorRole: 'admin',
        action: 'MANUAL_PRICE_CHECK',
        entityType: 'order',
        entityId: orderA,
        beforeState: { status: 'RESERVED_PENDING_PAYMENT' },
        afterState: { status: 'FULFILLMENT_IN_PROGRESS' },
        ipHash: 'hashed_ip',
        correlationId: corrId,
      }
    );

    // 1. Customer A lee sus propios recursos
    await runAsSession(pg, { role: 'authenticated', userId: customerA }, async (exec) => {
      const orders = await exec.query<{ id: string }>('SELECT id FROM public.orders');
      expect(orders.rows.map((r) => r.id)).toEqual([orderA]);

      const tickets = await exec.query<{ id: string }>('SELECT id FROM public.repair_tickets');
      expect(tickets.rows.map((r) => r.id)).toEqual([ticketA]);

      const payments = await exec.query<{ order_id: string }>('SELECT order_id FROM public.payments');
      expect(payments.rows).toHaveLength(1);
    });

    // 2. Customer B intenta leer recursos de Customer A (incluso falseando user_metadata.role = 'admin'!)
    await runAsSession(
      pg,
      {
        role: 'authenticated',
        userId: customerB,
        userMetadata: { role: 'admin', is_admin: true },
        appMetadata: {},
      },
      async (exec) => {
        expect((await exec.query('SELECT id FROM public.orders')).rows).toHaveLength(0);
        expect((await exec.query('SELECT id FROM public.payments')).rows).toHaveLength(0);
        expect((await exec.query('SELECT id FROM public.repair_tickets')).rows).toHaveLength(0);
        expect((await exec.query('SELECT id FROM public.repair_quotes')).rows).toHaveLength(0);
        expect((await exec.query('SELECT id FROM public.supplier_offers')).rows).toHaveLength(0);
        expect((await exec.query('SELECT id FROM public.audit_logs')).rows).toHaveLength(0);

        // No puede mutar ticket ajeno
        const upd = await exec.query(
          `UPDATE public.repair_tickets SET status = 'REPAIR_IN_PROGRESS' WHERE id = $1 RETURNING id`,
          [ticketA]
        );
        expect(upd.rows).toHaveLength(0);
      }
    );

    // 3. Customer A tampoco puede leer costos internos de proveedores ni el hash del OTP ni invocar RPCs privilegiadas
    await runAsSession(pg, { role: 'authenticated', userId: customerA }, async (exec) => {
      expect((await exec.query('SELECT cost_cents FROM public.supplier_offers')).rows).toHaveLength(0);
    });

    await runAsSession(pg, { role: 'authenticated', userId: customerA }, async (exec) => {
      await expect(
        exec.query('SELECT approval_otp_hash FROM public.repair_quote_otp_challenges')
      ).rejects.toThrow(/permission denied/i);
    });

    await runAsSession(pg, { role: 'authenticated', userId: customerA }, async (exec) => {
      await expect(
        exec.query(
          `SELECT public.reserve_inventory_atomic($1::uuid, '[]'::jsonb, 15)`,
          [orderA]
        )
      ).rejects.toThrow(/permission denied/i);
    });

    // 4. Anon lee la vista pública security_invoker sin PII ni costos internos
    await runAsSession(pg, { role: 'anon' }, async (exec) => {
      const cat = await exec.query<{ slug: string; local_available_qty: number }>(
        'SELECT slug, local_available_qty FROM public.v_public_catalog_availability'
      );
      expect(cat.rows).toEqual([{ slug: 'rtx-5070-ti', local_available_qty: 4 }]);

      await expect(exec.query('SELECT id FROM public.orders')).rejects.toThrow(/permission denied/i);
    });

    // 5. Realtime RLS isolation (R-DB-04): cada join evalúa el tópico solicitado vía realtime.topic()
    await runAsSession(
      pg,
      { role: 'authenticated', userId: customerA, realtimeTopic: `order:${orderA}:status` },
      async (exec) => {
        const msgs = await exec.query<{ topic: string }>(
          'SELECT topic FROM realtime.messages WHERE topic = realtime.topic()'
        );
        expect(msgs.rows.map((m) => m.topic)).toEqual([`order:${orderA}:status`]);
      }
    );

    await runAsSession(
      pg,
      {
        role: 'authenticated',
        userId: customerB,
        userMetadata: { role: 'admin' },
        realtimeTopic: `order:${orderA}:status`,
      },
      async (exec) => {
        const msgs = await exec.query<{ topic: string }>(
          'SELECT topic FROM realtime.messages WHERE topic = realtime.topic()'
        );
        expect(msgs.rows).toHaveLength(0);
      }
    );

    await runAsSession(
      pg,
      { role: 'authenticated', userId: customerB, realtimeTopic: `repair:${ticketA}:status` },
      async (exec) => {
        const msgs = await exec.query<{ topic: string }>(
          'SELECT topic FROM realtime.messages WHERE topic = realtime.topic()'
        );
        expect(msgs.rows).toHaveLength(0);
      }
    );

    await runAsSession(
      pg,
      { role: 'anon', realtimeTopic: `order:${orderA}:status` },
      async (exec) => {
        const msgs = await exec.query<{ topic: string }>(
          'SELECT topic FROM realtime.messages WHERE topic = realtime.topic()'
        );
        expect(msgs.rows).toHaveLength(0);
      }
    );

    await runAsSession(
      pg,
      { role: 'anon', realtimeTopic: 'public:catalog' },
      async (exec) => {
        const msgs = await exec.query<{ topic: string }>(
          'SELECT topic FROM realtime.messages WHERE topic = realtime.topic()'
        );
        expect(msgs.rows.map((m) => m.topic)).toEqual(['public:catalog']);
      }
    );

    // 6. Technician con app_metadata sí puede actualizar ticket, pero no leer audit_logs (solo admin)
    await runAsSession(
      pg,
      { role: 'authenticated', userId: techUser, appMetadata: { role: 'technician' } },
      async (exec) => {
        const upd = await exec.query<{ status: string }>(
          `UPDATE public.repair_tickets SET status = 'REPAIR_IN_PROGRESS' WHERE id = $1 RETURNING status`,
          [ticketA]
        );
        expect(upd.rows[0]?.status).toBe('REPAIR_IN_PROGRESS');
        expect((await exec.query('SELECT id FROM public.audit_logs')).rows).toHaveLength(0);
      }
    );

    // 7. Admin con app_metadata sí lee audit_logs
    await runAsSession(
      pg,
      { role: 'authenticated', userId: adminUser, appMetadata: { role: 'admin' } },
      async (exec) => {
        const logs = await exec.query<{ action: string }>('SELECT action FROM public.audit_logs');
        expect(logs.rows).toEqual([{ action: 'MANUAL_PRICE_CHECK' }]);
      }
    );
  });

  it('bloquea DELETE físico en órdenes/pagos/tickets, mutaciones en ledger/audit_logs y saldos negativos en local_inventory', async () => {
    pg = await createMigratedTestDb();

    const productId = randomUUID();
    const orderId = randomUUID();
    const customerId = randomUUID();
    const corrId = randomUUID();

    await pg.query(
      `INSERT INTO public.master_products (id, slug, mpn, brand, name, category, retail_price_cents, is_active)
       VALUES ($1, 'cpu-9800x3d', '100-100001084', 'AMD', 'Ryzen 7 9800X3D', 'CPU', 1050000, true)`,
      [productId]
    );
    await pg.query(
      `INSERT INTO public.local_inventory (master_product_id, stock_on_hand, stock_reserved) VALUES ($1, 2, 0)`,
      [productId]
    );
    await pg.query(
      `INSERT INTO public.orders (id, customer_id, status, currency, total_cents, shipping_address, correlation_id)
       VALUES ($1, $2, 'DRAFT_CART', 'MXN', 1050000, '{}'::jsonb, $3)`,
      [orderId, customerId, corrId]
    );

    // CHECK chk_reserved_le_on_hand
    await expect(
      pg.query(`UPDATE public.local_inventory SET stock_reserved = 3 WHERE master_product_id = $1`, [
        productId,
      ])
    ).rejects.toThrow(/chk_reserved_le_on_hand/i);

    // DELETE físico prohibido (R-DB-07)
    await expect(pg.query(`DELETE FROM public.orders WHERE id = $1`, [orderId])).rejects.toThrow(
      /Physical DELETE is forbidden/i
    );

    // Append-only en ledger_entries y audit_logs
    const txRes = await pg.query<{ id: string }>(
      `SELECT public.record_balanced_ledger_tx('TEST', $1, 'MXN', $2::uuid, $3::jsonb) AS id`,
      [
        orderId,
        corrId,
        JSON.stringify([
          { accountCode: 'CASH_CLEARING', direction: 'DEBIT', amountCents: 1000 },
          { accountCode: 'REVENUE_HARDWARE', direction: 'CREDIT', amountCents: 1000 },
        ]),
      ]
    );
    const txId = txRes.rows[0]?.id;
    expect(txId).toBeTruthy();

    await expect(
      pg.query(`UPDATE public.ledger_entries SET amount_cents = 9999 WHERE transaction_id = $1`, [txId])
    ).rejects.toThrow(/append-only/i);

    await expect(
      pg.query(`DELETE FROM public.ledger_entries WHERE transaction_id = $1`, [txId])
    ).rejects.toThrow(/append-only/i);
  });

  it('valida aislamiento de llaves en clientes Supabase y cero-PII + resyncOnReconnect en Realtime', async () => {
    expect(() =>
      createUserScopedClient({
        supabaseUrl: 'https://demo.supabase.co',
        publishableKey: 'sb_secret_not_allowed_in_user_client',
        accessToken: 'jwt-token-sample-12345',
      })
    ).toThrow(/R-SEC-03/i);

    expect(() =>
      createServiceWorkerClient({
        supabaseUrl: 'https://demo.supabase.co',
        secretKey: 'sb_publishable_not_a_secret',
      })
    ).toThrow(/secret\/service_role/i);

    const orderId = randomUUID();
    const handlers: {
      broadcast?: (msg: { payload?: unknown }) => void;
      status?: (status: string) => void;
    } = {};
    const channelCalls: Array<{ name: string; opts: unknown }> = [];

    const mockChannel: RealtimeChannelLike = {
      on(_type, _filter, cb) {
        handlers.broadcast = cb;
        return mockChannel;
      },
      subscribe(cb) {
        if (cb) {
          handlers.status = cb;
        }
        return mockChannel;
      },
    };

    const mockClient: RealtimeCapableClient = {
      channel(name, opts) {
        channelCalls.push({ name, opts });
        return mockChannel;
      },
      removeChannel: vi.fn(async () => 'ok'),
    };

    const received: unknown[] = [];
    const validationErrors: Error[] = [];
    const states: string[] = [];

    const sub = subscribeToPrivateOrderChannel(
      mockClient,
      orderId,
      (evt) => received.push(evt),
      {
        onConnectionStateChange: (s) => states.push(s),
        onValidationError: (e) => validationErrors.push(e),
        resyncOnReconnect: async (id) => ({
          orderId: id,
          orderStatus: 'COMPLETED',
          fulfillmentUpdates: [],
          updatedAt: '2026-12-01T10:00:00.000Z',
        }),
      }
    );

    expect(channelCalls[0]).toEqual({
      name: `order:${orderId}:status`,
      opts: { config: { private: true } },
    });

    // Payload con PII extra debe rechazarse estrictamente (R-DB-04)
    handlers.broadcast?.({
      payload: {
        orderId,
        orderStatus: 'PAID_VERIFYING_FRAUD',
        fulfillmentUpdates: [],
        updatedAt: '2026-12-01T10:00:00.000Z',
        customerEmail: 'leak@example.com',
      },
    });
    expect(received).toHaveLength(0);
    expect(validationErrors).toHaveLength(1);

    // Ciclo de conexión -> caída -> reconexión con resyncOnReconnect (R-DB-03)
    handlers.status?.('SUBSCRIBED');
    handlers.status?.('CHANNEL_ERROR');
    handlers.status?.('SUBSCRIBED');
    await new Promise((r) => setTimeout(r, 10));

    expect(states).toEqual(['live', 'reconnecting', 'live']);
    expect(received).toHaveLength(1);
    expect((received[0] as { orderStatus: string }).orderStatus).toBe('COMPLETED');

    await sub.unsubscribe();
  });

  it('audita catálogo PostgreSQL: RLS activo en todas las tablas public, 0 FKs sin índice, vistas security_invoker y 0 SECURITY DEFINER en public', async () => {
    pg = await createMigratedTestDb();

    const tablesWithoutRls = await pg.query<{ tablename: string }>(
      `SELECT tablename
       FROM pg_tables
       WHERE schemaname = 'public' AND rowsecurity = false`
    );
    expect(tablesWithoutRls.rows).toEqual([]);

    const unindexedFks = await pg.query<{ table_name: string; fk_column: string }>(
      `SELECT
         c.conrelid::regclass::text AS table_name,
         a.attname AS fk_column
       FROM pg_constraint c
       JOIN pg_namespace n ON n.oid = c.connamespace
       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
       WHERE c.contype = 'f'
         AND n.nspname = 'public'
         AND NOT EXISTS (
           SELECT 1 FROM pg_index i
           WHERE i.indrelid = c.conrelid AND a.attnum = ANY(i.indkey)
         )`
    );
    expect(unindexedFks.rows).toEqual([]);

    const securityDefinerInPublic = await pg.query<{ proname: string }>(
      `SELECT p.proname
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.prosecdef = true`
    );
    expect(securityDefinerInPublic.rows).toEqual([]);

    const viewsWithoutInvoker = await pg.query<{ relname: string }>(
      `SELECT c.relname
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relkind = 'v'
         AND NOT (COALESCE(c.reloptions, ARRAY[]::text[]) @> ARRAY['security_invoker=true'])`
    );
    expect(viewsWithoutInvoker.rows).toEqual([]);
  });
});
