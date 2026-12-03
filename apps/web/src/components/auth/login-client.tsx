'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { KeyRound, Lock, Mail, ShieldCheck, UserPlus } from 'lucide-react';
import {
  createSupabaseBrowserClient,
  isSupabaseClientConfigured,
} from '@/lib/supabase/client';

type AuthMode = 'signin' | 'signup' | 'magic';

export function LoginClient({
  nextPath,
  sandboxMode,
  initialError,
}: {
  nextPath: string;
  sandboxMode: boolean;
  initialError?: string | null;
}) {
  const router = useRouter();
  const supabaseReady = isSupabaseClientConfigured();

  const [mode, setMode] = useState<AuthMode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [mfaFactorId, setMfaFactorId] = useState<string | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    initialError
      ? { type: 'err', text: 'No se pudo completar el enlace de inicio de sesión. Intenta de nuevo.' }
      : null,
  );

  const safeNext = nextPath.startsWith('/') && !nextPath.startsWith('//') ? nextPath : '/';

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!supabaseReady) return;
    setBusy(true);
    setMessage(null);

    try {
      const supabase = createSupabaseBrowserClient();

      if (mode === 'magic') {
        const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(safeNext)}`;
        const { error } = await supabase.auth.signInWithOtp({
          email,
          options: { emailRedirectTo: redirectTo },
        });
        if (error) {
          setMessage({ type: 'err', text: error.message });
          return;
        }
        setMessage({
          type: 'ok',
          text: `Te enviamos un enlace mágico a ${email}. Revisa tu correo para continuar.`,
        });
        return;
      }

      if (mode === 'signup') {
        const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(safeNext)}`;
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: {
            emailRedirectTo: redirectTo,
            data: { full_name: fullName.trim() || email.split('@')[0] },
          },
        });
        if (error) {
          setMessage({ type: 'err', text: error.message });
          return;
        }
        if (data.session) {
          router.push(safeNext);
          router.refresh();
          return;
        }
        setMessage({
          type: 'ok',
          text: 'Cuenta creada. Confirma tu correo electrónico para activar la sesión.',
        });
        return;
      }

      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) {
        setMessage({ type: 'err', text: error.message });
        return;
      }

      const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (aal?.currentLevel !== 'aal2' && aal?.nextLevel === 'aal2') {
        const { data: factors } = await supabase.auth.mfa.listFactors();
        const verifiedTotp = factors?.totp?.find((f) => f.status === 'verified');
        if (verifiedTotp) {
          setMfaFactorId(verifiedTotp.id);
          setMessage({
            type: 'ok',
            text: 'Cuenta protegida con MFA: ingresa tu código TOTP de 6 dígitos para elevar a aal2.',
          });
          return;
        }
      }

      router.push(safeNext);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyMfa(e: React.FormEvent) {
    e.preventDefault();
    if (!supabaseReady || !mfaFactorId) return;
    setBusy(true);
    setMessage(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.auth.mfa.challengeAndVerify({
        factorId: mfaFactorId,
        code: totpCode.trim(),
      });
      if (error) {
        setMessage({ type: 'err', text: `Código MFA inválido: ${error.message}` });
        return;
      }
      router.push(safeNext);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-md py-10 px-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-5">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-2 rounded-full bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-700">
            <ShieldCheck className="h-3.5 w-3.5" />
            Acceso seguro Supabase Auth + MFA
          </div>
          <h1 className="text-xl font-bold text-slate-900">
            {mfaFactorId ? 'Verificación MFA (aal2)' : 'Iniciar sesión o crear cuenta'}
          </h1>
          <p className="text-xs text-slate-500">
            Clientes rastrean pedidos y reparaciones. El personal técnico requiere verificación TOTP (aal2) para el panel administrativo.
          </p>
        </div>

        {!supabaseReady && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 space-y-2">
            <p className="font-semibold">
              Variables públicas de Supabase aún no configuradas en este entorno.
            </p>
            <p>
              Configura <code>NEXT_PUBLIC_SUPABASE_URL</code> y{' '}
              <code>NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY</code> en <code>apps/web/.env.local</code>.
            </p>
            {sandboxMode && (
              <p>
                Mientras tanto puedes cambiar de rol usando el selector Sandbox en la barra superior o{' '}
                <Link href="/" className="font-semibold underline">
                  volver al catálogo
                </Link>
                .
              </p>
            )}
          </div>
        )}

        {message && (
          <div
            className={`rounded-xl border px-3.5 py-2.5 text-xs font-medium ${
              message.type === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-rose-200 bg-rose-50 text-rose-900'
            }`}
          >
            {message.text}
          </div>
        )}

        {mfaFactorId ? (
          <form onSubmit={handleVerifyMfa} className="space-y-4">
            <label className="block space-y-1.5 text-xs">
              <span className="font-semibold text-slate-700">Código TOTP de 6 dígitos</span>
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder="123456"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-base tracking-widest"
              />
            </label>
            <button
              type="submit"
              disabled={busy || totpCode.trim().length < 6}
              className="w-full rounded-xl bg-slate-900 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {busy ? 'Verificando...' : 'Confirmar código MFA y continuar'}
            </button>
          </form>
        ) : (
          supabaseReady && (
            <>
              <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setMode('signin')}
                  className={`rounded-lg py-1.5 ${
                    mode === 'signin' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  Contraseña
                </button>
                <button
                  type="button"
                  onClick={() => setMode('magic')}
                  className={`rounded-lg py-1.5 ${
                    mode === 'magic' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  Enlace Email
                </button>
                <button
                  type="button"
                  onClick={() => setMode('signup')}
                  className={`rounded-lg py-1.5 ${
                    mode === 'signup' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  Crear cuenta
                </button>
              </div>

              <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
                {mode === 'signup' && (
                  <label className="block space-y-1">
                    <span className="font-semibold text-slate-700">Nombre completo</span>
                    <input
                      type="text"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Carlos Mendoza"
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    />
                  </label>
                )}

                <label className="block space-y-1">
                  <span className="font-semibold text-slate-700 flex items-center gap-1">
                    <Mail className="h-3.5 w-3.5 text-slate-400" />
                    Correo electrónico
                  </span>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="tu@correo.mx"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </label>

                {mode !== 'magic' && (
                  <label className="block space-y-1">
                    <span className="font-semibold text-slate-700 flex items-center gap-1">
                      <Lock className="h-3.5 w-3.5 text-slate-400" />
                      Contraseña
                    </span>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    />
                  </label>
                )}

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {mode === 'signup' ? (
                    <>
                      <UserPlus className="h-4 w-4" />
                      {busy ? 'Creando cuenta...' : 'Registrarme'}
                    </>
                  ) : mode === 'magic' ? (
                    <>
                      <Mail className="h-4 w-4" />
                      {busy ? 'Enviando enlace...' : 'Enviar enlace de acceso'}
                    </>
                  ) : (
                    <>
                      <KeyRound className="h-4 w-4" />
                      {busy ? 'Entrando...' : 'Iniciar sesión'}
                    </>
                  )}
                </button>
              </form>
            </>
          )
        )}
      </div>
    </div>
  );
}
