'use client';

import { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  FileCheck2,
  RefreshCw,
  ShieldAlert,
  Terminal,
} from 'lucide-react';
import { formatDateTimeMx, formatMoneyCents } from '@/lib/format';
import type { WebObservabilitySnapshot } from '@/lib/observability-runtime';

export function AdminObservabilityClient({
  initialSnapshot,
  defaultDateISO,
}: {
  initialSnapshot: WebObservabilitySnapshot;
  defaultDateISO: string;
}) {
  const [snapshot, setSnapshot] = useState<WebObservabilitySnapshot>(initialSnapshot);
  const [targetDateISO, setTargetDateISO] = useState(defaultDateISO);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function refresh() {
    setBusy(true);
    try {
      const res = await fetch('/api/admin/observability', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as WebObservabilitySnapshot;
        setSnapshot(data);
      }
    } finally {
      setBusy(false);
    }
  }

  async function postAction(payload: Record<string, unknown>, message: string) {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/observability', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const data = (await res.json()) as WebObservabilitySnapshot;
        setSnapshot(data);
        setFeedback(message);
      } else {
        const err = (await res.json()) as { error?: { message: string } };
        setFeedback(err.error?.message ?? 'Error ejecutando operación de observabilidad.');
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
            Módulo 8: Observabilidad OpenTelemetry, Alertas y Conciliación Triple Match (R-PAY-07)
          </h1>
          <p className="text-xs text-slate-500">
            Cruce diario Orders DB vs Liquidaciones Pasarela vs Facturas Proveedores + Ledger,
            evaluación SLA de mayoristas y logs JSON sin PII/secretos.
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
        <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs font-medium text-blue-900">
          {feedback}
        </div>
      )}

      {/* Panel de Acciones Operativas Módulo 8 */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <FileCheck2 className="h-4 w-4 text-emerald-600" />
            Conciliación Financiera Diaria Triple Match (R-PAY-07)
          </h2>

          <div className="flex flex-wrap items-center gap-3">
            <input
              type="date"
              value={targetDateISO}
              onChange={(e) => setTargetDateISO(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-mono"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void postAction(
                  { action: 'RUN_RECONCILIATION', targetDateISO, injectDiscrepancyCents: 0 },
                  `Conciliación Triple Match ejecutada para ${targetDateISO}.`,
                )
              }
              className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
            >
              Ejecutar Triple Match (Cuadrado)
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void postAction(
                  { action: 'RUN_RECONCILIATION', targetDateISO, injectDiscrepancyCents: 4950 },
                  `Simulada discrepancia de 4,950 centavos en ${targetDateISO} -> Alerta CRITICAL P1 disparada.`,
                )
              }
              className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-100"
            >
              Simular Discrepancia P1 (+$49.50)
            </button>
          </div>

          <div className="space-y-2.5 max-h-72 overflow-y-auto">
            {snapshot.reconciliationReports.length === 0 ? (
              <p className="text-xs text-slate-500">
                Aún no se ha ejecutado conciliación en esta sesión. Haz clic en Ejecutar Triple Match.
              </p>
            ) : (
              snapshot.reconciliationReports.map((rep) => (
                <div
                  key={rep.id}
                  className={`rounded-xl border p-3 text-xs space-y-1.5 ${
                    rep.status === 'MATCHED'
                      ? 'border-emerald-200 bg-emerald-50/60'
                      : 'border-rose-300 bg-rose-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-slate-900 flex items-center gap-1.5">
                      {rep.status === 'MATCHED' ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                      ) : (
                        <AlertTriangle className="h-3.5 w-3.5 text-rose-600" />
                      )}
                      {rep.targetDateISO} ({rep.currency}) — {rep.status}
                    </span>
                    <span className="font-mono font-bold">
                      Delta: {formatMoneyCents(rep.discrepancyCents)}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] text-slate-700">
                    <div>Órdenes ({rep.ordersPaidCount}): {formatMoneyCents(rep.ordersPaidCents)}</div>
                    <div>Pasarela: {formatMoneyCents(rep.gatewaySettledGrossCents)}</div>
                    <div>Proveedores: {formatMoneyCents(rep.supplierInvoicedCents)}</div>
                    <div>Ledger Débito: {formatMoneyCents(rep.ledgerCashDebitCents)}</div>
                  </div>
                  {rep.discrepancies.length > 0 && (
                    <ul className="list-disc pl-4 text-[11px] text-rose-900 space-y-0.5">
                      {rep.discrepancies.map((d, idx) => (
                        <li key={`${rep.id}-${idx}`}>{d.description}</li>
                      ))}
                    </ul>
                  )}
                </div>
              ))
            )}
          </div>
        </div>

        {/* Salud de Mayoristas & PII Logger Demo */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Activity className="h-4 w-4 text-blue-600" />
            Monitor SLA de Mayoristas &amp; Logger PII (Módulo 8)
          </h2>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void postAction(
                  { action: 'EVALUATE_SUPPLIER_HEALTH', simulateCtStockRejections: false },
                  'SLA de mayoristas evaluado en estado nominal.',
                )
              }
              className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
            >
              Evaluar SLA Mayoristas
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void postAction(
                  { action: 'EVALUATE_SUPPLIER_HEALTH', simulateCtStockRejections: true },
                  'Simulados rechazos post-compra > 15% en CT -> Circuito abierto y prioridad degradada.',
                )
              }
              className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
            >
              Simular Rechazos CT &gt;15% (Abrir Circuito)
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void postAction(
                  {
                    action: 'TEST_PII_LOG',
                    sampleEmail: 'carlos.mendoza@pctienda.mx',
                    samplePhone: '5512345678',
                  },
                  'Log estructurado emitido con correo/teléfono enmascarado y secreto redactado.',
                )
              }
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Probar Masking PII en Log
            </button>
          </div>

          {snapshot.lastHealthEvaluation && (
            <div className="space-y-2">
              {snapshot.lastHealthEvaluation.suppliers.map((sup) => (
                <div
                  key={sup.supplierCode}
                  className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs flex flex-wrap items-center justify-between gap-2"
                >
                  <div>
                    <div className="font-bold text-slate-900">
                      {sup.supplierCode} — Circuito: {sup.newCircuitState}
                    </div>
                    <div className="text-[11px] text-slate-600">
                      Rechazo: {sup.rejectionRateBps} bps · Latencia P95: {sup.p95LatencyMs}ms ·
                      Prioridad Smart Router: #{sup.newPriorityRank} (SLA {sup.newSlaScore}/100)
                    </div>
                  </div>
                  <span
                    className={`rounded px-2 py-0.5 font-mono text-[11px] font-bold ${
                      sup.actionTaken === 'OPENED_CIRCUIT'
                        ? 'bg-rose-100 text-rose-800'
                        : sup.actionTaken === 'DEGRADED_PRIORITY'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-emerald-100 text-emerald-800'
                    }`}
                  >
                    {sup.actionTaken}
                  </span>
                </div>
              ))}
            </div>
          )}

          {snapshot.metrics.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-slate-950 p-3 text-[11px] font-mono text-emerald-300 space-y-1">
              <div className="text-slate-400 font-semibold">Métricas OpenTelemetry en Vivo:</div>
              {snapshot.metrics.map((m, idx) => (
                <div key={`${m.name}-${idx}`}>
                  {m.name} {JSON.stringify(m.labels)} = {m.value}
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Alertas Críticas y Logs Estructurados */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-rose-600" />
            Alertas Críticas (P1 / CRITICAL / WARNING)
          </h2>
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {snapshot.alerts.length === 0 ? (
              <p className="text-xs text-slate-500">Sin alertas activas registradas.</p>
            ) : (
              snapshot.alerts.map((al) => (
                <div
                  key={al.id}
                  className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-slate-900">
                      [{al.severity}] {al.title}
                    </span>
                    {!al.acknowledgedAtIso ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void postAction(
                            { action: 'ACK_ALERT', alertId: al.id },
                            `Alerta ${al.id} confirmada.`,
                          )
                        }
                        className="rounded bg-slate-900 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-blue-700"
                      >
                        Acknowledge
                      </button>
                    ) : (
                      <span className="text-[11px] text-emerald-700 font-semibold">ACK OK</span>
                    )}
                  </div>
                  <p className="text-slate-700">{al.message}</p>
                  <div className="text-[11px] text-slate-500 font-mono">
                    corr={al.correlationId} · {formatDateTimeMx(al.createdAtIso)}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Terminal className="h-4 w-4 text-slate-700" />
            Logs JSON Estructurados (PII Enmascarado + Zero Secretos)
          </h2>
          <div className="rounded-xl bg-slate-950 p-3 text-[11px] font-mono text-slate-200 max-h-64 overflow-y-auto space-y-1.5">
            {snapshot.recentLogs.length === 0 ? (
              <div className="text-slate-400">Sin logs recientes en el buffer.</div>
            ) : (
              snapshot.recentLogs.map((log, idx) => (
                <div key={`${log.ts}-${idx}`} className="border-b border-slate-800 pb-1">
                  <span className="text-sky-400">[{log.level.toUpperCase()}]</span>{' '}
                  <span className="text-slate-400">{log.module}</span> ·{' '}
                  <span className="text-emerald-300">corr={log.correlationId}</span>
                  {log.traceId ? (
                    <span className="text-purple-300"> trace={log.traceId.slice(0, 12)}</span>
                  ) : null}
                  <div>{log.message}</div>
                  {log.meta ? (
                    <div className="text-amber-200">{JSON.stringify(log.meta)}</div>
                  ) : null}
                </div>
              ))
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
