import { beforeEach, describe, expect, it } from 'vitest';
import { bffClient } from '@/lib/bff-client';
import { resetSandboxStateForTests } from '@/lib/sandbox/store';
import { type SessionUser } from '@repo/security';

const ADMIN_MFA: SessionUser = {
  userId: 'usr_admin_1',
  displayName: 'Admin MFA',
  email: 'admin@pctienda.mx',
  appMetadata: { role: 'admin' },
  aal: 'aal2',
  exp: Math.floor(Date.now() / 1000) + 3600,
};

describe('Módulo 8 en apps/web — Conciliación Triple Match, SLA Mayoristas y Masking PII', () => {
  beforeEach(() => {
    resetSandboxStateForTests();
  });

  it('ejecuta conciliación Triple Match cuadrada y detecta discrepancias disparando alerta P1', async () => {
    const matched = await bffClient.observability.runDailyReconciliation(
      { targetDateISO: '2026-12-01', currency: 'MXN', injectDiscrepancyCents: 0 },
      ADMIN_MFA,
      'corr-web-m8-1',
    );
    expect(matched.status).toBe('MATCHED');
    expect(matched.discrepancyCents).toBe(0);
    expect(matched.ordersPaidCount).toBe(1);

    const mismatch = await bffClient.observability.runDailyReconciliation(
      { targetDateISO: '2026-12-01', currency: 'MXN', injectDiscrepancyCents: 4950 },
      ADMIN_MFA,
      'corr-web-m8-2',
    );
    expect(mismatch.status).toBe('DISCREPANCY_FOUND');
    expect(mismatch.discrepancyCents).toBe(4950);
    expect(mismatch.alertTriggered).toBe(true);

    const snap = await bffClient.observability.getSnapshot();
    expect(snap.alerts.length).toBeGreaterThanOrEqual(1);
    const alertId = snap.alerts[0]?.id;
    if (!alertId) throw new Error('expected alertId');

    const acked = await bffClient.observability.acknowledgeAlert(
      alertId,
      ADMIN_MFA,
      'corr-web-m8-3',
    );
    expect(acked.acknowledgedBy).toBe(ADMIN_MFA.userId);
  });

  it('evalúa salud de mayoristas en web sandbox y enmascara PII/secretos en logs', async () => {
    const evalRes = await bffClient.observability.evaluateSupplierHealth(
      { simulateCtStockRejections: true },
      ADMIN_MFA,
      'corr-web-sla-1',
    );
    const ct = evalRes.suppliers.find((s) => s.supplierCode === 'CT_INTERNACIONAL');
    expect(ct?.actionTaken).toBe('OPENED_CIRCUIT');
    expect(ct?.newCircuitState).toBe('OPEN');

    const logEntry = await bffClient.observability.emitTestRedactedLog(
      {
        sampleEmail: 'carlos.mendoza@pctienda.mx',
        samplePhone: '5512345678',
        sampleSecretToken: 'sk_live_secret_web_test_12345',
      },
      ADMIN_MFA,
      'corr-web-log-1',
    );
    expect(logEntry?.message).toContain('ca***@pctienda.mx');
    expect(logEntry?.message).not.toContain('carlos.mendoza@pctienda.mx');
    expect(logEntry?.meta?.['phone']).toBe('******5678');
    expect(logEntry?.meta?.['apiSecret']).toBe('[REDACTED_SECRET]');
  });
});
