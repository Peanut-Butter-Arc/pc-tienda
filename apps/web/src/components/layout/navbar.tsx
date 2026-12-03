'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  Cpu,
  Home,
  MapPin,
  Menu,
  Monitor,
  PackageSearch,
  Search,
  ShieldCheck,
  ShoppingBag,
  User,
  Wrench,
  X,
} from 'lucide-react';
import { useCart } from '@/components/cart/cart-context';
import { PctiendaLogo } from '@/components/brand/pctienda-logo';
import type { SessionUser } from '@/lib/contracts';

const NAV_LINKS = [
  { href: '/', label: 'Inicio', icon: Home, match: (p: string) => p === '/' },
  {
    href: '/#catalogo',
    label: 'Catálogo',
    icon: Monitor,
    match: (p: string) => p.startsWith('/productos'),
  },
  {
    href: '/armar-pc',
    label: 'Armar PC',
    icon: Cpu,
    match: (p: string) => p.startsWith('/armar-pc'),
  },
  {
    href: '/reparaciones',
    label: 'Taller y Reparaciones',
    icon: Wrench,
    match: (p: string) => p.startsWith('/reparaciones'),
  },
  {
    href: '/orden/ord_demo_104',
    label: 'Rastrear Orden',
    icon: PackageSearch,
    match: (p: string) => p.startsWith('/orden'),
  },
];

const PERSONAS = [
  { value: 'logout', label: 'Invitado (Sin sesión)' },
  { value: 'cliente_a', label: 'Cliente A — Carlos M. (ORD-104 / REP-8841)' },
  { value: 'cliente_b', label: 'Cliente B — Ana L. (ORD-105 / REP-8842)' },
  { value: 'staff_sin_mfa', label: 'Técnico sin MFA aal1 (Prueba bloqueo 403)' },
  { value: 'tech_mfa', label: 'Técnico MFA aal2 — Ing. Sofía' },
  { value: 'admin_mfa', label: 'Admin MFA aal2 — Luis Ortega' },
];

