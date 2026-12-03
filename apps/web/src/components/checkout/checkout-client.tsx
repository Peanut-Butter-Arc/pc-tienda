'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  CreditCard,
  Lock,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { useCart } from '@/components/cart/cart-context';
import { StripePaymentBox } from '@/components/checkout/stripe-payment-box';
import type { PreparedCheckoutDTO, SessionUser } from '@/lib/contracts';
import { formatMoneyCents } from '@/lib/format';

export function CheckoutClient({
  initialSession,
  sandboxMode = true,
}: {
  initialSession: SessionUser | null;
  sandboxMode?: boolean;
}) {
  const stripePublishableKey = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.trim() || '';
  const router = useRouter();
  const { items, isHydrated, clearCart } = useCart();

  const [session, setSession] = useState<SessionUser | null>(initialSession);
  const [gateway, setGateway] = useState<'stripe' | 'mercadopago'>('stripe');
  const [paymentMethodKind, setPaymentMethodKind] = useState<'card' | 'spei' | 'oxxo'>('card');
  const [billingSameAsShipping, setBillingSameAsShipping] = useState(true);
  const [cardToken, setCardToken] = useState<'pm_tok_visa_4242' | 'pm_tok_mc_3ds_5555'>(
    'pm_tok_visa_4242'
  );

  const [address, setAddress] = useState({
    fullName: 'Carlos Mendoza García',
    phone: '5512345678',
    street: 'Av. Insurgentes Sur',
    extNumber: '1420',
    intNumber: 'Depto 4B',
    neighborhood: 'Actipan',
    city: 'Benito Juárez',
    state: 'CDMX',
    postalCode: '03230',
    references: 'Portón gris frente al parque',
  });

  const [prepared, setPrepared] = useState<PreparedCheckoutDTO | null>(null);
  const [loadingPrepare, setLoadingPrepare] = useState(false);
  const [loadingWebhook, setLoadingWebhook] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function quickLoginDemo() {
    setErrorMsg(null);
    const res = await fetch('/api/auth/demo-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ persona: 'cliente_a' }),
    });
    if (res.ok) {
      const data = (await res.json()) as { session: SessionUser };
      setSession(data.session);
      router.refresh();
    }
  }

  async function handlePrepareCheckout(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setLoadingPrepare(true);

    try {
      const isPcBuild = items.some((i) => Boolean(i.buildGroupId));
      const res = await fetch('/api/checkout/prepare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items,
          shippingAddress: address,
          gateway,
          paymentMethodKind,
          isPcBuild,
          includeAssembly: false,
          billingSameAsShipping,
        }),
      });

      const data = (await res.json()) as PreparedCheckoutDTO & {
        error?: { message: string; code: string };
      };

      if (!res.ok) {
        setErrorMsg(
          `${data.error?.code ?? 'ERROR'}: ${data.error?.message ?? 'No se pudo preparar la orden.'}`
        );
        return;
      }

      setPrepared(data);
    } catch {
      setErrorMsg('Error de red al preparar reserva atómica.');
    } finally {
      setLoadingPrepare(false);
    }
  }

  async function handleConfirmSandboxWebhook() {
    if (!prepared) return;
    setErrorMsg(null);
    setLoadingWebhook(true);

    try {
      const res = await fetch('/api/checkout/confirm-sandbox-payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: prepared.orderId,
          paymentMethodToken:
            paymentMethodKind === 'card' ? cardToken : `pm_offline_${paymentMethodKind}`,
        }),
      });

      const data = (await res.json()) as {
        order?: { id: string };
        error?: { message: string };
      };

      if (!res.ok || !data.order) {
        setErrorMsg(data.error?.message ?? 'Error al verificar webhook de pago.');
        return;
      }

      clearCart();
      router.push(`/checkout/success?orderId=${encodeURIComponent(prepared.orderId)}&webhook=ok`);
    } catch {
      setErrorMsg('No se pudo procesar la confirmación HMAC del webhook.');
    } finally {
      setLoadingWebhook(false);
    }
  }

  if (!isHydrated) {
    return (
      <div className="rounded-[20px] border border-[#0e1b4d]/10 bg-white p-8 text-sm text-[#0e1b4d]/65">
        Inicializando checkout seguro...
      </div>
    );
  }

  if (items.length === 0 && !prepared) {
    return (
      <div className="rounded-[20px] border border-[#0e1b4d]/10 bg-white p-8 text-center space-y-4">
        <h1 className="font-heading text-xl font-extrabold text-[#0e1b4d]">
          No hay productos para pagar
        </h1>
        <p className="text-sm text-[#0e1b4d]/70">
          Agrega componentes desde el cat&aacute;logo o arma tu PC primero.
        </p>
        <Link
          href="/#catalogo"
          className="inline-flex rounded-full bg-[#005bd3] px-6 py-2.5 text-sm font-bold text-white hover:bg-[#4770db]"
        >
          Ir al cat&aacute;logo
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-heading text-2xl sm:text-3xl font-extrabold text-[#0e1b4d]">
            Checkout H&iacute;brido Seguro (PCI SAQ-A)
          </h1>
          <p className="text-xs sm:text-sm text-[#0e1b4d]/70">
            Validaci&oacute;n en vivo de stock mayorista + reserva at&oacute;mica 15 min +
            confirmaci&oacute;n exclusiva v&iacute;a Webhook HMAC.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3.5 py-1.5 text-xs font-bold text-emerald-800">
          <Lock className="h-3.5 w-3.5" />
          Cero datos de tarjeta en servidor (R-SEC-01)
        </span>
      </div>

      {!session && (
        <div className="rounded-[20px] border border-amber-200 bg-amber-50 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1 text-sm text-amber-900">
            <div className="font-bold flex items-center gap-2">
              <UserCheck className="h-4 w-4" />
              Sesi&oacute;n autenticada requerida para reservar inventario (R-SEC-02)
            </div>
            <p className="text-xs">
              El endpoint <code>POST /api/checkout/prepare</code> rechaza peticiones an&oacute;nimas
              con <code>401 UNAUTHORIZED</code>. Inicia sesi&oacute;n para continuar con tu compra.
            </p>
          </div>
          {sandboxMode ? (
            <button
              type="button"
              onClick={() => void quickLoginDemo()}
              className="shrink-0 rounded-full bg-[#005bd3] px-5 py-2.5 text-xs font-bold text-white hover:bg-[#4770db]"
            >
              Entrar como Cliente A (Demo)
            </button>
          ) : (
            <Link
              href="/login?next=/checkout"
              className="shrink-0 rounded-full bg-[#005bd3] px-5 py-2.5 text-xs font-bold text-white hover:bg-[#4770db]"
            >
              Iniciar sesi&oacute;n / Registrarse
            </Link>
          )}
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900 flex items-start gap-2.5">
          <AlertCircle className="h-5 w-5 text-rose-600 shrink-0 mt-0.5" />
          <div>{errorMsg}</div>
        </div>
      )}

      {!prepared ? (
        <form onSubmit={(e) => void handlePrepareCheckout(e)} className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Dirección de envío */}
          <div className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
            <h2 className="text-base font-bold text-slate-900">1. Dirección de Envío (México)</h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Nombre completo quien recibe
                </label>
                <input
                  required
                  value={address.fullName}
                  onChange={(e) => setAddress({ ...address, fullName: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Teléfono (10 dígitos)
                </label>
                <input
                  required
                  value={address.phone}
                  onChange={(e) => setAddress({ ...address, phone: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Código Postal (5 dígitos)
                </label>
                <input
                  required
                  maxLength={5}
                  value={address.postalCode}
                  onChange={(e) => setAddress({ ...address, postalCode: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Calle</label>
                <input
                  required
                  value={address.street}
                  onChange={(e) => setAddress({ ...address, street: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">No. Ext</label>
                <input
                  required
                  value={address.extNumber}
                  onChange={(e) => setAddress({ ...address, extNumber: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  No. Int (Opcional)
                </label>
                <input
                  value={address.intNumber}
                  onChange={(e) => setAddress({ ...address, intNumber: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Colonia</label>
                <input
                  required
                  value={address.neighborhood}
                  onChange={(e) => setAddress({ ...address, neighborhood: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Alcaldía / Municipio
                </label>
                <input
                  required
                  value={address.city}
                  onChange={(e) => setAddress({ ...address, city: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Estado</label>
                <input
                  required
                  value={address.state}
                  onChange={(e) => setAddress({ ...address, state: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700 pt-2">
              <input
                type="checkbox"
                checked={billingSameAsShipping}
                onChange={(e) => setBillingSameAsShipping(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300"
              />
              Dirección de facturación coincide con dirección de envío (reduce score antifraude R-SEC-05)
            </label>
          </div>

          {/* Método de pago y envío de preparación */}
          <div className="lg:col-span-5 space-y-5">
            <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
              <h2 className="text-base font-bold text-slate-900">2. Pasarela y Método de Pago</h2>

              <div className="grid grid-cols-2 gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setGateway('stripe');
                    setPaymentMethodKind('card');
                  }}
                  className={`rounded-xl border p-3 text-left transition-colors ${
                    gateway === 'stripe'
                      ? 'border-blue-600 bg-blue-50 text-blue-900'
                      : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <div className="font-bold">Stripe (3DS2)</div>
                  <div className="text-[11px] opacity-80">Tarjetas + Auth &amp; Capture</div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setGateway('mercadopago');
                    setPaymentMethodKind('spei');
                  }}
                  className={`rounded-xl border p-3 text-left transition-colors ${
                    gateway === 'mercadopago'
                      ? 'border-blue-600 bg-blue-50 text-blue-900'
                      : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <div className="font-bold">Pasarela Local MX</div>
                  <div className="text-[11px] opacity-80">SPEI / OXXO / Tarjeta</div>
                </button>
              </div>

              {gateway === 'mercadopago' && (
                <div className="flex gap-2 text-xs">
                  {(['spei', 'oxxo', 'card'] as const).map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => setPaymentMethodKind(kind)}
                      className={`flex-1 rounded-lg border px-2.5 py-1.5 font-semibold uppercase ${
                        paymentMethodKind === kind
                          ? 'border-slate-900 bg-slate-900 text-white'
                          : 'border-slate-200 text-slate-700'
                      }`}
                    >
                      {kind}
                    </button>
                  ))}
                </div>
              )}

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs space-y-1.5">
                <div className="font-semibold text-slate-800 flex items-center gap-1.5">
                  <ShieldCheck className="h-4 w-4 text-emerald-600" />
                  Paso 1: Bloqueo Atómico + Live Check CT
                </div>
                <p className="text-slate-600">
                  Al continuar se valida stock real en mayorista (timeout 2.5s), se reserva
                  inventario local por 15 minutos y se calcula el total oficial en centavos.
                </p>
              </div>

              <button
                type="submit"
                disabled={loadingPrepare}
                className="w-full rounded-full bg-[#005bd3] px-5 py-3 text-sm font-bold text-white hover:bg-[#4770db] disabled:opacity-60 transition-colors"
              >
                {loadingPrepare
                  ? 'Reservando stock y verificando mayorista...'
                  : 'Preparar Orden y Reservar Stock (15 min)'}
              </button>
            </div>
          </div>
        </form>
      ) : (
        /* Paso 2: Orden reservada — Pago tokenizado y emisión de Webhook HMAC */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="text-xs font-semibold uppercase tracking-wide text-blue-700">
                  Reserva Atómica Activa (TTL 15 min)
                </span>
                <h2 className="text-xl font-bold text-slate-900 mt-0.5">
                  Orden {prepared.orderNumber}
                </h2>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 border border-amber-200 px-3 py-1 text-xs font-semibold text-amber-800">
                <Clock className="h-3.5 w-3.5" />
                Expira: {new Date(prepared.reservationExpiresAt).toLocaleTimeString('es-MX')}
              </span>
            </div>

            {prepared.offlineInstructions ? (
              <div className="rounded-xl border border-blue-200 bg-blue-50 p-4 space-y-2 text-sm text-blue-950">
                <div className="font-bold uppercase text-xs">
                  Instrucciones {prepared.offlineInstructions.kind}
                </div>
                {prepared.offlineInstructions.clabe && (
                  <div className="font-mono text-base font-bold">
                    CLABE: {prepared.offlineInstructions.clabe}
                  </div>
                )}
                <div className="font-mono text-sm">
                  Referencia: {prepared.offlineInstructions.referenceCode}
                </div>
                <p className="text-xs text-blue-800">{prepared.offlineInstructions.warning}</p>
              </div>
            ) : !sandboxMode && prepared.gateway === 'stripe' && stripePublishableKey ? (
              <StripePaymentBox
                publishableKey={stripePublishableKey}
                clientSecret={prepared.clientSecret}
                orderId={prepared.orderId}
                amountLabel={formatMoneyCents(prepared.splitPlan.grandTotalCents)}
                onError={(msg) => setErrorMsg(msg)}
                onSuccess={() => {
                  clearCart();
                  router.push(
                    `/checkout/success?orderId=${encodeURIComponent(prepared.orderId)}&webhook=ok`,
                  );
                }}
              />
            ) : !sandboxMode && prepared.gateway === 'mercadopago' ? (
              <div className="rounded-xl border border-blue-200 bg-blue-50 p-4 space-y-2 text-xs text-blue-900">
                <div className="font-bold">Pago MercadoPago listo ({prepared.paymentIntentId})</div>
                <p>
                  Completa el pago en la pasarela o espera la confirmación automática vía webhook oficial S2S.
                </p>
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
                  <span className="inline-flex items-center gap-1.5">
                    <CreditCard className="h-4 w-4 text-blue-600" />
                    Elementos Tokenizados Sandbox (R-SEC-01)
                  </span>
                  <span className="font-mono text-[11px] text-slate-500">
                    Intent: {prepared.paymentIntentId}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setCardToken('pm_tok_visa_4242')}
                    className={`rounded-lg border p-3 text-left ${
                      cardToken === 'pm_tok_visa_4242'
                        ? 'border-blue-600 bg-white ring-1 ring-blue-600'
                        : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="font-bold text-slate-900">Visa terminación 4242</div>
                    <div className="text-slate-500 font-mono">Token: pm_tok_visa_4242</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCardToken('pm_tok_mc_3ds_5555')}
                    className={`rounded-lg border p-3 text-left ${
                      cardToken === 'pm_tok_mc_3ds_5555'
                        ? 'border-blue-600 bg-white ring-1 ring-blue-600'
                        : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="font-bold text-slate-900">Mastercard 3DS 5555</div>
                    <div className="text-slate-500 font-mono">Token: pm_tok_mc_3ds_5555</div>
                  </button>
                </div>

                <p className="text-[11px] text-slate-500">
                  Modo de captura asignado por servidor: <strong>{prepared.captureMode}</strong>{' '}
                  (R-PAY-05).
                </p>
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-3">
              {sandboxMode ? (
                <>
                  <button
                    type="button"
                    disabled={loadingWebhook}
                    onClick={() => void handleConfirmSandboxWebhook()}
                    className="flex-1 inline-flex items-center justify-center gap-2 rounded-full bg-emerald-600 px-5 py-3 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-60 transition-colors"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    {loadingWebhook
                      ? 'Verificando firma HMAC y despachando...'
                      : 'Simular Pago + Emitir Webhook HMAC Verificado'}
                  </button>

                  <Link
                    href={`/checkout/success?orderId=${encodeURIComponent(prepared.orderId)}`}
                    className="inline-flex items-center justify-center rounded-full border border-[#0e1b4d] bg-white px-5 py-3 text-xs font-bold text-[#0e1b4d] hover:bg-[#eff0f5] transition-colors"
                  >
                    Probar /checkout/success SIN Webhook (R-PAY-01)
                  </Link>
                </>
              ) : (
                <Link
                  href={`/orden/${encodeURIComponent(prepared.orderId)}`}
                  className="inline-flex items-center justify-center rounded-full border border-[#0e1b4d] bg-white px-5 py-3 text-xs font-bold text-[#0e1b4d] hover:bg-[#eff0f5] transition-colors"
                >
                  Seguir estado en vivo de la orden
                </Link>
              )}
            </div>
          </div>

          {/* Resumen oficial en centavos */}
          <div className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
            <h3 className="text-base font-bold text-slate-900">
              Desglose Oficial de Sub-órdenes ({prepared.splitPlan.groups.length})
            </h3>
            <div className="space-y-2.5">
              {prepared.splitPlan.groups.map((grp) => (
                <div
                  key={grp.groupKey}
                  className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs space-y-1"
                >
                  <div className="flex justify-between font-semibold text-slate-900">
                    <span>{grp.warehouseLabel}</span>
                    <span className="tabular-nums">{formatMoneyCents(grp.shippingCostCents)}</span>
                  </div>
                  {grp.items.map((it) => (
                    <div key={it.productId} className="flex justify-between text-slate-600">
                      <span>
                        {it.quantity}x {it.productName}
                      </span>
                      <span className="tabular-nums">{formatMoneyCents(it.lineSubtotalCents)}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>

            <div className="border-t border-slate-200 pt-3 space-y-1.5 text-sm">
              <div className="flex justify-between text-slate-600">
                <span>Subtotal</span>
                <span className="tabular-nums">
                  {formatMoneyCents(prepared.splitPlan.subtotalCents)}
                </span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Envíos combinados</span>
                <span className="tabular-nums">
                  {formatMoneyCents(prepared.splitPlan.shippingTotalCents)}
                </span>
              </div>
              <div className="flex justify-between text-lg font-bold text-slate-900 pt-2 border-t border-slate-100">
                <span>Total Autorizado</span>
                <span className="tabular-nums">
                  {formatMoneyCents(prepared.splitPlan.grandTotalCents)}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
