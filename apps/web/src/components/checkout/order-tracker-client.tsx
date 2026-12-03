'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Download,
  Package,
  Receipt,
  RefreshCw,
  Truck,
  Wrench,
} from 'lucide-react';
import type { InvoiceArtifactDTO } from '@repo/tax-billing';
import { RealtimeBadge } from '@/components/realtime/realtime-badge';
import { useRealtimeOrderTracker } from '@/components/realtime/use-realtime';
import type { FulfillmentStatusDTO, OrderStatusDTO } from '@/lib/contracts';
import { formatDateTimeMx, formatMoneyCents } from '@/lib/format';

export function OrderTrackerClient({
  orderId,
  initialOrder,
  initialSubOrders,
  initialInvoices = [],
  initialError,
}: {
  orderId: string;
  initialOrder: OrderStatusDTO | null;
  initialSubOrders: FulfillmentStatusDTO[];
  initialInvoices?: InvoiceArtifactDTO[];
  initialError: string | null;
}) {
  const { order, subOrders, connectionState, error, lastEventAt, resyncOrder } =
    useRealtimeOrderTracker(orderId, initialOrder, initialSubOrders);
  const [invoices, setInvoices] = useState<InvoiceArtifactDTO[]>(initialInvoices);
  const [rfcInput, setRfcInput] = useState('MEGC9204151B2');
  const [legalNameInput, setLegalNameInput] = useState('CARLOS MENDOZA GARCIA');
  const [usoCfdiInput, setUsoCfdiInput] = useState<'G01' | 'G03' | 'S01'>('G01');
  const [invoiceBusy, setInvoiceBusy] = useState(false);
  const [invoiceMessage, setInvoiceMessage] = useState<string | null>(null);
  const [invoiceError, setInvoiceError] = useState<string | null>(null);

  async function handleRequestInvoice() {
    if (!order) return;
    setInvoiceBusy(true);
    setInvoiceMessage(null);
    setInvoiceError(null);
    try {
      const normalizedRfc = rfcInput.trim().toUpperCase();
      const res = await fetch(`/api/orders/${encodeURIComponent(order.id)}/invoice`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          taxId: normalizedRfc || undefined,
          legalName: legalNameInput.trim().toUpperCase() || undefined,
          taxRegime: normalizedRfc === 'XAXX010101000' ? '616' : '612',
          usoCfdi: normalizedRfc === 'XAXX010101000' ? 'S01' : usoCfdiInput,
          fiscalPostalCode: '03230',
        }),
      });
      const data = (await res.json()) as {
        invoice?: InvoiceArtifactDTO;
        invoices?: InvoiceArtifactDTO[];
        error?: { code?: string; message?: string };
      };
      if (!res.ok) {
        setInvoiceError(
          `${data.error?.code ?? 'ERROR'}: ${data.error?.message ?? 'No se pudo emitir la factura.'}`,
        );
        return;
      }
      if (data.invoices) {
        setInvoices(data.invoices);
      }
      if (data.invoice) {
        setInvoiceMessage(`CFDI 4.0 timbrado: UUID ${data.invoice.fiscalUuid}`);
      }
    } catch {
      setInvoiceError('Error de red al solicitar CFDI 4.0.');
    } finally {
      setInvoiceBusy(false);
    }
  }

  const activeError = error ?? (!order ? initialError : null);

  if (activeError && !order) {
    return (
      <div className="max-w-xl mx-auto rounded-2xl border border-rose-200 bg-white p-8 shadow-sm space-y-4">
        <div className="flex items-center gap-2 text-rose-700 font-bold">
          <AlertTriangle className="h-5 w-5" />
          Acceso denegado o orden no disponible (R-SEC-02 / R-DB-04)
        </div>
        <p className="text-sm text-slate-600">{activeError}</p>
        <p className="text-xs text-slate-500">
          Sugerencia sandbox: cambia tu sesión en la barra superior a <strong>Cliente A</strong>{' '}
          para ver <code>ord_demo_104</code>, o a <strong>Admin MFA</strong> para inspeccionar
          cualquier orden.
        </p>
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-blue-600 hover:underline"
        >
          <ArrowLeft className="h-4 w-4" />
          Volver al catálogo
        </Link>
      </div>
    );
  }

  if (!order) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-sm text-slate-500">
        Cargando seguimiento en tiempo real...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/#catalogo"
          className="inline-flex items-center gap-1.5 rounded-full bg-white border border-[#0e1b4d]/15 px-4 py-2 text-xs sm:text-sm font-bold text-[#0e1b4d] hover:border-[#005bd3] hover:text-[#005bd3]"
        >
          <ArrowLeft className="h-4 w-4" />
          Volver a la tienda
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <RealtimeBadge state={connectionState} label={`Canal order:${order.id}`} />
          <button
            type="button"
            onClick={() => void resyncOrder()}
            className="inline-flex items-center gap-1 rounded-full border border-[#0e1b4d]/15 bg-white px-3.5 py-1.5 text-xs font-bold text-[#0e1b4d] hover:bg-[#eff0f5]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Re-sincronizar
          </button>
        </div>
      </div>

      {/* Cabecera de Orden Padre */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Orden Padre Financiera
            </div>
            <h1 className="text-2xl font-bold text-slate-900">{order.orderNumber}</h1>
            <p className="text-xs text-slate-500 mt-1">
              Destino: {order.shippingCityState} · Actualizado: {formatDateTimeMx(order.updatedAt)}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-lg bg-slate-900 px-3 py-1.5 font-mono text-xs font-bold text-white">
              {order.status}
            </span>
            <span className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 font-mono text-xs font-semibold text-emerald-800">
              Pago: {order.paymentStatus}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 text-xs">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="text-slate-500">Total cobrado</div>
            <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">
              {formatMoneyCents(order.totalCents)}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="text-slate-500">Pasarela</div>
            <div className="font-semibold text-slate-900 uppercase mt-0.5">
              {order.gateway} ({order.paymentMethodKind})
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="text-slate-500">Riesgo Antifraude</div>
            <div className="font-semibold text-slate-900 mt-0.5">
              {order.fraudRiskLevel} ({order.fraudRiskScore}/100)
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="text-slate-500">Sub-órdenes (Split)</div>
            <div className="font-semibold text-slate-900 mt-0.5">
              {subOrders.length} despacho(s) independientes
            </div>
          </div>
        </div>

        {lastEventAt && (
          <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-800 flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4" />
            Actualización recibida en tiempo real vía SSE sin recargar página ({lastEventAt}).
          </div>
        )}
      </section>

      {/* Sub-órdenes de Despacho (R-ARCH-04) */}
      <section className="space-y-4">
        <h2 className="text-lg font-bold text-slate-900">
          Sub-órdenes de Despacho Independientes (R-ARCH-04)
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {subOrders.map((sub) => (
            <article
              key={sub.id}
              className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  {sub.sourceType === 'LOCAL_WAREHOUSE' ? (
                    <Package className="h-5 w-5 text-emerald-600" />
                  ) : sub.sourceType === 'LOCAL_ASSEMBLY' ? (
                    <Wrench className="h-5 w-5 text-purple-600" />
                  ) : (
                    <Truck className="h-5 w-5 text-blue-600" />
                  )}
                  <div>
                    <div className="font-bold text-slate-900 text-sm">{sub.warehouseLabel}</div>
                    <div className="text-xs text-slate-500">
                      {sub.supplierCode} · ETA {sub.etaLabel}
                    </div>
                  </div>
                </div>
                <span className="rounded-md bg-blue-50 border border-blue-200 px-2.5 py-1 font-mono text-[11px] font-bold text-blue-900">
                  {sub.status}
                </span>
              </div>

              <div className="rounded-xl border border-slate-100 bg-slate-50 p-3 text-xs space-y-1">
                {sub.supplierOrderFolio && (
                  <div className="flex justify-between">
                    <span className="text-slate-500">Folio Mayorista CT:</span>
                    <span className="font-mono font-semibold text-slate-900">
                      {sub.supplierOrderFolio} (ref #{sub.supplierNumericRef})
                    </span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-slate-500">Paquetería / Guía:</span>
                  <span className="font-mono font-semibold text-slate-900">
                    {sub.trackingNumber
                      ? `${sub.carrier ?? ''} · ${sub.trackingNumber}`
                      : 'Pendiente de asignación'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Costo de envío sub-orden:</span>
                  <span className="tabular-nums font-semibold text-slate-900">
                    {formatMoneyCents(sub.shippingCostCents)}
                  </span>
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-700">Artículos y Seriales</div>
                {sub.items.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-lg border border-slate-200 p-2.5 text-xs space-y-1"
                  >
                    <div className="flex justify-between font-medium text-slate-900">
                      <span>
                        {item.quantity}x {item.productName}
                      </span>
                      <span className="tabular-nums">{formatMoneyCents(item.unitRetailCents)}</span>
                    </div>
                    <div className="text-slate-500 font-mono text-[11px]">
                      SKU Snapshot: {item.supplierSkuSnapshot ?? item.mpn}
                    </div>
                    {item.serialNumbers.length > 0 && (
                      <div className="text-emerald-700 font-mono text-[11px]">
                        Números de serie registrados: {item.serialNumbers.join(', ')}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* Facturación Electrónica CFDI 4.0 (Módulo 9) */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
              <Receipt className="h-5 w-5 text-blue-600" />
              Facturación Electrónica CFDI 4.0 (Módulo 9)
            </h2>
            <p className="text-xs text-slate-500">
              Disponible únicamente tras captura definitiva del pago y sin retención antifraude.
            </p>
          </div>
          {invoices[0]?.status === 'STAMPED' && (
            <a
              href={`/api/orders/${encodeURIComponent(order.id)}/invoice?download=xml&invoiceId=${encodeURIComponent(invoices[0].id)}`}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              <Download className="h-3.5 w-3.5" />
              Descargar XML CFDI 4.0
            </a>
          )}
        </div>

        {invoiceMessage && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
            {invoiceMessage}
          </div>
        )}
        {invoiceError && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            {invoiceError}
          </div>
        )}

        {invoices.length > 0 ? (
          <div className="space-y-2.5">
            {invoices.map((inv) => (
              <div
                key={inv.id}
                className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs space-y-1.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-slate-900">
                    Comprobante {inv.invoiceSeries}-{inv.invoiceFolio} ({inv.documentType})
                  </span>
                  <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 font-mono font-bold text-emerald-800">
                    {inv.status}
                  </span>
                </div>
                <div className="font-mono text-slate-700">UUID SAT: {inv.fiscalUuid}</div>
                <div className="text-slate-600">
                  RFC Receptor: <strong>{inv.receiver.taxId}</strong> · UsoCFDI:{' '}
                  <code>{inv.receiver.usoCfdi}</code> · Forma Pago SAT:{' '}
                  <code>{inv.paymentFormSat}</code> ({inv.paymentMethodSat})
                </div>
                <div className="text-slate-600">
                  Subtotal: {formatMoneyCents(inv.subtotalExTaxCents, inv.currency)} · IVA Total:{' '}
                  {formatMoneyCents(inv.taxTotalCents, inv.currency)} · Total:{' '}
                  <strong>{formatMoneyCents(inv.grandTotalCents, inv.currency)}</strong>
                </div>
                <div className="text-[11px] text-slate-500">
                  Retención documental garantizada hasta: {formatDateTimeMx(inv.retentionUntilIso)} ·
                  SHA-256: <code className="break-all">{inv.xmlSha256.slice(0, 24)}…</code>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs items-end">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">RFC Receptor</label>
              <input
                value={rfcInput}
                onChange={(e) => setRfcInput(e.target.value.toUpperCase())}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Razón Social</label>
              <input
                value={legalNameInput}
                onChange={(e) => setLegalNameInput(e.target.value.toUpperCase())}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Uso CFDI</label>
              <select
                value={usoCfdiInput}
                onChange={(e) => setUsoCfdiInput(e.target.value as 'G01' | 'G03' | 'S01')}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono"
              >
                <option value="G01">G01 - Adquisición mercancías</option>
                <option value="G03">G03 - Gastos en general</option>
                <option value="S01">S01 - Sin efectos fiscales</option>
              </select>
            </div>
            <button
              type="button"
              disabled={invoiceBusy}
              onClick={() => void handleRequestInvoice()}
              className="rounded-full bg-[#005bd3] px-5 py-2.5 text-xs font-bold text-white hover:bg-[#4770db] disabled:opacity-60 transition-colors"
            >
              {invoiceBusy ? 'Timbrando CFDI...' : 'Solicitar Factura CFDI 4.0'}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
