import { afterEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import {
  applyMigrations,
  PostgresStorefrontRepository,
  seedInitialCatalogAndFlags,
  type DbQueryExecutor,
} from '@repo/db';
import {
  CtFtpCatalogClient,
  loadCtFtpConfig,
  loadDropshippingBusinessConfig,
  mapCtFtpCatalogProducts,
  mapFtpWarehouseCodeToApi,
  syncFullCtCatalog,
} from '../../index.js';

async function createPgliteWithMigrations(): Promise<{ pg: PGlite; exec: DbQueryExecutor }> {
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
  const exec: DbQueryExecutor = {
    async query<TRow = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const res = await pg.query<TRow>(sql, params ? [...params] : undefined);
      return { rows: res.rows };
    },
  };
  await seedInitialCatalogAndFlags(exec, { includeDemoProducts: false });
  return { pg, exec };
}

const SAMPLE_CT_FTP_PRODUCTS = [
  {
    idProducto: 9001,
    clave: 'CPUAMD7600',
    numParte: '100-100001015BOX',
    nombre: 'Procesador AMD Ryzen 5 7600 AM5 6 Núcleos',
    modelo: '7600',
    marca: 'AMD',
    categoria: 'Ensamble',
    subcategoria: 'Microprocesadores',
    descripcion_corta: 'Ryzen 5 AM5 6 núcleos',
    ean: '730143314572',
    upc: '',
    activo: 1,
    protegido: 0,
    existencia: { OAX: 5, HMO: 12 },
    moneda: 'USD',
    tipoCambio: 19.82,
    especificaciones: [{ tipo: 'Socket de procesador', valor: 'Zócalo AM5' }],
    promociones: [],
    imagen: 'https://static.ctonline.mx/imagenes/CPUAMD7600/CPUAMD7600_full.jpg',
    precio: 185,
  },
  {
    idProducto: 9002,
    clave: 'TMDASU650',
    numParte: 'B650M-PLUS',
    nombre: 'Tarjeta Madre ASUS TUF GAMING B650M-PLUS Micro ATX AM5 DDR5',
    modelo: 'B650M-PLUS',
    marca: 'ASUS',
    categoria: 'Ensamble',
    subcategoria: 'Motherboards',
    descripcion_corta: 'Socket AM5 DDR5 Micro ATX',
    ean: '',
    upc: '',
    activo: 1,
    protegido: 0,
    existencia: { OAX: 4, DFA: 10 },
    moneda: 'MXN',
    tipoCambio: 1,
    especificaciones: [
      { tipo: 'Socket de procesador', valor: 'Socket AM5' },
      { tipo: 'tipos de memoria compatibles', valor: 'DDR5-SDRAM' },
      { tipo: 'Tarjeta madre, factor de forma', valor: 'Micro ATX' },
      { tipo: 'Memoria interna máxima', valor: '128 GB' },
    ],
    promociones: [
      {
        tipo: 'porcentaje',
        promocion: 10,
        vigencia: { inicio: '2025-01-01T00:00:00.000Z', fin: '2030-12-31T23:59:59.000Z' },
      },
    ],
    imagen: 'https://static.ctonline.mx/imagenes/TMDASU650/TMDASU650_full.jpg',
    precio: 3600,
  },
  {
    idProducto: 9003,
    clave: 'MEMKIN32D5',
    numParte: 'KF556C36BBEK2-32',
    nombre: 'Kit Memoria RAM Kingston Fury 32GB (2x16GB) DDR5 5600MHz UDIMM',
    modelo: 'KF556C36BBEK2-32',
    marca: 'KINGSTON',
    categoria: 'Ensamble',
    subcategoria: 'Memorias RAM',
    descripcion_corta: 'Kit DDR5 escritorio',
    activo: 1,
    existencia: { OAX: 6 },
    moneda: 'MXN',
    tipoCambio: 1,
    especificaciones: [
      { tipo: 'Tipo de memoria interna', valor: 'DDR5' },
      { tipo: 'Componente para', valor: 'PC' },
      { tipo: 'Forma de factor de memoria', valor: '288-pin DIMM' },
      { tipo: 'Memoria interna', valor: '32 GB' },
    ],
    promociones: [],
    imagen: 'https://static.ctonline.mx/imagenes/MEMKIN32D5/MEMKIN32D5_full.jpg',
    precio: 2100,
  },
  {
    idProducto: 9004,
    clave: 'MEMSODIMM16',
    numParte: 'KCP548SS8-16',
    nombre: 'Memoria RAM Laptop Kingston 16GB DDR5 SO-DIMM',
    modelo: 'KCP548SS8-16',
    marca: 'KINGSTON',
    categoria: 'Ensamble',
    subcategoria: 'Memorias RAM',
    descripcion_corta: 'Memoria para portátil SO-DIMM',
    activo: 1,
    existencia: { HMO: 8 },
    moneda: 'MXN',
    tipoCambio: 1,
    especificaciones: [
      { tipo: 'Tipo de memoria interna', valor: 'DDR5' },
      { tipo: 'Componente para', valor: 'Portátil' },
      { tipo: 'Forma de factor de memoria', valor: '262-pin SO-DIMM' },
      { tipo: 'Memoria interna', valor: '16 GB' },
    ],
    promociones: [],
    imagen: null,
    precio: 950,
  },
];

