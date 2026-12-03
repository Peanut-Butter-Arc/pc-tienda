'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  ArrowRight,
  Camera,
  CheckCircle2,
  ClipboardList,
  Search,
  Wrench,
} from 'lucide-react';
import type { RepairTicketDTO, SessionUser } from '@/lib/contracts';
import { formatDateTimeMx } from '@/lib/format';

export function RepairPortalClient({
  initialTickets,
  initialSession,
}: {
  initialTickets: RepairTicketDTO[];
  initialSession: SessionUser | null;
}) {
  const router = useRouter();
  const [tickets, setTickets] = useState<RepairTicketDTO[]>(initialTickets);
  const [lookupCode, setLookupCode] = useState('');
  const [lookupError, setLookupError] = useState<string | null>(null);

  const [deviceType, setDeviceType] = useState<
    'DESKTOP_PC' | 'LAPTOP' | 'GPU_COMPONENT' | 'WORKSTATION'
  >('LAPTOP');
  const [deviceModel, setDeviceModel] = useState('');
  const [reportedIssue, setReportedIssue] = useState('');
  const [serialInput, setSerialInput] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  async function handleLookup(e: React.FormEvent) {
    e.preventDefault();
    setLookupError(null);
    const clean = lookupCode.trim();
    if (!clean) return;

    const res = await fetch(`/api/repair?code=${encodeURIComponent(clean)}`, {
      cache: 'no-store',
    });
    const data = (await res.json()) as { tickets?: RepairTicketDTO[] };
    if (!data.tickets || data.tickets.length === 0) {
      setLookupError(`No se encontró ningún ticket con código "${clean}". Prueba REP-8841.`);
      return;
    }
    setTickets(data.tickets);
  }

  async function handleCreateAppointment(e: React.FormEvent) {
    e.preventDefault();
    setCreateError(null);
    setCreating(true);
    try {
      const serials = serialInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await fetch('/api/repair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceType,
          deviceModel,
          reportedIssue,
          capturedSerials: serials,
        }),
      });
      const data = (await res.json()) as {
        ticket?: RepairTicketDTO;
        error?: { message: string };
      };
      if (!res.ok || !data.ticket) {
        setCreateError(
          data.error?.message ?? 'Inicia sesión como cliente para registrar una cita.'
        );
        return;
      }

      router.push(`/reparaciones/${data.ticket.id}`);
    } catch {
      setCreateError('Error de red al crear cita de taller.');
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="space-y-6 sm:space-y-8">
      <section className="rounded-[20px] border border-[#0e1b4d]/10 bg-white p-5 sm:p-7 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-5">
        <div className="space-y-2">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-[#005bd3]/10 px-3 py-1 text-xs font-bold text-[#005bd3]">
            <Wrench className="h-3.5 w-3.5" />
            M&oacute;dulo 7 — Taller Local y Refacciones H&iacute;bridas
          </div>
          <h1 className="font-heading text-2xl sm:text-3xl font-extrabold text-[#0e1b4d]">
            Portal de Reparaciones y Diagn&oacute;stico en Tiempo Real
          </h1>
          <p className="text-xs sm:text-sm text-[#0e1b4d]/75 max-w-2xl">
            Consulta el estado en vivo de tu equipo, revisa evidencia fotogr&aacute;fica de ingreso
            (R-REP-01) y aprueba cotizaciones desglosadas con firma OTP de un solo uso (R-REP-02).
          </p>
        </div>

        <form
          onSubmit={(e) => void handleLookup(e)}
          className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full lg:w-auto shrink-0"
        >
          <div className="relative flex-1 sm:w-52">
            <Search className="h-4 w-4 text-[#0e1b4d]/45 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={lookupCode}
              onChange={(e) => setLookupCode(e.target.value)}
              placeholder="Código ej. REP-8841"
              className="w-full rounded-full border border-[#0e1b4d]/20 bg-[#eff0f5] pl-9 pr-4 py-2.5 text-sm font-mono text-[#0e1b4d] focus:border-[#005bd3] focus:bg-white focus:outline-none"
            />
          </div>
          <button
            type="submit"
            className="rounded-full bg-[#005bd3] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#4770db] transition-colors"
          >
            Buscar
          </button>
        </form>
      </section>

      {lookupError && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
          {lookupError}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-heading text-lg sm:text-xl font-bold text-[#0e1b4d]">
              Expedientes Activos
            </h2>
            <span className="text-xs text-[#0e1b4d]/65">
              {initialSession
                ? `Sesión: ${initialSession.displayName}`
                : 'Inicia sesión como Cliente A en Cuenta para ver REP-8841'}
            </span>
          </div>

          {tickets.length === 0 ? (
            <div className="rounded-[20px] border border-[#0e1b4d]/10 bg-white p-6 text-sm text-[#0e1b4d]/75 space-y-3">
              <p>
                No hay tickets visibles para tu sesi&oacute;n actual. Cambia la sesi&oacute;n a{' '}
                <strong>Cliente A</strong> desde el men&uacute; de Cuenta o busca el c&oacute;digo{' '}
                <code>REP-8841</code>.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {tickets.map((tkt) => (
                <article
                  key={tkt.id}
                  className="rounded-[20px] border border-[#0e1b4d]/10 bg-white p-5 shadow-xs space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-[#005bd3] bg-[#005bd3]/10 px-2.5 py-0.5 rounded-full">
                          {tkt.trackingCode}
                        </span>
                        <span className="text-xs text-[#0e1b4d]/60">{tkt.deviceType}</span>
                      </div>
                      <h3 className="font-heading font-bold text-[#0e1b4d] mt-1.5 text-base">
                        {tkt.deviceModel}
                      </h3>
                    </div>
                    <span className="rounded-full bg-[#0e1b4d] px-3 py-1 font-mono text-[11px] font-bold text-white">
                      {tkt.status}
                    </span>
                  </div>

                  <p className="text-sm text-[#0e1b4d]/75">{tkt.reportedIssue}</p>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#0e1b4d]/10 text-xs text-[#0e1b4d]/65">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="inline-flex items-center gap-1">
                        <Camera className="h-3.5 w-3.5" />
                        {tkt.intakeMedia.length} fotos
                      </span>
                      <span>Actualizado: {formatDateTimeMx(tkt.updatedAt)}</span>
                    </div>
                    <Link
                      href={`/reparaciones/${tkt.id}`}
                      className="inline-flex items-center gap-1 font-bold text-[#005bd3] hover:underline"
                    >
                      Abrir tablero live
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 rounded-[20px] border border-[#0e1b4d]/10 bg-white p-5 sm:p-6 shadow-xs space-y-4">
          <div className="flex items-center gap-2">
            <ClipboardList className="h-5 w-5 text-[#005bd3]" />
            <h2 className="font-heading text-base sm:text-lg font-bold text-[#0e1b4d]">
              Solicitar Cita de Diagn&oacute;stico
            </h2>
          </div>

          <form onSubmit={(e) => void handleCreateAppointment(e)} className="space-y-3 text-sm">
            <div>
              <label className="block text-xs font-bold text-[#0e1b4d] mb-1">Tipo de equipo</label>
              <select
                value={deviceType}
                onChange={(e) =>
                  setDeviceType(
                    e.target.value as 'DESKTOP_PC' | 'LAPTOP' | 'GPU_COMPONENT' | 'WORKSTATION'
                  )
                }
                className="w-full rounded-2xl border border-[#0e1b4d]/20 bg-[#eff0f5] px-3.5 py-2.5 text-[#0e1b4d]"
              >
                <option value="LAPTOP">Laptop Gamer / Profesional</option>
                <option value="DESKTOP_PC">PC de Escritorio Armada</option>
                <option value="GPU_COMPONENT">Tarjeta Gr&aacute;fica / Componente</option>
                <option value="WORKSTATION">Workstation / Servidor</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-[#0e1b4d] mb-1">
                Modelo o configuraci&oacute;n
              </label>
              <input
                required
                value={deviceModel}
                onChange={(e) => setDeviceModel(e.target.value)}
                placeholder="Ej. Lenovo Legion 5 Pro RTX 4070"
                className="w-full rounded-2xl border border-[#0e1b4d]/20 bg-[#eff0f5] px-3.5 py-2.5 text-[#0e1b4d]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[#0e1b4d] mb-1">
                S&iacute;ntoma o falla reportada
              </label>
              <textarea
                required
                rows={3}
                value={reportedIssue}
                onChange={(e) => setReportedIssue(e.target.value)}
                placeholder="Describe qué ocurre, códigos LED o temperaturas observadas..."
                className="w-full rounded-2xl border border-[#0e1b4d]/20 bg-[#eff0f5] px-3.5 py-2.5 text-[#0e1b4d]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[#0e1b4d] mb-1">
                N&uacute;meros de serie visibles (separados por coma)
              </label>
              <input
                value={serialInput}
                onChange={(e) => setSerialInput(e.target.value)}
                placeholder="Ej. SN-LEGION-99812, SN-PSU-001"
                className="w-full rounded-2xl border border-[#0e1b4d]/20 bg-[#eff0f5] px-3.5 py-2.5 font-mono text-xs text-[#0e1b4d]"
              />
            </div>

            {createError && (
              <div className="rounded-2xl border border-[#e32402]/30 bg-[#e32402]/10 px-3 py-2 text-xs text-[#e32402]">
                {createError}
              </div>
            )}

            <button
              type="submit"
              disabled={creating}
              className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-[#005bd3] px-5 py-3 text-sm font-bold text-white hover:bg-[#4770db] disabled:opacity-60"
            >
              <CheckCircle2 className="h-4 w-4" />
              {creating ? 'Registrando ticket...' : 'Generar Folio de Cita en Taller'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
