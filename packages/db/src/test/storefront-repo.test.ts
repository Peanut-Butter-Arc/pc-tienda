import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import {
  PostgresStorefrontRepository,
  commitPaymentAndEmitOutbox,
  deterministicUuid,
  reserveInventoryAtomic,
  seedInitialCatalogAndFlags,
} from '../index';
import { createMigratedTestDb, createPgliteExecutor } from './db-test-harness';

describe('@repo/db: seed idempotente y PostgresStorefrontRepository', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('siembra catálogo idempotente, prepara orden, reserva stock y lee órdenes hidratadas', async () => {
    pg = await createMigratedTestDb();
    const exec = createPgliteExecutor(pg);

    const s1 = await seedInitialCatalogAndFlags(exec);
    const s2 = await seedInitialCatalogAndFlags(exec);
    expect(s1.productsSeeded).toBeGreaterThanOrEqual(15);
    expect(s2.productsSeeded).toBe(s1.productsSeeded);

    const repo = new PostgresStorefrontRepository(exec);
    const catalog = await repo.listCatalog();
    expect(catalog.dropshippingEnabled).toBe(true);
    expect(catalog.products.length).toBe(s1.productsSeeded);

    const cpu = catalog.products.find((p) => p.slug === 'amd-ryzen-7-7800x3d-am5');
    expect(cpu).toBeTruthy();
    if (!cpu) throw new Error('Expected seeded CPU');
    expect(cpu.localAvailableQty).toBe(4);

    const orderId = randomUUID();
    const foId = randomUUID();
    const customerId = randomUUID();
    const corrId = randomUUID();

    await repo.createOrderAndFulfillments({
      orderId,
      customerId,
      currency: 'MXN',
      subtotalCents: cpu.retailPriceCents,
      shippingCents: 0,
      taxCents: Math.round((cpu.retailPriceCents * 16) / 116),
      totalCents: cpu.retailPriceCents,
      fraudRiskScore: 5,
      fraudRiskLevel: 'LOW',
      fraudTriggeredRules: [],
      shippingAddress: { city: 'Benito Juárez', state: 'CDMX', postalCode: '03230' },
      correlationId: corrId,
      fulfillments: [
        {
          id: foId,
          fulfillmentType: 'LOCAL_WAREHOUSE',
          supplierCode: 'LOCAL_TIENDA',
          warehouseCode: 'TIENDA-CDMX',
          shippingCents: 0,
          routingSnapshot: { source: 'LOCAL' },
          items: [
            {
              productId: cpu.id,
              supplierSkuSnapshot: `LOC-${cpu.mpn}`,
              qty: 1,
              unitRetailCents: cpu.retailPriceCents,
              snapshotUnitCostCents: 615000,
            },
          ],
        },
      ],
    });

    await reserveInventoryAtomic(exec, {
      orderId,
      items: [{ masterProductId: cpu.id, qty: 1, sourceType: 'LOCAL' }],
    });

    await pg.query(
      `INSERT INTO public.payments (order_id, gateway, gateway_payment_id, capture_mode, status, amount_cents, currency, idempotency_key)
       VALUES ($1::uuid, 'stripe', 'pi_sf_1', 'automatic', 'created', $2::bigint, 'MXN', 'idem_sf_1')`,
      [orderId, cpu.retailPriceCents]
    );

    await commitPaymentAndEmitOutbox(exec, {
      provider: 'stripe',
      providerEventId: 'evt_sf_1',
      orderId,
      amountCents: cpu.retailPriceCents,
      currency: 'MXN',
      rawPayload: { type: 'payment_intent.succeeded' },
    });

    const hydrated = await repo.getOrderWithFulfillments(orderId);
    expect(hydrated).not.toBeNull();
    expect(hydrated?.order.status).toBe('PAID_VERIFYING_FRAUD');
    expect(hydrated?.order.paymentStatus).toBe('captured');
    expect(hydrated?.fulfillments).toHaveLength(1);
    expect(hydrated?.fulfillments[0]?.items[0]?.productId).toBe(
      deterministicUuid('prod_cpu_7800x3d')
    );

    const updatedProd = await repo.adjustLocalStock(cpu.id, 2, randomUUID(), 'admin', corrId);
    expect(updatedProd.localStockOnHand).toBe(5);
  });
});
