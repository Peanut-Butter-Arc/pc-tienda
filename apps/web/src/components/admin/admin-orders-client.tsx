'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  AlertOctagon,
  BookOpen,
  CheckCircle2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type {
  FulfillmentStatus,
  FulfillmentStatusDTO,
  LedgerEntryDTO,
  OrderStatusDTO,
} from '@/lib/contracts';
import { formatDateTimeMx, formatMoneyCents } from '@/lib/format';
import type { AuditLogEntry, DeadLetterJobRecord } from '@/lib/sandbox/seed';

export function AdminOrdersClient({
  initialOrders,
  initialFulfillments,
  initialDlqJobs,
  initialLedger,
  initialAuditLogs,
}: {
  initialOrders: OrderStatusDTO[];
  initialFulfillments: FulfillmentStatusDTO[];
  initialDlqJobs: DeadLetterJobRecord[];
  initialLedger: LedgerEntryDTO[];
  initialAuditLogs: AuditLogEntry[];
}) {
  const [orders, setOrders] = useState(initialOrders);
  const [fulfillments, setFulfillments] = useState(initialFulfillments);
  const [dlqJobs, setDlqJobs] = useState(initialDlqJobs);
  const [ledger, setLedger] = useState(initialLedger);
  const [auditLogs, setAuditLogs] = useState(initialAuditLogs);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  async function refreshAll() {
    const res = await fetch('/api/admin/orders', { cache: 'no-store' });
    if (!res.ok) return;
    const data = (await res.json()) as {
      orders: OrderStatusDTO[];
      fulfillments: FulfillmentStatusDTO[];
      dlqJobs: DeadLetterJobRecord[];
      ledgerEntries: LedgerEntryDTO[];
      auditLogs: AuditLogEntry[];
    };
    setOrders(data.orders);
    setFulfillments(data.fulfillments);
    setDlqJobs(data.dlqJobs);
    setLedger(data.ledgerEntries);
    setAuditLogs(data.auditLogs);
  }

  async function handleFraudReview(orderId: string, decision: 'APPROVE' | 'REJECT') {
    setBusyId(orderId);
    setBanner(null);
    try {
      const res = await fetch('/api/admin/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'REVIEW_FRAUD', orderId, decision }),
      });
      if (res.ok) {
        setBanner(
          decision === 'APPROVE'
            ? `Orden ${orderId} aprobada y despachada a mayoristas / bodega.`
            : `Orden ${orderId} rechazada, reembolsada y stock liberado.`
        );
        await refreshAll();
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleAdvanceFulfillment(fulfillmentId: string, nextStatus: FulfillmentStatus) {
    setBusyId(fulfillmentId);
    setBanner(null);
    try {
      const res = await fetch('/api/admin/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'ADVANCE_FULFILLMENT', fulfillmentId, nextStatus }),
      });
      if (res.ok) {
        setBanner(`Sub-orden ${fulfillmentId} actualizada a ${nextStatus} (evento Realtime emitido).`);
        await refreshAll();
      } else {
        const err = (await res.json()) as { error?: { message: string } };
        setBanner(err.error?.message ?? 'Error al avanzar sub-orden.');
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleReplayDlq(dlqId: string) {
    setBusyId(dlqId);
    setBanner(null);
    try {
      const res = await fetch('/api/admin/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'REPLAY_DLQ', dlqId }),
      });
      if (res.ok) {
        setBanner(`Job DLQ ${dlqId} re-procesado y marcado REPLAYED.`);
        await refreshAll();
      }
    } finally {
      setBusyId(null);
    }
  }

  function getNextAction(sub: FulfillmentStatusDTO): { label: string; next: FulfillmentStatus } | null {
    switch (sub.status) {
      case 'PICKING_LOCAL':
      case 'WAITING_BUILD_BENCH':
        return { label: 'Marcar Listo p/ Envío/Mostrador', next: 'READY_FOR_PICKUP_OR_COURIER' };
      case 'READY_FOR_PICKUP_OR_COURIER':
        return { label: 'Marcar Entregado', next: 'DELIVERED' };
      case 'SUPPLIER_ACCEPTED':
        return { label: 'Simular Guía En Tránsito', next: 'IN_TRANSIT' };
      case 'IN_TRANSIT':
        return { label: 'Confirmar Entrega Carrier', next: 'DELIVERED' };
      default:
        return null;
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold text-slate-900">
          Gestión de Split-Orders, Antifraude (R-SEC-05) y DLQ
        </h1>
        <button
          type="button"
          onClick={() => void refreshAll()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Actualizar
        </button>
      </div>

      {banner && (
        <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs font-medium text-blue-900">
          {banner}
        </div>
      )}

      {/* Órdenes Padre y Sub-órdenes */}
      <section className="space-y-4">
        {orders.map((order) => {
          const subs = fulfillments.filter((f) => f.orderId === order.id);
          return (
            <article
              key={order.id}
              className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4"
            >
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-slate-900 text-base">{order.orderNumber}</span>
                    <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[11px] font-bold text-white">
                      {order.status}
                    </span>
                    <span
                      className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                        order.fraudRiskLevel === 'HIGH'
                          ? 'bg-rose-100 text-rose-800'
                          : 'bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      Riesgo: {order.fraudRiskLevel} ({order.fraudRiskScore} pts)
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    Cliente: {order.customerId} · {order.shippingCityState} · Total:{' '}
                    <strong className="text-slate-900 tabular-nums">
                      {formatMoneyCents(order.totalCents)}
                    </strong>
                  </div>
                  {order.fraudTriggeredRules.length > 0 && (
                    <div className="text-[11px] font-mono text-rose-700 mt-1">
                      Reglas disparadas: {order.fraudTriggeredRules.join(', ')}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/orden/${order.id}`}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Abrir Vista Realtime Cliente
                  </Link>
                  {order.status === 'MANUAL_FRAUD_REVIEW' && (
                    <>
                      <button
                        type="button"
                        disabled={busyId === order.id}
                        onClick={() => void handleFraudReview(order.id, 'APPROVE')}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Aprobar y Despachar
                      </button>
                      <button
                        type="button"
                        disabled={busyId === order.id}
                        onClick={() => void handleFraudReview(order.id, 'REJECT')}
                        className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        Rechazar y Reembolsar
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
                {subs.map((sub) => {
                  const nextAct = getNextAction(sub);
                  return (
                    <div
                      key={sub.id}
                      className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs flex flex-col justify-between gap-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="font-bold text-slate-900">{sub.warehouseLabel}</div>
                          <div className="text-slate-500 font-mono text-[11px]">
                            {sub.id} · {sub.supplierOrderFolio ?? sub.sourceType}
                          </div>
                        </div>
                        <span className="rounded bg-blue-100 px-2 py-0.5 font-mono text-[10px] font-bold text-blue-900">
                          {sub.status}
                        </span>
                      </div>

                      <div className="flex items-center justify-between pt-1">
                        <span className="text-slate-500">
                          {sub.items.length} ítem(s) · Tracking: {sub.trackingNumber ?? '—'}
                        </span>
                        {nextAct && (
                          <button
                            type="button"
                            disabled={busyId === sub.id}
                            onClick={() => void handleAdvanceFulfillment(sub.id, nextAct.next)}
                            className="rounded bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700"
                          >
                            {nextAct.label}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </article>
          );
        })}
      </section>

      {/* Dead Letter Queue (DLQ) + Libro Contable + Audit Logs */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <div className="flex items-center gap-2">
            <AlertOctagon className="h-5 w-5 text-amber-600" />
            <h2 className="text-base font-bold text-slate-900">
              Dead Letter Queue (DLQ — Módulo 6)
            </h2>
          </div>
          <div className="space-y-3">
            {dlqJobs.map((job) => (
              <div
                key={job.id}
                className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs space-y-2"
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono font-bold text-slate-900">
                    {job.id} · {job.referenceId}
                  </span>
                  <span
                    className={`rounded px-2 py-0.5 font-semibold ${
                      job.status === 'PENDING_REPLAY'
                        ? 'bg-amber-100 text-amber-900'
                        : 'bg-emerald-100 text-emerald-900'
                    }`}
                  >
                    {job.status}
                  </span>
                </div>
                <div className="text-rose-700 font-mono text-[11px]">{job.lastError}</div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">
                    Intentos: {job.attempts} · Proveedor: {job.supplierCode}
                  </span>
                  {job.status === 'PENDING_REPLAY' && (
                    <button
                      type="button"
                      disabled={busyId === job.id}
                      onClick={() => void handleReplayDlq(job.id)}
                      className="inline-flex items-center gap-1 rounded bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Re-procesar (Replay)
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <div className="flex items-center gap-2">
            <BookOpen className="h-5 w-5 text-blue-600" />
            <h2 className="text-base font-bold text-slate-900">
              Asientos Contables (Doble Partida) y Bitácora Forense
            </h2>
          </div>

          <div className="space-y-2 max-h-48 overflow-y-auto text-xs">
            {ledger.length === 0 ? (
              <div className="text-slate-500">
                Completa un pago en checkout para ver asientos DEBIT/CREDIT balanceados a cero.
              </div>
            ) : (
              ledger.map((le) => (
                <div
                  key={le.id}
                  className="flex items-center justify-between rounded border border-slate-100 bg-slate-50 px-2.5 py-1.5 font-mono"
                >
                  <span>
                    {le.direction} · {le.accountCode}
                  </span>
                  <span className="font-bold tabular-nums">{formatMoneyCents(le.amountCents)}</span>
                </div>
              ))
            )}
          </div>

          <div className="border-t border-slate-200 pt-3 space-y-2 max-h-48 overflow-y-auto text-xs">
            <div className="font-semibold text-slate-700 flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 text-emerald-600" />
              Últimos Audit Logs Inmutables (R-SEC-08)
            </div>
            {auditLogs.slice(0, 8).map((log) => (
              <div key={log.id} className="border-b border-slate-100 pb-1.5">
                <div className="flex justify-between font-mono text-[11px] text-slate-700">
                  <span>{log.action}</span>
                  <span className="text-slate-400">{formatDateTimeMx(log.createdAt)}</span>
                </div>
                <div className="text-slate-600">{log.summary}</div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
