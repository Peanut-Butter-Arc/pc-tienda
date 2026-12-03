'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Activity, ClipboardList, Lock, PackageSearch, Receipt, ShieldAlert, Wrench } from 'lucide-react';
import type { SessionUser } from '@/lib/contracts';

const ADMIN_TABS = [
  { href: '/admin/ordenes', label: 'Órdenes, Antifraude y DLQ', icon: ClipboardList },
  { href: '/admin/taller', label: 'Taller de Reparaciones', icon: Wrench },
  { href: '/admin/proveedores', label: 'Proveedores, Kill-Switch y Stock', icon: PackageSearch },
  { href: '/admin/observabilidad', label: 'Observabilidad y Conciliación', icon: Activity },
  { href: '/admin/facturacion', label: 'Facturación y Fiscalidad', icon: Receipt },
];

export function AdminShell({
  session,
  sandboxMode: initialSandboxMode,
  children,
}: {
  session: SessionUser | null;
  sandboxMode?: boolean;
  children?: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [sandboxMode, setSandboxMode] = useState(initialSandboxMode ?? true);

  useEffect(() => {
    if (initialSandboxMode !== undefined) return;
    let active = true;
    fetch('/api/auth/session', { cache: 'no-store' })
      .then((res) => (res.ok ? (res.json() as Promise<{ sandboxMode?: boolean }>) : null))
      .then((data) => {
        if (active && typeof data?.sandboxMode === 'boolean') {
          setSandboxMode(data.sandboxMode);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [initialSandboxMode]);

  const isStaffWithMfa =
    Boolean(session) &&
    session!.appMetadata.role !== 'customer' &&
    session!.aal === 'aal2';

  async function switchPersona(persona: string) {
    await fetch('/api/auth/demo-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ persona }),
    });
    router.refresh();
  }

  if (!isStaffWithMfa) {
    return (
      <div className="max-w-2xl mx-auto rounded-2xl border border-rose-200 bg-white p-8 shadow-sm space-y-5">
        <div className="inline-flex items-center gap-2 rounded-full bg-rose-50 border border-rose-200 px-3 py-1 text-xs font-bold text-rose-800">
          <Lock className="h-4 w-4" />
          Bloqueo Estricto de Seguridad (R-SEC-02 &amp; R-SEC-06)
        </div>

        <h1 className="text-2xl font-bold text-slate-900">
          Acceso restringido a personal interno con MFA verificado (aal2)
        </h1>

        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700 space-y-1.5">
          <div>
            <strong>Sesión actual:</strong>{' '}
            {session
              ? `${session.displayName} (rol app_metadata=${session.appMetadata.role}, aal=${session.aal})`
              : 'Anónimo (sin cookie firmada)'}
          </div>
          <p className="text-xs text-slate-500">
            Tanto <code>src/proxy.ts</code> como los Server Components y las rutas{' '}
            <code>/api/admin/**</code> exigen rol en <code>app_metadata</code> + <code>aal2</code>{' '}
            (MFA). Un técnico sin MFA o un cliente recibe <code>403 FORBIDDEN / MFA_REQUIRED</code>.
          </p>
        </div>

        <div className="flex flex-wrap gap-3">
          {sandboxMode ? (
            <>
              <button
                type="button"
                onClick={() => void switchPersona('admin_mfa')}
                className="rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700"
              >
                Entrar como Admin MFA (aal2)
              </button>
              <button
                type="button"
                onClick={() => void switchPersona('tech_mfa')}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50"
              >
                Entrar como Técnico MFA (aal2)
              </button>
              <button
                type="button"
                onClick={() => void switchPersona('staff_sin_mfa')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
              >
                <ShieldAlert className="h-4 w-4" />
                Probar Técnico sin MFA (Debe seguir bloqueado)
              </button>
            </>
          ) : !session ? (
            <Link
              href={`/login?next=${encodeURIComponent(pathname || '/admin')}`}
              className="rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700"
            >
              Iniciar sesión como Staff
            </Link>
          ) : (
            <Link
              href={`/cuenta/seguridad?mfaRequired=1&next=${encodeURIComponent(pathname || '/admin')}`}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-amber-700"
            >
              <ShieldAlert className="h-4 w-4" />
              Verificar código TOTP para elevar sesión a aal2
            </Link>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wide text-emerald-700">
            Sesión Interna Verificada ({session?.appMetadata.role} · {session?.aal})
          </div>
          <div className="text-lg font-bold text-slate-900">
            Consola Operativa — PC Tienda y Reparación
          </div>
        </div>

        <nav className="flex flex-wrap gap-2">
          {ADMIN_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = pathname.startsWith(tab.href);
            return (
              <Link
                key={tab.href}
                href={tab.href}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <Icon className="h-4 w-4" />
                {tab.label}
              </Link>
            );
          })}
        </nav>
      </div>

      {children}
    </div>
  );
}
