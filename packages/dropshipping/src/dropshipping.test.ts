import { describe, expect, it } from 'vitest';
import {
  IncompatibleBuildError,
  InvalidMoneyError,
  KillSwitchActiveError,
  SsrfBlockedError,
  calculateSafeRetailPrice,
  convertUsdCentsToMxn,
  fromDecimalToCents,
  toMoneyCents,
  type AddressDTO,
  type MasterProductRecord,
} from './contracts/index.js';
import { CtConnectAdapter } from './adapters/ct-online/ct.adapter.js';
import { loadCtConfig } from './adapters/ct-online/ct.config.js';
import { MockSandboxAdapter } from './adapters/mock-sandbox.adapter.js';
import { MockShippingCarrierAdapter } from './adapters/mock-shipping-carrier.adapter.js';
import { normalizeSupplierOffer } from './catalog/normalizer.js';
import { loadDropshippingBusinessConfig } from './config/dropshipping.config.js';
import { DropshipCircuitBreaker } from './fulfillment/circuit-breaker.js';
import {
  DefaultSsrfUrlGuard,
  DefaultStrictHtmlSanitizer,
  type SupplierAdapter,
} from './ports/index.js';
import {
  InMemoryDistributedCache,
  InMemoryDropshipCatalogRepository,
  InMemoryFulfillmentRepository,
  InMemoryKillSwitch,
  InMemoryOutboxPublisher,
  InMemoryPaymentRefundPort,
  InMemoryRealtimeSignal,
  InMemoryScopedLogger,
} from './testing/in-memory-runtime.js';
import { createDropshippingModule } from './workers/dropship-workers.js';

const TEST_ADDRESS: AddressDTO = {
  recipientName: 'Carlos Méndez',
  street: 'Av. Insurgentes Sur',
  exteriorNumber: '1234',
  neighborhood: 'Del Valle',
  city: 'Ciudad de México',
  state: 'CDMX',
  postalCode: '03100',
  phone: '5544332211',
};