describe('CT FTP Catalog Client, Mapper & Real-Only Sync', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('mapea almacenes FTP (OAX -> 27A), specs de armado PC, promos y stock local 0', async () => {
    expect(mapFtpWarehouseCodeToApi('OAX')).toBe('27A');
    expect(mapFtpWarehouseCodeToApi('HMO')).toBe('01A');

    const ftpConfig = loadCtFtpConfig({
      CT_FTP_HOST: '216.70.82.104',
      CT_FTP_USER: 'OAX0616',
      CT_FTP_PASSWORD: 'test-password',
    });
    const client = new CtFtpCatalogClient(ftpConfig, async () =>
      Buffer.from(JSON.stringify(SAMPLE_CT_FTP_PRODUCTS), 'utf8'),
    );
    const raw = await client.fetchCatalogProducts();
    expect(raw).toHaveLength(4);

    const mapped = mapCtFtpCatalogProducts(raw, {
      config: loadDropshippingBusinessConfig({ STORE_PREFERRED_CT_WAREHOUSE: '27A' }),
      exchangeRateUsdMxn: 19.82,
      nowIso: '2026-12-01T12:00:00.000Z',
    });

    const cpu = mapped.find((p) => p.ctSku === 'CPUAMD7600');
    expect(cpu?.category).toBe('CPU');
    expect(cpu?.specs.socket).toBe('AM5');
    expect(cpu?.localStockOnHand).toBe(0);
    expect(cpu?.offers[0]?.warehouseCode).toBe('27A'); // OAX priorizado

    const mb = mapped.find((p) => p.ctSku === 'TMDASU650');
    expect(mb?.category).toBe('MOTHERBOARD');
    expect(mb?.specs.socket).toBe('AM5');
    expect(mb?.specs.ramType).toBe('DDR5');
    expect(mb?.specs.formFactor).toBe('MICRO_ATX');
    expect(mb?.specs.chipset).toBe('B650');
    expect(mb?.rawCostDecimal).toBe(3240); // 10% descuento sobre 3600

    const desktopRam = mapped.find((p) => p.ctSku === 'MEMKIN32D5');
    expect(desktopRam?.specs.isLaptopRam).toBe(false);
    expect(desktopRam?.specs.ramModules).toBe(2);

    const laptopRam = mapped.find((p) => p.ctSku === 'MEMSODIMM16');
    expect(laptopRam?.specs.isLaptopRam).toBe(true);
  });

  it('sincroniza catálogo CT real en PostgreSQL sin productos ficticios ni stock local', async () => {
    const setup = await createPgliteWithMigrations();
    pg = setup.pg;

    const report = await syncFullCtCatalog({
      env: {
        CT_FTP_HOST: '216.70.82.104',
        CT_FTP_USER: 'OAX0616',
        CT_FTP_PASSWORD: 'test-password',
        CT_PREFERRED_WAREHOUSE: '27A',
      },
      db: setup.exec,
      exchangeRateOverride: 19.82,
      customFtpDownloader: async () =>
        Buffer.from(JSON.stringify(SAMPLE_CT_FTP_PRODUCTS), 'utf8'),
    });

    expect(report.ok).toBe(true);
    expect(report.mappedCount).toBe(4);
    expect(report.savedToPostgresCount).toBe(4);
    expect(report.oaxacaSellableCount).toBe(3);

    const storefront = new PostgresStorefrontRepository(setup.exec);
    const catalog = await storefront.listCatalog();
    const hardware = catalog.products.filter((p) => p.category !== 'SERVICE');
    expect(hardware).toHaveLength(4);
    expect(hardware.every((p) => p.localAvailableQty === 0)).toBe(true);
    expect(hardware.some((p) => p.imageUrl?.includes('static.ctonline.mx'))).toBe(true);
  });
});
