'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { CheckCircle2, KeyRound, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import type { SessionUser } from '@repo/security';
import {
  createSupabaseBrowserClient,
  isSupabaseClientConfigured,
} from '@/lib/supabase/client';

interface TotpFactorSummary {
  id: string;
  friendlyName: string;
  status: string;
}

export function SecurityMfaClient({
  session,
  nextPath,
  mfaRequiredBanner,
}: {
  session: SessionUser | null;
  nextPath: string;
  mfaRequiredBanner: boolean;
}) {
  const router = useRouter();
  const supabaseReady = isSupabaseClientConfigured();

  const [factors, setFactors] = useState<TotpFactorSummary[]>([]);
  const [qrCodeSvgDataUrl, setQrCodeSvgDataUrl] = useState<string | null>(null);
  const [manualSecret, setManualSecret] = useState<string | null>(null);
  const [activeFactorId, setActiveFactorId] = useState<string | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const safeNext = nextPath.startsWith('/') && !nextPath.startsWith('//') ? nextPath : '/admin';

  async function loadFactors() {
    if (!supabaseReady) return;
    const supabase = createSupabaseBrowserClient();
    const { data } = await supabase.auth.mfa.listFactors();
    const list: TotpFactorSummary[] = (data?.totp ?? []).map((f) => ({
      id: f.id,
      friendlyName: f.friendly_name ?? 'Autenticador TOTP',
      status: f.status,
    }));
    setFactors(list);
    const verified = list.find((f) => f.status === 'verified');
    if (verified && !activeFactorId) {
      setActiveFactorId(verified.id);
    }
  }

  useEffect(() => {
    void loadFactors();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supabaseReady]);

  async function handleEnrollTotp() {
    if (!supabaseReady) return;
    setBusy(true);
    setFeedback(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data, error } = await supabase.auth.mfa.enroll({
        factorType: 'totp',
        friendlyName: `PC Tienda Staff (${new Date().toLocaleDateString('es-MX')})`,
      });
      if (error || !data) {
        setFeedback({ type: 'err', text: error?.message ?? 'No se pudo generar factor TOTP.' });
        return;
      }
      setActiveFactorId(data.id);
      setQrCodeSvgDataUrl(data.totp.qr_code);
      setManualSecret(data.totp.secret);
      setFeedback({
        type: 'ok',
        text: 'Escanea el código QR con Google Authenticator / 1Password y confirma un código de 6 dígitos.',
      });
      await loadFactors();
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyFactor(e: React.FormEvent) {
    e.preventDefault();
    if (!supabaseReady || !activeFactorId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.auth.mfa.challengeAndVerify({
        factorId: activeFactorId,
        code: totpCode.trim(),
      });
      if (error) {
        setFeedback({ type: 'err', text: `Código TOTP inválido: ${error.message}` });
        return;
      }
      setQrCodeSvgDataUrl(null);
      setManualSecret(null);
      setTotpCode('');
      setFeedback({
        type: 'ok',
        text: 'Sesión elevada a aal2 correctamente (R-SEC-06 cumplido).',
      });
      router.push(safeNext);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleUnenroll(factorId: string) {
    if (!supabaseReady) return;
    setBusy(true);
    setFeedback(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.auth.mfa.unenroll({ factorId });
      if (error) {
        setFeedback({ type: 'err', text: error.message });
        return;
      }
      setFeedback({ type: 'ok', text: 'Factor TOTP eliminado.' });
      await loadFactors();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl py-8 px-4 space-y-6">
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-900">
              Seguridad de Cuenta y MFA TOTP (aal2)
            </h1>
            <p className="text-xs text-slate-500">
              R-SEC-02 / R-SEC-06: El acceso al panel operativo exige rol verificado y segundo factor activo.
            </p>
          </div>
          <span
            className={`rounded-full px-3 py-1 font-mono text-xs font-bold ${
              session?.aal === 'aal2'
                ? 'bg-emerald-100 text-emerald-800'
                : 'bg-amber-100 text-amber-800'
            }`}
          >
            {session ? `${session.appMetadata.role} · ${session.aal}` : 'Anónimo'}
          </span>
        </div>

        {mfaRequiredBanner && session?.aal !== 'aal2' && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900 flex items-start gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
            <span>
              Tu rol <strong>{session?.appMetadata.role ?? 'staff'}</strong> requiere nivel{' '}
              <code>aal2</code> para abrir rutas administrativas. Verifica tu código TOTP aquí.
            </span>
          </div>
        )}

        {feedback && (
          <div
            className={`rounded-xl border p-3.5 text-xs font-medium ${
              feedback.type === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-rose-200 bg-rose-50 text-rose-900'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {!session ? (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700 space-y-2">
            <p>Inicia sesión primero para administrar factores MFA en tu cuenta.</p>
            <Link
              href="/login?next=/cuenta/seguridad"
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 font-semibold text-white hover:bg-blue-700"
            >
              Ir a Iniciar Sesión
            </Link>
          </div>
        ) : !supabaseReady ? (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
            Supabase Auth no está configurado en el navegador. En modo Sandbox usa los roles MFA del selector superior.
          </div>
        ) : (
          <div className="space-y-5">
            {session.aal === 'aal2' && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs text-emerald-900 flex items-center justify-between">
                <span className="flex items-center gap-2 font-semibold">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  Sesión actualmente verificada en nivel aal2.
                </span>
                <Link
                  href="/admin"
                  className="rounded-lg bg-emerald-700 px-3 py-1.5 font-semibold text-white hover:bg-emerald-800"
                >
                  Ir al Panel Admin
                </Link>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900">Factores TOTP registrados</h2>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleEnrollTotp()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Enrolar nuevo TOTP
                </button>
              </div>

              {factors.length === 0 ? (
                <p className="text-xs text-slate-500">
                  Aún no tienes factores TOTP enrolados. Haz clic en &ldquo;Enrolar nuevo TOTP&rdquo;.
                </p>
              ) : (
                <div className="divide-y divide-slate-200 rounded-xl border border-slate-200">
                  {factors.map((factor) => (
                    <div
                      key={factor.id}
                      className="flex items-center justify-between px-3.5 py-2.5 text-xs"
                    >
                      <div>
                        <span className="font-semibold text-slate-800">{factor.friendlyName}</span>
                        <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                          {factor.status}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        {factor.status === 'verified' && (
                          <button
                            type="button"
                            onClick={() => setActiveFactorId(factor.id)}
                            className="rounded border border-blue-200 bg-blue-50 px-2 py-1 font-semibold text-blue-700 hover:bg-blue-100"
                          >
                            Verificar código
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleUnenroll(factor.id)}
                          className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                          title="Eliminar factor"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {qrCodeSvgDataUrl && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 flex flex-col sm:flex-row items-center gap-4">
                <img
                  src={qrCodeSvgDataUrl}
                  alt="Código QR para app autenticadora TOTP"
                  className="h-36 w-36 rounded-lg border border-slate-200 bg-white p-1"
                />
                <div className="text-xs space-y-2">
                  <p className="font-semibold text-slate-800">
                    1. Escanea el QR con tu app autenticadora
                  </p>
                  {manualSecret && (
                    <p className="text-slate-600">
                      Llave manual: <code className="rounded bg-white px-1.5 py-0.5 font-mono">{manualSecret}</code>
                    </p>
                  )}
                  <p className="text-slate-500">
                    2. Ingresa el código de 6 dígitos abajo para activar nivel <code>aal2</code>.
                  </p>
                </div>
              </div>
            )}

            {activeFactorId && (
              <form
                onSubmit={handleVerifyFactor}
                className="rounded-xl border border-slate-200 bg-slate-50 p-4 flex flex-wrap items-end gap-3 text-xs"
              >
                <label className="flex-1 min-w-[180px] space-y-1">
                  <span className="font-semibold text-slate-700 flex items-center gap-1">
                    <KeyRound className="h-3.5 w-3.5" />
                    Código TOTP (6 dígitos)
                  </span>
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    required
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    placeholder="123456"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm tracking-widest"
                  />
                </label>
                <button
                  type="submit"
                  disabled={busy || totpCode.trim().length < 6}
                  className="rounded-lg bg-slate-900 px-4 py-2 font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {busy ? 'Validando...' : 'Elevar sesión a aal2'}
                </button>
              </form>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