function setupTestHarness(extraAdapters: SupplierAdapter[] = []) {
  const config = loadDropshippingBusinessConfig({});
  const cache = new InMemoryDistributedCache();
  const catalogRepo = new InMemoryDropshipCatalogRepository();
  const fulfillmentRepo = new InMemoryFulfillmentRepository();
  const paymentRefund = new InMemoryPaymentRefundPort(fulfillmentRepo);
  const outbox = new InMemoryOutboxPublisher();
  const realtime = new InMemoryRealtimeSignal();
  const killSwitch = new InMemoryKillSwitch();
  const htmlSanitizer = new DefaultStrictHtmlSanitizer();
  const urlGuard = new DefaultSsrfUrlGuard({
    resolver: async (hostname) => {
      if (hostname === 'cdn.pctienda.mx') {
        return [{ address: '151.101.1.195', family: 4 }];
      }
      if (hostname === 'rebind.evil.test') {
        return [{ address: '10.0.0.15', family: 4 }];
      }
      return [{ address: '93.184.216.34', family: 4 }];
    },
  });
  const logger = new InMemoryScopedLogger();

  const supplierA = new MockSandboxAdapter({
    supplierId: 'supplier-a',
    displayName: 'Proveedor Primario A',
    seedItems: [
      {
        supplierSku: 'SUPA-GPU-4070',
        mpn: 'RTX4070-12G',
        brand: 'ASUS',
        title: 'ASUS RTX 4070 12GB',
        descriptionHtml: '<p>GPU potente</p><script>alert("xss")</script><img onerror="hack()">',
        category: 'GPU',
        upc: '195553999111',
        imageUrls: [
          'https://cdn.pctienda.mx/rtx4070.jpg',
          'http://169.254.169.254/latest/meta-data',
          'https://rebind.evil.test/steal.png',
        ],
        costCentsMxn: toMoneyCents(900_000, 'MXN'),
        stock: 8,
        warehouseCode: 'CDMX-A',
        isHighRiskCategory: true,
      },
      {
        supplierSku: 'SUPA-CPU-7600',
        mpn: '100-100001015BOX',
        brand: 'AMD',
        title: 'AMD Ryzen 5 7600',
        category: 'CPU',
        costCentsMxn: toMoneyCents(300_000, 'MXN'),
        stock: 10,
        warehouseCode: 'CDMX-A',
      },
    ],
  });

  const supplierB = new MockSandboxAdapter({
    supplierId: 'mock-sandbox-b',
    displayName: 'Proveedor Respaldo B',
    seedItems: [
      {
        supplierSku: 'SUPB-GPU-4070',
        mpn: 'RTX4070-12G',
        brand: 'ASUS',
        title: 'ASUS RTX 4070 12GB',
        category: 'GPU',
        upc: '195553999111',
        costCentsMxn: toMoneyCents(920_000, 'MXN'),
        stock: 6,
        warehouseCode: 'GDL-B',
        isHighRiskCategory: true,
      },
    ],
  });

  catalogRepo.seedSupplierProfile({
    supplierId: 'supplier-a',
    priorityRank: 1,
    slaScore: 95,
    rmaRiskBps: 150,
    estimatedShippingCents: toMoneyCents(15000, 'MXN'),
    isActive: true,
  });
  catalogRepo.seedSupplierProfile({
    supplierId: 'mock-sandbox-b',
    priorityRank: 2,
    slaScore: 88,
    rmaRiskBps: 200,
    estimatedShippingCents: toMoneyCents(15000, 'MXN'),
    isActive: true,
  });

  const gpuMaster: MasterProductRecord = {
    id: 'mp-gpu-4070',
    mpn: 'RTX4070-12G',
    brandNormalized: 'ASUS',
    upc: '195553999111',
    name: 'ASUS Dual GeForce RTX 4070 12GB',
    category: 'GPU',
    isHighRiskCategory: true,
  };
  const cpuMaster: MasterProductRecord = {
    id: 'mp-cpu-7600',
    mpn: '100-100001015BOX',
    brandNormalized: 'AMD',
    name: 'AMD Ryzen 5 7600 AM5',
    category: 'CPU',
  };
  const ssdMaster: MasterProductRecord = {
    id: 'mp-ssd-1tb',
    mpn: 'NV2-1TB',
    brandNormalized: 'KINGSTON',
    name: 'Kingston NV2 1TB Local',
    category: 'STORAGE',
  };
  const assemblyServiceMaster: MasterProductRecord = {
    id: 'mp-svc-build',
    mpn: 'LOCAL_PC_ASSEMBLY',
    brandNormalized: 'TIENDA',
    name: 'Servicio Armado y QA de PC',
    category: 'SERVICE',
  };

  catalogRepo.seedMasterProduct(gpuMaster);
  catalogRepo.seedMasterProduct(cpuMaster);
  catalogRepo.seedMasterProduct(ssdMaster);
  catalogRepo.seedMasterProduct(assemblyServiceMaster);
  catalogRepo.seedLocalStock('mp-ssd-1tb', 5, toMoneyCents(85000, 'MXN'));

  const module = createDropshippingModule({
    adapters: [supplierA, supplierB, ...extraAdapters],
    shippingCarrier: new MockShippingCarrierAdapter(),
    catalogRepo,
    fulfillmentRepo,
    cache,
    paymentRefund,
    outbox,
    realtime,
    killSwitch,
    htmlSanitizer,
    urlGuard,
    config,
    logger,
  });

  return {
    config,
    cache,
    catalogRepo,
    fulfillmentRepo,
    paymentRefund,
    outbox,
    realtime,
    killSwitch,
    htmlSanitizer,
    urlGuard,
    logger,
    supplierA,
    supplierB,
    gpuMaster,
    cpuMaster,
    module,
  };
}

