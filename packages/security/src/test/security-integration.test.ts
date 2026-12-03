import { randomBytes, randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, type DbQueryExecutor } from '@repo/db';
import { SignJWT } from 'jose';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertStaffSessionWithMFA,
  createHybridAuditLogWriter,
  createJwtVerifier,
  encryptProviderSecret,
  ExternalAssetFetchError,
  ForbiddenError,
  MfaRequiredError,
  PostgresAuditLogWriter,
  resolveSessionFromRequest,
  rotateProviderSecret,
  safeFetchExternalAsset,
  signSessionToken,
  signWebhookPayload,
  SsrfBlockedError,
  UnauthorizedError,
  verifyHmacWebhookSafe,
  verifySessionToken,
  writeAuditLog,
} from '../index';

const LOCAL_SUPABASE_SHIM_SQL = `
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS realtime;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA realtime TO anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
$$;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT NULLIF(auth.jwt() ->> 'sub', '')::uuid;
$$;
CREATE TABLE IF NOT EXISTS realtime.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  topic text NOT NULL,
  extension text NOT NULL DEFAULT 'broadcast',
  payload jsonb,
  event text,
  private boolean DEFAULT true,
  inserted_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON realtime.messages TO anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION realtime.topic() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('realtime.topic', true), '');
$$;
`;

