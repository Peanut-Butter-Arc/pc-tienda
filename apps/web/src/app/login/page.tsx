import { redirect } from 'next/navigation';
import { LoginClient } from '@/components/auth/login-client';
import { getRequestSession, isSandboxEnabled } from '@/lib/http';

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string }>;
}) {
  const params = await searchParams;
  const sandboxMode = isSandboxEnabled();
  const session = await getRequestSession();

  if (session && !sandboxMode && session.aal === 'aal2') {
    const nextPath = params.next && params.next.startsWith('/') ? params.next : '/';
    redirect(nextPath);
  }

  return (
    <LoginClient
      nextPath={params.next ?? '/'}
      sandboxMode={sandboxMode}
      initialError={params.error ?? null}
    />
  );
}
