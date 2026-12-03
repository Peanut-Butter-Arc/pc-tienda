import Link from 'next/link';
import { ArrowRight, Info, ShieldAlert } from 'lucide-react';
import { bffClient } from '@/lib/bff-client';
import { getRequestSession } from '@/lib/http';

export const dynamic = 'force-dynamic';

/**
 * R-PAY-01 & Error Mortal #9:
 * La página /checkout/success es PURAMENTE INFORMATIVA.
 * Jamás marca una orden como pagada ni dispara el pedido al proveedor.
 */
export default async function CheckoutSuccessPage({
  searchParams,
}: {
  searchParams: Promise<{ orderId?: string }>;
}) {
  const { orderId } = await searchParams;
  const session = await getRequestSession();

  let currentStatus: string | null = null;
  if (orderId) {
    try {
      const data = await bffClient.orders.getWithFulfillments(orderId, session);
      currentStatus = data?.order.status ?? null;
    } catch {
      currentStatus = null;
    }
  }

  return (
    <div className="max-w-2xl mx-auto rounded-[20px] border border-[#0e1b4d]/10 bg-white p-6 sm:p-8 shadow-xs space-y-5">
      <div className="inline-flex items-center gap-2 rounded-full bg-[#005bd3]/10 px-3.5 py-1 text-xs font-bold text-[#005bd3]">
        <Info className="h-4 w-4" />
        Confirmaci&oacute;n Informativa de Retorno (R-PAY-01)
      </div>

      <h1 className="font-heading text-2xl sm:text-3xl font-extrabold text-[#0e1b4d]">
        Tu retorno de pasarela ha sido recibido
      </h1>

      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 flex items-start gap-3">
        <ShieldAlert className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <div className="font-bold">Regla R-PAY-01 (Webhook-First Finality)</div>
          <p className="text-xs leading-relaxed">
            Por seguridad, visitar esta URL nunca marca una orden como pagada ni env&iacute;a
            &oacute;rdenes a CT Internacional. El estado oficial solo cambia cuando el servidor
            valida el webhook criptogr&aacute;fico firmado por la pasarela y lo notifica por el
            canal Realtime privado.
          </p>
        </div>
      </div>

      {orderId && (
        <div className="rounded-2xl bg-[#eff0f5] p-4 text-sm space-y-2">
          <div className="flex flex-wrap justify-between gap-2">
            <span className="text-[#0e1b4d]/65">ID de Orden:</span>
            <span className="font-mono font-bold text-[#0e1b4d]">{orderId}</span>
          </div>
          {currentStatus && (
            <div className="flex flex-wrap justify-between gap-2">
              <span className="text-[#0e1b4d]/65">Estado actual en DB:</span>
              <span className="font-mono font-extrabold text-[#0e1b4d]">{currentStatus}</span>
            </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-3 pt-2">
        {orderId ? (
          <Link
            href={`/orden/${encodeURIComponent(orderId)}`}
            className="inline-flex items-center gap-2 rounded-full bg-[#005bd3] px-6 py-3 text-sm font-bold text-white hover:bg-[#4770db] transition-colors"
          >
            Ver Seguimiento Realtime de la Orden
            <ArrowRight className="h-4 w-4" />
          </Link>
        ) : null}
        <Link
          href="/#catalogo"
          className="inline-flex items-center rounded-full border border-[#0e1b4d] bg-white px-5 py-3 text-sm font-bold text-[#0e1b4d] hover:bg-[#eff0f5] transition-colors"
        >
          Volver al cat&aacute;logo
        </Link>
      </div>
    </div>
  );
}
