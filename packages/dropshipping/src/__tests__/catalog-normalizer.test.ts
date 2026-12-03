import { describe, expect, it } from 'vitest';
import {
  CatalogSyncService,
  DefaultSsrfUrlGuard,
  DefaultStrictHtmlSanitizer,
  InMemoryDropshipCatalogRepository,
  InMemoryKillSwitch,
  InMemoryRealtimeSignal,
  MockSandboxAdapter,
  SsrfBlockedError,
  calculateSafeRetailPrice,
  loadDropshippingBusinessConfig,
  normalizeSupplierOffer,
  toMoneyCents,
} from '../index.js';

describe('Normalización de Catálogo, Seguridad SSRF/XSS y Anti-Thundering Herd', () => {
  it('R-DROP-02: bloquea venta bajo floorPriceCents cuando el competidor o margen no da piso', () => {
    const safe = calculateSafeRetailPrice({
      supplierCostCents: toMoneyCents(100_000, 'MXN'), // $1,000 MXN
      estimatedShippingCents: toMoneyCents(15_000, 'MXN'), // $150 MXN
      paymentFeeBps: 360,
      paymentFixedFeeCents: toMoneyCents(300, 'MXN'),
      taxBps: 1600,
      rmaReserveBps: 200,
      targetMarginBps: 1500,
      minMarginBps: 800,
    });
    expect(safe.isSellable).toBe(true);
    expect(safe.recommendedRetailCents).toBeGreaterThanOrEqual(safe.floorPriceCents);

    // Competidor vendiendo a pérdida debajo del piso -> isSellable = false
    const dumped = calculateSafeRetailPrice({
      supplierCostCents: toMoneyCents(100_000, 'MXN'),
      estimatedShippingCents: toMoneyCents(15_000, 'MXN'),
      paymentFeeBps: 360,
      paymentFixedFeeCents: toMoneyCents(300, 'MXN'),
      taxBps: 1600,
      rmaReserveBps: 200,
      targetMarginBps: 1500,
      minMarginBps: 800,
      competitorPriceCents: toMoneyCents(110_000, 'MXN'),
    });
    expect(dumped.recommendedRetailCents).toBeLessThan(dumped.floorPriceCents);
    expect(dumped.isSellable).toBe(false);
  });

  it('R-DROP-03 y R-SEC-07: aplica colchón de stock (2 general / 3 GPU), sanitiza XSS y bloquea URLs SSRF', async () => {
    const config = loadDropshippingBusinessConfig();
    const htmlSanitizer = new DefaultStrictHtmlSanitizer();
    const urlGuard = new DefaultSsrfUrlGuard({
      resolver: async (hostname) => {
        if (hostname === 'evil-dns.example.com') {
          return [{ address: '192.168.1.50', family: 4 }];
        }
        return [{ address: '93.184.216.34', family: 4 }];
      },
    });

    // Verifica SSRF guard directo
    await expect(
      urlGuard.assertSafeExternalUrl('http://169.254.169.254/latest/meta-data/'),
    ).rejects.toThrow(SsrfBlockedError);
    await expect(urlGuard.assertSafeExternalUrl('https://127.0.0.1/admin')).rejects.toThrow(
      SsrfBlockedError,
    );
    await expect(urlGuard.assertSafeExternalUrl('https://evil-dns.example.com/a.jpg')).rejects.toThrow(
      SsrfBlockedError,
    );

    const normalizedGpu = await normalizeSupplierOffer(
      {
        supplierId: 'mock-b',
        supplierSku: 'SUP-RTX4070',
        mpn: 'RTX4070-VENTUS',
        brand: 'MSI',
        title: 'Título diferente del proveedor',
        descriptionHtml:
          '<p>GPU Gamer</p><script>alert("xss")</script><img src=x onerror="steal()"><iframe src="evil"></iframe><b>12GB</b>',
        category: 'GPU',
        imageUrls: [
          'https://cdn.example.com/rtx4070.jpg',
          'http://169.254.169.254/latest/meta-data',
          'https://10.0.0.5/internal.png',
        ],
        rawCostDecimal: 11000,
        currency: 'MXN',
        warehouseStocks: [{ warehouseCode: 'CDMX', stock: 3 }], // GPU buffer=3 => publishable=0
        isHighRiskCategory: true,
      },
      {
        id: 'mp-gpu-1',
        mpn: 'RTX4070-VENTUS',
        brandNormalized: 'MSI',
        upc: null,
        ean: null,
        name: 'MSI RTX 4070 Ventus',
        category: 'GPU',
        isHighRiskCategory: true,
      },
      { config, htmlSanitizer, urlGuard },
    );

    expect(normalizedGpu.sanitizedDescriptionHtml).toBe('<p>GPU Gamer</p><b>12GB</b>');
    expect(normalizedGpu.sanitizedDescriptionHtml).not.toContain('script');
    expect(normalizedGpu.sanitizedDescriptionHtml).not.toContain('onerror');
    expect(normalizedGpu.validatedImageUrls).toEqual(['https://cdn.example.com/rtx4070.jpg']);
    expect(normalizedGpu.safetyBufferApplied).toBe(3);
    expect(normalizedGpu.publishableStock).toBe(0);
    expect(normalizedGpu.isSellable).toBe(false);
  });

  it('R-DROP-01 y R-DB-05: cruza por MPN/UPC y emite Realtime solo cuando hay cambios reales', async () => {
    const repo = new InMemoryDropshipCatalogRepository();
    repo.seedMasterProduct({
      id: 'mp-ssd-1',
      mpn: 'MZ-V9P1T0B',
      brandNormalized: 'SAMSUNG',
      upc: '887276695129',
      ean: null,
      name: 'Samsung 990 Pro 1TB',
      category: 'STORAGE',
      isHighRiskCategory: false,
    });

    const adapter = new MockSandboxAdapter({
      supplierId: 'mock-a',
      seedItems: [
        {
          supplierSku: 'CT-SSD-990',
          mpn: 'MZ-V9P1T0B',
          brand: 'Samsung',
          title: 'Nombre distinto en mayorista',
          category: 'STORAGE',
          costCentsMxn: toMoneyCents(190000, 'MXN'),
          stock: 10,
        },
        {
          supplierSku: 'NO-MATCH',
          mpn: 'UNKNOWN-999',
          brand: 'Unknown',
          title: 'Sin match en catálogo maestro',
          category: 'OTHER',
          costCentsMxn: toMoneyCents(50000, 'MXN'),
          stock: 20,
        },
      ],
    });

    const realtime = new InMemoryRealtimeSignal();
    const syncService = new CatalogSyncService({
      adapters: new Map([['mock-a', adapter]]),
      catalogRepo: repo,
      realtime,
      killSwitch: new InMemoryKillSwitch(),
      htmlSanitizer: new DefaultStrictHtmlSanitizer(),
      urlGuard: new DefaultSsrfUrlGuard(),
      config: loadDropshippingBusinessConfig(),
    });

    const run1 = await syncService.syncSupplierCatalogBatch('mock-a', 'corr-1');
    expect(run1.matchedCount).toBe(1);
    expect(run1.unmatchedCount).toBe(1);
    expect(run1.changedOffersCount).toBe(1);
    expect(run1.coalescedRealtimeEvents).toBe(1);

    // Segunda ejecución idéntica: cero cambios => cero eventos Realtime (anti-thundering herd)
    realtime.catalogEvents.length = 0;
    const run2 = await syncService.syncSupplierCatalogBatch('mock-a', 'corr-2');
    expect(run2.changedOffersCount).toBe(0);
    expect(run2.coalescedRealtimeEvents).toBe(0);
    expect(realtime.catalogEvents).toHaveLength(0);
  });
});
