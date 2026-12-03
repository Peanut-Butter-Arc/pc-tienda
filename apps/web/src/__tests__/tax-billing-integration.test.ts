import { beforeEach, describe, expect, it } from 'vitest';
import { bffClient } from '@/lib/bff-client';
import { resetSandboxStateForTests } from '@/lib/sandbox/store';
import { toMoneyCents } from '@/lib/domain';
import type { SessionUser } from '@repo/security';

const CUSTOMER_A: SessionUser = {
  userId: 'usr_cliente_a',
  displayName: 'Carlos M.',
  email: 'carlos@ejemplo.mx',
  appMetadata: { role: 'customer' },
  aal: 'aal1',
  exp: Math.floor(Date.now() / 1000) + 3600,
};

const CUSTOMER_B: SessionUser = {
  userId: 'usr_cliente_b',
  displayName: 'Ana L.',
  email: 'ana@ejemplo.mx',
  appMetadata: { role: 'customer' },
  aal: 'aal1',
  exp: Math.floor(Date.now() / 1000) + 3600,
};

const ADMIN_MFA: SessionUser = {
  userId: 'usr_admin_1',
  displayName: 'Admin MFA',
  email: 'admin@pctienda.mx',
  appMetadata: { role: 'admin' },
  aal: 'aal2',
  exp: Math.floor(Date.now() / 1000) + 3600,
};

describe('Módulo 9 en apps/web — Fiscalidad Dinámica, CFDI 4.0, Retención y Bloqueos Antifraude', () => {
  beforeEach(() => {
    resetSandboxStateForTests();
  });

  it('calcula impuestos dinámicos MX 16%, Frontera 8% y EE. UU. California (HARDWARE vs LABOR) vía BFF', async () => {
    const mxStd = await bffClient.taxBilling.calculateTaxes(
      [
        {
          description: 'GPU RTX 4070 SUPER',
          taxCategory: 'HARDWARE',
          quantity: 1,
          unitAmountCents: toMoneyCents(1_000_000) as unknown as Parameters<typeof bffClient.taxBilling.calculateTaxes>[0][number]['unitAmountCents'],
          priceIncludesTax: false,
        },
      ],
      { countryCode: 'MX', state: 'CDMX', postalCode: '03100' },
    );
    expect(mxStd.jurisdiction.taxRegimeCode).toBe('MX_IVA_STANDARD_16');
    expect(mxStd.taxTotalCents).toBe(160_000);

    const mxBorder = await bffClient.taxBilling.calculateTaxes(
      [
        {
          description: 'GPU RTX 4070 SUPER',
          taxCategory: 'HARDWARE',
          quantity: 1,
          unitAmountCents: toMoneyCents(1_000_000) as unknown as Parameters<typeof bffClient.taxBilling.calculateTaxes>[0][number]['unitAmountCents'],
          priceIncludesTax: false,
        },
      ],
      { countryCode: 'MX', state: 'Baja California', postalCode: '22000' },
    );
    expect(mxBorder.jurisdiction.taxRegimeCode).toBe('MX_IVA_BORDER_8');
    expect(mxBorder.taxTotalCents).toBe(80_000);

    const usCa = await bffClient.taxBilling.calculateTaxes(
      [
        {
          description: 'Custom PC Hardware',
          taxCategory: 'HARDWARE',
          quantity: 1,
          unitAmountCents: toMoneyCents(100_000, 'USD') as unknown as Parameters<typeof bffClient.taxBilling.calculateTaxes>[0][number]['unitAmountCents'],
          currency: 'USD',
        },
        {
          description: 'Assembly Labor',
          taxCategory: 'LABOR',
          quantity: 1,
          unitAmountCents: toMoneyCents(20_000, 'USD') as unknown as Parameters<typeof bffClient.taxBilling.calculateTaxes>[0][number]['unitAmountCents'],
          currency: 'USD',
        },
      ],
      { countryCode: 'US', state: 'CA', postalCode: '90210' },
    );
    expect(usCa.breakdownByCategory.hardware.taxCents).toBe(7_250);
    expect(usCa.breakdownByCategory.labor.taxCents).toBe(0);
  });

  it('bloquea facturación en MANUAL_FRAUD_REVIEW y pre-autorización; emite CFDI 4.0 idempotente tras captura y aisla por propietario', async () => {
    // 1. Orden ord_demo_105 está en MANUAL_FRAUD_REVIEW -> debe bloquearse con 403
    await expect(
      bffClient.taxBilling.emitOrderInvoice('ord_demo_105', ADMIN_MFA, {
        correlationId: 'corr-web-m9-fraud',
      }),
    ).rejects.toMatchObject({ statusCode: 403 });

    // 2. Customer B no puede emitir ni consultar factura de orden de Customer A (ord_demo_104)
    await expect(
      bffClient.taxBilling.emitOrderInvoice('ord_demo_104', CUSTOMER_B, {
        correlationId: 'corr-web-m9-cross',
      }),
    ).rejects.toMatchObject({ statusCode: 403 });

    await expect(
      bffClient.taxBilling.listOrderInvoices('ord_demo_104', CUSTOMER_B),
    ).rejects.toMatchObject({ statusCode: 403 });

    // 3. Customer A emite CFDI 4.0 sobre su orden capturada ord_demo_104
    const invoice = await bffClient.taxBilling.emitOrderInvoice('ord_demo_104', CUSTOMER_A, {
      correlationId: 'corr-web-m9-ok',
    });
    expect(invoice.alreadyIssued).toBe(false);
    expect(invoice.status).toBe('STAMPED');
    expect(invoice.receiver.taxId).toBe('MEGC9204151B2');
    expect(invoice.grandTotalCents).toBe(2_264_700);
    expect(invoice.xmlContent).toContain('tfd:TimbreFiscalDigital');

    // 4. Idempotencia en segunda solicitud
    const second = await bffClient.taxBilling.emitOrderInvoice('ord_demo_104', CUSTOMER_A, {
      correlationId: 'corr-web-m9-dup',
    });
    expect(second.alreadyIssued).toBe(true);
    expect(second.fiscalUuid).toBe(invoice.fiscalUuid);

    // 5. Snapshot admin muestra factura y 4 archivos en retención
    const snap = await bffClient.taxBilling.getAdminSnapshot();
    expect(snap.invoices).toHaveLength(1);
    expect(snap.archivesByInvoiceId[invoice.id]).toHaveLength(4);

    // 6. Cancelación admin conserva archivo de acuse
    const cancelled = await bffClient.taxBilling.cancelOrderInvoice(
      { invoiceId: invoice.id, motive: '02' },
      ADMIN_MFA,
      'corr-web-m9-cancel',
    );
    expect(cancelled.status).toBe('CANCELLED');
    const afterList = await bffClient.taxBilling.listOrderInvoices('ord_demo_104', ADMIN_MFA);
    expect(afterList.archivesByInvoiceId[invoice.id]).toHaveLength(5);
  });
});
