import { describe, expect, it } from 'vitest';
import {
  DefaultSsrfUrlGuard,
  DefaultStrictHtmlSanitizer,
  InMemoryDistributedCache,
  InMemoryDropshipCatalogRepository,
  InMemoryFulfillmentRepository,
  InMemoryKillSwitch,
  InMemoryOutboxPublisher,
  InMemoryPaymentRefundPort,
  InMemoryRealtimeSignal,
  InMemoryScopedLogger,
  IncompatibleBuildError,
  KillSwitchActiveError,
  MockSandboxAdapter,
  MockShippingCarrierAdapter,
  createDropshippingModule,
  loadDropshippingBusinessConfig,
  normalizeSupplierOffer,
  toMoneyCents,
  type AddressDTO,
} from '../index.js';

const CUSTOMER_ADDRESS: AddressDTO = {
  recipientName: 'Luis García',
  street: 'Blvd. Kino',
  crossStreets: 'Calle 1',
  exteriorNumber: '420',
  interiorNumber: '2B',
  neighborhood: 'Pitic',
  state: 'Sonora',
  city: 'Hermosillo',
  postalCode: '83000',
  phone: '6621234567',
};

async function buildTestHarness() {
  const config = loadDropshippingBusinessConfig();
  const cache = new InMemoryDistributedCache();
  const catalogRepo = new InMemoryDropshipCatalogRepository();
  const fulfillmentRepo = new InMemoryFulfillmentRepository();
  const paymentRefund = new InMemoryPaymentRefundPort(fulfillmentRepo);
  const outbox = new InMemoryOutboxPublisher();
  const realtime = new InMemoryRealtimeSignal();
  const killSwitch = new InMemoryKillSwitch();
  const logger = new InMemoryScopedLogger();
  const htmlSanitizer = new DefaultStrictHtmlSanitizer();
  const urlGuard = new DefaultSsrfUrlGuard();

  const supplierA = new MockSandboxAdapter({
    supplierId: 'supplier-a',
    displayName: 'Proveedor Primario A',
    seedItems: [
      {
        supplierSku: 'SUPA-CPU-7600',
        mpn: '100-100001015BOX',
        brand: 'AMD',
        title: 'Ryzen 5 7600',
        category: 'CPU',
        costCentsMxn: toMoneyCents(350_000, 'MXN'),
        stock: 10,
        warehouseCode: 'A-MTY',
      },
      {
        supplierSku: 'SUPA-RAM-32G',
        mpn: 'CMK32GX5M2B6000',
        brand: 'CORSAIR',
        title: 'Corsair 32GB DDR5',
        category: 'RAM',
        costCentsMxn: toMoneyCents(200_000, 'MXN'),
        stock: 10,
        warehouseCode: 'A-MTY',
      },
    ],
  });

  const supplierB = new MockSandboxAdapter({
    supplierId: 'supplier-b',
    displayName: 'Proveedor Respaldo B',
    seedItems: [
      {
        supplierSku: 'SUPB-CPU-7600',
        mpn: '100-100001015BOX',
        brand: 'AMD',
        title: 'Ryzen 5 7600',
        category: 'CPU',
        costCentsMxn: toMoneyCents(365_000, 'MXN'),
        stock: 8,
        warehouseCode: 'B-CDMX',
      },
    ],
  });

  catalogRepo.seedSupplierProfile({
    supplierId: 'supplier-a',
    priorityRank: 1,
    slaScore: 95,
    rmaRiskBps: 150,
    estimatedShippingCents: toMoneyCents(15_000, 'MXN'),
    isActive: true,
  });
  catalogRepo.seedSupplierProfile({
    supplierId: 'supplier-b',
    priorityRank: 2,
    slaScore: 90,
    rmaRiskBps: 200,
    estimatedShippingCents: toMoneyCents(16_000, 'MXN'),
    isActive: true,
  });

  const mpLocalCase = {
    id: 'mp-case-local',
    mpn: 'CASE-FLOW-01',
    brandNormalized: 'NZXT',
    upc: null,
    ean: null,
    name: 'Gabinete Local ATX',
    category: 'CASE',
    isHighRiskCategory: false,
  };

  const mpCpu = {
    id: 'mp-cpu-7600',
    mpn: '100-100001015BOX',
    brandNormalized: 'AMD',
    upc: null,
    ean: null,
    name: 'AMD Ryzen 5 7600',
    category: 'CPU',
    isHighRiskCategory: false,
  };

  const mpAssembly = {
    id: 'mp-svc-assembly',
    mpn: 'SVC-ARMADO',
    brandNormalized: 'TIENDA',
    upc: null,
    ean: null,
    name: 'Servicio Armado Profesional + QA',
    category: 'LOCAL_SERVICE',
    isHighRiskCategory: false,
  };

  catalogRepo.seedMasterProduct(mpLocalCase);
  catalogRepo.seedMasterProduct(mpCpu);
  catalogRepo.seedMasterProduct(mpAssembly);
  catalogRepo.seedLocalStock('mp-case-local', 5, toMoneyCents(120_000, 'MXN'));

  const mod = createDropshippingModule({
    adapters: [supplierA, supplierB],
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

  await mod.syncSupplierCatalogBatch('supplier-a', 'seed-a');
  await mod.syncSupplierCatalogBatch('supplier-b', 'seed-b');

  return {
    config,
    cache,
    catalogRepo,
    fulfillmentRepo,
    paymentRefund,
    outbox,
    realtime,
    killSwitch,
    supplierA,
    supplierB,
    mod,
    htmlSanitizer,
    urlGuard,
  };
}

describe('Hito de Integración 3: Smart Router, Failover, Idempotencia y Reembolso Parcial', () => {
  it('divide orden mixta (1 pieza local + 1 pieza proveedor + 1 servicio armado), despacha, re-enruta y reembolsa parcialmente', async () => {
    const h = await buildTestHarness();

    // 1. Verificar live-check pre-checkout (R-DROP-04)
    const liveCheck = await h.mod.verifyLiveSupplierAvailability(
      [{ masterProductId: 'mp-cpu-7600', qty: 1 }],
      CUSTOMER_ADDRESS.postalCode,
    );
    expect(liveCheck.allAvailable).toBe(true);
    expect(liveCheck.items[0]?.selectedSupplierId).toBe('supplier-a');

    // 2. Planificar orden mixta: 1 local + 1 dropship + 1 servicio armado (Hito 3)
    const plan = await h.mod.planSplitFulfillmentOrders(
      'ord-mix-1',
      [
        {
          orderItemId: 'oi-1',
          masterProductId: 'mp-case-local',
          skuName: 'Gabinete Local ATX',
          category: 'CASE',
          qty: 1,
          unitRetailPriceCents: toMoneyCents(199_900, 'MXN'),
          taxBps: 1600,
          isService: false,
          buildGroupId: 'build-1',
          pcSpecs: {
            category: 'CASE',
            supportedFormFactors: ['ATX'],
            maxGpuLengthMm: 350,
          },
        },
        {
          orderItemId: 'oi-2',
          masterProductId: 'mp-cpu-7600',
          skuName: 'AMD Ryzen 5 7600',
          category: 'CPU',
          qty: 1,
          unitRetailPriceCents: toMoneyCents(520_000, 'MXN'),
          taxBps: 1600,
          isService: false,
          buildGroupId: 'build-1',
          pcSpecs: { category: 'CPU', socket: 'AM5', tdpWatts: 65 },
        },
        {
          orderItemId: 'oi-3',
          masterProductId: 'mp-svc-assembly',
          skuName: 'Servicio Armado PC',
          category: 'LOCAL_SERVICE',
          qty: 1,
          unitRetailPriceCents: toMoneyCents(65_000, 'MXN'),
          taxBps: 1600,
          isService: true,
          buildGroupId: 'build-1',
        },
      ],
      CUSTOMER_ADDRESS,
    );

    expect(plan.fulfillmentOrders).toHaveLength(3);
    const localFo = plan.fulfillmentOrders.find((f) => f.sourceType === 'LOCAL_WAREHOUSE');
    const workshopFo = plan.fulfillmentOrders.find((f) => f.sourceType === 'LOCAL_WORKSHOP');
    const dropshipFo = plan.fulfillmentOrders.find((f) => f.sourceType === 'DROPSHIP_SUPPLIER');

    expect(localFo?.initialStatus).toBe('PICKING_LOCAL');
    expect(workshopFo?.initialStatus).toBe('WAITING_BUILD_BENCH');
    expect(dropshipFo?.supplierId).toBe('supplier-a');
    if (!dropshipFo) throw new Error('Expected dropshipFo');

    // 3A. Escenario Feliz + AUTH_THEN_CAPTURE
    const foHappy = h.fulfillmentRepo.createFromPlannedOrder({
      id: 'fo-happy',
      orderId: 'ord-mix-1',
      planned: dropshipFo,
      shippingAddress: CUSTOMER_ADDRESS,
      paymentMode: 'AUTH_THEN_CAPTURE',
    });

    const happyRes = await h.mod.dispatchFulfillmentOrderToSupplier(foHappy.id, 'corr-happy');
    expect(happyRes.outcome).toBe('SUPPLIER_ACCEPTED');
    expect(h.paymentRefund.capturedOrders).toContain('ord-mix-1');

    // Idempotencia: 5 reintentos paralelos NO crean nuevas órdenes en proveedor A
    const parallelDupes = await Promise.all(
      Array.from({ length: 5 }, () =>
        h.mod.dispatchFulfillmentOrderToSupplier(foHappy.id, 'corr-dupe'),
      ),
    );
    expect(parallelDupes.every((r) => r.outcome === 'ALREADY_PROCESSED')).toBe(true);
    expect(h.supplierA.getPlacedOrderCount()).toBe(1);

    // 3B. Escenario Failover: Proveedor A agota stock en vivo -> re-enruta a Proveedor B
    h.supplierA.setChaosMode('OUT_OF_STOCK_ON_ORDER');
    const foFailover = h.fulfillmentRepo.createFromPlannedOrder({
      id: 'fo-failover',
      orderId: 'ord-mix-2',
      planned: dropshipFo,
      shippingAddress: CUSTOMER_ADDRESS,
    });
    const rerouteRes = await h.mod.dispatchFulfillmentOrderToSupplier(foFailover.id, 'corr-failover');
    expect(rerouteRes.outcome).toBe('REROUTED_AND_ACCEPTED');
    expect(rerouteRes.supplierId).toBe('supplier-b');
    expect(h.supplierB.getPlacedOrderCount()).toBe(1);

    // Verifica R-DROP-07: snapshot congelado refleja costo real de supplier-b (365_000)
    const updatedFoFailover = await h.fulfillmentRepo.getFulfillmentOrderById('fo-failover');
    expect(updatedFoFailover?.items[0]?.unitCostCents).toBe(365_000);

    // 3C. Escenario Ambos Agotan Stock -> Reembolso Parcial Automático
    h.supplierB.setChaosMode('OUT_OF_STOCK_ON_ORDER');
    const foRefund = h.fulfillmentRepo.createFromPlannedOrder({
      id: 'fo-refund',
      orderId: 'ord-mix-3',
      planned: dropshipFo,
      shippingAddress: CUSTOMER_ADDRESS,
    });
    const refundRes = await h.mod.dispatchFulfillmentOrderToSupplier(foRefund.id, 'corr-refund');
    expect(refundRes.outcome).toBe('PARTIAL_REFUND_TRIGGERED');
    expect(refundRes.refundId).toBeTruthy();
    expect(h.paymentRefund.refunds).toHaveLength(1);
    expect(h.outbox.events.some((e) => e.topic === 'SUBORDER_FAILED_REFUND')).toBe(true);

    // 3D. Tracking Sync actualiza orden en tránsito / entregada
    if (happyRes.supplierOrderId) {
      h.supplierA.advanceOrderStatus(happyRes.supplierOrderId, 'DELIVERED', 'EST-998877');
    }
    const trackingStats = await h.mod.syncActiveShipmentsTracking(20);
    expect(trackingStats.updatedCount).toBeGreaterThanOrEqual(1);
    expect(trackingStats.deliveredCount).toBeGreaterThanOrEqual(1);
  });

  it('R-DROP-05: bloquea orden mixta de PC Builder con socket o PSU incompatible', async () => {
    const h = await buildTestHarness();
    await expect(
      h.mod.planSplitFulfillmentOrders(
        'ord-bad-pc',
        [
          {
            orderItemId: 'oi-cpu',
            masterProductId: 'mp-cpu-7600',
            skuName: 'Ryzen 5 7600 (AM5)',
            category: 'CPU',
            qty: 1,
            unitRetailPriceCents: toMoneyCents(520_000, 'MXN'),
            taxBps: 1600,
            isService: false,
            buildGroupId: 'bad-build',
            pcSpecs: { category: 'CPU', socket: 'AM5', tdpWatts: 65 },
          },
          {
            orderItemId: 'oi-mobo',
            masterProductId: 'mp-mobo-am4',
            skuName: 'Board B550 (AM4)',
            category: 'MOTHERBOARD',
            qty: 1,
            unitRetailPriceCents: toMoneyCents(280_000, 'MXN'),
            taxBps: 1600,
            isService: false,
            buildGroupId: 'bad-build',
            pcSpecs: { category: 'MOTHERBOARD', socket: 'AM4', formFactor: 'ATX' },
          },
        ],
        CUSTOMER_ADDRESS,
      ),
    ).rejects.toThrow(IncompatibleBuildError);
  });

  it('R-DROP-04 y R-OPS-03: bloquea checkout si proveedor sube precio rompiendo margen y respeta kill-switch', async () => {
    const h = await buildTestHarness();
    // Subida súbita de costo +80% que rompe el margen contra competitorPrice o precio
    const master = await h.catalogRepo.getMasterProductById('mp-cpu-7600');
    if (master) {
      master.competitorPriceCents = toMoneyCents(550_000, 'MXN');
    }
    h.supplierA.setChaosMode('PRICE_SPIKE_ON_QUOTE', 18_000);
    h.supplierB.setChaosMode('PRICE_SPIKE_ON_QUOTE', 18_000);

    // Invalidar caché live-check si hubiese
    await h.cache.del('dropship:live:supplier-a:SUPA-CPU-7600:83000');

    const check = await h.mod.verifyLiveSupplierAvailability(
      [{ masterProductId: 'mp-cpu-7600', qty: 1 }],
      '83000',
    );
    expect(check.allAvailable).toBe(false);
    expect(check.items[0]?.reason).toContain('piso de margen');

    // Kill-switch bloquea despacho inmediatamente
    h.killSwitch.dropshippingEnabled = false;
    const dummyFo = h.fulfillmentRepo.createFromPlannedOrder({
      id: 'fo-ks',
      orderId: 'ord-ks',
      planned: {
        fulfillmentKey: 'ks',
        sourceType: 'DROPSHIP_SUPPLIER',
        supplierId: 'supplier-a',
        warehouseCode: 'A-MTY',
        initialStatus: 'QUEUED_FOR_SUPPLIER',
        shippingCostCents: toMoneyCents(15_000, 'MXN'),
        items: [],
      },
      shippingAddress: CUSTOMER_ADDRESS,
    });
    await expect(
      h.mod.dispatchFulfillmentOrderToSupplier(dummyFo.id, 'corr-ks'),
    ).rejects.toThrow(KillSwitchActiveError);
  });

  it('consolida ítems en 1 proveedor cuando ahorra doble flete (Error Mortal #5)', async () => {
    const h = await buildTestHarness();
    // Agregamos RAM también en supplier-b un poco más barata (196_000 vs 200_000),
    // pero CPU solo en supplier-a y supplier-b cuesta 365_000 vs 350_000 -> consolidar en A ahorra flete (15_000 vs 15_000+16_000)
    const mpRam = {
      id: 'mp-ram-32g',
      mpn: 'CMK32GX5M2B6000',
      brandNormalized: 'CORSAIR',
      upc: null,
      ean: null,
      name: 'Corsair Vengeance 32GB DDR5',
      category: 'RAM',
      isHighRiskCategory: false,
    };
    h.catalogRepo.seedMasterProduct(mpRam);
    const offerRamA = await normalizeSupplierOffer(
      {
        supplierId: 'supplier-a',
        supplierSku: 'SUPA-RAM-32G',
        mpn: 'CMK32GX5M2B6000',
        brand: 'CORSAIR',
        title: 'RAM',
        category: 'RAM',
        imageUrls: [],
        rawCostDecimal: 2000,
        currency: 'MXN',
        warehouseStocks: [{ warehouseCode: 'A-MTY', stock: 10 }],
      },
      mpRam,
      { config: h.config, htmlSanitizer: h.htmlSanitizer, urlGuard: h.urlGuard },
    );
    const offerRamB = await normalizeSupplierOffer(
      {
        supplierId: 'supplier-b',
        supplierSku: 'SUPB-RAM-32G',
        mpn: 'CMK32GX5M2B6000',
        brand: 'CORSAIR',
        title: 'RAM',
        category: 'RAM',
        imageUrls: [],
        rawCostDecimal: 1960,
        currency: 'MXN',
        warehouseStocks: [{ warehouseCode: 'B-CDMX', stock: 10 }],
      },
      mpRam,
      { config: h.config, htmlSanitizer: h.htmlSanitizer, urlGuard: h.urlGuard },
    );
    await h.catalogRepo.upsertNormalizedOffers([offerRamA, offerRamB]);

    const plan = await h.mod.planSplitFulfillmentOrders(
      'ord-consolidate',
      [
        {
          orderItemId: 'oi-c1',
          masterProductId: 'mp-cpu-7600',
          skuName: 'Ryzen 5 7600',
          category: 'CPU',
          qty: 1,
          unitRetailPriceCents: toMoneyCents(520_000, 'MXN'),
          taxBps: 1600,
          isService: false,
        },
        {
          orderItemId: 'oi-c2',
          masterProductId: 'mp-ram-32g',
          skuName: 'RAM 32GB DDR5',
          category: 'RAM',
          qty: 1,
          unitRetailPriceCents: toMoneyCents(320_000, 'MXN'),
          taxBps: 1600,
          isService: false,
        },
      ],
      CUSTOMER_ADDRESS,
    );

    // Debe consolidar ambas líneas en supplier-a (1 solo envío de 150 MXN en lugar de pagar 150 + 160)
    expect(plan.fulfillmentOrders).toHaveLength(1);
    expect(plan.fulfillmentOrders[0]?.supplierId).toBe('supplier-a');
    expect(plan.fulfillmentOrders[0]?.items).toHaveLength(2);
  });
});
