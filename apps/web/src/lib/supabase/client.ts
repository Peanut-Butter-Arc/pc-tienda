'use client';

import { createBrowserClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';

let cachedBrowserClient: SupabaseClient | null = null;

export function getSupabaseBrowserEnv(): { url: string; anonKey: string } | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

  if (!url || !anonKey) {
    return null;
  }
  return { url, anonKey };
}

export function isSupabaseClientConfigured(): boolean {
  return getSupabaseBrowserEnv() !== null;
}

export function createSupabaseBrowserClient(): SupabaseClient {
  const env = getSupabaseBrowserEnv();
  if (!env) {
    throw new Error(
      'Faltan NEXT_PUBLIC_SUPABASE_URL y NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (o ANON_KEY).',
    );
  }
  if (!cachedBrowserClient) {
    cachedBrowserClient = createBrowserClient(env.url, env.anonKey);
  }
  return cachedBrowserClient;
}
