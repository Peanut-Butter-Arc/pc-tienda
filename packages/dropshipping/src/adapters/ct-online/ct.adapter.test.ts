import { describe, expect, it, vi } from 'vitest';
import {
  CircuitBreakerOpenError,
  CtConnectAdapter,
  DropshipCircuitBreaker,
  InMemoryDistributedCache,
  InMemoryDropshipCatalogRepository,
  InMemoryOutboxPublisher,
  InMemoryScopedLogger,
  SupplierIntegrationError,
  loadCtConfig,
  type FetchLike,
} from '../../index.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeTestConfig(overrides?: Record<string, string>) {
  return loadCtConfig({
    CT_BASE_URL: 'http://sandbox.ctonline.mx',
    CT_EMAIL: 'compras@pctienda.mx',
    CT_CLIENTE: 'HMO1234',
    CT_RFC: 'PCT240101ABC',
    CT_FX_SPREAD_BPS: '150',
    CT_POSTAL_CODE_AS_STRING: 'true',
    CT_PREFERRED_WAREHOUSE: '01A',
    ...overrides,
  });
}

describe('CtConnectAdapter (API-CONNECT 1.0.11)', () => {
  it('usa x-auth (no Bearer), cachea token JWT y aplica single-flight en llamadas concurrentes', async () => {
    let tokenCalls = 0;
    const seenAuthHeaders: Array<string | null> = [];

    const fetcher: FetchLike = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/cliente/token')) {
        tokenCalls += 1;
        return jsonResponse({ token: 'jwt-ct-12345', time: '2026-12-01T10:00:00.000Z' });
      }
      const headers = new Headers(init?.headers);
      seenAuthHeaders.push(headers.get('authorization'));
      expect(headers.get('x-auth')).toBe('jwt-ct-12345');

      if (url.endsWith('/pedido/tipoCambio')) {
        return jsonResponse({ tipoCambio: 20.5 });
      }
      if (url.endsWith('/existencia/promociones')) {
        return jsonResponse([
          {
            codigo: 'ACCBLC010',
            precio: 6.14,
            moneda: 'USD',
            almacenes: [
              {
                '14A': 2,
                promocion: {
                  precio: 5.37,
                  vigente: { ini: '2026-01-01T00:00:00.000Z', fin: '2027-01-01T00:00:00.000Z' },
                },
              },
              { '46A': 5 },
            ],
          },
        ]);
      }
      return jsonResponse({}, 404);
    };

    const cache = new InMemoryDistributedCache();
    const adapter = new CtConnectAdapter({
      config: makeTestConfig(),
      cache,
      catalogRepo: new InMemoryDropshipCatalogRepository(),
      fetcher,
    });

    // 10 llamadas simultáneas solo deben disparar 1 POST /cliente/token
    const tokens = await Promise.all(Array.from({ length: 10 }, () => adapter.getAuthToken()));
    expect(tokens.every((t) => t === 'jwt-ct-12345')).toBe(true);
    expect(tokenCalls).toBe(1);

    const syncRes = await adapter.syncCatalogPromotionsAndRates();
    expect(syncRes).toEqual({ updatedCount: 1, tipoCambio: 20.5 });
    expect(seenAuthHeaders.every((h) => h === null)).toBe(true);
  });

  it('renueva token 1 sola vez ante HTTP 401 y reintenta la petición', async () => {
    let tokenIssueCount = 0;
    let detailCalls = 0;

    const fetcher: FetchLike = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/cliente/token')) {
        tokenIssueCount += 1;
        return jsonResponse({
          token: `jwt-v${tokenIssueCount}`,
          time: '2026-12-01T10:00:00.000Z',
        });
      }
      const headers = new Headers(init?.headers);
      const token = headers.get('x-auth');
      if (url.includes('/existencia/detalle/')) {
        detailCalls += 1;
        if (token === 'jwt-v1') {
          return jsonResponse(
            { errorCode: '401', errorMessage: 'Token expirado', errorReference: 'Expired' },
            401,
          );
        }
        return jsonResponse([
          {
            precio: 100,
            moneda: 'USD',
            tipoCambio: 20.0,
            existencia: 12,
            promocion: {}, // Checklist #4: objeto vacío cuando no hay promo
            codigoSAT: 43211900, // Alerta crítica: número sin comillas en sample CT
          },
        ]);
      }
      return jsonResponse({}, 404);
    };

    const adapter = new CtConnectAdapter({
      config: makeTestConfig({ CT_FX_SPREAD_BPS: '150' }),
      cache: new InMemoryDistributedCache(),
      fetcher,
    });

    const offer = await adapter.getLiveOfferByWarehouse('MONDLL8360', '35A');
    expect(tokenIssueCount).toBe(2);
    expect(detailCalls).toBe(2);
    expect(offer.codigoSAT).toBe('43211900');
    expect(offer.promoApplied).toBe(false);
    // 100 USD = 10000 cents * 20.0 * 1.015 (150 bps) = 203000 cents MXN
    expect(offer.unitCostCentsMxn).toBe(203000);
  });

  it('coerciona UPC/EAN/series numéricos y aplica promocion con descuentoPrecio vigente', async () => {
    const fetcher: FetchLike = async (input) => {
      const url = String(input);
      if (url.endsWith('/cliente/token')) {
        return jsonResponse({ token: 'tok', time: '2026-12-01T10:00:00.000Z' });
      }
      if (url.includes('/paqueteria/volumetria/')) {
        return jsonResponse({
          peso: 5.5,
          largo: 40,
          alto: 28.9,
          ancho: 18,
          UPC: 97855070081,
          EAN: 17825670088,
        });
      }
      if (url.includes('/existencia/detalle/')) {
        return jsonResponse([
          {
            precio: 1521.47,
            moneda: 'MXN',
            tipoCambio: 17.14,
            existencia: 234,
            promocion: {
              almacen: '35A',
              codigoArticulo: 'MONDLL8360',
              articulo: 'MONITOR DELL',
              fechaInicio: '2026-01-01T00:00:00.000Z',
              fechaFin: '2027-01-01T00:00:00.000Z',
              descuentoPrecio: 1484.21,
              descuentoPorcentaje: 0,
            },
            codigoSAT: '43211900',
          },
        ]);
      }
      if (url.includes('/serie/detalle/')) {
        return jsonResponse([
          {
            articulo: 'MONSMG1140',
            cantidad: 2,
            series: [123456789, 'ABC987654'],
          },
        ]);
      }
      return jsonResponse({}, 404);
    };

    const adapter = new CtConnectAdapter({
      config: makeTestConfig(),
      cache: new InMemoryDistributedCache(),
      fetcher,
    });

    const vol = await adapter.getProductVolumetryAndBarcodes('MONDLL8360');
    expect(vol.upc).toBe('97855070081');
    expect(vol.ean).toBe('17825670088');

    const offer = await adapter.getLiveOfferByWarehouse('MONDLL8360', '35A');
    expect(offer.promoApplied).toBe(true);
    expect(offer.unitCostCentsMxn).toBe(148421);

    const serials = await adapter.fetchSerialNumbersByInvoice('F-9981');
    expect(serials[0]?.series).toEqual(['123456789', 'ABC987654']);
  });

  it('consolida en 1 almacén cercano al CP o hace split mínimo entre almacenes 01A..49A', async () => {
    const fetcher: FetchLike = async (input) => {
      const url = String(input);
      if (url.endsWith('/cliente/token')) {
        return jsonResponse({ token: 'tok', time: '2026-12-01T10:00:00.000Z' });
      }
      if (url.endsWith('/existencia/CPU1')) {
        return jsonResponse({
          '01A': { existencia: 10 },
          '03A': { existencia: 8 },
          '14A': { existencia: 0 },
        });
      }
      if (url.endsWith('/existencia/GPU1')) {
        return jsonResponse({
          '01A': { existencia: 1 }, // <= buffer (2), insuficiente en 01A
          '03A': { existencia: 6 },
          '14A': { existencia: 5 },
        });
      }
      if (url.endsWith('/existencia/CASE1')) {
        return jsonResponse({
          '01A': { existencia: 10 },
          '03A': { existencia: 1 }, // <= buffer (2), obliga split con 01A
        });
      }
      return jsonResponse({}, 404);
    };

    const adapter = new CtConnectAdapter({
      config: makeTestConfig(),
      cache: new InMemoryDistributedCache(),
      fetcher,
      stockBuffer: 2,
    });

    // Caso 1: CPU1 + GPU1 pueden consolidarse en 03A (CDMX) cerca de 06600
    const consolidated = await adapter.selectOptimalCtWarehouse(
      [
        { codigoCt: 'CPU1', qty: 1 },
        { codigoCt: 'GPU1', qty: 1 },
      ],
      '06600',
    );
    expect(consolidated).toHaveLength(1);
    expect(consolidated[0]?.almacen).toBe('03A');
    expect(consolidated[0]?.items).toHaveLength(2);

    // Caso 2: CPU1 + GPU1 + CASE1 requiere split entre 03A y 01A
    const split = await adapter.selectOptimalCtWarehouse(
      [
        { codigoCt: 'CPU1', qty: 1 },
        { codigoCt: 'GPU1', qty: 1 },
        { codigoCt: 'CASE1', qty: 1 },
      ],
      '06600',
    );
    expect(split.length).toBeGreaterThanOrEqual(2);
    const totalAssigned = split.reduce((sum, p) => sum + p.items.length, 0);
    expect(totalAssigned).toBe(3);
  });

  it('trata respuestaCT.errores con HTTP 200 como rechazo de negocio y verifica idempotencia en /pedido/listar', async () => {
    let postPedidoCount = 0;
    let postedPostalCode: unknown = null;

    const fetcher: FetchLike = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/cliente/token')) {
        return jsonResponse({ token: 'tok', time: '2026-12-01T10:00:00.000Z' });
      }
      if (url.endsWith('/existencia/detalle/SKU_ERR/01A')) {
        return jsonResponse([
          {
            precio: 500,
            moneda: 'MXN',
            tipoCambio: 20,
            existencia: 5,
            promocion: null,
            codigoSAT: '43211500',
          },
        ]);
      }
      if (url.endsWith('/pedido/listar')) {
        return jsonResponse([
          {
            idPedido: 777,
            almacen: '01A',
            tipoPago: '99',
            envio: [
              {
                nombre: 'Ana',
                direccion: 'Reforma',
                entreCalles: ' ',
                noExterior: '10',
                noInterior: '',
                colonia: 'Juárez',
                estado: 'CDMX',
                ciudad: 'Cuauhtémoc',
                codigoPostal: '06600',
                telefono: '5511223344',
              },
            ],
            producto: [{ cantidad: 1, clave: 'SKU_OK', precio: 500, moneda: 'MXN' }],
            respuestaCT: {
              pedidoWeb: 'W01-000777',
              tipoDeCambio: 20.1,
              estatus: 'Pendiente',
              errores: [],
            },
          },
        ]);
      }
      if (url.endsWith('/pedido')) {
        postPedidoCount += 1;
        const parsedBody = JSON.parse(String(init?.body)) as {
          envio: Array<{ codigoPostal: unknown }>;
          producto: Array<{ clave: string }>;
        };
        postedPostalCode = parsedBody.envio[0]?.codigoPostal;

        if (parsedBody.producto[0]?.clave === 'SKU_ERR') {
          // HTTP 200 con respuestaCT.errores poblado (Regla 4 CT)
          return jsonResponse({
            idPedido: 555,
            almacen: '01A',
            tipoPago: '99',
            envio: parsedBody.envio,
            producto: [{ cantidad: 1, clave: 'SKU_ERR', precio: 500, moneda: 'MXN' }],
            respuestaCT: {
              pedidoWeb: '',
              tipoDeCambio: 20.1,
              estatus: 'Rechazado',
              errores: ['Existencia insuficiente en almacen 01A'],
            },
          });
        }
      }
      if (url.endsWith('/pedido/confirmar')) {
        return jsonResponse({
          okCode: '2000',
          okMessage: '¡Ok!',
          okReference: 'Confirmado',
        });
      }
      if (url.endsWith('/pedido/guias')) {
        return jsonResponse({
          okCode: '2000',
          okMessage: '¡Ok!',
          okReference: 'Guías recibidas',
        });
      }
      if (url.includes('/pedido/estatus/')) {
        return jsonResponse([
          { status: 'Confirmado', folio: 'W01-000777', uuid: 'CFDI-UUID-1234' },
        ]);
      }
      return jsonResponse({}, 404);
    };

    const adapter = new CtConnectAdapter({
      config: makeTestConfig(),
      cache: new InMemoryDistributedCache(),
      fetcher,
    });

    await expect(
      adapter.requestCtOrder({
        idPedido: 555,
        almacen: '01A',
        cfdi: 'G01',
        envio: [
          {
            nombre: 'Carlos',
            direccion: 'Insurgentes',
            entreCalles: ' ',
            noExterior: '100',
            noInterior: '',
            colonia: 'Roma',
            estado: 'CDMX',
            ciudad: 'CDMX',
            codigoPostal: '06600',
            telefono: '5511223344',
          },
        ],
        producto: [{ cantidad: 1, clave: 'SKU_ERR', precio: 500, moneda: 'MXN' }],
      }),
    ).rejects.toThrow(SupplierIntegrationError);
    expect(postedPostalCode).toBe('06600');

    // Si idPedido=777 ya existe en /pedido/listar, placePurchaseOrder NO reenvía POST /pedido
    const ack = await adapter.placePurchaseOrder({
      fulfillmentOrderId: 'fo-777',
      supplierNumericRef: 777,
      idempotencyKey: 'idem-777',
      correlationId: 'corr-777',
      warehouseCode: '01A',
      cfdiUse: 'G01',
      shippingAddress: {
        recipientName: 'Ana',
        street: 'Reforma',
        crossStreets: ' ',
        exteriorNumber: '10',
        interiorNumber: '',
        neighborhood: 'Juárez',
        state: 'CDMX',
        city: 'Cuauhtémoc',
        postalCode: '06600',
        phone: '5511223344',
      },
      items: [
        {
          masterProductId: 'mp-1',
          supplierSku: 'SKU_OK',
          qty: 1,
          expectedUnitCostCents: 50000 as never,
          currency: 'MXN',
        },
      ],
      autoConfirmOrder: true,
    });

    expect(ack.accepted).toBe(true);
    expect(ack.supplierOrderId).toBe('W01-000777');
    expect(ack.confirmed).toBe(true);
    expect(postPedidoCount).toBe(1); // Solo el intento fallido 555; 777 fue detectado en /pedido/listar

    const guiRes = await adapter.attachShippingGuidesToCtOrder('W01-000777', [
      { guia: 'EST123456', paqueteria: 'estafeta', archivo: 'JVBERi0xLjQK' },
    ]);
    expect(guiRes.okCode).toBe('2000');

    const status = await adapter.pollCtOrderStatusAndInvoiceUuid('W01-000777');
    expect(status.cfdiUuid).toBe('CFDI-UUID-1234');
  });

  it('abre el Circuit Breaker inmediatamente ante HTTP 503 de mantenimiento CT', async () => {
    const cache = new InMemoryDistributedCache();
    const outbox = new InMemoryOutboxPublisher();
    const logger = new InMemoryScopedLogger();
    const circuitBreaker = new DropshipCircuitBreaker(cache, outbox, logger);

    const fetcher: FetchLike = async (input) => {
      const url = String(input);
      if (url.endsWith('/cliente/token')) {
        return jsonResponse({ token: 'tok', time: '2026-12-01T10:00:00.000Z' });
      }
      return jsonResponse(
        {
          errorCode: '5033',
          errorMessage: 'Servicio en mantenimiento',
          errorReference: 'Intente más tarde',
        },
        503,
      );
    };

    const adapter = new CtConnectAdapter({
      config: makeTestConfig(),
      cache,
      circuitBreaker,
      logger,
      fetcher,
    });

    await expect(adapter.getLiveOfferByWarehouse('SKU1', '01A')).rejects.toThrow(
      SupplierIntegrationError,
    );
    expect(await circuitBreaker.isCallAllowed('ct-online')).toBe(false);
    expect(outbox.events.some((e) => e.topic === 'SUPPLIER_CIRCUIT_OPENED')).toBe(true);

    // Siguiente llamada es cortada por el circuit breaker sin golpear la red
    await expect(adapter.getLiveOfferByWarehouse('SKU1', '01A')).rejects.toThrow(
      CircuitBreakerOpenError,
    );
  });

  it('probeConnectivity ejecuta flujo completo solo-lectura (token, TC, promociones, detalle y volumetría)', async () => {
    const cache = new InMemoryDistributedCache();
    const fetcher: FetchLike = async (input) => {
      const url = String(input);
      if (url.endsWith('/cliente/token')) {
        return jsonResponse({ token: 'jwt-probe-ok', time: '2026-12-01T12:00:00.000Z' });
      }
      if (url.endsWith('/pedido/tipoCambio')) {
        return jsonResponse({ tipoCambio: 19.85 });
      }
      if (url.endsWith('/existencia/promociones')) {
        return jsonResponse([
          {
            codigo: 'CPURYZ001',
            precio: 320,
            moneda: 'USD',
            almacenes: [{ '01A': 9 }],
          },
        ]);
      }
      if (url.includes('/existencia/detalle/CPURYZ001/01A')) {
        return jsonResponse([
          {
            precio: 320,
            moneda: 'USD',
            tipoCambio: 19.85,
            existencia: 9,
            promocion: [],
            codigoSAT: '43201503',
          },
        ]);
      }
      if (url.includes('/paqueteria/volumetria/CPURYZ001')) {
        return jsonResponse({
          peso: 0.45,
          largo: 14,
          alto: 7,
          ancho: 13,
          UPC: 730143314930,
          EAN: null,
        });
      }
      return jsonResponse({}, 404);
    };

    const adapter = new CtConnectAdapter({
      config: makeTestConfig(),
      cache,
      fetcher,
    });

    const report = await adapter.probeConnectivity();
    expect(report.ok).toBe(true);
    expect(report.tokenCheck.tokenIssued).toBe(true);
    expect(report.exchangeRateCheck.tipoCambio).toBe(19.85);
    expect(report.promotionsCheck.count).toBe(1);
    expect(report.sampleDetailCheck?.codigoCt).toBe('CPURYZ001');
    expect(report.sampleDetailCheck?.codigoSAT).toBe('43201503');
    expect(report.sampleDetailCheck?.volumetry?.weightKg).toBe(0.45);
  });

  it('soporta payload real de CT producción: promocion con porciento, detalle como objeto con descuentoPorcentaje null y volumetría en arreglo', async () => {
    const fetcher: FetchLike = async (input) => {
      const url = String(input);
      if (url.endsWith('/cliente/token')) {
        return jsonResponse({ token: 'jwt-prod-real', time: '2026-12-01T23:00:00.000Z' });
      }
      if (url.endsWith('/pedido/tipoCambio')) {
        return jsonResponse({ tipoCambio: 19.82 });
      }
      if (url.endsWith('/existencia/promociones')) {
        return jsonResponse([
          {
            codigo: 'ACCACT4460',
            precio: 379.31,
            moneda: 'MXN',
            almacenes: [
              {
                '27A': 2,
                promocion: {
                  porciento: 5,
                  vigente: { ini: '2026-12-01T00:00:00.000Z', fin: '2026-12-31T23:59:59.000Z' },
                },
              },
            ],
          },
        ]);
      }
      if (url.includes('/existencia/detalle/ACCACT4460/27A')) {
        return jsonResponse({
          precio: 379.31,
          moneda: 'MXN',
          tipoCambio: 19.82,
          existencia: 2,
          promocion: {
            almacen: '27A',
            codigoArticulo: 'ACCACT4460',
            articulo: 'ARTICULO DE PRUEBA',
            fechaInicio: '2026-12-01T00:00:00.000Z',
            fechaFin: '2026-12-31T00:00:00.000Z',
            cantidad: 0,
            descuentoPrecio: null,
            descuentoPorcentaje: 5,
          },
          codigoSAT: '26121609',
        });
      }
      if (url.includes('/paqueteria/volumetria/ACCACT4460')) {
        return jsonResponse([
          {
            peso: 12.6,
            largo: 29.7,
            alto: 23.7,
            ancho: 29.7,
            UPC: '',
            EAN: '',
          },
        ]);
      }
      return jsonResponse({}, 404);
    };

    const adapter = new CtConnectAdapter({
      config: makeTestConfig({ CT_PREFERRED_WAREHOUSE: '27A' }),
      cache: new InMemoryDistributedCache(),
      fetcher,
    });

    const report = await adapter.probeConnectivity({
      sampleSku: 'ACCACT4460',
      warehouseCode: '27A',
    });
    expect(report.ok).toBe(true);
    expect(report.promotionsCheck.ok).toBe(true);
    expect(report.promotionsCheck.count).toBe(1);
    expect(report.sampleDetailCheck?.ok).toBe(true);
    expect(report.sampleDetailCheck?.rawPriceCents).toBe(36035); // 379.31 * 0.95 = 360.3445 (ceil -> 36035)
    expect(report.sampleDetailCheck?.volumetry?.weightKg).toBe(12.6);
  });

  describe.skipIf(process.env.CT_LIVE_SANDBOX_TESTS !== 'true')(
    'Pruebas reales contra CT Sandbox (http://sandbox.ctonline.mx)',
    () => {
      it('autentica y consulta tipo de cambio en Sandbox real', async () => {
        const config = loadCtConfig(process.env);
        const adapter = new CtConnectAdapter({
          config,
          cache: new InMemoryDistributedCache(),
        });
        const token = await adapter.getAuthToken();
        expect(token.length).toBeGreaterThan(10);
        const rate = await adapter.syncCatalogPromotionsAndRates();
        expect(rate.tipoCambio).toBeGreaterThan(0);
        vi.restoreAllMocks();
      });
    },
  );
});