describe('R-ARCH-01, R-DROP-02 & R-DROP-03: Dinero en centavos, piso de margen y colchón', () => {
  it('rechaza floats en toMoneyCents y convierte USD->MXN con spread en BigInt', () => {
    expect(() => toMoneyCents(19.99, 'MXN')).toThrow(InvalidMoneyError);
    expect(() => toMoneyCents(-100, 'MXN')).toThrow(InvalidMoneyError);

    expect(fromDecimalToCents(1521.47, 'MXN')).toBe(152147);
    // $100.00 USD * 20.0 * (1 + 0.015) = $2,030.00 MXN -> 203000 cents
    expect(convertUsdCentsToMxn(toMoneyCents(10000, 'USD'), 20.0, 150)).toBe(203000);
  });

  it('marca isSellable=false si competitorPriceCents u overrideRetailCents cae debajo del floorPriceCents', () => {
    const res = calculateSafeRetailPrice({
      supplierCostCents: toMoneyCents(500_000, 'MXN'),
      estimatedShippingCents: toMoneyCents(18_000, 'MXN'),
      paymentFeeBps: 360,
      paymentFixedFeeCents: toMoneyCents(300, 'MXN'),
      taxBps: 1600,
      rmaReserveBps: 200,
      targetMarginBps: 1500,
      minMarginBps: 800,
    });
    expect(res.isSellable).toBe(true);
    expect(res.recommendedRetailCents).toBeGreaterThanOrEqual(res.floorPriceCents);

    const belowFloor = calculateSafeRetailPrice({
      supplierCostCents: toMoneyCents(500_000, 'MXN'),
      estimatedShippingCents: toMoneyCents(18_000, 'MXN'),
      paymentFeeBps: 360,
      paymentFixedFeeCents: toMoneyCents(300, 'MXN'),
      taxBps: 1600,
      rmaReserveBps: 200,
      targetMarginBps: 1500,
      minMarginBps: 800,
      competitorPriceCents: toMoneyCents(res.floorPriceCents - 100, 'MXN'),
    });
    expect(belowFloor.isSellable).toBe(false);
  });

  it('aplica colchón de seguridad (2 normal, 3 GPUs) en normalizeSupplierOffer', async () => {
    const h = setupTestHarness();

    const lowGpuOffer = await normalizeSupplierOffer(
      {
        supplierId: 'supplier-a',
        supplierSku: 'GPU-LOW',
        mpn: 'RTX4070-12G',
        brand: 'ASUS',
        title: 'RTX 4070',
        category: 'GPU',
        imageUrls: [],
        rawCostDecimal: 9000,
        currency: 'MXN',
        warehouseStocks: [{ warehouseCode: 'CDMX', stock: 3 }],
      },
      h.gpuMaster,
      { config: h.config, htmlSanitizer: h.htmlSanitizer, urlGuard: h.urlGuard },
    );

    expect(lowGpuOffer.safetyBufferApplied).toBe(3);
    expect(lowGpuOffer.publishableStock).toBe(0);
    expect(lowGpuOffer.isSellable).toBe(false);
  });
});

describe('R-SEC-07 & R-DB-05: Sanitización XSS/SSRF y sincronización coalescida', () => {
  it('elimina scripts/handlers XSS y bloquea URLs SSRF privadas/metadata en ingesta', async () => {
    const h = setupTestHarness();

    await expect(h.urlGuard.assertSafeExternalUrl('http://127.0.0.1/secret')).rejects.toBeInstanceOf(
      SsrfBlockedError,
    );
    await expect(h.urlGuard.assertSafeExternalUrl('https://localhost/admin')).rejects.toBeInstanceOf(
      SsrfBlockedError,
    );

    const summary = await h.module.syncSupplierCatalogBatch('supplier-a', 'corr-sync-1');
    expect(summary.matchedCount).toBe(2);
    expect(summary.sellableCount).toBe(2);
    expect(summary.coalescedRealtimeEvents).toBe(2);

    const gpuOffer = await h.catalogRepo.getOfferBySupplierAndMasterProduct('supplier-a', 'mp-gpu-4070');
    expect(gpuOffer?.sanitizedDescriptionHtml).toBe('<p>GPU potente</p>');
    expect(gpuOffer?.validatedImageUrls).toEqual(['https://cdn.pctienda.mx/rtx4070.jpg']);

    // Segunda ejecución sin cambios de precio/disponibilidad: 0 eventos Realtime (R-DB-05)
    h.realtime.catalogEvents.length = 0;
    const secondRun = await h.module.syncSupplierCatalogBatch('supplier-a', 'corr-sync-2');
    expect(secondRun.changedOffersCount).toBe(0);
    expect(secondRun.coalescedRealtimeEvents).toBe(0);
    expect(h.realtime.catalogEvents).toHaveLength(0);
  });
});