describe('Equipo 5 (@repo/security) — Integración híbrida, SSRF fetch, DB Audit y sesiones', () => {
  let pg: PGlite | null = null;

  afterEach(async () => {
    if (pg) {
      await pg.close();
      pg = null;
    }
  });

  it('safeFetchExternalAsset bloquea redirects a metadata/loopback, exceso de bytes y MIME inválido', async () => {
    const publicDns = async () => [{ address: '104.18.25.10', family: 4 }];

    // 1. Redirect 302 hacia IP de metadatos cloud
    await expect(
      safeFetchExternalAsset('https://cdn.ctonline.mx/img/gpu.png', {
        allowedHosts: ['cdn.ctonline.mx'],
        dnsLookup: publicDns,
        fetchFn: async () =>
          new Response(null, {
            status: 302,
            headers: { location: 'http://169.254.169.254/latest/meta-data/' },
          }),
      })
    ).rejects.toBeInstanceOf(SsrfBlockedError);

    // 2. Redirect hacia loopback
    await expect(
      safeFetchExternalAsset('https://cdn.ctonline.mx/img/gpu.png', {
        dnsLookup: publicDns,
        fetchFn: async () =>
          new Response(null, {
            status: 301,
            headers: { location: 'http://127.0.0.1:8080/internal-admin' },
          }),
      })
    ).rejects.toBeInstanceOf(SsrfBlockedError);

    // 3. Bucle infinito de redirecciones
    await expect(
      safeFetchExternalAsset('https://cdn.ctonline.mx/loop.png', {
        allowedHosts: ['cdn.ctonline.mx'],
        maxRedirects: 2,
        dnsLookup: publicDns,
        fetchFn: async () =>
          new Response(null, {
            status: 302,
            headers: { location: 'https://cdn.ctonline.mx/loop.png' },
          }),
      })
    ).rejects.toBeInstanceOf(SsrfBlockedError);

    // 4. Content-Type no permitido (HTML en lugar de imagen)
    await expect(
      safeFetchExternalAsset('https://cdn.ctonline.mx/fake.png', {
        allowedHosts: ['cdn.ctonline.mx'],
        allowedContentTypes: ['image/*'],
        dnsLookup: publicDns,
        fetchFn: async () =>
          new Response('<html><script>alert(1)</script></html>', {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
          }),
      })
    ).rejects.toBeInstanceOf(ExternalAssetFetchError);

    // 5. Payload excede maxBytes
    await expect(
      safeFetchExternalAsset('https://cdn.ctonline.mx/huge.png', {
        allowedHosts: ['cdn.ctonline.mx'],
        maxBytes: 10,
        dnsLookup: publicDns,
        fetchFn: async () =>
          new Response(Buffer.alloc(32, 1), {
            status: 200,
            headers: { 'content-type': 'image/png' },
          }),
      })
    ).rejects.toBeInstanceOf(ExternalAssetFetchError);

    // 6. Redirección legítima dentro de allowlist devuelve buffer exacto
    let calls = 0;
    const ok = await safeFetchExternalAsset('https://cdn.ctonline.mx/old.png', {
      allowedHosts: ['ctonline.mx'],
      allowedContentTypes: ['image/*'],
      dnsLookup: publicDns,
      fetchFn: async (input) => {
        calls += 1;
        if (String(input).endsWith('/old.png')) {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://assets.ctonline.mx/new.png' },
          });
        }
        return new Response(Buffer.from('PNG_OK'), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      },
    });
    expect(calls).toBe(2);
    expect(ok.url.hostname).toBe('assets.ctonline.mx');
    expect(ok.bytes.toString('utf8')).toBe('PNG_OK');
  });

  it('persiste auditoría redactada vía @repo/db, respeta trigger append-only y RLS estricto de audit_logs', async () => {
    const db = new PGlite();
    pg = db;
    await db.exec(LOCAL_SUPABASE_SHIM_SQL);
    await applyMigrations(db);

    const executor: DbQueryExecutor = {
      async query<TRow = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
        const res = await db.query<TRow>(sql, params ? [...params] : undefined);
        return { rows: res.rows };
      },
    };

    const writer = createHybridAuditLogWriter({ dbExecutor: executor });
    expect(writer).toBeInstanceOf(PostgresAuditLogWriter);

    const adminId = randomUUID();
    const correlationId = randomUUID();

    await writeAuditLog(
      {
        actorId: adminId,
        actorRole: 'admin',
        action: 'UPDATE_SUPPLIER_CREDENTIALS',
        entityType: 'supplier',
        entityId: 'ct_online',
        beforeState: { apiKey: 'old-key', masterKey: 'mk-1' },
        afterState: { apiKey: 'new-key', nested: { clientSecret: 'sec-2', active: true } },
        ipAddress: '201.140.12.99',
        correlationId,
      },
      { writer, ipHashSalt: 'ci-audit-salt' }
    );

    const stored = await pg.query<{
      actor_id: string;
      after_state: { apiKey: string; nested: { clientSecret: string; active: boolean } };
      ip_hash: string;
    }>('SELECT actor_id, after_state, ip_hash FROM public.audit_logs WHERE correlation_id = $1', [
      correlationId,
    ]);
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0]?.after_state).toEqual({
      apiKey: '***REDACTED***',
      nested: { clientSecret: '***REDACTED***', active: true },
    });
    expect(stored.rows[0]?.ip_hash).toBeTruthy();
    expect(stored.rows[0]?.ip_hash).not.toContain('201.140.12.99');

    // Trigger append-only impide UPDATE/DELETE (R-SEC-08)
    await expect(
      pg.query(`UPDATE public.audit_logs SET action = 'TAMPERED' WHERE correlation_id = $1`, [
        correlationId,
      ])
    ).rejects.toThrow();
    await expect(
      pg.query(`DELETE FROM public.audit_logs WHERE correlation_id = $1`, [correlationId])
    ).rejects.toThrow();

    // RLS: cliente con user_metadata.role='admin' falsificado lee 0 filas
    const customerRows = await pg.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE authenticated');
      await tx.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({
          sub: randomUUID(),
          app_metadata: { role: 'customer' },
          user_metadata: { role: 'admin' },
        }),
      ]);
      const res = await tx.query('SELECT id FROM public.audit_logs');
      return res.rows;
    });
    expect(customerRows).toHaveLength(0);

    // RLS: admin real en app_metadata sí puede auditar
    const adminRows = await pg.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE authenticated');
      await tx.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({
          sub: adminId,
          app_metadata: { role: 'admin' },
        }),
      ]);
      const res = await tx.query('SELECT id FROM public.audit_logs');
      return res.rows;
    });
    expect(adminRows).toHaveLength(1);

    // Producción estricta sin DB ni fallback falla cerrado
    expect(() =>
      createHybridAuditLogWriter({
        sandboxMode: false,
        supabaseUrl: '',
        supabaseSecretKey: '',
      })
    ).toThrow();
  });

  it('resolveSessionFromRequest soporta JWT y cookies HMAC sin permitir downgrade ante Bearer inválido', async () => {
    const jwtSecret = 'hybrid-jwt-test-secret-32-chars!!';
    const cookieSecret = 'hybrid-cookie-test-secret-32chars!';
    const verifier = createJwtVerifier({ hs256Secret: jwtSecret });
    const staffId = randomUUID();

    const adminCookie = signSessionToken(
      {
        userId: 'usr_admin_cookie',
        displayName: 'Admin Cookie',
        email: 'admin@pctienda.mx',
        appMetadata: { role: 'admin' },
        aal: 'aal2',
      },
      { secret: cookieSecret, ttlSeconds: 3600 }
    );
    const verifiedCookie = verifySessionToken(adminCookie, cookieSecret);
    expect(verifiedCookie?.authSource).toBe('cookie');
    expect(assertStaffSessionWithMFA(verifiedCookie, ['admin']).userId).toBe('usr_admin_cookie');

    // Cookie válida sin Bearer -> resuelve sesión cookie
    const fromCookie = await resolveSessionFromRequest({
      sessionCookie: adminCookie,
      cookieSecret,
      verifier,
    });
    expect(fromCookie?.authSource).toBe('cookie');

    // Bearer JWT inválido + cookie admin válida -> DEBE rechazar con 401 (no downgrade a cookie)
    await expect(
      resolveSessionFromRequest({
        authorizationHeader: 'Bearer invalid.jwt.token',
        sessionCookie: adminCookie,
        cookieSecret,
        verifier,
      })
    ).rejects.toBeInstanceOf(UnauthorizedError);

    // Bearer JWT con user_metadata.role='admin' pero app_metadata.role='customer' -> rechazado como customer
    const forgedJwt = await new SignJWT({
      email: 'attacker@example.com',
      aal: 'aal2',
      user_metadata: { role: 'admin' },
      app_metadata: { role: 'customer' },
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(staffId)
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(new TextEncoder().encode(jwtSecret));

    const forgedSession = await resolveSessionFromRequest({
      authorizationHeader: `Bearer ${forgedJwt}`,
      verifier,
    });
    expect(forgedSession?.appMetadata.role).toBe('customer');
    expect(() => assertStaffSessionWithMFA(forgedSession, ['admin'])).toThrow(ForbiddenError);

    // Staff válido con aal1 -> MfaRequiredError
    const noMfaJwt = await new SignJWT({
      email: 'tech@pctienda.mx',
      aal: 'aal1',
      app_metadata: { role: 'technician' },
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(staffId)
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(new TextEncoder().encode(jwtSecret));

    const techSession = await resolveSessionFromRequest({
      authorizationHeader: `Bearer ${noMfaJwt}`,
      verifier,
    });
    expect(() => assertStaffSessionWithMFA(techSession, ['technician'])).toThrow(MfaRequiredError);
  });

  it('rota secretos AES-256-GCM entre versiones y firma/verifica webhooks en variante segura', () => {
    const key1 = randomBytes(32).toString('hex');
    const key2 = randomBytes(32).toString('hex');
    const blobV1 = encryptProviderSecret('ct-api-token-secret', 1, { 1: key1, 2: key2 });
    const blobV2 = rotateProviderSecret(blobV1, 2, { 1: key1, 2: key2 });

    expect(blobV2.keyVersion).toBe(2);
    expect(() => rotateProviderSecret(blobV2, 3, { 1: key1 })).toThrow();

    const rawBody = Buffer.from(JSON.stringify({ id: 'evt_1', ok: true }), 'utf8');
    const secret = 'whsec_test_hybrid_secret_123';
    const sig = signWebhookPayload(rawBody, secret);

    expect(
      verifyHmacWebhookSafe({
        rawBody,
        signatureHeader: sig,
        secret,
      }).valid
    ).toBe(true);

    expect(
      verifyHmacWebhookSafe({
        rawBody: Buffer.from('{"tampered":true}', 'utf8'),
        signatureHeader: sig,
        secret,
      })
    ).toEqual({
      valid: false,
      reason: 'Firma HMAC de webhook inválida',
    });
  });
});
