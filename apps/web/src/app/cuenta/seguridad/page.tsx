import { SecurityMfaClient } from '@/components/auth/security-mfa-client';
import { getRequestSession } from '@/lib/http';

export default async function SecurityMfaPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; mfaRequired?: string }>;
}) {
  const params = await searchParams;
  const session = await getRequestSession();

  return (
    <SecurityMfaClient
      session={session}
      nextPath={params.next ?? '/admin'}
      mfaRequiredBanner={params.mfaRequired === '1'}
    />
  );
}