export function Navbar({
  initialSession,
  sandboxMode = true,
}: {
  initialSession: SessionUser | null;
  sandboxMode?: boolean;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { totalCount } = useCart();

  const [session, setSession] = useState<SessionUser | null>(initialSession);
  const [switching, setSwitching] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchValue, setSearchValue] = useState('');

  async function handlePersonaChange(value: string) {
    setSwitching(true);
    try {
      if (value === 'logout') {
        await fetch('/api/auth/demo-session', { method: 'DELETE' });
        setSession(null);
      } else {
        const res = await fetch('/api/auth/demo-session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ persona: value }),
        });
        if (res.ok) {
          const data = (await res.json()) as { session: SessionUser };
          setSession(data.session);
        }
      }
      router.refresh();
    } finally {
      setSwitching(false);
    }
  }

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    const q = searchValue.trim();
    setSearchOpen(false);
    setMobileMenuOpen(false);
    if (q) {
      router.push(`/?q=${encodeURIComponent(q)}#catalogo`);
    } else {
      router.push('/#catalogo');
    }
  }

  const currentPersonaKey = !session
    ? 'logout'
    : session.userId === 'usr_cliente_a'
      ? 'cliente_a'
      : session.userId === 'usr_cliente_b'
        ? 'cliente_b'
        : session.userId === 'usr_staff_nomfa'
          ? 'staff_sin_mfa'
          : session.userId === 'usr_tech_1'
            ? 'tech_mfa'
            : 'admin_mfa';

  return (
    <>
      <header className="sticky top-0 z-40 w-full bg-white/95 backdrop-blur border-b border-[#0e1b4d]/10">
        {/* Barra de anuncios azul real (#005bd3) estilo pctienda.mx */}
        <div className="bg-[#005bd3] text-white">
          <div className="mx-auto max-w-[1260px] px-4 sm:px-6 lg:px-8 py-2 grid grid-cols-1 md:grid-cols-12 items-center gap-2 text-xs">
            <div className="hidden md:flex md:col-span-3 items-center gap-3 text-white/90">
              <a
                href="#sucursales"
                aria-label="Facebook PC Tienda"
                className="hover:text-white transition-opacity"
              >
                <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 fill-current" aria-hidden="true">
                  <path d="M14 13.5h2.5l1-4H14v-2c0-1.03 0-2 2-2h1.5V2.14c-.326-.043-1.557-.14-2.857-.14C11.928 2 10 3.657 10 6.7v2.8H7v4h3V22h4v-8.5Z" />
                </svg>
              </a>
              <a
                href="#sucursales"
                aria-label="Instagram PC Tienda"
                className="hover:text-white transition-opacity"
              >
                <svg
                  viewBox="0 0 24 24"
                  className="h-3.5 w-3.5 fill-none stroke-current"
                  strokeWidth="2"
                  aria-hidden="true"
                >
                  <rect x="3" y="3" width="18" height="18" rx="5" />
                  <circle cx="12" cy="12" r="4" />
                  <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
                </svg>
              </a>
              <a
                href="#sucursales"
                className="inline-flex items-center gap-1 text-[11px] font-medium hover:underline"
              >
                <MapPin className="h-3 w-3" />
                2 Sucursales Centro
              </a>
            </div>

            <div className="md:col-span-6 text-center font-medium tracking-wide">
              <Link
                href="/#catalogo"
                className="inline-flex items-center justify-center gap-1.5 hover:underline"
              >
                <span>Todo en c&oacute;mputo, armado a medida y reparaci&oacute;n en M&eacute;xico</span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0" />
              </Link>
            </div>

            <div className="hidden md:flex md:col-span-3 justify-end items-center gap-2 text-[11px] text-white/90">
              <span>MXN &middot; IVA incluido</span>
            </div>
          </div>
        </div>

        {/* Barra principal blanca */}
        <div className="mx-auto max-w-[1260px] px-4 sm:px-6 lg:px-8 h-18 sm:h-20 flex items-center justify-between gap-3">
          {/* Botón hamburguesa móvil y tableta */}
          <div className="flex items-center lg:hidden">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Abrir menú de navegación"
              className="inline-flex h-11 w-11 items-center justify-center rounded-full text-[#0e1b4d] hover:bg-[#eff0f5] transition-colors"
            >
              <Menu className="h-6 w-6" />
            </button>
          </div>

          {/* Logo + navegación desktop */}
          <div className="flex items-center gap-8 lg:gap-10 min-w-0">
            <Link href="/" className="flex items-center shrink-0" aria-label="Inicio PC Tienda y Reparación">
              <PctiendaLogo />
            </Link>

            <nav className="hidden lg:flex items-center gap-6" aria-label="Navegación principal">
              {NAV_LINKS.map((link) => {
                const isActive = link.match(pathname);
                return (
                  <Link
                    key={link.href}
                    href={link.href}
                    className={`py-1 text-sm transition-colors border-b-2 ${
                      isActive
                        ? 'border-[#0e1b4d] font-bold text-[#0e1b4d]'
                        : 'border-transparent text-[#0e1b4d]/75 hover:text-[#0e1b4d] hover:border-[#0e1b4d]/40'
                    }`}
                  >
                    {link.label}
                  </Link>
                );
              })}
            </nav>
          </div>

          {/* Iconos utilitarios derecha */}
          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => setSearchOpen((v) => !v)}
              aria-label="Buscar componentes"
              className="inline-flex h-10 w-10 items-center justify-center rounded-full text-[#0e1b4d] hover:bg-[#eff0f5] transition-colors"
            >
              <Search className="h-5 w-5" />
            </button>

            {/* Cuenta / Selector de sesión sandbox */}
            <div className="relative hidden sm:block">
              <button
                type="button"
                onClick={() => setAccountOpen((v) => !v)}
                aria-label="Cuenta y sesión"
                className="inline-flex h-10 items-center gap-1.5 rounded-full border border-[#0e1b4d]/15 bg-white px-3 text-xs font-semibold text-[#0e1b4d] hover:bg-[#eff0f5] transition-colors"
              >
                <User className="h-4 w-4 text-[#005bd3]" />
                <span className="max-w-28 truncate">
                  {session ? session.displayName : 'Cuenta'}
                </span>
                <ChevronDown className="h-3.5 w-3.5 opacity-60" />
              </button>

              {accountOpen && (
                <div className="absolute right-0 mt-2 w-80 rounded-[20px] border border-[#0e1b4d]/10 bg-white p-4 shadow-xl z-50 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold uppercase tracking-wide text-[#0e1b4d]">
                      {sandboxMode ? 'Sesión / Cuenta Sandbox' : 'Mi Cuenta'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setAccountOpen(false)}
                      className="rounded-full p-1 text-[#0e1b4d]/60 hover:bg-[#eff0f5]"
                      aria-label="Cerrar menú de cuenta"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  {sandboxMode ? (
                    <>
                      <label
                        htmlFor="desktop-persona-select"
                        className="block text-[11px] text-[#0e1b4d]/70"
                      >
                        Cambia entre invitado, cliente o staff MFA para probar permisos reales:
                      </label>
                      <select
                        id="desktop-persona-select"
                        value={currentPersonaKey}
                        disabled={switching}
                        onChange={(e) => void handlePersonaChange(e.target.value)}
                        className="w-full rounded-[14px] border border-[#0e1b4d]/20 bg-[#eff0f5] px-3 py-2 text-xs font-medium text-[#0e1b4d] focus:border-[#005bd3] focus:outline-none"
                      >
                        {PERSONAS.map((p) => (
                          <option key={p.value} value={p.value}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                    </>
                  ) : session ? (
                    <div className="space-y-2 text-xs">
                      <div className="rounded-xl bg-[#eff0f5] p-3 space-y-1">
                        <div className="font-bold text-[#0e1b4d] truncate">
                          {session.displayName}
                        </div>
                        <div className="text-[11px] text-[#0e1b4d]/70 truncate">{session.email}</div>
                        <div className="font-mono text-[10px] text-[#005bd3]">
                          rol: {session.appMetadata.role} · MFA: {session.aal}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <Link
                          href="/cuenta/seguridad"
                          onClick={() => setAccountOpen(false)}
                          className="flex-1 text-center rounded-lg border border-[#0e1b4d]/15 py-1.5 font-semibold text-[#0e1b4d] hover:bg-[#eff0f5]"
                        >
                          Seguridad MFA
                        </Link>
                        <button
                          type="button"
                          onClick={async () => {
                            await fetch('/api/auth/session', { method: 'DELETE' });
                            setSession(null);
                            setAccountOpen(false);
                            router.refresh();
                          }}
                          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 font-semibold text-rose-700 hover:bg-rose-100"
                        >
                          Salir
                        </button>
                      </div>
                    </div>
                  ) : (
                    <Link
                      href="/login"
                      onClick={() => setAccountOpen(false)}
                      className="block w-full rounded-full bg-[#005bd3] py-2 text-center text-xs font-bold text-white hover:bg-[#4770db]"
                    >
                      Iniciar sesión / Crear cuenta
                    </Link>
                  )}

                  <div className="pt-2 border-t border-[#0e1b4d]/10 flex items-center justify-between gap-2">
                    <Link
                      href="/orden/ord_demo_104"
                      onClick={() => setAccountOpen(false)}
                      className="text-xs font-semibold text-[#005bd3] hover:underline"
                    >
                      Mis &Oacute;rdenes
                    </Link>
                    <Link
                      href="/admin/ordenes"
                      onClick={() => setAccountOpen(false)}
                      className="inline-flex items-center gap-1 rounded-full bg-[#eff0f5] px-3 py-1.5 text-xs font-semibold text-[#0e1b4d] hover:bg-[#005bd3] hover:text-white transition-colors"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Panel Admin
                    </Link>
                  </div>
                </div>
              )}
            </div>

            {/* Carrito */}
            <Link
              href="/carrito"
              aria-label="Ver carrito de compras"
              className="relative inline-flex h-10 items-center gap-2 rounded-full bg-[#005bd3] px-3.5 sm:px-4 text-xs sm:text-sm font-bold text-white hover:bg-[#4770db] transition-colors shadow-xs"
            >
              <ShoppingBag className="h-4 w-4" />
              <span className="hidden sm:inline">Carrito</span>
              <span className="inline-flex min-w-5 h-5 items-center justify-center rounded-full bg-white text-[#0e1b4d] px-1.5 text-[11px] font-extrabold tabular-nums">
                {totalCount}
              </span>
            </Link>
          </div>
        </div>

        {/* Barra de búsqueda expandible */}
        {searchOpen && (
          <div className="border-t border-[#0e1b4d]/10 bg-white">
            <form
              onSubmit={handleSearchSubmit}
              className="mx-auto max-w-[1260px] px-4 sm:px-6 lg:px-8 py-3 flex items-center gap-2"
            >
              <div className="relative flex-1">
                <Search className="h-4 w-4 text-[#0e1b4d]/50 absolute left-4 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  autoFocus
                  value={searchValue}
                  onChange={(e) => setSearchValue(e.target.value)}
                  placeholder="Buscar procesador, GPU RTX, SSD NVMe, tarjeta madre o MPN..."
                  className="w-full rounded-[26px] border border-[#0e1b4d]/20 bg-[#eff0f5] pl-10 pr-4 py-2.5 text-sm text-[#0e1b4d] placeholder:text-[#0e1b4d]/50 focus:border-[#005bd3] focus:bg-white focus:outline-none"
                />
              </div>
              <button
                type="submit"
                className="rounded-full bg-[#005bd3] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#4770db] transition-colors"
              >
                Buscar
              </button>
              <button
                type="button"
                onClick={() => setSearchOpen(false)}
                aria-label="Cerrar búsqueda"
                className="rounded-full p-2.5 text-[#0e1b4d]/60 hover:bg-[#eff0f5]"
              >
                <X className="h-5 w-5" />
              </button>
            </form>
          </div>
        )}
      </header>

      {/* Drawer móvil y tableta */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-[#0e1b4d]/40 backdrop-blur-xs"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 w-[86%] max-w-sm bg-white h-full flex flex-col justify-between shadow-2xl overflow-y-auto">
            <div className="p-5 space-y-6">
              <div className="flex items-center justify-between">
                <PctiendaLogo />
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Cerrar menú"
                  className="h-10 w-10 rounded-full flex items-center justify-center text-[#0e1b4d] hover:bg-[#eff0f5]"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <nav className="space-y-1.5" aria-label="Menú móvil">
                {NAV_LINKS.map((link) => {
                  const Icon = link.icon;
                  const active = link.match(pathname);
                  return (
                    <Link
                      key={link.href}
                      href={link.href}
                      onClick={() => setMobileMenuOpen(false)}
                      className={`flex items-center gap-3 rounded-2xl px-4 py-3 text-sm font-semibold transition-colors ${
                        active
                          ? 'bg-[#005bd3] text-white'
                          : 'text-[#0e1b4d] hover:bg-[#eff0f5]'
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                      {link.label}
                    </Link>
                  );
                })}
                <Link
                  href="/admin/ordenes"
                  onClick={() => setMobileMenuOpen(false)}
                  className={`flex items-center gap-3 rounded-2xl px-4 py-3 text-sm font-semibold transition-colors ${
                    pathname.startsWith('/admin')
                      ? 'bg-[#005bd3] text-white'
                      : 'text-[#0e1b4d] hover:bg-[#eff0f5]'
                  }`}
                >
                  <ShieldCheck className="h-4 w-4" />
                  Panel Admin / Staff
                </Link>
              </nav>

              <div className="rounded-2xl bg-[#eff0f5] p-4 space-y-2.5">
                {sandboxMode ? (
                  <>
                    <label
                      htmlFor="mobile-persona-select"
                      className="block text-xs font-bold text-[#0e1b4d]"
                    >
                      Cuenta activa (Demo Sandbox)
                    </label>
                    <select
                      id="mobile-persona-select"
                      value={currentPersonaKey}
                      disabled={switching}
                      onChange={(e) => void handlePersonaChange(e.target.value)}
                      className="w-full rounded-xl border border-[#0e1b4d]/20 bg-white px-3 py-2.5 text-xs font-medium text-[#0e1b4d]"
                    >
                      {PERSONAS.map((p) => (
                        <option key={p.value} value={p.value}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </>
                ) : session ? (
                  <div className="space-y-2 text-xs">
                    <div className="font-bold text-[#0e1b4d] truncate">{session.displayName}</div>
                    <div className="text-[11px] text-[#0e1b4d]/70 truncate">
                      {session.email} ({session.appMetadata.role} · {session.aal})
                    </div>
                    <Link
                      href="/cuenta/seguridad"
                      onClick={() => setMobileMenuOpen(false)}
                      className="block w-full rounded-xl border border-[#0e1b4d]/15 bg-white py-2 text-center font-semibold text-[#0e1b4d]"
                    >
                      Seguridad MFA
                    </Link>
                  </div>
                ) : (
                  <Link
                    href="/login"
                    onClick={() => setMobileMenuOpen(false)}
                    className="block w-full rounded-full bg-[#005bd3] py-2.5 text-center text-xs font-bold text-white"
                  >
                    Iniciar sesión / Registrarse
                  </Link>
                )}
              </div>
            </div>

            <div className="p-5 border-t border-[#0e1b4d]/10 bg-[#eff0f5]/60 space-y-2 text-xs text-[#0e1b4d]/80">
              <div className="font-bold text-[#0e1b4d] flex items-center gap-1.5">
                <MapPin className="h-3.5 w-3.5 text-[#005bd3]" />
                Sucursales Centro
              </div>
              <div>16 de Septiembre #6 &middot; Trujano #17, Col. Centro</div>
            </div>
          </aside>
        </div>
      )}
    </>
  );
}
