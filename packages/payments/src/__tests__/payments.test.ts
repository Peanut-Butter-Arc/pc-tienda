import { createHmac, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import Stripe from 'stripe';
import { toMoneyCents } from '@repo/domain';
import {
  applyMigrations,
  reserveInventoryAtomic,
  type DbQueryExecutor,
} from '@repo/db';
import { signWebhookPayload } from '@repo/security';
import {
  MercadoPagoPaymentAdapter,
  StripePaymentAdapter,
  createPaymentsModule,
} from '../index.js';

async function createPaymentsPglite(): Promise<{ pg: PGlite; exec: DbQueryExecutor }> {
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
  return {
    pg,
    exec: {
      async query<TRow = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
        const res = await pg.query<TRow>(sql, params ? [...params] : undefined);
        return { rows: res.rows };
      },
    },
  };
}

describe('@repo/payments: Stripe, MercadoPago, Idempotencia y Double-Entry Ledger', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('verifica firma Stripe con Buffer crudo (Stripe SDK) y rechaza firma manipulada', async () => {
    const whSecret = 'whsec_test_stripe_secret_123456';
    const adapter = new StripePaymentAdapter({
      secretKey: 'sk_test_dummy_123456',
      webhookSecret: whSecret,
    });

    const stripeHelper = new Stripe('sk_test_dummy_123456');
    const orderId = randomUUID();
    const payloadStr = JSON.stringify({
      id: 'evt_stripe_real_1',
      object: 'event',
      type: 'payment_intent.succeeded',
      created: Math.floor(Date.now() / 1000),
      data: {
        object: {
          id: 'pi_real_123',
          object: 'payment_intent',
          amount: 249900,
          amount_received: 249900,
          currency: 'mxn',
          metadata: { orderId },
        },
      },
    });
    const rawBuf = Buffer.from(payloadStr, 'utf8');
    const header = stripeHelper.webhooks.generateTestHeaderString({
      payload: payloadStr,
      secret: whSecret,
    });

    const parsed = await adapter.verifyAndParseWebhook(rawBuf, {
      'stripe-signature': header,
    });
    expect(parsed.event.provider).toBe('stripe');
    expect(parsed.event.orderId).toBe(orderId);
    expect(parsed.event.amountCents).toBe(249900);

    await expect(
      adapter.verifyAndParseWebhook(rawBuf, { 'stripe-signature': 't=123,v1=deadbeef' }),
    ).rejects.toThrow(/Firma Stripe rechazada/i);
  });

  it('verifica firma HMAC x-signature de MercadoPago y confirma pago servidor-a-servidor', async () => {
    const mpWebhookSecret = 'mp_wh_secret_test_999';
    const orderId = randomUUID();
    const adapter = new MercadoPagoPaymentAdapter({
      accessToken: 'APP_USR-test-token',
      webhookSecret: mpWebhookSecret,
      fetchFn: async (url) => {
        expect(String(url)).toContain('/v1/payments/987654321');
        return new Response(
          JSON.stringify({
            id: 987654321,
            status: 'approved',
            transaction_amount: 1499.5,
            currency_id: 'MXN',
            external_reference: orderId,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });

    const ts = String(Math.floor(Date.now() / 1000));
    const requestId = 'req_mp_1';
    const manifest = `id:987654321;request-id:${requestId};ts:${ts};`;
    const v1 = createHmac('sha256', mpWebhookSecret).update(manifest).digest('hex');
    const rawBody = Buffer.from(
      JSON.stringify({ id: 'evt_99', type: 'payment', data: { id: '987654321' } }),
      'utf8',
    );

    const parsed = await adapter.verifyAndParseWebhook(rawBody, {
      'x-signature': `ts=${ts},v1=${v1}`,
      'x-request-id': requestId,
    });

    expect(parsed.event.provider).toBe('mercadopago');
    expect(parsed.event.eventType).toBe('payment_intent.succeeded');
    expect(parsed.event.amountCents).toBe(149950);
    expect(parsed.event.orderId).toBe(orderId);
  });

  it('persiste PaymentIntent, comitea webhook idempotente en Postgres real y ejecuta reembolso parcial con ledger balanceado', async () => {
    const dbCtx = await createPaymentsPglite();
    pg = dbCtx.pg;
    const exec = dbCtx.exec;

    const prodId = randomUUID();
    const orderId = randomUUID();
    const foId = randomUUID();
    const customerId = randomUUID();
    const corrId = randomUUID();

    await pg.query(
      `INSERT INTO public.master_products (id, slug, mpn, brand, name, category, retail_price_cents, is_active)
       VALUES ($1::uuid, 'gpu-pay-test', 'MPN-PAY', 'ASUS', 'RTX 4070', 'GPU', 1000000, true)`,
      [prodId],
    );
    await pg.query(
      `INSERT INTO public.local_inventory (master_product_id, stock_on_hand, stock_reserved) VALUES ($1::uuid, 3, 0)`,
      [prodId],
    );
    await pg.query(
      `INSERT INTO public.orders (id, customer_id, status, currency, subtotal_cents, shipping_cents, tax_cents, total_cents, fraud_risk_level, shipping_address, correlation_id)
       VALUES ($1::uuid, $2::uuid, 'DRAFT_CART', 'MXN', 1000000, 0, 137931, 1000000, 'LOW', '{}'::jsonb, $3::uuid)`,
      [orderId, customerId, corrId],
    );
    await pg.query(
      `INSERT INTO public.fulfillment_orders (id, order_id, fulfillment_type, warehouse_code, status, shipping_cents, cost_total_cents, currency)
       VALUES ($1::uuid, $2::uuid, 'LOCAL_WAREHOUSE', 'LOCAL', 'PENDING_ROUTING', 0, 750000, 'MXN')`,
      [foId, orderId],
    );
    await pg.query(
      `INSERT INTO public.fulfillment_items (fulfillment_order_id, master_product_id, qty, unit_retail_cents, snapshot_unit_cost_cents, snapshot_currency)
       VALUES ($1::uuid, $2::uuid, 1, 1000000, 750000, 'MXN')`,
      [foId, prodId],
    );

    await reserveInventoryAtomic(exec, {
      orderId,
      items: [{ masterProductId: prodId, qty: 1, sourceType: 'LOCAL' }],
    });

    const whSecret = 'whsec_test_payments_pglite';
    const paymentsMod = createPaymentsModule({
      db: exec,
      sandboxMode: true,
      sandboxWebhookSecret: whSecret,
    });

    const init = await paymentsMod.createPaymentIntentForOrder({
      orderId,
      userId: customerId,
      gateway: 'stripe',
      paymentMethodKind: 'card',
      captureMode: 'automatic',
      correlationId: corrId,
    });
    expect(init.amountCents).toBe(1000000);

    const webhookBody = Buffer.from(
      JSON.stringify({
        provider: 'stripe',
        providerEventId: 'evt_pglite_1',
        eventType: 'payment_intent.succeeded',
        orderId,
        gatewayPaymentId: init.paymentIntentId,
        amountCents: toMoneyCents(1000000),
        currency: 'MXN',
        occurredAtUnix: Math.floor(Date.now() / 1000),
      }),
      'utf8',
    );
    const sig = signWebhookPayload(webhookBody, whSecret);

    const first = await paymentsMod.handleRawGatewayWebhook('stripe', webhookBody, {
      'stripe-signature': sig,
    });
    const dup = await paymentsMod.handleRawGatewayWebhook('stripe', webhookBody, {
      'stripe-signature': sig,
    });
    expect(first.alreadyProcessed).toBe(false);
    expect(first.nextOrderStatus).toBe('FULFILLMENT_IN_PROGRESS');
    expect(dup.alreadyProcessed).toBe(true);

    const refund = await paymentsMod.orchestrator.issuePartialFulfillmentRefund({
      fulfillmentOrderId: foId,
      reason: 'SUPPLIER_OUT_OF_STOCK',
      actorId: randomUUID(),
      correlationId: corrId,
    });
    expect(refund.amountCents).toBe(1000000);

    const ledgerRes = await pg.query<{ debit: string; credit: string }>(
      `SELECT
         SUM(CASE WHEN direction = 'DEBIT' THEN amount_cents ELSE 0 END)::text AS debit,
         SUM(CASE WHEN direction = 'CREDIT' THEN amount_cents ELSE 0 END)::text AS credit
       FROM public.ledger_entries`,
    );
    expect(ledgerRes.rows[0]).toEqual({ debit: '2000000', credit: '2000000' });
  });
});
