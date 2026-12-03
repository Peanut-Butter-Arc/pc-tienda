import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import {
  commitPaymentAndEmitOutbox,
  InsufficientStockError,
  recordBalancedLedgerTransaction,
  releaseExpiredReservations,
  reserveInventoryAtomic,
  UnbalancedLedgerError,
} from '../index';
import { createMigratedTestDb, createPgliteExecutor } from './db-test-harness';

describe('Equipo 3 (@repo/db): Concurrencia atómica, TTL, idempotencia de pagos y ledger', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('Hito 1: 50 peticiones concurrentes intentan reservar la última unidad local y exactamente 1 gana', async () => {
    pg = await createMigratedTestDb();
    const exec = createPgliteExecutor(pg);

    const productId = randomUUID();
    const customerId = randomUUID();
    await pg.query(
      `INSERT INTO public.master_products (id, slug, mpn, brand, name, category, retail_price_cents, is_active)
       VALUES ($1, 'ssd-last-unit', 'MZ-V9P2T0', 'Samsung', '990 PRO 2TB', 'STORAGE', 350000, true)`,
      [productId]
    );
    await pg.query(
      `INSERT INTO public.local_inventory (master_product_id, stock_on_hand, stock_reserved)
       VALUES ($1, 1, 0)`,
      [productId]
    );

    const orderIds = Array.from({ length: 50 }, () => randomUUID());
    for (const orderId of orderIds) {
      await pg.query(
        `INSERT INTO public.orders (id, customer_id, status, currency, total_cents, shipping_address, correlation_id)
         VALUES ($1, $2, 'DRAFT_CART', 'MXN', 350000, '{}'::jsonb, $3)`,
        [orderId, customerId, randomUUID()]
      );
    }

    const results = await Promise.allSettled(
      orderIds.map((orderId) =>
        reserveInventoryAtomic(exec, {
          orderId,
          items: [{ masterProductId: productId, qty: 1, sourceType: 'LOCAL' }],
          ttlMinutes: 15,
        })
      )
    );

    const successes = results.filter((r) => r.status === 'fulfilled');
    const failures = results.filter((r) => r.status === 'rejected');

    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(49);
    for (const failure of failures) {
      expect(failure.reason).toBeInstanceOf(InsufficientStockError);
    }

    const inv = await pg.query<{ stock_on_hand: number; stock_reserved: number }>(
      `SELECT stock_on_hand, stock_reserved FROM public.local_inventory WHERE master_product_id = $1`,
      [productId]
    );
    expect(inv.rows[0]).toEqual({ stock_on_hand: 1, stock_reserved: 1 });

    const activeRes = await pg.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM public.inventory_reservations WHERE master_product_id = $1 AND status = 'ACTIVE'`,
      [productId]
    );
    expect(activeRes.rows[0]?.cnt).toBe('1');
  });

  it('Suite §6.4 #1: 100 peticiones concurrentes sobre stock=3 producen exactamente 3 reservas y 97 rechazos', async () => {
    pg = await createMigratedTestDb();
    const exec = createPgliteExecutor(pg);

    const productId = randomUUID();
    const customerId = randomUUID();
    await pg.query(
      `INSERT INTO public.master_products (id, slug, mpn, brand, name, category, retail_price_cents, is_active)
       VALUES ($1, 'psu-850w', 'CP-9020263', 'Corsair', 'RM850e', 'PSU', 250000, true)`,
      [productId]
    );
    await pg.query(
      `INSERT INTO public.local_inventory (master_product_id, stock_on_hand, stock_reserved)
       VALUES ($1, 3, 0)`,
      [productId]
    );

    const orderIds = Array.from({ length: 100 }, () => randomUUID());
    for (const orderId of orderIds) {
      await pg.query(
        `INSERT INTO public.orders (id, customer_id, status, currency, total_cents, shipping_address, correlation_id)
         VALUES ($1, $2, 'DRAFT_CART', 'MXN', 250000, '{}'::jsonb, $3)`,
        [orderId, customerId, randomUUID()]
      );
    }

    const results = await Promise.allSettled(
      orderIds.map((orderId) =>
        reserveInventoryAtomic(exec, {
          orderId,
          items: [{ masterProductId: productId, qty: 1, sourceType: 'LOCAL' }],
          ttlMinutes: 15,
        })
      )
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(97);

    const inv = await pg.query<{ stock_on_hand: number; stock_reserved: number }>(
      `SELECT stock_on_hand, stock_reserved FROM public.local_inventory WHERE master_product_id = $1`,
      [productId]
    );
    expect(inv.rows[0]).toEqual({ stock_on_hand: 3, stock_reserved: 3 });
  });

  it('previene deadlocks AB-BA al reservar múltiples SKUs en distinto orden y libera reservas expiradas', async () => {
    pg = await createMigratedTestDb();
    const exec = createPgliteExecutor(pg);

    const prodA = '00000000-0000-7000-8000-000000000001';
    const prodB = '00000000-0000-7000-8000-000000000002';
    const customerId = randomUUID();

    await pg.query(
      `INSERT INTO public.master_products (id, slug, mpn, brand, name, category, retail_price_cents, is_active)
       VALUES ($1, 'cpu-a', 'MPN-A', 'AMD', 'CPU A', 'CPU', 500000, true),
              ($2, 'mobo-b', 'MPN-B', 'ASUS', 'Board B', 'MOTHERBOARD', 400000, true)`,
      [prodA, prodB]
    );
    await pg.query(
      `INSERT INTO public.local_inventory (master_product_id, stock_on_hand, stock_reserved)
       VALUES ($1, 2, 0), ($2, 2, 0)`,
      [prodA, prodB]
    );

    const order1 = randomUUID();
    const order2 = randomUUID();
    await pg.query(
      `INSERT INTO public.orders (id, customer_id, status, currency, total_cents, shipping_address, correlation_id)
       VALUES ($1, $3, 'DRAFT_CART', 'MXN', 900000, '{}'::jsonb, $4),
              ($2, $3, 'DRAFT_CART', 'MXN', 900000, '{}'::jsonb, $5)`,
      [order1, order2, customerId, randomUUID(), randomUUID()]
    );

    // Orden [A, B] vs [B, A] en paralelo
    const [r1, r2] = await Promise.all([
      reserveInventoryAtomic(exec, {
        orderId: order1,
        items: [
          { masterProductId: prodA, qty: 1, sourceType: 'LOCAL' },
          { masterProductId: prodB, qty: 1, sourceType: 'LOCAL' },
        ],
      }),
      reserveInventoryAtomic(exec, {
        orderId: order2,
        items: [
          { masterProductId: prodB, qty: 1, sourceType: 'LOCAL' },
          { masterProductId: prodA, qty: 1, sourceType: 'LOCAL' },
        ],
      }),
    ]);

    expect(r1.reservations).toHaveLength(2);
    expect(r2.reservations).toHaveLength(2);

    // Simular expiración de order1 y liberar vía releaseExpiredReservations
    await pg.query(
      `UPDATE public.inventory_reservations SET expires_at = now() - interval '1 minute' WHERE order_id = $1`,
      [order1]
    );

    const released = await releaseExpiredReservations(exec, 50);
    expect(released).toBe(2);

    const order1Row = await pg.query<{ status: string }>(
      `SELECT status FROM public.orders WHERE id = $1`,
      [order1]
    );
    expect(order1Row.rows[0]?.status).toBe('EXPIRED_RELEASED');

    const invA = await pg.query<{ stock_reserved: number }>(
      `SELECT stock_reserved FROM public.local_inventory WHERE master_product_id = $1`,
      [prodA]
    );
    expect(invA.rows[0]?.stock_reserved).toBe(1);
  });

  it('garantiza idempotencia total en commitPaymentAndEmitOutbox (10 webhooks paralelos = 1 cobro/ledger/outbox) y rechaza ledger desbalanceado', async () => {
    pg = await createMigratedTestDb();
    const exec = createPgliteExecutor(pg);

    const productId = randomUUID();
    const customerId = randomUUID();
    const orderId = randomUUID();
    const corrId = randomUUID();

    await pg.query(
      `INSERT INTO public.master_products (id, slug, mpn, brand, name, category, retail_price_cents, is_active)
       VALUES ($1, 'ram-ddr5', 'CMK32GX5M2', 'Corsair', 'Vengeance 32GB DDR5', 'RAM', 220000, true)`,
      [productId]
    );
    await pg.query(
      `INSERT INTO public.local_inventory (master_product_id, stock_on_hand, stock_reserved)
       VALUES ($1, 5, 0)`,
      [productId]
    );
    await pg.query(
      `INSERT INTO public.orders (id, customer_id, status, currency, total_cents, shipping_address, correlation_id)
       VALUES ($1, $2, 'DRAFT_CART', 'MXN', 440000, '{}'::jsonb, $3)`,
      [orderId, customerId, corrId]
    );
    await pg.query(
      `INSERT INTO public.payments (order_id, gateway, gateway_payment_id, capture_mode, status, amount_cents, currency, idempotency_key)
       VALUES ($1, 'stripe', 'pi_concurrent_1', 'automatic', 'created', 440000, 'MXN', 'idem_conc_1')`,
      [orderId]
    );

    await reserveInventoryAtomic(exec, {
      orderId,
      items: [{ masterProductId: productId, qty: 2, sourceType: 'LOCAL' }],
    });

    // 10 entregas paralelas del mismo evento de webhook Stripe
    const commits = await Promise.all(
      Array.from({ length: 10 }, () =>
        commitPaymentAndEmitOutbox(exec, {
          provider: 'stripe',
          providerEventId: 'evt_stripe_12345',
          orderId,
          amountCents: 440000,
          currency: 'MXN',
          rawPayload: { type: 'payment_intent.succeeded' },
        })
      )
    );

    const firstTime = commits.filter((c) => !c.already_processed);
    const duplicates = commits.filter((c) => c.already_processed);
    expect(firstTime).toHaveLength(1);
    expect(duplicates).toHaveLength(9);

    const inv = await pg.query<{ stock_on_hand: number; stock_reserved: number }>(
      `SELECT stock_on_hand, stock_reserved FROM public.local_inventory WHERE master_product_id = $1`,
      [productId]
    );
    expect(inv.rows[0]).toEqual({ stock_on_hand: 3, stock_reserved: 0 });

    const outbox = await pg.query<{ topic: string }>(
      `SELECT topic FROM public.outbox_events WHERE aggregate_id = $1`,
      [orderId]
    );
    expect(outbox.rows).toEqual([{ topic: 'ORDER_PAID_DISPATCH' }]);

    const ledgerSum = await pg.query<{ debit_sum: string; credit_sum: string }>(
      `SELECT
         SUM(CASE WHEN direction = 'DEBIT' THEN amount_cents ELSE 0 END)::text AS debit_sum,
         SUM(CASE WHEN direction = 'CREDIT' THEN amount_cents ELSE 0 END)::text AS credit_sum
       FROM public.ledger_entries`
    );
    expect(ledgerSum.rows[0]).toEqual({ debit_sum: '440000', credit_sum: '440000' });

    // Ledger desbalanceado rechazado en TS y en Postgres
    await expect(
      recordBalancedLedgerTransaction(exec, {
        referenceType: 'BAD_TX',
        referenceId: orderId,
        currency: 'MXN',
        correlationId: corrId,
        entries: [
          { accountCode: 'CASH_CLEARING', direction: 'DEBIT', amountCents: 1000 },
          { accountCode: 'REVENUE_HARDWARE', direction: 'CREDIT', amountCents: 999 },
        ],
      })
    ).rejects.toBeInstanceOf(UnbalancedLedgerError);

    await expect(
      pg.query(
        `SELECT public.record_balanced_ledger_tx('BAD_TX', $1, 'MXN', $2::uuid, $3::jsonb)`,
        [
          orderId,
          corrId,
          JSON.stringify([
            { accountCode: 'CASH_CLEARING', direction: 'DEBIT', amountCents: 1000 },
            { accountCode: 'REVENUE_HARDWARE', direction: 'CREDIT', amountCents: 900 },
          ]),
        ]
      )
    ).rejects.toThrow(/UNBALANCED_LEDGER_TX/i);
  });
});
