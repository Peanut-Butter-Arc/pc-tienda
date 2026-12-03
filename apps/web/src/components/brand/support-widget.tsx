'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Cpu, MapPin, MessageCircle, Wrench, X } from 'lucide-react';

export function SupportWidget() {
  const [open, setOpen] = useState(false);

  return (
    <div className="fixed bottom-4 right-4 sm:bottom-6 sm:right-6 z-40 flex flex-col items-end gap-3">
      {open && (
        <div
          role="dialog"
          aria-label="Asistente rápido PC Tienda"
          className="w-[calc(100vw-2rem)] max-w-xs rounded-[20px] border border-[#0e1b4d]/10 bg-white p-4 shadow-2xl space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="h-8 w-8 rounded-full bg-[#005bd3] text-white flex items-center justify-center font-bold text-xs">
                PC
              </span>
              <div>
                <div className="text-sm font-bold text-[#0e1b4d]">Asistente PC Tienda</div>
                <div className="text-[11px] text-[#0e1b4d]/65">Atenci&oacute;n en l&iacute;nea y sucursales</div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Cerrar asistente"
              className="rounded-full p-1.5 text-[#0e1b4d]/60 hover:bg-[#eff0f5]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <p className="text-xs text-[#0e1b4d]/80 leading-relaxed">
            &iquest;En qu&eacute; te podemos ayudar hoy? Elige una opci&oacute;n r&aacute;pida:
          </p>

          <div className="space-y-2 text-xs">
            <Link
              href="/reparaciones"
              onClick={() => setOpen(false)}
              className="flex items-center gap-2.5 rounded-2xl border border-[#005bd3]/25 bg-[#eff0f5] px-3.5 py-2.5 font-semibold text-[#0e1b4d] hover:bg-[#005bd3] hover:text-white transition-colors"
            >
              <Wrench className="h-4 w-4 shrink-0" />
              &iquest;Ofrecen servicios de reparaci&oacute;n de computadoras?
            </Link>
            <Link
              href="/armar-pc"
              onClick={() => setOpen(false)}
              className="flex items-center gap-2.5 rounded-2xl border border-[#005bd3]/25 bg-[#eff0f5] px-3.5 py-2.5 font-semibold text-[#0e1b4d] hover:bg-[#005bd3] hover:text-white transition-colors"
            >
              <Cpu className="h-4 w-4 shrink-0" />
              &iquest;C&oacute;mo armo una PC 100% compatible?
            </Link>
            <a
              href="#sucursales"
              onClick={() => setOpen(false)}
              className="flex items-center gap-2.5 rounded-2xl border border-[#005bd3]/25 bg-[#eff0f5] px-3.5 py-2.5 font-semibold text-[#0e1b4d] hover:bg-[#005bd3] hover:text-white transition-colors"
            >
              <MapPin className="h-4 w-4 shrink-0" />
              &iquest;D&oacute;nde est&aacute;n ubicadas sus 2 sucursales?
            </a>
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-label="Abrir ayuda rápida"
        className="relative h-12 w-12 sm:h-14 sm:w-14 rounded-full bg-[#005bd3] text-white shadow-lg hover:bg-[#4770db] transition-transform hover:scale-105 flex items-center justify-center"
      >
        <MessageCircle className="h-6 w-6" />
        <span className="absolute -top-1 -right-1 h-5 w-5 rounded-full bg-[#e32402] text-white text-[11px] font-bold flex items-center justify-center ring-2 ring-white">
          1
        </span>
      </button>
    </div>
  );
}
