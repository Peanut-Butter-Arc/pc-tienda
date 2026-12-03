import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AddressDTO, MoneyCents } from '@repo/contracts';
import { toMoneyCents } from '@repo/domain';
import { encryptProviderSecret } from '@repo/security';
import {
  HttpPacProviderAdapter,
  InMemoryTaxAuditPort,
  InMemoryTaxBillingRepository,
  MockSandboxPacAdapter,
  TaxBillingDomainError,
  calculateOrderTaxes,
  configureDefaultTaxBillingModule,
  createTaxBillingModule,
  emitElectronicInvoice,
  type OrderFiscalContext,
} from '../index.js';

const MX_CDMX_ADDRESS: AddressDTO = {
  fullName: 'Carlos Mendoza García',
  phone: '5512345678',
  street: 'Av. Insurgentes Sur',
  extNumber: '1420',
  intNumber: '4B',
  neighborhood: 'Actipan',
  city: 'Benito Juárez',
  state: 'CDMX',
  postalCode: '03230',
  countryCode: 'MX',
};

describe('Módulo 9 (@repo/tax-billing) — Calculadora Fiscal Dinámica y CFDI 4.0', () => {
  it('calcula IVA 16% en México separando HARDWARE (H87), LABOR (E48) y SHIPPING con cero floats (R-ARCH-01, R-REP-04)', async () => {
    const result = await calculateOrderTaxes(
      [
        {
          productId: 'prod_gpu_4070s',
          mpn: 'DUAL-RTX4070S-O12G',
          description: 'ASUS Dual RTX 4070 SUPER 12GB',
          taxCategory: 'HARDWARE',
          satProdServCode: '43201401',
          quantity: 1,
          unitAmountCents: toMoneyCents(1_389_900),
        },
        {
          productId: 'prod_srv_armado',
          mpn: 'SRV-LOCAL-PC-ASSEMBLY',
          description: 'Servicio de Armado Profesional y Stress Test 24h',
          taxCategory: 'LABOR',
          satProdServCode: '81111800',
          quantity: 1,
          unitAmountCents: toMoneyCents(149_900),
        },
        {
          productId: null,
          mpn: 'SHIP-CT',
          description: 'Envío Paquetería CT CDMX',
          taxCategory: 'SHIPPING',
          quantity: 1,
          unitAmountCents: toMoneyCents(24_900),
        },
      ],
      MX_CDMX_ADDRESS,
    );

    expect(result.jurisdiction.countryCode).toBe('MX');
    expect(result.jurisdiction.taxRegimeCode).toBe('MX_IVA_STANDARD_16');
    expect(result.jurisdiction.borderZoneApplied).toBe(false);
    expect(result.priceIncludesTax).toBe(true);
    expect(result.grandTotalCents).toBe(1_564_700);
    expect(result.subtotalExTaxCents + result.taxTotalCents).toBe(result.grandTotalCents);

    expect(result.breakdownByCategory.hardware.lineCount).toBe(1);
    expect(result.breakdownByCategory.labor.lineCount).toBe(1);
    expect(result.breakdownByCategory.shipping.lineCount).toBe(1);

    const hwLine = result.lines[0];
    const laborLine = result.lines[1];
    expect(hwLine?.satUnitCode).toBe('H87');
    expect(hwLine?.taxRateBps).toBe(1600);
    expect(laborLine?.satUnitCode).toBe('E48');
    expect(laborLine?.satProdServCode).toBe('81111800');
    expect(laborLine?.taxRateBps).toBe(1600);

    // R-ARCH-01: Prohibido montos float
    await expect(
      calculateOrderTaxes(
        [
          {
            description: 'GPU float ilegal',
            taxCategory: 'HARDWARE',
            quantity: 1,
            unitAmountCents: 199.99 as unknown as MoneyCents,
          },
        ],
        MX_CDMX_ADDRESS,
      ),
    ).rejects.toThrow(/centavos|entero/i);
  });

  it('aplica estímulo fronterizo 8% en México (Tijuana/Juárez) y Sales Tax diferenciado HARDWARE vs LABOR en EE. UU.', async () => {
    // 1. Región Fronteriza Norte MX (Tijuana 22000) -> IVA 8%
    const tijuanaCalc = await calculateOrderTaxes(
      [
        {
          description: 'Ryzen 7 7800X3D',
          taxCategory: 'HARDWARE',
          quantity: 1,
          unitAmountCents: toMoneyCents(100_000),
          priceIncludesTax: false,
        },
        {
          description: 'Mano de obra taller',
          taxCategory: 'LABOR',
          quantity: 1,
          unitAmountCents: toMoneyCents(50_000),
          priceIncludesTax: false,
        },
      ],
      {
        countryCode: 'MX',
        state: 'Baja California',
        postalCode: '22000',
      },
    );
    expect(tijuanaCalc.jurisdiction.taxRegimeCode).toBe('MX_IVA_BORDER_8');
    expect(tijuanaCalc.jurisdiction.borderZoneApplied).toBe(true);
    expect(tijuanaCalc.taxTotalCents).toBe(12_000); // 8% de 150,000
    expect(tijuanaCalc.grandTotalCents).toBe(162_000);

    // 2. California (CA): Hardware gravado al 7.25% (725 bps), Mano de Obra y Envío EXENTOS (0 bps)
    const caCalc = await calculateOrderTaxes(
      [
        {
          description: 'NVIDIA RTX 4090',
          taxCategory: 'HARDWARE',
          quantity: 1,
          unitAmountCents: toMoneyCents(100_000, 'USD'),
          currency: 'USD',
        },
        {
          description: 'Custom PC Assembly & Diagnostics',
          taxCategory: 'LABOR',
          quantity: 1,
          unitAmountCents: toMoneyCents(20_000, 'USD'),
          currency: 'USD',
        },
        {
          description: 'FedEx Ground Shipping',
          taxCategory: 'SHIPPING',
          quantity: 1,
          unitAmountCents: toMoneyCents(5_000, 'USD'),
          currency: 'USD',
        },
      ],
      {
        countryCode: 'US',
        state: 'California',
        postalCode: '90210',
      },
    );
    expect(caCalc.jurisdiction.stateCode).toBe('CA');
    expect(caCalc.breakdownByCategory.hardware.taxCents).toBe(7_250);
    expect(caCalc.breakdownByCategory.labor.taxCents).toBe(0);
    expect(caCalc.breakdownByCategory.shipping.taxCents).toBe(0);
    expect(caCalc.taxTotalCents).toBe(7_250);
    expect(caCalc.grandTotalCents).toBe(132_250);

    // 3. Texas (TX): Hardware + Labor + Shipping gravados al 6.25% (625 bps)
    const txCalc = await calculateOrderTaxes(
      [
        {
          description: 'Motherboard AM5',
          taxCategory: 'HARDWARE',
          quantity: 1,
          unitAmountCents: toMoneyCents(100_000, 'USD'),
          currency: 'USD',
        },
        {
          description: 'Laptop Motherboard Microsoldering Labor',
          taxCategory: 'LABOR',
          quantity: 1,
          unitAmountCents: toMoneyCents(20_000, 'USD'),
          currency: 'USD',
        },
      ],
      {
        countryCode: 'US',
        state: 'TX',
        postalCode: '78701',
      },
    );
    expect(txCalc.breakdownByCategory.hardware.taxCents).toBe(6_250);
    expect(txCalc.breakdownByCategory.labor.taxCents).toBe(1_250);
    expect(txCalc.taxTotalCents).toBe(7_500);

    // 4. Oregon (OR): Sin Sales Tax (0 bps)
    const orCalc = await calculateOrderTaxes(
      [
        {
          description: 'Monitor 4K OLED',
          taxCategory: 'HARDWARE',
          quantity: 1,
          unitAmountCents: toMoneyCents(80_000, 'USD'),
          currency: 'USD',
        },
      ],
      {
        countryCode: 'US',
        state: 'OR',
        postalCode: '97201',
      },
    );
    expect(orCalc.taxTotalCents).toBe(0);
    expect(orCalc.grandTotalCents).toBe(80_000);
  });

  it('bloquea facturación si orden está pendiente, solo pre-autorizada o retenida por fraude; timbra idempotente tras captura', async () => {
    const repo = new InMemoryTaxBillingRepository();
    const pac = new MockSandboxPacAdapter();
    const audit = new InMemoryTaxAuditPort();
    const mod = createTaxBillingModule({
      repository: repo,
      pacAdapter: pac,
      auditPort: audit,
      now: () => new Date('2026-12-01T18:00:00.000Z'),
    });
    configureDefaultTaxBillingModule(mod);

    const baseContext: OrderFiscalContext = {
      orderId: 'ord-m9-1',
      orderNumber: 'ORD-2026-0901',
      customerId: 'usr-m9-1',
      status: 'RESERVED_PENDING_PAYMENT',
      currency: 'MXN',
      subtotalCents: toMoneyCents(849_900),
      shippingTotalCents: toMoneyCents(18_900),
      taxTotalCents: toMoneyCents(119_834),
      totalCents: toMoneyCents(868_800),
      fraudRiskScore: 10,
      fraudRiskLevel: 'LOW',
      shippingAddress: {
        countryCode: 'MX',
        state: 'CDMX',
        postalCode: '03100',
      },
      payment: {
        paymentId: 'pay-1',
        gateway: 'stripe',
        paymentMethodKind: 'card',
        status: 'created',
        capturedCents: toMoneyCents(0),
        refundedCents: toMoneyCents(0),
      },
      items: [
        {
          productId: 'prod-cpu',
          mpn: '100-100000910WOF',
          productName: 'AMD Ryzen 7 7800X3D AM5',
          category: 'CPU',
          satCode: '43201503',
          quantity: 1,
          unitRetailCents: toMoneyCents(849_900),
          isService: false,
        },
      ],
      supplierCfdiRefs: ['CT-CFDI-UUID-9988'],
      defaultTaxProfile: null,
    };

    // Caso 1: Orden impaga -> 409 INVOICE_NOT_ELIGIBLE
    repo.seedOrderContext(baseContext);
    await expect(emitElectronicInvoice('ord-m9-1')).rejects.toThrow(/no es elegible/i);

    // Caso 2: Pre-autorización sin captura -> 409 PAYMENT_NOT_CAPTURED
    repo.seedOrderContext({
      ...baseContext,
      status: 'FULFILLMENT_IN_PROGRESS',
      payment: {
        paymentId: 'pay-1',
        gateway: 'stripe',
        paymentMethodKind: 'card',
        status: 'authorized',
        capturedCents: toMoneyCents(0),
        refundedCents: toMoneyCents(0),
      },
    });
    await expect(emitElectronicInvoice('ord-m9-1')).rejects.toThrow(/captura definitiva/i);

    // Caso 3: Retenida en MANUAL_FRAUD_REVIEW -> 403 ORDER_HELD_BY_FRAUD
    repo.seedOrderContext({
      ...baseContext,
      status: 'MANUAL_FRAUD_REVIEW',
      fraudRiskScore: 80,
      fraudRiskLevel: 'HIGH',
      payment: {
        paymentId: 'pay-1',
        gateway: 'stripe',
        paymentMethodKind: 'card',
        status: 'captured',
        capturedCents: toMoneyCents(868_800),
        refundedCents: toMoneyCents(0),
      },
    });
    await expect(emitElectronicInvoice('ord-m9-1')).rejects.toThrow(TaxBillingDomainError);

    // Guardar perfil fiscal real del cliente con RFC Persona Física + Régimen 612 + UsoCFDI G01
    const profile = await mod.upsertCustomerTaxProfile({
      customerId: 'usr-m9-1',
      countryCode: 'MX',
      taxId: 'MEGC9204151B2',
      legalName: 'CARLOS MENDOZA GARCIA',
      taxRegime: '612',
      defaultUsoCfdi: 'G01',
      fiscalPostalCode: '03230',
      fiscalState: 'CDMX',
      isDefault: true,
    });

    // Caso 4: Orden capturada y liberada de fraude -> Timbra CFDI 4.0 + Retención >= 5 años
    repo.seedOrderContext({
      ...baseContext,
      status: 'FULFILLMENT_IN_PROGRESS',
      fraudRiskScore: 10,
      fraudRiskLevel: 'LOW',
      defaultTaxProfile: profile,
      payment: {
        paymentId: 'pay-1',
        gateway: 'stripe',
        paymentMethodKind: 'card',
        status: 'captured',
        capturedCents: toMoneyCents(868_800),
        refundedCents: toMoneyCents(0),
      },
    });

    const firstInvoice = await emitElectronicInvoice('ord-m9-1', {
      correlationId: 'corr-inv-m9-1',
    });

    expect(firstInvoice.alreadyIssued).toBe(false);
    expect(firstInvoice.status).toBe('STAMPED');
    expect(firstInvoice.documentType).toBe('CFDI_4_0_INGRESO');
    expect(firstInvoice.receiver.taxId).toBe('MEGC9204151B2');
    expect(firstInvoice.receiver.usoCfdi).toBe('G01');
    expect(firstInvoice.paymentFormSat).toBe('04');
    expect(firstInvoice.paymentMethodSat).toBe('PUE');
    expect(firstInvoice.grandTotalCents).toBe(868_800);
    expect(firstInvoice.subtotalExTaxCents + firstInvoice.taxTotalCents).toBe(868_800);
    expect(firstInvoice.xmlContent).toContain('Version="4.0"');
    expect(firstInvoice.xmlContent).toContain('ClaveProdServ="43201503"');
    expect(firstInvoice.xmlContent).toContain('tfd:TimbreFiscalDigital');
    expect(firstInvoice.retentionUntilIso.startsWith('2031-12-01')).toBe(true);
    expect(firstInvoice.supplierCfdiRefs).toEqual(['CT-CFDI-UUID-9988']);

    const archives = await repo.listArchivesForInvoice(firstInvoice.id);
    expect(archives.map((a) => a.artifactKind)).toEqual([
      'CFDI_XML',
      'CADENA_ORIGINAL',
      'TIMBRE_JSON',
      'PDF_DATA_JSON',
    ]);

    // Idempotencia: segunda llamada devuelve la misma factura y no vuelve a llamar al PAC
    const secondInvoice = await emitElectronicInvoice('ord-m9-1', {
      correlationId: 'corr-inv-m9-2',
    });
    expect(secondInvoice.alreadyIssued).toBe(true);
    expect(secondInvoice.fiscalUuid).toBe(firstInvoice.fiscalUuid);
    expect(pac.stampedRequests).toHaveLength(1);

    // Cancelación CFDI conserva registro e incluye acuse en archivo append-only
    const cancelled = await mod.cancelElectronicInvoice({
      invoiceId: firstInvoice.id,
      motive: '02',
      actorId: 'usr-admin-1',
      correlationId: 'corr-inv-cancel-1',
    });
    expect(cancelled.status).toBe('CANCELLED');
    expect(cancelled.cancellationReason).toBe('SAT_MOTIVE_02');
    const archivesAfterCancel = await repo.listArchivesForInvoice(firstInvoice.id);
    expect(archivesAfterCancel.some((a) => a.artifactKind === 'CANCELLATION_ACK_XML')).toBe(true);
    expect(audit.entries.some((e) => e.action === 'ELECTRONIC_INVOICE_STAMPED')).toBe(true);
    expect(audit.entries.some((e) => e.action === 'ELECTRONIC_INVOICE_CANCELLED')).toBe(true);
  });

  it('valida reglas estrictas SAT CFDI 4.0 para RFC y cifra credenciales PAC con AES-256-GCM + anti-SSRF', async () => {
    const repo = new InMemoryTaxBillingRepository();
    const mod = createTaxBillingModule({ repository: repo });

    // RFC inválido rechazado
    await expect(
      mod.upsertCustomerTaxProfile({
        customerId: 'usr-1',
        countryCode: 'MX',
        taxId: 'RFC-MALO',
        legalName: 'PRUEBA',
        taxRegime: '612',
        defaultUsoCfdi: 'G01',
        fiscalPostalCode: '03100',
      }),
    ).rejects.toThrow(/RFC mexicano inválido/i);

    // RFC genérico con UsoCFDI G01 rechazado (debe ser S01 + 616)
    await expect(
      mod.upsertCustomerTaxProfile({
        customerId: 'usr-1',
        countryCode: 'MX',
        taxId: 'XAXX010101000',
        legalName: 'PUBLICO EN GENERAL',
        taxRegime: '601',
        defaultUsoCfdi: 'G01',
        fiscalPostalCode: '03100',
      }),
    ).rejects.toThrow(/S01|616/i);

    // HttpPacProviderAdapter bloquea SSRF a 169.254.169.254 (R-SEC-07)
    const masterKey = randomBytes(32).toString('hex');
    const encryptedKey = encryptProviderSecret('pac_live_secret_token_xyz', 1, masterKey);
    const ssrfPac = new HttpPacProviderAdapter({
      endpointUrl: 'https://169.254.169.254/latest',
      encryptedApiKey: encryptedKey,
      masterKeyOrKeyRing: masterKey,
    });
    await expect(
      ssrfPac.stampDocument({
        invoiceId: 'inv-1',
        orderId: 'ord-1',
        orderNumber: 'ORD-1',
        documentType: 'CFDI_4_0_INGRESO',
        invoiceSeries: 'A',
        invoiceFolio: 1,
        emitterRfc: 'PCT260101AAA',
        receiverTaxId: 'XAXX010101000',
        xmlPayload: '<cfdi:Comprobante />',
        cadenaOriginal: '||',
        totalCents: 1000,
        currency: 'MXN',
        idempotencyKey: 'idem-ssrf-1',
        correlationId: 'corr-ssrf-1',
        issuedAtIso: '2026-12-01T00:00:00.000Z',
      }),
    ).rejects.toThrow(/SSRF|bloqueada/i);

    // HttpPacProviderAdapter descifra clave en memoria y envía cabeceras idempotentes
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          fiscalUuid: 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE',
          satCertNumber: '00001000000705123456',
          digitalSeal: 'SELLO_PAC_OK',
          satStampDateIso: '2026-12-01T12:00:00.000Z',
          stampedXml: '<cfdi:Comprobante Version="4.0" />',
        }),
        { status: 200 },
      ),
    );
    const validPac = new HttpPacProviderAdapter({
      endpointUrl: 'http://pac-sandbox.local.test',
      encryptedApiKey: encryptedKey,
      masterKeyOrKeyRing: masterKey,
      allowInsecureHttpInTests: true,
      fetchFn: fetchMock,
    });
    const stamped = await validPac.stampDocument({
      invoiceId: 'inv-2',
      orderId: 'ord-2',
      orderNumber: 'ORD-2',
      documentType: 'CFDI_4_0_INGRESO',
      invoiceSeries: 'A',
      invoiceFolio: 2,
      emitterRfc: 'PCT260101AAA',
      receiverTaxId: 'XAXX010101000',
      xmlPayload: '<cfdi:Comprobante />',
      cadenaOriginal: '||',
      totalCents: 1000,
      currency: 'MXN',
      idempotencyKey: 'idem-pac-2',
      correlationId: 'corr-pac-2',
      issuedAtIso: '2026-12-01T12:00:00.000Z',
    });
    expect(stamped.fiscalUuid).toBe('AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE');
    const sentHeaders = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(sentHeaders['Authorization']).toBe('Bearer pac_live_secret_token_xyz');
    expect(sentHeaders['Idempotency-Key']).toBe('idem-pac-2');
    expect(sentHeaders['x-correlation-id']).toBe('corr-pac-2');
  });
});
