'use client';

import { useState } from 'react';
import {
  Archive,
  Calculator,
  CheckCircle2,
  Download,
  FileText,
  Receipt,
  RefreshCw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import type {
  InvoiceArtifactDTO,
  TaxCalculationDTO,
} from '@repo/tax-billing';
import { formatDateTimeMx, formatMoneyCents } from '@/lib/format';
import type { WebTaxBillingSnapshot } from '@/lib/tax-billing-runtime';

type JurisdictionPresetKey = 'MX_CDMX' | 'MX_TIJUANA' | 'US_CA' | 'US_TX' | 'US_OR';

const JURISDICTION_PRESETS: Record<
  JurisdictionPresetKey,
  {
    label: string;
    countryCode: 'MX' | 'US';
    state: string;
    postalCode: string;
    currency: 'MXN' | 'USD';
    priceIncludesTax: boolean;
  }
> = {
  MX_CDMX: {
    label: 'México CDMX (IVA 16%)',
    countryCode: 'MX',
    state: 'CDMX',
    postalCode: '03230',
    currency: 'MXN',
    priceIncludesTax: false,
  },
  MX_TIJUANA: {
    label: 'México Frontera Norte Tijuana (IVA 8%)',
    countryCode: 'MX',
    state: 'Baja California',
    postalCode: '22000',
    currency: 'MXN',
    priceIncludesTax: false,
  },
  US_CA: {
    label: 'EE. UU. California (HW 7.25% / Labor 0%)',
    countryCode: 'US',
    state: 'CA',
    postalCode: '90210',
    currency: 'USD',
    priceIncludesTax: false,
  },
  US_TX: {
    label: 'EE. UU. Texas (HW 6.25% / Labor 6.25%)',
    countryCode: 'US',
    state: 'TX',
    postalCode: '78701',
    currency: 'USD',
    priceIncludesTax: false,
  },
  US_OR: {
    label: 'EE. UU. Oregon (0% Sales Tax)',
    countryCode: 'US',
    state: 'OR',
    postalCode: '97201',
    currency: 'USD',
    priceIncludesTax: false,
  },
};

export function AdminTaxBillingClient({
  initialSnapshot,
}: {
  initialSnapshot: WebTaxBillingSnapshot;
}) {
  const [snapshot, setSnapshot] = useState<WebTaxBillingSnapshot>(initialSnapshot);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedPreset, setSelectedPreset] = useState<JurisdictionPresetKey>('MX_CDMX');
  const [simResult, setSimResult] = useState<TaxCalculationDTO | null>(null);
  const [selectedInvoiceXml, setSelectedInvoiceXml] = useState<InvoiceArtifactDTO | null>(
    initialSnapshot.invoices[0] ?? null,
  );
  const [rfcOverride, setRfcOverride] = useState('MEGC9204151B2');
  const [legalNameOverride, setLegalNameOverride] = useState('CARLOS MENDOZA GARCIA');
  const [usoCfdi, setUsoCfdi] = useState<'G01' | 'G03' | 'S01'>('G01');

  async function refresh() {
    setBusy(true);
    try {
      const res = await fetch('/api/admin/facturacion', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as WebTaxBillingSnapshot;
        setSnapshot(data);
      }
    } finally {
      setBusy(false);
    }
  }

  async function runSimulation(presetKey: JurisdictionPresetKey) {
    setSelectedPreset(presetKey);
    const preset = JURISDICTION_PRESETS[presetKey];
    setBusy(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/admin/facturacion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'SIMULATE_TAX',
          destinationAddress: {
            countryCode: preset.countryCode,
            state: preset.state,
            postalCode: preset.postalCode,
          },
          priceIncludesTax: preset.priceIncludesTax,
          lines: [
            {
              mpn: 'DUAL-RTX4070S-O12G',
              description: 'ASUS Dual GeForce RTX 4070 SUPER 12GB (Hardware)',
              taxCategory: 'HARDWARE',
              satProdServCode: '43201401',
              quantity: 1,
              unitAmountCents: preset.currency === 'MXN' ? 1_200_000 : 60_000,
              currency: preset.currency,
            },
            {
              mpn: 'SRV-LOCAL-PC-ASSEMBLY',
              description: 'Servicio de Armado + QA Térmico 24h (Mano de Obra)',
              taxCategory: 'LABOR',
              satProdServCode: '81111800',
              quantity: 1,
              unitAmountCents: preset.currency === 'MXN' ? 150_000 : 12_000,
              currency: preset.currency,
            },
            {
              mpn: 'SHIP-FEDEX',
              description: 'Envío Paquetería Asegurado',
              taxCategory: 'SHIPPING',
              satProdServCode: '78102200',
              quantity: 1,
              unitAmountCents: preset.currency === 'MXN' ? 25_000 : 3_000,
              currency: preset.currency,
            },
          ],
        }),
      });
      const data = (await res.json()) as WebTaxBillingSnapshot & {
        calculation?: TaxCalculationDTO;
        error?: { message: string };
      };
      if (!res.ok) {
        setErrorMsg(data.error?.message ?? 'Error al simular impuestos.');
        return;
      }
      if (data.calculation) {
        setSimResult(data.calculation);
        setFeedback(
          `Cálculo fiscal completado para ${data.calculation.jurisdiction.countryCode}-${data.calculation.jurisdiction.stateCode} (${data.calculation.jurisdiction.taxRegimeCode}).`,
        );
      }
    } finally {
      setBusy(false);
    }
  }

  async function emitInvoice(orderId: string) {
    setBusy(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/admin/facturacion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'EMIT_INVOICE',
          orderId,
          taxId: rfcOverride.trim() || undefined,
          legalName: legalNameOverride.trim() || undefined,
          usoCfdi,
          taxRegime: rfcOverride.trim().toUpperCase() === 'XAXX010101000' ? '616' : '612',
          fiscalPostalCode: '03230',
        }),
      });
      const data = (await res.json()) as WebTaxBillingSnapshot & {
        invoice?: InvoiceArtifactDTO;
        error?: { code?: string; message: string };
      };
      if (!res.ok) {
        setErrorMsg(`${data.error?.code ?? 'ERROR'}: ${data.error?.message ?? 'Bloqueado'}`);
        return;
      }
      setSnapshot(data);
      if (data.invoice) {
        setSelectedInvoiceXml(data.invoice);
        setFeedback(
          data.invoice.alreadyIssued
            ? `Idempotencia: la orden ya contaba con CFDI ${data.invoice.fiscalUuid}.`
            : `CFDI 4.0 timbrado (${data.invoice.invoiceSeries}-${data.invoice.invoiceFolio}) · UUID ${data.invoice.fiscalUuid}.`,
        );
      }
    } finally {
      setBusy(false);
    }
  }

  async function cancelInvoice(invoiceId: string) {
    setBusy(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/admin/facturacion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'CANCEL_INVOICE',
          invoiceId,
          motive: '02',
        }),
      });
      const data = (await res.json()) as WebTaxBillingSnapshot & {
        invoice?: InvoiceArtifactDTO;
        error?: { message: string };
      };
      if (!res.ok) {
        setErrorMsg(data.error?.message ?? 'Error al cancelar CFDI');
        return;
      }
      setSnapshot(data);
      if (data.invoice) {
        setSelectedInvoiceXml(data.invoice);
        setFeedback(`CFDI ${data.invoice.fiscalUuid} cancelado ante PAC (Acuse archivado en bóveda).`);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            Módulo 9: Fiscalidad, Impuestos Dinámicos y Facturación CFDI 4.0
          </h1>
          <p className="text-xs text-slate-500">
            Cálculo entero por jurisdicción (MX IVA 16%/8%, US Sales Tax HARDWARE vs LABOR), timbrado
            idempotente solo tras captura sin fraude y retención documental inmutable (5 años).
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void refresh()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Actualizar
        </button>
      </div>

      {feedback && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          {feedback}
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-900 flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          {errorMsg}
        </div>
      )}

      {/* Simulador Fiscal Multi-Jurisdicción */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Calculator className="h-4 w-4 text-blue-600" />
            Calculadora Fiscal Determinista (`calculateOrderTaxes` · HARDWARE vs LABOR)
          </h2>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(JURISDICTION_PRESETS) as JurisdictionPresetKey[]).map((key) => (
              <button
                key={key}
                type="button"
                disabled={busy}
                onClick={() => void runSimulation(key)}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                  selectedPreset === key && simResult
                    ? 'border-blue-600 bg-blue-50 text-blue-900'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                {JURISDICTION_PRESETS[key].label}
              </button>
            ))}
          </div>
        </div>

        {simResult && (
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-slate-900">
                Régimen aplicado: {simResult.jurisdiction.taxRegimeCode} (
                {simResult.jurisdiction.countryCode}-{simResult.jurisdiction.stateCode} CP{' '}
                {simResult.jurisdiction.postalCode})
              </span>
              <span className="font-mono font-bold text-slate-900">
                Subtotal: {formatMoneyCents(simResult.subtotalExTaxCents, simResult.currency)} ·
                Impuestos: {formatMoneyCents(simResult.taxTotalCents, simResult.currency)} · Total:{' '}
                {formatMoneyCents(simResult.grandTotalCents, simResult.currency)}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                <div className="text-slate-500">Hardware (H87)</div>
                <div className="font-bold text-slate-900 tabular-nums">
                  Impuesto:{' '}
                  {formatMoneyCents(
                    simResult.breakdownByCategory.hardware.taxCents,
                    simResult.currency,
                  )}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                <div className="text-slate-500">Mano de Obra / Armado (E48)</div>
                <div className="font-bold text-slate-900 tabular-nums">
                  Impuesto:{' '}
                  {formatMoneyCents(
                    simResult.breakdownByCategory.labor.taxCents,
                    simResult.currency,
                  )}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                <div className="text-slate-500">Envío / Flete (E48)</div>
                <div className="font-bold text-slate-900 tabular-nums">
                  Impuesto:{' '}
                  {formatMoneyCents(
                    simResult.breakdownByCategory.shipping.taxCents,
                    simResult.currency,
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Emisor CFDI 4.0 y Elegibilidad por Orden */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Receipt className="h-4 w-4 text-emerald-600" />
            Emisión CFDI 4.0 por Orden (`emitElectronicInvoice`)
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">RFC Receptor</label>
              <input
                value={rfcOverride}
                onChange={(e) => setRfcOverride(e.target.value.toUpperCase())}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                placeholder="MEGC9204151B2"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Razón Social</label>
              <input
                value={legalNameOverride}
                onChange={(e) => setLegalNameOverride(e.target.value.toUpperCase())}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Uso CFDI</label>
              <select
                value={usoCfdi}
                onChange={(e) => setUsoCfdi(e.target.value as 'G01' | 'G03' | 'S01')}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
              >
                <option value="G01">G01 - Adquisición mercancías</option>
                <option value="G03">G03 - Gastos en general</option>
                <option value="S01">S01 - Sin efectos fiscales</option>
              </select>
            </div>
          </div>

          <div className="space-y-2.5">
            {snapshot.eligibleOrders.map((ord) => {
              const blockedByFraud = ord.status === 'MANUAL_FRAUD_REVIEW';
              const notCaptured = ord.paymentStatus !== 'captured';
              return (
                <div
                  key={ord.orderId}
                  className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <div className="font-bold text-slate-900">
                      {ord.orderNumber}{' '}
                      <span className="font-mono text-[11px] text-slate-500">({ord.orderId})</span>
                    </div>
                    <div className="text-slate-600">
                      Estado: <code>{ord.status}</code> · Pago: <code>{ord.paymentStatus}</code> ·
                      Fraude: <code>{ord.fraudRiskLevel}</code> · Total:{' '}
                      <strong>{formatMoneyCents(ord.totalCents)}</strong>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void emitInvoice(ord.orderId)}
                    className={`rounded-lg px-3 py-1.5 font-semibold text-white ${
                      blockedByFraud || notCaptured
                        ? 'bg-amber-700 hover:bg-amber-800'
                        : 'bg-slate-900 hover:bg-blue-700'
                    }`}
                  >
                    {ord.hasActiveInvoice
                      ? 'Consultar CFDI (Idempotente)'
                      : blockedByFraud || notCaptured
                        ? 'Probar Bloqueo Fiscal'
                        : 'Timbrar CFDI 4.0'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {/* Bóveda Documental Inmutable */}
        <div className="lg:col-span-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Archive className="h-4 w-4 text-purple-600" />
            Bóveda Fiscal y Retención Documental ({snapshot.invoices.length} comprobantes)
          </h2>

          {snapshot.invoices.length === 0 ? (
            <p className="text-xs text-slate-500">
              Aún no se han timbrado comprobantes en esta sesión. Haz clic en &quot;Timbrar CFDI
              4.0&quot; sobre una orden capturada como <code>ORD-2026-0104</code>.
            </p>
          ) : (
            <div className="space-y-3 max-h-96 overflow-y-auto">
              {snapshot.invoices.map((inv) => {
                const archives = snapshot.archivesByInvoiceId[inv.id] ?? [];
                return (
                  <div
                    key={inv.id}
                    className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-slate-900">
                        {inv.invoiceSeries}-{inv.invoiceFolio} · {inv.orderNumber}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-bold ${
                          inv.status === 'STAMPED'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-rose-100 text-rose-800'
                        }`}
                      >
                        {inv.status}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-600">
                      UUID SAT: {inv.fiscalUuid}
                    </div>
                    <div className="text-slate-600">
                      Receptor: <strong>{inv.receiver.taxId}</strong> ({inv.receiver.usoCfdi}) ·
                      Total: <strong>{formatMoneyCents(inv.grandTotalCents, inv.currency)}</strong>{' '}
                      (IVA HW {formatMoneyCents(inv.hardwareTaxCents, inv.currency)} · Labor{' '}
                      {formatMoneyCents(inv.laborTaxCents, inv.currency)})
                    </div>
                    <div className="text-[11px] text-slate-500">
                      SHA-256 XML: <code className="break-all">{inv.xmlSha256}</code> · Retención
                      hasta: {formatDateTimeMx(inv.retentionUntilIso)} ({archives.length} artefactos
                      append-only)
                    </div>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setSelectedInvoiceXml(inv)}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-100"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        Ver XML CFDI 4.0
                      </button>
                      <a
                        href={`/api/orders/${encodeURIComponent(inv.orderId)}/invoice?download=xml&invoiceId=${encodeURIComponent(inv.id)}`}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-100"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Descargar XML
                      </a>
                      {inv.status === 'STAMPED' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void cancelInvoice(inv.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-rose-300 bg-rose-50 px-2.5 py-1 font-semibold text-rose-800 hover:bg-rose-100"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          Cancelar CFDI (Motivo 02)
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {selectedInvoiceXml && (
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-slate-700">
                Vista XML Timbrado ({selectedInvoiceXml.fiscalUuid})
              </div>
              <pre className="max-h-56 overflow-auto rounded-xl bg-slate-900 p-3 text-[11px] font-mono text-emerald-300">
                {selectedInvoiceXml.xmlContent}
              </pre>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
