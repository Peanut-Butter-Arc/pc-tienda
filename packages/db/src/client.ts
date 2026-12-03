import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { SecurityConfigError, ValidationError } from './contracts/index.js';

const UserClientConfigSchema = z.object({
  supabaseUrl: z.string().url(),
  publishableKey: z.string().min(10),
  accessToken: z.string().min(10),
});

const ServiceClientConfigSchema = z.object({
  supabaseUrl: z.string().url(),
  secretKey: z.string().min(10),
});

export type TypedUserDbClient = SupabaseClient & { readonly __scope: 'user-rls' };
export type TypedServiceDbClient = SupabaseClient & { readonly __scope: 'service-worker' };

/**
 * Crea un cliente Supabase acotado al JWT del usuario final.
 * Siempre opera bajo Row-Level Security (RLS) y usa la llave pública/publishable.
 */
export function createUserScopedClient(input: {
  supabaseUrl: string;
  publishableKey: string;
  accessToken: string;
}): TypedUserDbClient {
  const parsed = UserClientConfigSchema.safeParse(input);
  if (!parsed.success) {
    throw new ValidationError('Configuración inválida para createUserScopedClient', {
      issues: parsed.error.issues,
    });
  }

  const { supabaseUrl, publishableKey, accessToken } = parsed.data;
  if (publishableKey.startsWith('sb_secret_') || publishableKey.includes('service_role')) {
    throw new SecurityConfigError(
      'Prohibido pasar una secret/service_role key a createUserScopedClient (R-SEC-03)'
    );
  }

  const client = createClient(supabaseUrl, publishableKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  });

  return client as TypedUserDbClient;
}

/**
 * Crea un cliente privilegiado exclusivo para servidor/workers.
 * Bloqueado si detecta entorno navegador (`window`) o una llave publishable.
 */
export function createServiceWorkerClient(input: {
  supabaseUrl: string;
  secretKey: string;
}): TypedServiceDbClient {
  if (typeof globalThis !== 'undefined' && 'window' in globalThis && (globalThis as { window?: unknown }).window !== undefined) {
    throw new SecurityConfigError(
      'createServiceWorkerClient jamás puede ejecutarse en el navegador (R-SEC-03)'
    );
  }

  const parsed = ServiceClientConfigSchema.safeParse(input);
  if (!parsed.success) {
    throw new ValidationError('Configuración inválida para createServiceWorkerClient', {
      issues: parsed.error.issues,
    });
  }

  const { supabaseUrl, secretKey } = parsed.data;
  if (secretKey.startsWith('sb_publishable_')) {
    throw new SecurityConfigError(
      'createServiceWorkerClient requiere una secret/service_role key, no publishableKey'
    );
  }

  const client = createClient(supabaseUrl, secretKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  return client as TypedServiceDbClient;
}

export interface QueryResult<TRow = Record<string, unknown>> {
  rows: TRow[];
}

export interface DbQueryExecutor {
  query<TRow = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[]
  ): Promise<QueryResult<TRow>>;
  rpc?<TResult = unknown>(fnName: string, args: Record<string, unknown>): Promise<TResult>;
}

/**
 * Adapta un TypedServiceDbClient de Supabase para ejecutar RPCs tipadas.
 */
export function createSupabaseRpcExecutor(client: TypedServiceDbClient): DbQueryExecutor {
  return {
    async query<TRow = Record<string, unknown>>(): Promise<QueryResult<TRow>> {
      throw new SecurityConfigError(
        'Ejecución SQL cruda no permitida sobre PostgREST; usa rpc() o un pool Postgres en servidor'
      );
    },
    async rpc<TResult = unknown>(fnName: string, args: Record<string, unknown>): Promise<TResult> {
      const { data, error } = await client.rpc(fnName, args);
      if (error) {
        throw error;
      }
      return data as TResult;
    },
  };
}
