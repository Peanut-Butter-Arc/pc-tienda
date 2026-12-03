'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  Activity,
  Camera,
  CheckCircle2,
  FileText,
  RefreshCw,
  ShieldCheck,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import type {
  RepairQuoteLineType,
  RepairStatus,
  RepairTicketDTO,
  RmaClaimDTO,
  RmaStatus,
} from '@/lib/contracts';
import { formatMoneyCents } from '@/lib/format';

interface FulfillmentItemSummary {
  fulfillmentItemId: string;
  fulfillmentOrderId: string;
  productName: string;
  sourceType: string;
  serialNumbers: string[];
}

export function AdminWorkshopClient({
  initialTickets,
  initialOtpByTicket,
  initialRmaClaims = [],
  initialFulfillmentItems = [],
}: {
  initialTickets: RepairTicketDTO[];
  initialOtpByTicket: Record<string, string | null>;
  initialRmaClaims?: RmaClaimDTO[];
  initialFulfillmentItems?: FulfillmentItemSummary[];
}) {
  const [tickets, setTickets] = useState(initialTickets);
  const [otpByTicket, setOtpByTicket] = useState(initialOtpByTicket);
  const [rmaClaims, setRmaClaims] = useState<RmaClaimDTO[]>(initialRmaClaims);
  const [fulfillmentItems, setFulfillmentItems] =
    useState<FulfillmentItemSummary[]>(initialFulfillmentItems);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [photosCountInput, setPhotosCountInput] = useState<Record<string, number>>({});
  const [uploadedPhotos, setUploadedPhotos] = useState<
    Record<string, Array<{ label: string; storagePath: string; sha256Hash: string }>>
  >({});
  const [quoteDesc, setQuoteDesc] = useState<Record<string, string>>({});
  const [quotePriceMxn, setQuotePriceMxn] = useState<Record<string, string>>({});
  const [quoteLineType, setQuoteLineType] = useState<Record<string, RepairQuoteLineType>>({});
  const [qaCpuTemp, setQaCpuTemp] = useState<Record<string, string>>({});
  const [qaDurationMin, setQaDurationMin] = useState<Record<string, string>>({});
  const [deliverySig, setDeliverySig] = useState<Record<string, string>>({});
  const [selectedFoItemId, setSelectedFoItemId] = useState(
    initialFulfillmentItems[0]?.fulfillmentItemId ?? '',
  );
  const [serialBatchInput, setSerialBatchInput] = useState('');

  async function reloadTickets() {
    const res = await fetch('/api/admin/workshop', { cache: 'no-store' });
    if (!res.ok) return;
    const data = (await res.json()) as {
      tickets: RepairTicketDTO[];
      otpByTicket: Record<string, string | null>;
      rmaClaims?: RmaClaimDTO[];
      fulfillmentItems?: FulfillmentItemSummary[];
    };
    setTickets(data.tickets);
    setOtpByTicket(data.otpByTicket);
    if (data.rmaClaims) setRmaClaims(data.rmaClaims);
    if (data.fulfillmentItems) {
      setFulfillmentItems(data.fulfillmentItems);
      if (!selectedFoItemId && data.fulfillmentItems[0]) {
        setSelectedFoItemId(data.fulfillmentItems[0].fulfillmentItemId);
      }
    }
  }

  async function handleUploadPhotos(ticketId: string, files: FileList | null) {
    if (!files || files.length === 0) return;
    setBusyId(`upload-${ticketId}`);
    setFeedback(null);
    try {
      const formData = new FormData();
      formData.set('ticketId', ticketId);
      for (const file of Array.from(files)) {
        formData.append('files', file);
      }
      const res = await fetch('/api/admin/workshop/upload', {
        method: 'POST',
        body: formData,
      });
      const data = (await res.json()) as {
        uploadedMedia?: Array<{ label: string; storagePath: string; sha256Hash: string }>;
        error?: { message: string };
      };
      if (!res.ok || !data.uploadedMedia) {
        setFeedback({
          type: 'err',
          text: data.error?.message ?? 'Error al subir fotografías de evidencia.',
        });
        return;
      }
      const uploadedMedia = data.uploadedMedia;
      setUploadedPhotos((prev) => {
        const merged = [...(prev[ticketId] ?? []), ...uploadedMedia];
        setPhotosCountInput((c) => ({ ...c, [ticketId]: merged.length }));
        return { ...prev, [ticketId]: merged };
      });
      setFeedback({
        type: 'ok',
        text: `${uploadedMedia.length} foto(s) verificadas con SHA-256 listas para Check-In.`,
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleCheckIn(ticketId: string) {
    const mediaList = uploadedPhotos[ticketId] ?? [];
    const count = mediaList.length > 0 ? mediaList.length : (photosCountInput[ticketId] ?? 2);
    setBusyId(ticketId);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/workshop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'CHECK_IN',
          ticketId,
          photosCount: count,
          serials: ['SN-INGRESO-VERIFICADO'],
          technicianName: 'Ing. Sofía Hernández',
          uploadedMedia: mediaList.length > 0 ? mediaList : undefined,
        }),
      });
      const data = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error?.message ?? 'Error en check-in.' });
        return;
      }
      setFeedback({ type: 'ok', text: `Check-in completado para ${ticketId} (Realtime emitido).` });
      await reloadTickets();
    } finally {
      setBusyId(null);
    }
  }

  async function handleCreateQuote(ticketId: string) {
    const desc = quoteDesc[ticketId] || 'Refacción SSD NVMe 1TB + Limpieza térmica';
    const mxn = Number(quotePriceMxn[ticketId] || '1850');
    const lineType = quoteLineType[ticketId] ?? 'PART_DROPSHIP';

    setBusyId(ticketId);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/workshop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'CREATE_QUOTE',
          ticketId,
          lines: [
            {
              lineType,
              description: desc,
              unitPriceCents: Math.max(100, Math.round(mxn * 100)),
            },
            {
              lineType: 'LABOR',
              description: 'Mano de obra certificada y stress test térmico 4h',
              unitPriceCents: 65000,
            },
          ],
        }),
      });
      const data = (await res.json()) as {
        generatedOtp?: string;
        error?: { message: string };
      };
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error?.message ?? 'Error al cotizar.' });
        return;
      }
      setFeedback({
        type: 'ok',
        text: `Cotización emitida y notificada al cliente en Realtime. OTP Sandbox generado: ${data.generatedOtp}`,
      });
      await reloadTickets();
    } finally {
      setBusyId(null);
    }
  }

  async function handleAdvance(ticketId: string, nextStatus: RepairStatus, note: string) {
    setBusyId(ticketId);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/workshop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'ADVANCE_STATUS',
          ticketId,
          nextStatus,
          note,
        }),
      });
      const data = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error?.message ?? 'Transición bloqueada.' });
        return;
      }
      setFeedback({
        type: 'ok',
        text: `Ticket ${ticketId} -> ${nextStatus}. Clientes conectados actualizados en < 500ms.`,
      });
      await reloadTickets();
    } finally {
      setBusyId(null);
    }
  }

  async function handleQaStressTest(ticketId: string, passed: boolean) {
    const temp = Number(qaCpuTemp[ticketId] || (passed ? '72' : '97'));
    const mins = Number(qaDurationMin[ticketId] || '30');
    setBusyId(ticketId);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/workshop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'QA_STRESS_TEST',
          ticketId,
          qa: {
            maxCpuTempCelsius: temp,
            voltageRailsStable: passed,
            stressTestMinutes: Math.max(15, mins),
            passed,
            notes: passed ? 'Estabilidad térmica verificada' : 'Requiere ajuste de enfriamiento',
          },
        }),
      });
      const data = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error?.message ?? 'Error al registrar QA.' });
        return;
      }
      setFeedback({
        type: 'ok',
        text: passed
          ? `QA Stress Test aprobado -> READY_FOR_PAYMENT_AND_PICKUP.`
          : `QA fallido -> equipo devuelto a REPAIR_IN_PROGRESS.`,
      });
      await reloadTickets();
    } finally {
      setBusyId(null);
    }
  }

  async function handleSettlePayment(ticketId: string) {
    setBusyId(ticketId);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/workshop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'SETTLE_PAYMENT', ticketId }),
      });
      const data = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error?.message ?? 'Error al liquidar pago.' });
        return;
      }
      setFeedback({
        type: 'ok',
        text: `Pago liquidado para ${ticketId}. Cotización bloqueada (Error Mortal #10).`,
      });
      await reloadTickets();
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeliverDevice(ticketId: string) {
    const sig = deliverySig[ticketId] || `acta_firma_${ticketId}_ok`;
    setBusyId(ticketId);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/workshop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'DELIVER_DEVICE',
          ticketId,
          deliverySignatureHash: sig,
        }),
      });
      const data = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error?.message ?? 'Error al entregar equipo.' });
        return;
      }
      setFeedback({
        type: 'ok',
        text: `Equipo ${ticketId} entregado bajo garantía (DELIVERED_UNDER_WARRANTY).`,
      });
      await reloadTickets();
    } finally {
      setBusyId(null);
    }
  }

  async function handleRegisterSerials(e: React.FormEvent) {
    e.preventDefault();
    const serialNumbers = serialBatchInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!selectedFoItemId || serialNumbers.length === 0) return;

    setBusyId('serials');
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/workshop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'REGISTER_SERIALS',
          input: {
            fulfillmentItemId: selectedFoItemId,
            serialNumbers,
            sourceType: 'LOCAL',
            warrantyDays: 365,
          },
        }),
      });
      const data = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error?.message ?? 'Error al registrar seriales.' });
        return;
      }
      setSerialBatchInput('');
      setFeedback({
        type: 'ok',
        text: `Seriales ${serialNumbers.join(', ')} registrados (R-REP-03).`,
      });
      await reloadTickets();
    } finally {
      setBusyId(null);
    }
  }

  async function handleAdvanceRma(rmaId: string, nextStatus: RmaStatus) {
    setBusyId(rmaId);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/workshop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'ADVANCE_RMA',
          rmaId,
          nextStatus,
          resolutionNotes: `Caso RMA actualizado a ${nextStatus} por taller.`,
        }),
      });
      const data = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error?.message ?? 'Error al actualizar RMA.' });
        return;
      }
      setFeedback({ type: 'ok', text: `Caso RMA ${rmaId} -> ${nextStatus}.` });
      await reloadTickets();
    } finally {
      setBusyId(null);
    }
  }

  function getNextActions(ticket: RepairTicketDTO): Array<{ status: RepairStatus; label: string }> {
    switch (ticket.status) {
      case 'CHECKED_IN':
        return [{ status: 'DIAGNOSING', label: 'Iniciar Diagnóstico' }];
      case 'WAITING_PARTS':
        return [{ status: 'REPAIR_IN_PROGRESS', label: 'Refacción Recibida -> Reparar' }];
      case 'QA_STRESS_TESTING':
        return [{ status: 'READY_FOR_PAYMENT_AND_PICKUP', label: 'QA OK -> Listo para Entrega' }];
      default:
        return [];
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            Gestión de Taller, Check-In Fotográfico (R-REP-01), QA y RMA (R-REP-03)
          </h1>
          <p className="text-xs text-slate-500">
            Cualquier cambio de estado actualiza en vivo el portal del cliente en{' '}
            <code>/reparaciones/[ticketId]</code>.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void reloadTickets()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refrescar
        </button>
      </div>

      {feedback && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs font-medium ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-rose-200 bg-rose-50 text-rose-900'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="space-y-4">
        {tickets.map((tkt) => {
          const nextActions = getNextActions(tkt);
          const pendingOtp = otpByTicket[tkt.id];
          return (
            <article
              key={tkt.id}
              className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4"
            >
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold text-blue-700 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded">
                      {tkt.trackingCode}
                    </span>
                    <span className="font-bold text-slate-900">{tkt.deviceModel}</span>
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    {tkt.customerAlias} · Fotos: {tkt.intakeMedia.length} · Técnico:{' '}
                    {tkt.assignedTechnician ?? 'Sin asignar'}
                  </div>
                  <p className="text-xs text-slate-700 mt-1">{tkt.reportedIssue}</p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded bg-slate-900 px-2.5 py-1 font-mono text-xs font-bold text-white">
                    {tkt.status}
                  </span>
                  <Link
                    href={`/reparaciones/${tkt.id}`}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Abrir Vista Cliente Live
                  </Link>
                </div>
              </div>

              {pendingOtp && (
                <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900">
                  OTP de aprobación activo para este ticket:{' '}
                  <code className="font-mono font-bold text-sm">{pendingOtp}</code>
                </div>
              )}

              {/* Check-in si está en INTAKE_DRAFT */}
              {tkt.status === 'INTAKE_DRAFT' && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center gap-3">
                    <Camera className="h-4 w-4 text-blue-600" />
                    <label className="font-semibold text-slate-700">
                      Fotos reales de recepción (mín. 2 para R-REP-01):
                    </label>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      multiple
                      disabled={busyId === `upload-${tkt.id}`}
                      onChange={(e) => void handleUploadPhotos(tkt.id, e.target.files)}
                      className="text-xs text-slate-600 file:mr-2 file:rounded-lg file:border-0 file:bg-slate-200 file:px-2.5 file:py-1 file:font-semibold file:text-slate-800 hover:file:bg-slate-300"
                    />
                    <span className="text-slate-400">| Cantidad simulada:</span>
                    <input
                      type="number"
                      min={0}
                      max={8}
                      value={photosCountInput[tkt.id] ?? 2}
                      onChange={(e) =>
                        setPhotosCountInput((prev) => ({
                          ...prev,
                          [tkt.id]: Number(e.target.value),
                        }))
                      }
                      className="w-16 rounded border border-slate-300 bg-white px-2 py-1 font-mono"
                    />
                    <button
                      type="button"
                      disabled={busyId === tkt.id || busyId === `upload-${tkt.id}`}
                      onClick={() => void handleCheckIn(tkt.id)}
                      className="rounded-lg bg-slate-900 px-3 py-1.5 font-semibold text-white hover:bg-blue-700"
                    >
                      Registrar Check-In
                    </button>
                  </div>
                  {(uploadedPhotos[tkt.id]?.length ?? 0) > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {uploadedPhotos[tkt.id]?.map((m, idx) => (
                        <span
                          key={`${m.sha256Hash}-${idx}`}
                          className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-[11px] text-emerald-800"
                        >
                          {m.label} ({m.sha256Hash.slice(0, 10)}...)
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Emitir cotización si está en DIAGNOSING */}
              {tkt.status === 'DIAGNOSING' && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3 text-xs">
                  <div className="font-semibold text-slate-800 flex items-center gap-1.5">
                    <FileText className="h-4 w-4 text-blue-600" />
                    Emitir Cotización Versionada (R-REP-02 / R-REP-04)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                    <select
                      value={quoteLineType[tkt.id] ?? 'PART_DROPSHIP'}
                      onChange={(e) =>
                        setQuoteLineType((prev) => ({
                          ...prev,
                          [tkt.id]: e.target.value as RepairQuoteLineType,
                        }))
                      }
                      className="rounded border border-slate-300 bg-white px-2 py-1.5"
                    >
                      <option value="PART_DROPSHIP">PART_DROPSHIP (CT)</option>
                      <option value="PART_LOCAL">PART_LOCAL (Bodega)</option>
                    </select>
                    <input
                      type="text"
                      placeholder="Descripción refacción"
                      value={quoteDesc[tkt.id] ?? ''}
                      onChange={(e) =>
                        setQuoteDesc((prev) => ({ ...prev, [tkt.id]: e.target.value }))
                      }
                      className="sm:col-span-2 rounded border border-slate-300 bg-white px-2.5 py-1.5"
                    />
                    <input
                      type="number"
                      placeholder="Precio MXN (ej. 1850)"
                      value={quotePriceMxn[tkt.id] ?? ''}
                      onChange={(e) =>
                        setQuotePriceMxn((prev) => ({ ...prev, [tkt.id]: e.target.value }))
                      }
                      className="rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                    />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busyId === tkt.id}
                      onClick={() => void handleCreateQuote(tkt.id)}
                      className="rounded-lg bg-blue-600 px-3 py-1.5 font-semibold text-white hover:bg-blue-700"
                    >
                      Enviar Cotización + Generar OTP
                    </button>
                    <button
                      type="button"
                      disabled={busyId === tkt.id}
                      onClick={() =>
                        void handleAdvance(
                          tkt.id,
                          'REPAIR_IN_PROGRESS',
                          'Intento sin aprobación OTP',
                        )
                      }
                      className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 font-semibold text-rose-700 hover:bg-rose-50"
                    >
                      Probar Bloqueo R-REP-02 (Saltar a Reparación sin OTP)
                    </button>
                  </div>
                </div>
              )}

              {/* QA Stress Test estructurado en REPAIR_IN_PROGRESS */}
              {tkt.status === 'REPAIR_IN_PROGRESS' && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2 text-xs">
                  <div className="font-semibold text-slate-800 flex items-center gap-1.5">
                    <Activity className="h-4 w-4 text-emerald-600" />
                    QA &amp; Stress Test Térmico / Voltajes (Sección 3.2C)
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="number"
                      placeholder="Max CPU °C (ej. 72)"
                      value={qaCpuTemp[tkt.id] ?? '72'}
                      onChange={(e) =>
                        setQaCpuTemp((prev) => ({ ...prev, [tkt.id]: e.target.value }))
                      }
                      className="w-32 rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                    />
                    <input
                      type="number"
                      min={15}
                      placeholder="Minutos (mín. 15)"
                      value={qaDurationMin[tkt.id] ?? '30'}
                      onChange={(e) =>
                        setQaDurationMin((prev) => ({ ...prev, [tkt.id]: e.target.value }))
                      }
                      className="w-32 rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                    />
                    <button
                      type="button"
                      disabled={busyId === tkt.id}
                      onClick={() => void handleQaStressTest(tkt.id, true)}
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-700"
                    >
                      QA Aprobado &rarr; Listo para Entrega
                    </button>
                    <button
                      type="button"
                      disabled={busyId === tkt.id}
                      onClick={() => void handleQaStressTest(tkt.id, false)}
                      className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-semibold text-amber-800 hover:bg-amber-50"
                    >
                      QA Fallido &rarr; Volver a Reparar
                    </button>
                  </div>
                </div>
              )}

              {/* Liquidación de pago + Entrega firmada */}
              {tkt.status === 'READY_FOR_PAYMENT_AND_PICKUP' && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-2 text-xs">
                  <div className="font-semibold text-slate-800 flex items-center gap-1.5">
                    <ShieldCheck className="h-4 w-4 text-emerald-700" />
                    Cierre de Pago y Entrega bajo Garantía
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busyId === tkt.id || Boolean(tkt.paymentSettled)}
                      onClick={() => void handleSettlePayment(tkt.id)}
                      className="rounded-lg bg-slate-900 px-3 py-1.5 font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                    >
                      {tkt.paymentSettled ? 'Pago Liquidado ✓' : 'Liquidar Pago'}
                    </button>
                    <input
                      type="text"
                      placeholder="Hash firma de entrega (mín. 8 chars)"
                      value={deliverySig[tkt.id] ?? `acta_entrega_${tkt.trackingCode}`}
                      onChange={(e) =>
                        setDeliverySig((prev) => ({ ...prev, [tkt.id]: e.target.value }))
                      }
                      className="w-60 rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                    />
                    <button
                      type="button"
                      disabled={busyId === tkt.id}
                      onClick={() => void handleDeliverDevice(tkt.id)}
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-700"
                    >
                      Entregar con Acta Firmada
                    </button>
                  </div>
                </div>
              )}

              {/* Cotizaciones previas resumen */}
              {tkt.quotes.length > 0 && (
                <div className="flex flex-wrap gap-2 text-xs">
                  {tkt.quotes.map((q) => (
                    <span
                      key={q.id}
                      className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2.5 py-1"
                    >
                      <CheckCircle2 className="h-3 w-3 text-slate-500" />v{q.version}: {q.status}{' '}
                      ({formatMoneyCents(q.totalCents)})
                    </span>
                  ))}
                </div>
              )}

              {/* Botones de avance */}
              {nextActions.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {nextActions.map((act) => (
                    <button
                      key={act.status}
                      type="button"
                      disabled={busyId === tkt.id}
                      onClick={() =>
                        void handleAdvance(tkt.id, act.status, `Actualizado a ${act.status} en taller.`)
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                    >
                      <Wrench className="h-3.5 w-3.5" />
                      {act.label}
                    </button>
                  ))}
                </div>
              )}
            </article>
          );
        })}
      </div>

      {/* Registro de Números de Serie (R-REP-03) */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-blue-600" />
          <h2 className="text-base font-bold text-slate-900">
            Registro de Números de Serie Despachados / Instalados (R-REP-03)
          </h2>
        </div>

        <form onSubmit={(e) => void handleRegisterSerials(e)} className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
          <select
            value={selectedFoItemId}
            onChange={(e) => setSelectedFoItemId(e.target.value)}
            className="sm:col-span-2 rounded-lg border border-slate-300 bg-white px-3 py-2"
          >
            {fulfillmentItems.map((fi) => (
              <option key={fi.fulfillmentItemId} value={fi.fulfillmentItemId}>
                {fi.fulfillmentItemId} · {fi.productName} ({fi.serialNumbers.length} S/N)
              </option>
            ))}
          </select>
          <input
            type="text"
            placeholder="Seriales separados por coma (ej. SN-NEW-01)"
            value={serialBatchInput}
            onChange={(e) => setSerialBatchInput(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono"
          />
          <button
            type="submit"
            disabled={busyId === 'serials' || !selectedFoItemId}
            className="rounded-lg bg-slate-900 px-3 py-2 font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            Registrar Seriales
          </button>
        </form>
      </section>

      {/* Gestión de Casos RMA (R-REP-03 / Mayorista vs Taller Local) */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <div className="flex items-center gap-2">
          <ShieldAlert className="h-5 w-5 text-amber-600" />
          <h2 className="text-base font-bold text-slate-900">
            Casos RMA y Garantías ({rmaClaims.length})
          </h2>
        </div>

        {rmaClaims.length === 0 ? (
          <p className="text-xs text-slate-500">No hay reclamos RMA abiertos aún.</p>
        ) : (
          <div className="space-y-3">
            {rmaClaims.map((rma) => (
              <div
                key={rma.id}
                className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs flex flex-col md:flex-row md:items-center justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold text-slate-900">{rma.serialNumber}</span>
                    <span className="rounded bg-blue-100 px-2 py-0.5 font-mono text-[10px] font-bold text-blue-800">
                      {rma.resolutionChannel ?? 'LOCAL_WORKSHOP'}
                    </span>
                    <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[10px] font-bold text-white">
                      {rma.status}
                    </span>
                  </div>
                  <p className="text-slate-700">{rma.reason}</p>
                  {rma.returnTrackingNumber && (
                    <p className="text-slate-500 font-mono">
                      Guía retorno: {rma.returnTrackingNumber} ({rma.returnCarrier ?? 'local'})
                    </p>
                  )}
                </div>

                {!['RESOLVED_REPLACEMENT', 'RESOLVED_REFUND', 'REJECTED'].includes(rma.status) && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busyId === rma.id}
                      onClick={() => void handleAdvanceRma(rma.id, 'RESOLVED_REPLACEMENT')}
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-700"
                    >
                      Resolver Reemplazo
                    </button>
                    <button
                      type="button"
                      disabled={busyId === rma.id}
                      onClick={() => void handleAdvanceRma(rma.id, 'REJECTED')}
                      className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 font-semibold text-rose-700 hover:bg-rose-50"
                    >
                      Rechazar RMA
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