describe('R-DROP-04, R-DROP-05, R-DROP-06 & Error Mortal #5: Live-check & Smart Router', () => {
  it('bloquea checkout en vivo si el proveedor sube costo sobre el margen mínimo (R-DROP-04)', async () => {
    const h = setupTestHarness();
    await h.module.syncSupplierCatalogBatch('supplier-a', 'corr-sync-1');
    // Solo dejamos supplier-a para verificar bloqueo cuando sube el costo
    h.supplierB.setStock('SUPB-GPU-4070', 0);
    await h.module.syncSupplierCatalogBatch('mock-sandbox-b', 'corr-sync-b');

    // Competidor fija precio tope ajustado y proveedor A sube costo 30% en vivo
    h.gpuMaster.competitorPriceCents = toMoneyCents(1_350_000, 'MXN');
    h.supplierA.setChaosMode('PRICE_SPIKE_ON_QUOTE', 13_500);

    const verification = await h.module.verifyLiveSupplierAvailability(
      [{ masterProductId: 'mp-gpu-4070', qty: 1 }],
      '03100',
    );
    expect(verification.allAvailable).toBe(false);
    expect(verification.items[0]?.reason).toMatch(/margen/i);
  });

  it('hace failover en live-check al proveedor B cuando el primario está lento/timeout', async () => {
    const h = setupTestHarness();
    await h.module.syncSupplierCatalogBatch('supplier-a', 'corr-sync-1');
    await h.module.syncSupplierCatalogBatch('mock-sandbox-b', 'corr-sync-2');

    h.supplierA.setChaosMode('TIMEOUT_ON_QUOTE');

    const verification = await h.module.verifyLiveSupplierAvailability(
      [{ masterProductId: 'mp-gpu-4070', qty: 1 }],
      '03100',
    );
    expect(verification.allAvailable).toBe(true);
    expect(verification.items[0]?.selectedSupplierId).toBe('mock-sandbox-b');
    expect(verification.items[0]?.failoverUsed).toBe(true);
  });

  it('rechaza armado PC incompatible (R-DROP-05) y divide orden híbrida local + dropship + taller (R-ARCH-04)', async () => {
    const h = setupTestHarness();
    await h.module.syncSupplierCatalogBatch('supplier-a', 'corr-sync-1');
    await h.module.syncSupplierCatalogBatch('mock-sandbox-b', 'corr-sync-2');

    await expect(
      h.module.planSplitFulfillmentOrders(
        'ord-bad-build',
        [
          {
            orderItemId: 'oi-1',
            masterProductId: 'mp-cpu-7600',
            skuName: 'Ryzen 5 7600',
            category: 'CPU',
            qty: 1,
            unitRetailPriceCents: toMoneyCents(450_000, 'MXN'),
            taxBps: 1600,
            buildGroupId: 'build-1',
            pcSpecs: { category: 'CPU', socket: 'AM5', tdpWatts: 65 },
          },
          {
            orderItemId: 'oi-2',
            masterProductId: 'mp-mb-1',
            skuName: 'Board B550 AM4',
            category: 'MOTHERBOARD',
            qty: 1,
            unitRetailPriceCents: toMoneyCents(250_000, 'MXN'),
            taxBps: 1600,
            buildGroupId: 'build-1',
            pcSpecs: { category: 'MOTHERBOARD', socket: 'AM4', ramType: 'DDR4' },
          },
        ],
        TEST_ADDRESS,
      ),
    ).rejects.toBeInstanceOf(IncompatibleBuildError);

    // Orden híbrida válida: 1 SSD local + 1 GPU dropship + 1 CPU dropship + 1 servicio armado
    const plan = await h.module.planSplitFulfillmentOrders(
      'ord-hybrid-1',
      [
        {
          orderItemId: 'oi-ssd',
          masterProductId: 'mp-ssd-1tb',
          skuName: 'Kingston NV2 1TB',
          category: 'STORAGE',
          qty: 1,
          unitRetailPriceCents: toMoneyCents(130_000, 'MXN'),
          taxBps: 1600,
        },
        {
          orderItemId: 'oi-gpu',
          masterProductId: 'mp-gpu-4070',
          skuName: 'ASUS RTX 4070',
          category: 'GPU',
          qty: 1,
          unitRetailPriceCents: toMoneyCents(1_350_000, 'MXN'),
          taxBps: 1600,
        },
        {
          orderItemId: 'oi-cpu',
          masterProductId: 'mp-cpu-7600',
          skuName: 'Ryzen 5 7600',
          category: 'CPU',
          qty: 1,
          unitRetailPriceCents: toMoneyCents(450_000, 'MXN'),
          taxBps: 1600,
        },
        {
          orderItemId: 'oi-svc',
          masterProductId: 'mp-svc-build',
          skuName: 'Armado y QA',
          category: 'SERVICE',
          qty: 1,
          unitRetailPriceCents: toMoneyCents(99_000, 'MXN'),
          taxBps: 1600,
          isService: true,
        },
      ],
      TEST_ADDRESS,
    );

    expect(plan.fulfillmentOrders).toHaveLength(3);
    expect(plan.fulfillmentOrders.map((f) => f.sourceType).sort()).toEqual([
      'DROPSHIP_SUPPLIER',
      'LOCAL_WAREHOUSE',
      'LOCAL_WORKSHOP',
    ]);
    const dropshipOrder = plan.fulfillmentOrders.find((f) => f.sourceType === 'DROPSHIP_SUPPLIER');
    if (!dropshipOrder) throw new Error('Expected dropshipOrder');
    // Consolidó GPU + CPU en supplier-a con 1 solo flete
    expect(dropshipOrder.supplierId).toBe('supplier-a');
    expect(dropshipOrder.items).toHaveLength(2);
    expect(plan.routingDecisions).toHaveLength(4);
  });

  it('consolida en 1 solo proveedor aunque otro tenga 1 componente ligeramente más barato para evitar 2 fletes', async () => {
    const h = setupTestHarness();
    // Supplier B tiene GPU 20 MXN (2000 cents) más barata que A, pero no tiene el CPU.
    // Como el flete por proveedor cuesta $150 MXN (15000 cents), consolidar GPU + CPU en supplier-a ahorra $130 MXN.
    h.supplierB.setCostCents('SUPB-GPU-4070', toMoneyCents(898_000, 'MXN'));
    await h.module.syncSupplierCatalogBatch('supplier-a', 'corr-1');
    await h.module.syncSupplierCatalogBatch('mock-sandbox-b', 'corr-2');

    const plan = await h.module.planSplitFulfillmentOrders(
      'ord-consolidate',
      [
        {
          orderItemId: 'oi-gpu',
          masterProductId: 'mp-gpu-4070',
          skuName: 'RTX 4070',
          category: 'GPU',
          qty: 1,
          unitRetailPriceCents: toMoneyCents(1_350_000, 'MXN'),
          taxBps: 1600,
        },
        {
          orderItemId: 'oi-cpu',
          masterProductId: 'mp-cpu-7600',
          skuName: 'Ryzen 5 7600',
          category: 'CPU',
          qty: 1,
          unitRetailPriceCents: toMoneyCents(450_000, 'MXN'),
          taxBps: 1600,
        },
      ],
      TEST_ADDRESS,
    );

    const dropshipSubOrders = plan.fulfillmentOrders.filter((f) => f.sourceType === 'DROPSHIP_SUPPLIER');
    expect(dropshipSubOrders).toHaveLength(1);
    expect(dropshipSubOrders[0]?.supplierId).toBe('supplier-a');
  });
});

