'use client';

import { useEffect, useRef, useState } from 'react';
import { loadStripe, type Stripe, type StripeElements } from '@stripe/stripe-js';
import { CreditCard, Loader2 } from 'lucide-react';

let stripePromiseCache: Promise<Stripe | null> | null = null;

function getStripeClient(publishableKey: string): Promise<Stripe | null> {
  if (!stripePromiseCache) {
    stripePromiseCache = loadStripe(publishableKey);
  }
  return stripePromiseCache;
}

export function StripePaymentBox({
  publishableKey,
  clientSecret,
  orderId,
  amountLabel,
  onSuccess,
  onError,
}: {
  publishableKey: string;
  clientSecret: string;
  orderId: string;
  amountLabel: string;
  onSuccess: () => void;
  onError: (msg: string) => void;
}) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const stripeRef = useRef<Stripe | null>(null);
  const elementsRef = useRef<StripeElements | null>(null);
  const [ready, setReady] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    let mountedElement: { unmount: () => void } | null = null;

    async function init() {
      const stripe = await getStripeClient(publishableKey);
      if (!active || !stripe || !mountRef.current) {
        if (active && !stripe) {
          onError('No se pudo inicializar Stripe.js con NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY.');
        }
        return;
      }

      const elements = stripe.elements({
        clientSecret,
        appearance: { theme: 'stripe' },
      });
      const paymentElement = elements.create('payment');
      paymentElement.mount(mountRef.current);

      stripeRef.current = stripe;
      elementsRef.current = elements;
      mountedElement = paymentElement;
      setReady(true);
    }

    void init();

    return () => {
      active = false;
      mountedElement?.unmount();
    };
  }, [publishableKey, clientSecret, onError]);

  async function handleConfirm() {
    const stripe = stripeRef.current;
    const elements = elementsRef.current;
    if (!stripe || !elements) return;

    setSubmitting(true);
    try {
      const returnUrl = `${window.location.origin}/checkout/success?orderId=${encodeURIComponent(orderId)}`;
      const result = await stripe.confirmPayment({
        elements,
        confirmParams: { return_url: returnUrl },
        redirect: 'if_required',
      });

      if (result.error) {
        onError(result.error.message ?? 'Stripe rechazó o canceló el pago.');
        return;
      }

      onSuccess();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-4">
      <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
        <span className="inline-flex items-center gap-1.5">
          <CreditCard className="h-4 w-4 text-blue-600" />
          Pago Seguro con Stripe Elements (PCI SAQ-A)
        </span>
        <span className="font-mono text-slate-500">Total: {amountLabel}</span>
      </div>

      {!ready && (
        <div className="flex items-center gap-2 py-4 text-xs text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" />
          Cargando formulario cifrado de Stripe...
        </div>
      )}

      <div ref={mountRef} className="min-h-[120px] rounded-lg bg-white p-3 border border-slate-200" />

      <button
        type="button"
        disabled={!ready || submitting}
        onClick={() => void handleConfirm()}
        className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-[#005bd3] px-5 py-3 text-sm font-bold text-white hover:bg-[#4770db] disabled:opacity-50 transition-colors"
      >
        {submitting ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            Procesando pago y 3DS...
          </>
        ) : (
          `Pagar ${amountLabel} de forma segura`
        )}
      </button>
    </div>
  );
}
