import { bffClient } from '@/lib/bff-client';
import { getRequestSession } from '@/lib/http';
import { OrderTrackerClient } from '@/components/checkout/order-tracker-client';
import type { InvoiceArtifactDTO } from '@repo/tax-billing';

export const dynamic = 'force-dynamic';

export default async function OrderTrackerPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await getRequestSession();

  let initialOrder = null;
  let initialSubOrders: Awaited<ReturnType<typeof bffClient.orders.getWithFulfillments>> extends infer R
    ? R extends { fulfillments: infer F }
      ? F
      : never
    : never = [];
  let initialInvoices: InvoiceArtifactDTO[] = [];
  let initialError: string | null = null;

  try {
    const res = await bffClient.orders.getWithFulfillments(id, session);
    if (!res) {
      initialError = 'Orden no encontrada.';
    } else {
      initialOrder = res.order;
      initialSubOrders = res.fulfillments;
      const invRes = await bffClient.taxBilling.listOrderInvoices(id, session);
      initialInvoices = invRes.invoices;
    }
  } catch (err) {
    initialError =
      err instanceof Error ? err.message : 'No tienes permisos para consultar esta orden.';
  }

  return (
    <OrderTrackerClient
      orderId={id}
      initialOrder={initialOrder}
      initialSubOrders={initialSubOrders}
      initialInvoices={initialInvoices}
      initialError={initialError}
    />
  );
}