describe('Hito 3 & Caos: Idempotencia, Failover, Circuit Breaker, Reembolso Parcial y Tracking/Series', () => {
  it('garantiza despacho idempotente aunque se llame 2 veces seguidas (R-OPS-01)', async () => {
    const h = setupTestHarness();
    await h.module.syncSupplierCatalogBatch('supplier-a', 'corr-1');

    const plan = await h.module.planSplitFulfillmentOrders(
      'ord-idem',
      [
        {
          orderItemId: 'oi-gpu',
          masterProductId: 'mp-gpu-4070',
          skuName: 'RTX 4070',
          category: 'GPU',
          qty: 1,
          unitRetailPriceCents: toMoneyCents(1_350_000, 'MXN'),
          taxBps: 1600,
        },
      ],
      TEST_ADDRESS,
    );
    const plannedIdem = plan.fulfillmentOrders[0];
    if (!plannedIdem) throw new Error('Expected plannedIdem');
    const fo = h.fulfillmentRepo.createFromPlannedOrder({
      id: 'fo-idem-1',
      orderId: 'ord-idem',
      planned: plannedIdem,
      shippingAddress: TEST_ADDRESS,
    });

    const first = await h.module.dispatchFulfillmentOrderToSupplier(fo.id, 'corr-idem-1');
    const second = await h.module.dispatchFulfillmentOrderToSupplier(fo.id, 'corr-idem-2');

    expect(first.outcome).toBe('SUPPLIER_ACCEPTED');
    expect(second.outcome).toBe('ALREADY_PROCESSED');
    expect(h.supplierA.getPlacedOrderCount()).toBe(1);
  });

  it('re-enruta automáticamente a proveedor B si proveedor A agota stock al ordenar y emite reembolso parcial si ambos fallan', async () => {
    const h = setupTestHarness();
    await h.module.syncSupplierCatalogBatch('supplier-a', 'corr-1');
    await h.module.syncSupplierCatalogBatch('mock-sandbox-b', 'corr-2');

    const plan = await h.module.planSplitFulfillmentOrders(
      'ord-failover',
      [
        {
          orderItemId: 'oi-gpu',
          masterProductId: 'mp-gpu-4070',
          skuName: 'RTX 4070',
          category: 'GPU',
          qty: 1,
          unitRetailPriceCents: toMoneyCents(1_350_000, 'MXN'),
          taxBps: 1600,
        },
      ],
      TEST_ADDRESS,
    );
    const plannedFailover = plan.fulfillmentOrders[0];
    if (!plannedFailover) throw new Error('Expected plannedFailover');
    const fo1 = h.fulfillmentRepo.createFromPlannedOrder({
      id: 'fo-failover-1',
      orderId: 'ord-failover',
      planned: plannedFailover,
      shippingAddress: TEST_ADDRESS,
    });

    // Primario agota stock al instante de ordenar -> failover automático a mock-sandbox-b
    h.supplierA.setChaosMode('OUT_OF_STOCK_ON_ORDER');
    const failoverRes = await h.module.dispatchFulfillmentOrderToSupplier(fo1.id, 'corr-failover');
    expect(failoverRes.outcome).toBe('REROUTED_AND_ACCEPTED');
    expect(failoverRes.supplierId).toBe('mock-sandbox-b');

    // Ahora ambos agotan stock -> debe emitir reembolso parcial exacto al centavo y publicar SUBORDER_FAILED_REFUND
    const fo2 = h.fulfillmentRepo.createFromPlannedOrder({
      id: 'fo-refund-2',
      orderId: 'ord-refund',
      planned: plannedFailover,
      shippingAddress: TEST_ADDRESS,
    });
    h.supplierB.setChaosMode('OUT_OF_STOCK_ON_ORDER');

    const refundRes = await h.module.dispatchFulfillmentOrderToSupplier(fo2.id, 'corr-refund');
    expect(refundRes.outcome).toBe('PARTIAL_REFUND_TRIGGERED');
    expect(h.paymentRefund.refunds).toHaveLength(1);
    expect(h.outbox.events.some((e) => e.topic === 'SUBORDER_FAILED_REFUND')).toBe(true);
  });

  it('maneja modo AUTH_THEN_CAPTURE con CT-Connect: pre-orden, captura pago, confirmar y adjuntar guía PDF', async () => {
    const h = setupTestHarness();
    const ctCalls: string[] = [];
    const ctAdapter = new CtConnectAdapter({
      config: loadCtConfig({
        CT_BASE_URL: 'http://sandbox.ctonline.mx',
        CT_EMAIL: 'dev@pctienda.mx',
        CT_CLIENTE: 'HMO0000',
        CT_RFC: 'XAXX010101000',
      }),
      cache: h.cache,
      catalogRepo: h.catalogRepo,
      fetcher: async (input) => {
        const path = new URL(String(input)).pathname;
        ctCalls.push(path);
        if (path === '/cliente/token') {
          return new Response(JSON.stringify({ token: 'ct-jwt', time: '2026-12-01T00:00:00Z' }), { status: 200 });
        }
        if (path === '/pedido/listar') {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        if (path === '/existencia/detalle/CT-GPU-1/03A') {
          return new Response(
            JSON.stringify([
              {
                precio: 9000,
                moneda: 'MXN',
                tipoCambio: 20.0,
                existencia: 8,
                promocion: {},
                codigoSAT: '43211500',
              },
            ]),
            { status: 200 },
          );
        }
        if (path === '/pedido') {
          return new Response(
            JSON.stringify({
              idPedido: 101,
              almacen: '03A',
              tipoPago: '99',
              envio: [
                {
                  nombre: 'Carlos Méndez',
                  direccion: 'Av. Insurgentes Sur',
                  entreCalles: ' ',
                  noExterior: '1234',
                  noInterior: '',
                  colonia: 'Del Valle',
                  estado: 'CDMX',
                  ciudad: 'Ciudad de México',
                  codigoPostal: '03100',
                  telefono: '5544332211',
                },
              ],
              producto: [{ cantidad: 1, clave: 'CT-GPU-1', precio: 9000, moneda: 'MXN' }],
              respuestaCT: {
                pedidoWeb: 'W03-000500',
                tipoDeCambio: 20.0,
                estatus: 'Pendiente',
                errores: [],
              },
            }),
            { status: 200 },
          );
        }
        if (path === '/pedido/confirmar' || path === '/pedido/guias') {
          return new Response(
            JSON.stringify({ okCode: '2000', okMessage: 'Ok', okReference: 'Procesado' }),
            { status: 200 },
          );
        }
        return new Response('{}', { status: 404 });
      },
    });

    const ctHarness = createDropshippingModule({
      adapters: [ctAdapter],
      shippingCarrier: new MockShippingCarrierAdapter(),
      catalogRepo: h.catalogRepo,
      fulfillmentRepo: h.fulfillmentRepo,
      cache: h.cache,
      paymentRefund: h.paymentRefund,
      outbox: h.outbox,
      realtime: h.realtime,
      killSwitch: h.killSwitch,
      htmlSanitizer: h.htmlSanitizer,
      urlGuard: h.urlGuard,
      config: h.config,
      logger: h.logger,
    });

    const fo = h.fulfillmentRepo.createFromPlannedOrder({
      id: 'fo-ct-auth',
      orderId: 'ord-ct-auth',
      paymentMode: 'AUTH_THEN_CAPTURE',
      shippingAddress: TEST_ADDRESS,
      planned: {
        fulfillmentKey: 'ord-ct-auth:ct-online:03A',
        sourceType: 'DROPSHIP_SUPPLIER',
        supplierId: 'ct-online',
        warehouseCode: '03A',
        initialStatus: 'QUEUED_FOR_SUPPLIER',
        shippingCostCents: toMoneyCents(18000, 'MXN'),
        items: [
          {
            orderItemId: 'oi-1',
            masterProductId: 'mp-gpu-4070',
            skuName: 'RTX 4070',
            qty: 1,
            supplierSku: 'CT-GPU-1',
            unitCostCents: toMoneyCents(900_000, 'MXN'),
            unitRetailPriceCents: toMoneyCents(1_350_000, 'MXN'),
            taxCents: toMoneyCents(186_207, 'MXN'),
            originalCurrency: 'MXN',
            exchangeRateUsed: null,
            codigoSat: '43211500',
            routingSnapshot: {
              masterProductId: 'mp-gpu-4070',
              chosenSourceType: 'DROPSHIP_SUPPLIER',
              chosenSupplierId: 'ct-online',
              chosenWarehouseCode: '03A',
              landedCostCents: toMoneyCents(918_000, 'MXN'),
              estimatedShippingShareCents: toMoneyCents(18000, 'MXN'),
              slaScore: 95,
              rmaRiskBps: 150,
              candidatesEvaluated: [],
              decidedAtIso: new Date().toISOString(),
            },
          },
        ],
      },
    });

    const dispatchRes = await ctHarness.dispatchFulfillmentOrderToSupplier(fo.id, 'corr-ct-auth');
    expect(dispatchRes.outcome).toBe('SUPPLIER_ACCEPTED');
    expect(h.paymentRefund.capturedOrders).toEqual(['ord-ct-auth']);
    expect(ctCalls).toContain('/pedido');
    expect(ctCalls).toContain('/pedido/confirmar');
    expect(ctCalls).toContain('/pedido/guias');
    expect((await h.fulfillmentRepo.getFulfillmentOrderById(fo.id))?.trackingNumber).toMatch(/^GUIA-/);
  });

  it('sincroniza tracking, dispara REPAIR_PARTS_ARRIVED al llegar refacción de taller y respeta kill-switch', async () => {
    const h = setupTestHarness();
    await h.module.syncSupplierCatalogBatch('supplier-a', 'corr-1');

    const plan = await h.module.planSplitFulfillmentOrders(
      'ord-repair-part',
      [
        {
          orderItemId: 'oi-cpu',
          masterProductId: 'mp-cpu-7600',
          skuName: 'Ryzen 5 7600',
          category: 'CPU',
          qty: 1,
          unitRetailPriceCents: toMoneyCents(450_000, 'MXN'),
          taxBps: 1600,
        },
      ],
      TEST_ADDRESS,
    );

    const plannedRepair = plan.fulfillmentOrders[0];
    if (!plannedRepair) throw new Error('Expected plannedRepair');
    const fo = h.fulfillmentRepo.createFromPlannedOrder({
      id: 'fo-repair-1',
      orderId: 'ord-repair-part',
      linkedRepairTicketId: 'ticket-rep-99',
      planned: plannedRepair,
      shippingAddress: TEST_ADDRESS,
    });

    const dispatched = await h.module.dispatchFulfillmentOrderToSupplier(fo.id, 'corr-rep-1');
    expect(dispatched.supplierOrderId).toBeTruthy();
    if (!dispatched.supplierOrderId) throw new Error('Expected supplierOrderId');

    h.supplierA.advanceOrderStatus(dispatched.supplierOrderId, 'DELIVERED', 'TRK-DELIV-99');
    const trackStats = await h.module.syncActiveShipmentsTracking(50);
    expect(trackStats.updatedCount).toBe(1);
    expect(trackStats.deliveredCount).toBe(1);
    expect(
      h.outbox.events.some(
        (e) => e.topic === 'REPAIR_PARTS_ARRIVED' && e.payload.repairTicketId === 'ticket-rep-99',
      ),
    ).toBe(true);

    // R-OPS-03: Kill-switch bloquea despacho inmediatamente
    h.killSwitch.dropshippingEnabled = false;
    const foBlocked = h.fulfillmentRepo.createFromPlannedOrder({
      id: 'fo-kill',
      orderId: 'ord-kill',
      planned: plannedRepair,
      shippingAddress: TEST_ADDRESS,
    });
    await expect(
      h.module.dispatchFulfillmentOrderToSupplier(foBlocked.id, 'corr-kill'),
    ).rejects.toBeInstanceOf(KillSwitchActiveError);
  });

  it('abre circuit breaker tras umbral >15% de fallos y se recupera vía HALF_OPEN', async () => {
    let nowMs = 1_000_000;
    const cache = new InMemoryDistributedCache();
    const outbox = new InMemoryOutboxPublisher();
    const breaker = new DropshipCircuitBreaker(cache, outbox, undefined, {
      errorThresholdBps: 1500,
      windowMinutes: 30,
      cooldownSeconds: 60,
      minSamplesBeforeTrip: 5,
      consecutiveFailuresToTrip: 3,
      now: () => nowMs,
    });

    await breaker.recordSuccess('supplier-x');
    await breaker.recordSuccess('supplier-x');
    await breaker.recordSuccess('supplier-x');
    await breaker.recordSuccess('supplier-x');
    // 5ta llamada falla -> 1/5 = 20% > 15% -> OPEN
    const state = await breaker.recordFailure('supplier-x', 'Timeout');
    expect(state).toBe('OPEN');
    expect(await breaker.isCallAllowed('supplier-x')).toBe(false);
    expect(outbox.events.some((e) => e.topic === 'SUPPLIER_CIRCUIT_OPENED')).toBe(true);

    // Avanza cooldown 61s -> HALF_OPEN -> permite prueba y cierra al tener éxito
    nowMs += 61_000;
    expect((await breaker.getHealthSnapshot('supplier-x')).state).toBe('HALF_OPEN');
    expect(await breaker.isCallAllowed('supplier-x')).toBe(true);
    await breaker.recordSuccess('supplier-x');
    expect((await breaker.getHealthSnapshot('supplier-x')).state).toBe('CLOSED');
  });

  it('programa reintento con backoff+jitter ante error 503 transitorio y mapea tracking CT', async () => {
    const h = setupTestHarness();
    await h.module.syncSupplierCatalogBatch('supplier-a', 'corr-1');

    const plan = await h.module.planSplitFulfillmentOrders(
      'ord-retry-503',
      [
        {
          orderItemId: 'oi-cpu',
          masterProductId: 'mp-cpu-7600',
          skuName: 'Ryzen 5 7600',
          category: 'CPU',
          qty: 1,
          unitRetailPriceCents: toMoneyCents(450_000, 'MXN'),
          taxBps: 1600,
        },
      ],
      TEST_ADDRESS,
    );
    const plannedRetry = plan.fulfillmentOrders[0];
    if (!plannedRetry) throw new Error('Expected plannedRetry');
    const fo = h.fulfillmentRepo.createFromPlannedOrder({
      id: 'fo-retry-503',
      orderId: 'ord-retry-503',
      planned: plannedRetry,
      shippingAddress: TEST_ADDRESS,
    });

    h.supplierA.setChaosMode('HTTP_503_ON_ORDER');
    const retryRes = await h.module.dispatchFulfillmentOrderToSupplier(fo.id, 'corr-503');
    expect(retryRes.outcome).toBe('RETRY_SCHEDULED');
    const retryEvent = h.outbox.events.find((e) => e.topic === 'FULFILLMENT_RETRY_DISPATCH');
    expect(retryEvent).toBeDefined();
    expect(retryEvent?.delaySeconds).toBeGreaterThanOrEqual(30);

    const ctAdapter = new CtConnectAdapter({
      config: loadCtConfig({
        CT_BASE_URL: 'http://sandbox.ctonline.mx',
        CT_EMAIL: 'dev@pctienda.mx',
        CT_CLIENTE: 'HMO0000',
        CT_RFC: 'XAXX010101000',
      }),
      cache: h.cache,
      fetcher: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === '/cliente/token') {
          return new Response(JSON.stringify({ token: 'jwt', time: '2026-12-01T00:00:00Z' }), { status: 200 });
        }
        if (path === '/pedido/estatus/W01-SERIAL-1') {
          return new Response(
            JSON.stringify([{ status: 'Entregado', folio: 'W01-SERIAL-1', uuid: 'uuid-cfdi-1' }]),
            { status: 200 },
          );
        }
        return new Response('{}', { status: 404 });
      },
    });

    const ctTrack = await ctAdapter.fetchOrderTracking('W01-SERIAL-1');
    expect(ctTrack.status).toBe('DELIVERED');
    expect(ctTrack.cfdiUuid).toBe('uuid-cfdi-1');
  });
});
