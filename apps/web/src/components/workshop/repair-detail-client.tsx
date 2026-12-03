'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  CheckCircle2,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Truck,
  Wrench,
} from 'lucide-react';
import { RealtimeBadge } from '@/components/realtime/realtime-badge';
import { useRealtimeRepairBoard } from '@/components/realtime/use-realtime';
import type {
  RepairStatus,
  RepairTicketDTO,
  RmaClaimDTO,
  RmaClaimScope,
} from '@/lib/contracts';
import { formatDateTimeMx, formatMoneyCents } from '@/lib/format';

const REPAIR_PIPELINE: RepairStatus[] = [
  'INTAKE_DRAFT',
  'CHECKED_IN',
  'DIAGNOSING',
  'QUOTED_AWAITING_APPROVAL',
  'WAITING_PARTS',
  'REPAIR_IN_PROGRESS',
  'QA_STRESS_TESTING',
  'READY_FOR_PAYMENT_AND_PICKUP',
  'DELIVERED_UNDER_WARRANTY',
];

export function RepairDetailClient({
  ticketId,
  initialTicket,
  initialError,
  initialRmaClaims = [],
}: {
  ticketId: string;
  initialTicket: RepairTicketDTO | null;
  initialError: string | null;
  initialRmaClaims?: RmaClaimDTO[];
}) {
  const { ticket, setTicket, connectionState, error, lastEventAt, resyncTicket } =
    useRealtimeRepairBoard(ticketId, initialTicket);

  const [otpInput, setOtpInput] = useState('');
  const [submittingOtp, setSubmittingOtp] = useState(false);
  const [otpFeedback, setOtpFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );
  const [rmaClaims, setRmaClaims] = useState<RmaClaimDTO[]>(initialRmaClaims);
  const [rmaSerial, setRmaSerial] = useState(initialTicket?.capturedSerials[0] ?? '');
  const [rmaScope, setRmaScope] = useState<RmaClaimScope>('WORKSHOP_LABOR_WARRANTY');
  const [rmaReason, setRmaReason] = useState('');
  const [rmaSubmitting, setRmaSubmitting] = useState(false);
  const [rmaFeedback, setRmaFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const activeError = error ?? (!ticket ? initialError : null);

  if (activeError && !ticket) {
    return (
      <div className="max-w-xl mx-auto rounded-2xl border border-rose-200 bg-white p-8 shadow-sm space-y-4">
        <div className="flex items-center gap-2 font-bold text-rose-700">
          <AlertTriangle className="h-5 w-5" />
          Acceso protegido al expediente del taller (R-DB-04)
        </div>
        <p className="text-sm text-slate-600">{activeError}</p>
        <p className="text-xs text-slate-500">
          Para probar el expediente <code>REP-8841</code>, selecciona <strong>Cliente A</strong> o{' '}
          <strong>Técnico MFA</strong> en el selector de sesión de la barra superior.
        </p>
        <Link
          href="/reparaciones"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-blue-600 hover:underline"
        >
          <ArrowLeft className="h-4 w-4" />
          Volver a Reparaciones
        </Link>
      </div>
    );
  }

  if (!ticket) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-sm text-slate-500">
        Cargando tablero en tiempo real...
      </div>
    );
  }

  const pendingQuote = ticket.quotes.find((q) => q.status === 'PENDING_APPROVAL') ?? null;
  const currentStepIdx = REPAIR_PIPELINE.indexOf(ticket.status);

  async function handleOtpDecision(decision: 'APPROVE' | 'REJECT') {
    if (!pendingQuote || !ticket) return;
    setOtpFeedback(null);
    setSubmittingOtp(true);
    try {
      const res = await fetch(
        `/api/repair/${encodeURIComponent(ticket.id)}/approve-quote`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            quoteId: pendingQuote.id,
            otpCode: otpInput.trim(),
            decision,
          }),
        }
      );
      const data = (await res.json()) as {
        ticket?: RepairTicketDTO;
        error?: { message: string };
      };
      if (!res.ok || !data.ticket) {
        setOtpFeedback({
          type: 'err',
          text: data.error?.message ?? 'No se pudo procesar la firma OTP.',
        });
        return;
      }

      setTicket(data.ticket);
      setOtpInput('');
      setOtpFeedback({
        type: 'ok',
        text:
          decision === 'APPROVE'
            ? 'Cotización aprobada con OTP. Refacciones enviadas al flujo de despacho.'
            : 'Cotización rechazada; equipo marcado para devolución.',
      });
    } catch {
      setOtpFeedback({ type: 'err', text: 'Error de red al verificar OTP.' });
    } finally {
      setSubmittingOtp(false);
    }
  }

  async function handleOpenRma(e: React.FormEvent) {
    e.preventDefault();
    if (!ticket) return;
    setRmaFeedback(null);
    setRmaSubmitting(true);
    try {
      const res = await fetch('/api/repair/rma', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fulfillmentItemId: null,
          repairTicketId: ticket.id,
          serialNumber: rmaSerial.trim(),
          claimScope: rmaScope,
          reason: rmaReason.trim(),
        }),
      });
      const data = (await res.json()) as {
        rmaClaim?: RmaClaimDTO;
        error?: { message: string };
      };
      if (!res.ok || !data.rmaClaim) {
        setRmaFeedback({
          type: 'err',
          text: data.error?.message ?? 'No se pudo abrir la solicitud RMA.',
        });
        return;
      }
      setRmaClaims((prev) => [data.rmaClaim!, ...prev]);
      setRmaReason('');
      setRmaFeedback({
        type: 'ok',
        text: `RMA abierto (${data.rmaClaim.resolutionChannel ?? 'LOCAL_WORKSHOP'}): guía ${data.rmaClaim.returnTrackingNumber ?? 'en proceso'}.`,
      });
    } catch {
      setRmaFeedback({ type: 'err', text: 'Error de red al abrir RMA.' });
    } finally {
      setRmaSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/reparaciones"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          Volver a Reparaciones
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <RealtimeBadge state={connectionState} label={`Canal repair:${ticket.id}`} />
          <button
            type="button"
            onClick={() => void resyncTicket()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Re-sincronizar
          </button>
        </div>
      </div>

      {/* Header + Barra de progreso */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="rounded bg-blue-50 border border-blue-200 px-2.5 py-0.5 font-mono text-xs font-bold text-blue-800">
                {ticket.trackingCode}
              </span>
              <span className="text-xs text-slate-500">Titular: {ticket.customerAlias}</span>
            </div>
            <h1 className="text-2xl font-bold text-slate-900 mt-1">{ticket.deviceModel}</h1>
            <p className="text-sm text-slate-600 mt-0.5">{ticket.reportedIssue}</p>
          </div>
          <div className="text-left sm:text-right">
            <span className="inline-flex rounded-lg bg-slate-900 px-3 py-1.5 font-mono text-xs font-bold text-white">
              {ticket.status}
            </span>
            <div className="text-xs text-slate-500 mt-1">
              Técnico: {ticket.assignedTechnician ?? 'Por asignar'}
            </div>
          </div>
        </div>

        {/* Pipeline visual responsivo para celular, tableta y escritorio */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-9 gap-2 pt-2">
          {REPAIR_PIPELINE.map((st, idx) => {
            const done = currentStepIdx >= idx;
            const current = ticket.status === st;
            return (
              <div
                key={st}
                className={`rounded-xl border px-2 py-2 text-[10px] font-mono text-center truncate ${
                  current
                    ? 'border-[#005bd3] bg-[#005bd3] text-white font-bold shadow-xs'
                    : done
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-[#0e1b4d]/15 bg-[#eff0f5] text-[#0e1b4d]/50'
                }`}
                title={st}
              >
                {st.replace(/_/g, ' ')}
              </div>
            );
          })}
        </div>

        {ticket.linkedFulfillmentOrderId && (
          <div className="rounded-xl border border-blue-200 bg-blue-50 p-3.5 text-xs text-blue-900 flex items-center gap-2">
            <Truck className="h-4 w-4 text-blue-700 shrink-0" />
            <span>
              <strong>R-REP-05 Refacción Dropshipping en tránsito hacia tienda:</strong> Sub-orden{' '}
              <code className="font-mono font-bold">{ticket.linkedFulfillmentOrderId}</code>{' '}
              vinculada automáticamente tras tu aprobación.
            </span>
          </div>
        )}

        {lastEventAt && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4" />
            Estado sincronizado en vivo vía Realtime SSE ({lastEventAt}).
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Cotizaciones y aprobación OTP */}
        <div className="lg:col-span-7 space-y-5">
          {pendingQuote && (
            <section className="rounded-2xl border-2 border-blue-500 bg-white p-6 shadow-sm space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <KeyRound className="h-5 w-5 text-blue-600" />
                  <h2 className="text-lg font-bold text-slate-900">
                    Cotización v{pendingQuote.version} — Requiere Aprobación OTP (R-REP-02)
                  </h2>
                </div>
                <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                  Pendiente
                </span>
              </div>

              <div className="space-y-2">
                {pendingQuote.lines.map((line) => (
                  <div
                    key={line.id}
                    className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs flex items-start justify-between gap-3"
                  >
                    <div className="space-y-1">
                      <span
                        className={`inline-block rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                          line.lineType === 'LABOR'
                            ? 'bg-purple-100 text-purple-800'
                            : line.lineType === 'PART_DROPSHIP'
                              ? 'bg-blue-100 text-blue-800'
                              : 'bg-emerald-100 text-emerald-800'
                        }`}
                      >
                        {line.lineType}
                      </span>
                      <div className="font-semibold text-slate-900 text-sm">
                        {line.description}
                      </div>
                      <div className="text-slate-500">
                        Garantía: {line.warrantyDays} días · IVA incluido en línea
                      </div>
                    </div>
                    <div className="text-right font-bold tabular-nums text-slate-900 text-sm shrink-0">
                      {formatMoneyCents(line.lineTotalCents)}
                    </div>
                  </div>
                ))}
              </div>

              <div className="border-t border-slate-200 pt-3 space-y-1 text-sm">
                <div className="flex justify-between text-slate-600">
                  <span>Refacciones (Local + Dropship)</span>
                  <span className="tabular-nums">
                    {formatMoneyCents(pendingQuote.partsSubtotalCents)}
                  </span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>Mano de obra técnica</span>
                  <span className="tabular-nums">
                    {formatMoneyCents(pendingQuote.laborSubtotalCents)}
                  </span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>IVA 16%</span>
                  <span className="tabular-nums">{formatMoneyCents(pendingQuote.taxTotalCents)}</span>
                </div>
                <div className="flex justify-between text-lg font-bold text-slate-900 pt-1">
                  <span>Total Cotización</span>
                  <span className="tabular-nums">{formatMoneyCents(pendingQuote.totalCents)}</span>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                <div className="text-xs text-slate-600">
                  Ingresa tu código OTP de 6 dígitos para autorizar la reparación y pedir
                  refacciones automáticamente.{' '}
                  {ticket.id === 'tkt_rep_8841' && (
                    <span className="font-semibold text-blue-700">
                      (OTP Sandbox para REP-8841: <code className="font-mono">482910</code>)
                    </span>
                  )}
                </div>

                <div className="flex flex-col sm:flex-row flex-wrap gap-2">
                  <input
                    type="text"
                    maxLength={6}
                    value={otpInput}
                    onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="Código 6 dígitos"
                    className="w-full sm:w-44 rounded-full border border-[#0e1b4d]/20 bg-white px-4 py-2.5 text-sm font-mono font-bold tracking-widest text-[#0e1b4d]"
                  />
                  <button
                    type="button"
                    disabled={submittingOtp || otpInput.length !== 6}
                    onClick={() => void handleOtpDecision('APPROVE')}
                    className="rounded-full bg-emerald-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    Aprobar con OTP
                  </button>
                  <button
                    type="button"
                    disabled={submittingOtp || otpInput.length !== 6}
                    onClick={() => void handleOtpDecision('REJECT')}
                    className="rounded-full border border-[#e32402]/40 bg-white px-5 py-2.5 text-sm font-bold text-[#e32402] hover:bg-[#e32402]/10 disabled:opacity-50"
                  >
                    Rechazar
                  </button>
                </div>

                {otpFeedback && (
                  <div
                    className={`rounded-lg px-3 py-2 text-xs font-medium ${
                      otpFeedback.type === 'ok'
                        ? 'bg-emerald-100 text-emerald-900'
                        : 'bg-rose-100 text-rose-900'
                    }`}
                  >
                    {otpFeedback.text}
                  </div>
                )}
              </div>
            </section>
          )}

          {/* Historial de cotizaciones aprobadas */}
          {ticket.quotes
            .filter((q) => q.status !== 'PENDING_APPROVAL')
            .map((q) => (
              <section
                key={q.id}
                className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h3 className="font-bold text-slate-900 text-sm">
                    Cotización v{q.version} ({q.status})
                  </h3>
                  <span className="font-bold tabular-nums text-slate-900">
                    {formatMoneyCents(q.totalCents)}
                  </span>
                </div>
                <div className="space-y-1 text-xs text-slate-600">
                  {q.lines.map((l) => (
                    <div key={l.id} className="flex justify-between">
                      <span>
                        [{l.lineType}] {l.description}
                      </span>
                      <span className="tabular-nums">{formatMoneyCents(l.lineTotalCents)}</span>
                    </div>
                  ))}
                </div>
              </section>
            ))}

          {/* Bitácora Timeline */}
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Wrench className="h-4 w-4 text-slate-500" />
              Bitácora Cronológica del Servicio
            </h2>
            <ol className="space-y-3 border-l-2 border-slate-200 pl-4">
              {ticket.timeline.map((step, i) => (
                <li key={`${step.at}-${i}`} className="text-xs space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-bold text-slate-900">{step.status}</span>
                    <span className="text-slate-400">· {formatDateTimeMx(step.at)}</span>
                  </div>
                  <p className="text-slate-600">{step.note}</p>
                </li>
              ))}
            </ol>
          </section>
        </div>

        {/* Evidencia de ingreso y seriales */}
        <div className="lg:col-span-5 space-y-5">
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Camera className="h-4 w-4 text-blue-600" />
              Evidencia Fotográfica de Ingreso (R-REP-01)
            </h2>

            {ticket.intakeMedia.length === 0 ? (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
                Pendiente de check-in físico en mostrador (mínimo 2 fotografías requeridas).
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {ticket.intakeMedia.map((media) => (
                  <div
                    key={media.id}
                    className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1.5"
                  >
                    <div className="h-20 rounded-lg bg-slate-200 flex items-center justify-center text-xs font-mono text-slate-600">
                      FOTO FIRMADA
                    </div>
                    <div className="text-xs font-semibold text-slate-900">{media.label}</div>
                    <div className="text-[10px] font-mono text-slate-500">
                      SHA256: {media.sha256Hash}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-2 pt-2 border-t border-slate-100">
              <div className="text-xs font-semibold text-slate-700">Checklist Físico</div>
              {ticket.intakeChecklist.map((chk, idx) => (
                <div key={idx} className="flex items-center justify-between text-xs text-slate-600">
                  <span>{chk.item}</span>
                  <span
                    className={`font-semibold ${
                      chk.passed ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {chk.passed ? 'Verificado' : 'Pendiente'}
                  </span>
                </div>
              ))}
            </div>

            <div className="space-y-1.5 pt-2 border-t border-slate-100">
              <div className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                <ShieldCheck className="h-4 w-4 text-emerald-600" />
                Números de Serie Registrados (R-REP-03)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {ticket.capturedSerials.length > 0 ? (
                  ticket.capturedSerials.map((sn) => (
                    <span
                      key={sn}
                      className="rounded bg-slate-100 px-2 py-1 font-mono text-[11px] text-slate-800"
                    >
                      {sn}
                    </span>
                  ))
                ) : (
                  <span className="text-xs text-slate-500">Sin seriales capturados aún.</span>
                )}
              </div>
            </div>

            {ticket.qaResult && (
              <div className="space-y-1 pt-2 border-t border-slate-100 text-xs">
                <div className="font-semibold text-slate-700">Resultado QA / Stress Test</div>
                <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-2.5 text-emerald-900">
                  CPU máx: <strong>{ticket.qaResult.maxCpuTempCelsius}°C</strong> ·{' '}
                  {ticket.qaResult.stressTestMinutes} min · Voltajes:{' '}
                  {ticket.qaResult.voltageRailsStable ? 'Estables' : 'Inestables'}
                </div>
              </div>
            )}
          </section>

          {/* Garantía / RMA por Número de Serie (R-REP-03) */}
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-blue-600" />
              Garantía y RMA por Número de Serie (R-REP-03)
            </h2>

            <form onSubmit={(e) => void handleOpenRma(e)} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Número de serie registrado
                </label>
                <input
                  required
                  value={rmaSerial}
                  onChange={(e) => setRmaSerial(e.target.value)}
                  placeholder="Ej. SN-ROG-G14-8829104"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Tipo de garantía</label>
                <select
                  value={rmaScope}
                  onChange={(e) => setRmaScope(e.target.value as RmaClaimScope)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                >
                  <option value="WORKSHOP_LABOR_WARRANTY">Garantía de Mano de Obra Taller</option>
                  <option value="MANUFACTURER_WARRANTY">Garantía de Fabricante / Refacción</option>
                  <option value="SUPPLIER_DOA">DOA (Falla de fábrica al recibir)</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Motivo técnico</label>
                <textarea
                  required
                  rows={2}
                  value={rmaReason}
                  onChange={(e) => setRmaReason(e.target.value)}
                  placeholder="Describe la falla presentada"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <button
                type="submit"
                disabled={rmaSubmitting}
                className="w-full rounded-full bg-[#005bd3] px-5 py-2.5 font-bold text-white hover:bg-[#4770db] disabled:opacity-50"
              >
                Solicitar Garant&iacute;a / RMA
              </button>
              {rmaFeedback && (
                <div
                  className={`rounded-lg px-3 py-2 font-medium ${
                    rmaFeedback.type === 'ok'
                      ? 'bg-emerald-100 text-emerald-900'
                      : 'bg-rose-100 text-rose-900'
                  }`}
                >
                  {rmaFeedback.text}
                </div>
              )}
            </form>

            {rmaClaims.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-100 text-xs">
                {rmaClaims.map((rma) => (
                  <div key={rma.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <div className="flex justify-between font-mono font-bold text-slate-900">
                      <span>{rma.serialNumber}</span>
                      <span>{rma.status}</span>
                    </div>
                    <p className="text-slate-600 mt-1">{rma.reason}</p>
                    {rma.returnTrackingNumber && (
                      <p className="text-slate-500 font-mono mt-0.5">
                        Guía: {rma.returnTrackingNumber}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
