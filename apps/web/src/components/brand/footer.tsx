import Link from 'next/link';
import { MapPin, ShieldCheck, Wrench } from 'lucide-react';
import { PctiendaLogo } from './pctienda-logo';

export function StoreFooter() {
  return (
    <footer className="bg-white border-t border-[#0e1b4d]/10 text-[#0e1b4d]">
      {/* Bloque superior de identidad y sucursales estilo pctienda.mx */}
      <div className="mx-auto max-w-[1260px] px-4 sm:px-6 lg:px-8 py-10 sm:py-12 pb-20 sm:pb-12">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-8 items-start">
          <div className="md:col-span-5 space-y-4">
            <PctiendaLogo />
            <p className="text-sm text-[#0e1b4d]/75 max-w-md leading-relaxed">
              Todo en c&oacute;mputo, componentes de alto desempe&ntilde;o, armado a la medida y
              taller especializado de reparaci&oacute;n en M&eacute;xico. Precios en MXN con IVA
              incluido y trazabilidad por n&uacute;mero de serie.
            </p>
            <div className="flex items-center gap-3 pt-1">
              <a
                href="#sucursales"
                aria-label="Facebook PC Tienda"
                className="h-9 w-9 rounded-full border border-[#0e1b4d]/15 flex items-center justify-center text-[#0e1b4d] hover:bg-[#005bd3] hover:text-white hover:border-[#005bd3] transition-colors"
              >
                <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current" aria-hidden="true">
                  <path d="M14 13.5h2.5l1-4H14v-2c0-1.03 0-2 2-2h1.5V2.14c-.326-.043-1.557-.14-2.857-.14C11.928 2 10 3.657 10 6.7v2.8H7v4h3V22h4v-8.5Z" />
                </svg>
              </a>
              <a
                href="#sucursales"
                aria-label="Instagram PC Tienda"
                className="h-9 w-9 rounded-full border border-[#0e1b4d]/15 flex items-center justify-center text-[#0e1b4d] hover:bg-[#005bd3] hover:text-white hover:border-[#005bd3] transition-colors"
              >
                <svg viewBox="0 0 24 24" className="h-4 w-4 fill-none stroke-current" strokeWidth="2" aria-hidden="true">
                  <rect x="3" y="3" width="18" height="18" rx="5" />
                  <circle cx="12" cy="12" r="4" />
                  <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
                </svg>
              </a>
            </div>
          </div>

          <div className="md:col-span-3 space-y-3">
            <h3 className="text-sm font-bold uppercase tracking-wider text-[#0e1b4d]">
              Navegaci&oacute;n
            </h3>
            <ul className="space-y-2 text-sm text-[#0e1b4d]/75">
              <li>
                <Link href="/" className="hover:text-[#005bd3] transition-colors">
                  Inicio &amp; Cat&aacute;logo
                </Link>
              </li>
              <li>
                <Link href="/armar-pc" className="hover:text-[#005bd3] transition-colors">
                  Armar PC a medida
                </Link>
              </li>
              <li>
                <Link href="/reparaciones" className="hover:text-[#005bd3] transition-colors">
                  Taller y Reparaciones
                </Link>
              </li>
              <li>
                <Link href="/carrito" className="hover:text-[#005bd3] transition-colors">
                  Mi Carrito y Env&iacute;o
                </Link>
              </li>
              <li>
                <Link href="/carrito" className="hover:text-[#005bd3] transition-colors">
                  Carrito de compras
                </Link>
              </li>
              <li>
                <Link href="/admin/ordenes" className="hover:text-[#005bd3] transition-colors">
                  Portal Operativo (Staff)
                </Link>
              </li>
            </ul>
          </div>

          <div className="md:col-span-4 space-y-3" id="sucursales">
            <h3 className="text-sm font-bold uppercase tracking-wider text-[#0e1b4d]">
              Nuestras 2 Sucursales
            </h3>
            <div className="space-y-2.5 text-sm">
              <div className="rounded-2xl bg-[#eff0f5] p-3.5 flex items-start gap-2.5">
                <MapPin className="h-4 w-4 text-[#005bd3] shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold text-[#0e1b4d]">Sucursal Centro I</div>
                  <div className="text-xs text-[#0e1b4d]/75">
                    16 de Septiembre #6, Col. Centro · Recepci&oacute;n, taller y entregas
                  </div>
                </div>
              </div>
              <div className="rounded-2xl bg-[#eff0f5] p-3.5 flex items-start gap-2.5">
                <Wrench className="h-4 w-4 text-[#005bd3] shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold text-[#0e1b4d]">Sucursal Centro II</div>
                  <div className="text-xs text-[#0e1b4d]/75">
                    Trujano #17, Col. Centro · Atenci&oacute;n en mostrador, asesor&iacute;a y garant&iacute;as
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Barra inferior de pagos e información legal */}
        <div className="mt-10 pt-6 border-t border-[#0e1b4d]/10 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="text-xs text-[#0e1b4d]/65 text-center sm:text-left">
            &copy; 2026 PC Tienda y Reparaci&oacute;n &middot; Moneda MXN (IVA 16% incluido) &middot;
            Facturaci&oacute;n CFDI 4.0
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2 text-[11px] font-bold">
            <span className="inline-flex items-center gap-1 rounded-full border border-[#0e1b4d]/15 bg-[#eff0f5] px-3 py-1 text-[#0e1b4d]">
              <ShieldCheck className="h-3.5 w-3.5 text-[#005bd3]" />
              Stripe 3DS2
            </span>
            <span className="rounded-full border border-[#0e1b4d]/15 bg-[#eff0f5] px-3 py-1 text-[#0e1b4d]">
              MercadoPago / SPEI / OXXO
            </span>
            <span className="rounded-full border border-[#005bd3]/25 bg-[#005bd3]/10 px-3 py-1 text-[#005bd3]">
              PayPal / Tarjetas MX
            </span>
          </div>
        </div>
      </div>
    </footer>
  );
}
