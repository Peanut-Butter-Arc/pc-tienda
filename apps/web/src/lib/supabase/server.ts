import { createServerClient, type CookieOptions } from '@supabase/ssr';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { cookies } from 'next/headers';
import type { NextRequest, NextResponse } from 'next/server';
import { UserRoleSchema, type SessionUser, type UserRole } from '@repo/security';

export interface SupabasePublicEnv {
  url: string;
  anonKey: string;
}

export function getSupabasePublicEnv(): SupabasePublicEnv | null {
  const url =
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || process.env.SUPABASE_URL?.trim();
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() ||
    process.env.SUPABASE_ANON_KEY?.trim();

  if (!url || !anonKey) {
    return null;
  }
  return { url, anonKey };
}

export async function createSupabaseServerClient(): Promise<SupabaseClient | null> {
  const env = getSupabasePublicEnv();
  if (!env) return null;

  const cookieStore = await cookies();
  return createServerClient(env.url, env.anonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet: Array<{ name: string; value: string; options: CookieOptions }>) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Server Components are read-only for response cookies; middleware refreshes tokens.
        }
      },
    },
  });
}

export function createSupabaseMiddlewareClient(
  request: NextRequest,
  getResponse: () => NextResponse,
  setResponse: (next: NextResponse) => void,
  NextResponseCtor: typeof NextResponse,
): SupabaseClient | null {
  const env = getSupabasePublicEnv();
  if (!env) return null;

  return createServerClient(env.url, env.anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet: Array<{ name: string; value: string; options: CookieOptions }>) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        const nextRes = NextResponseCtor.next({
          request: {
            headers: request.headers,
          },
        });
        for (const { name, value, options } of cookiesToSet) {
          nextRes.cookies.set(name, value, options);
        }
        setResponse(nextRes);
      },
    },
  });
}

function parseAppRole(user: User): UserRole {
  // R-SEC-02: Solo leer rol desde app_metadata (administrado por backend/service_role), jamás user_metadata.
  const rawRole = user.app_metadata?.role;
  const parsed = UserRoleSchema.safeParse(rawRole);
  return parsed.success ? parsed.data : 'customer';
}

export async function extractSessionFromSupabaseClient(
  supabase: SupabaseClient | null,
): Promise<SessionUser | null> {
  if (!supabase) return null;

  try {
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();
    if (error || !user || !user.email) {
      return null;
    }

    const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    const aal = aalData?.currentLevel === 'aal2' ? 'aal2' : 'aal1';
    const fullName =
      typeof user.user_metadata?.full_name === 'string' && user.user_metadata.full_name.trim()
        ? user.user_metadata.full_name.trim()
        : user.email;

    return {
      userId: user.id,
      displayName: fullName,
      email: user.email,
      appMetadata: {
        role: parseAppRole(user),
      },
      aal,
      exp: Math.floor(Date.now() / 1000) + 3600,
      authSource: 'cookie',
    };
  } catch {
    return null;
  }
}

export async function resolveSupabaseSession(): Promise<SessionUser | null> {
  const client = await createSupabaseServerClient();
  return extractSessionFromSupabaseClient(client);
}
