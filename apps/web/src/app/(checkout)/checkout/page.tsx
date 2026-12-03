import { getRequestSession, isSandboxEnabled } from '@/lib/http';
import { CheckoutClient } from '@/components/checkout/checkout-client';

export const dynamic = 'force-dynamic';

export default async function CheckoutPage() {
  const session = await getRequestSession();
  return <CheckoutClient initialSession={session} sandboxMode={isSandboxEnabled()} />;
}
