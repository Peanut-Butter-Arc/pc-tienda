import { createHmac } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it } from 'vitest';
import {
  RateLimitExceededError,
  SESSION_COOKIE_NAME,
  signSessionToken,
  signWebhookPayload,
} from '@repo/security';
import { POST as simulateWebhookPost } from '@/app/api/checkout/simulate-webhook/route';
import { bffClient } from '@/lib/bff-client';
import { jsonErrorResponse } from '@/lib/http';
import { resetSandboxStateForTests } from '@/lib/sandbox/store';
import { proxy } from '@/proxy';

function signTestHs256Jwt(claims: Record<string, unknown>, secret: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' }), 'utf8').toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      sub: '550e8400-e29b-41d4-a716-446655440000',
      iat: now,
      exp: now + 600,
      ...claims,
    }),
    'utf8'
  ).toString('base64url');
  const sig = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

describe('Módulo 5 en apps/web — Proxy MFA/CSP, Rate Limiting, Webhooks y Antifraude', () => {
  const originalJwtSecret = process.env.SUPABASE_JWT_SECRET;

  afterEach(() => {
    resetSandboxStateForTests();
    if (originalJwtSecret === undefined) {
      delete process.env.SUPABASE_JWT_SECRET;
    } else {
      process.env.SUPABASE_JWT_SECRET = originalJwtSecret;
    }
  });

  it('proxy() protege /api/admin/** con 401/403, bloquea downgrade Bearer, inyecta CSP y acepta MFA aal2', async () => {
    // 1. Sin sesión -> 401 + cabeceras de seguridad
    const anonReq = new NextRequest('http://localhost:3000/api/admin/orders');
    const anonRes = await proxy(anonReq);
    expect(anonRes.status).toBe(401);
    expect(anonRes.headers.get('x-correlation-id')).toBeTruthy();
    expect(anonRes.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
    expect(anonRes.headers.get('X-Frame-Options')).toBe('DENY');

    // 2. Cliente -> 403 FORBIDDEN
    const customerCookie = signSessionToken({
      userId: 'usr_cust_1',
      displayName: 'Cliente',
      email: 'cliente@ejemplo.mx',
      appMetadata: { role: 'customer' },
      aal: 'aal1',
    });
    const custReq = new NextRequest('http://localhost:3000/api/admin/orders', {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${customerCookie}` },
    });
    const custRes = await proxy(custReq);
    expect(custRes.status).toBe(403);
    const custJson = (await custRes.json()) as { error: { code: string } };
    expect(custJson.error.code).toBe('FORBIDDEN');

    // 3. Técnico sin MFA (aal1) -> 403 MFA_REQUIRED
    const noMfaCookie = signSessionToken({
      userId: 'usr_tech_1',
      displayName: 'Tech',
      email: 'tech@pctienda.mx',
      appMetadata: { role: 'technician' },
      aal: 'aal1',
    });
    const noMfaReq = new NextRequest('http://localhost:3000/api/admin/workshop', {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${noMfaCookie}` },
    });
    const noMfaRes = await proxy(noMfaReq);
    expect(noMfaRes.status).toBe(403);
    const noMfaJson = (await noMfaRes.json()) as { error: { code: string } };
    expect(noMfaJson.error.code).toBe('MFA_REQUIRED');

    // 4. Admin válido con cookie aal2 -> pasa (200 next)
    const adminCookie = signSessionToken({
      userId: 'usr_admin_1',
      displayName: 'Admin',
      email: 'admin@pctienda.mx',
      appMetadata: { role: 'admin' },
      aal: 'aal2',
    });
    const okCookieReq = new NextRequest('http://localhost:3000/api/admin/orders', {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${adminCookie}` },
    });
    const okCookieRes = await proxy(okCookieReq);
    expect(okCookieRes.status).toBe(200);

    // 5. Bearer JWT manipulado aunque tenga cookie válida -> 401
    process.env.SUPABASE_JWT_SECRET = 'web-proxy-jwt-test-secret-32chars!';
    const tamperedBearerReq = new NextRequest('http://localhost:3000/api/admin/orders', {
      headers: {
        authorization: 'Bearer forged.jwt.token',
        cookie: `${SESSION_COOKIE_NAME}=${adminCookie}`,
      },
    });
    const tamperedRes = await proxy(tamperedBearerReq);
    expect(tamperedRes.status).toBe(401);

    // 6. Bearer JWT legítimo de Supabase (app_metadata.role=admin, aal=aal2) -> pasa
    const validJwt = signTestHs256Jwt(
      {
        email: 'admin@pctienda.mx',
        aal: 'aal2',
        app_metadata: { role: 'admin' },
      },
      process.env.SUPABASE_JWT_SECRET
    );

    const jwtReq = new NextRequest('http://localhost:3000/api/admin/orders', {
      headers: { authorization: `Bearer ${validJwt}` },
    });
    const jwtRes = await proxy(jwtReq);
    expect(jwtRes.status).toBe(200);
  });

  it('enforceRateLimit lanza 429 con Retry-After serializado por jsonErrorResponse', async () => {
    const uniqueKey = `test-otp-${crypto.randomUUID()}`;
    for (let i = 0; i < 5; i += 1) {
      const res = await bffClient.security.enforceRateLimit(uniqueKey, 'REPAIR_QUOTE_OTP');
      expect(res.allowed).toBe(true);
    }

    let caught: unknown;
    try {
      await bffClient.security.enforceRateLimit(uniqueKey, 'REPAIR_QUOTE_OTP');
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(RateLimitExceededError);
    const httpRes = jsonErrorResponse(caught, 'corr-rl-test');
    expect(httpRes.status).toBe(429);
    expect(Number(httpRes.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
  });

  it('simulate-webhook rechaza firmas alteradas/expiradas con 401 y antifraude puntúa alto ticket en primera compra', async () => {
    const probeUser = {
      userId: 'usr_fraud_probe',
      displayName: 'Probe',
      email: 'probe@mailinator.com',
      appMetadata: { role: 'customer' as const },
      aal: 'aal1' as const,
      exp: Math.floor(Date.now() / 1000) + 3600,
    };

    const prepared = await bffClient.checkout.prepare(
      {
        items: [{ productId: 'prod_gpu_4090', quantity: 1 }],
        shippingAddress: {
          fullName: 'Cliente Prueba',
          phone: '5512345678',
          street: 'Av. Reforma',
          extNumber: '100',
          neighborhood: 'Juárez',
          city: 'Cuauhtémoc',
          state: 'CDMX',
          postalCode: '06600',
        },
        gateway: 'stripe',
        paymentMethodKind: 'card',
        isPcBuild: false,
        includeAssembly: false,
        billingSameAsShipping: false,
      },
      probeUser,
      'corr-fraud-probe'
    );

    const fetched = await bffClient.orders.getWithFulfillments(prepared.orderId, probeUser);
    expect(fetched?.order.fraudRiskLevel).toBe('HIGH');
    expect(fetched?.order.fraudTriggeredRules).toContain('HIGH_TICKET_FIRST_ORDER_ADDR_MISMATCH');
    expect(fetched?.order.fraudTriggeredRules).toContain('DISPOSABLE_EMAIL');

    const payload = JSON.stringify({
      provider: 'stripe',
      providerEventId: 'evt_bad_sig',
      eventType: 'payment_intent.succeeded',
      orderId: prepared.orderId,
      amountCents: prepared.splitPlan.grandTotalCents,
      currency: 'MXN',
      occurredAtUnix: Math.floor(Date.now() / 1000),
    });

    const badReq = new Request('http://localhost:3000/api/checkout/simulate-webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-webhook-signature': `t=${Math.floor(Date.now() / 1000)},v1=0000`,
      },
      body: payload,
    });
    const badRes = await simulateWebhookPost(badReq);
    expect(badRes.status).toBe(401);

    const expiredTs = Math.floor(Date.now() / 1000) - 600;
    const expiredSig = signWebhookPayload(
      payload,
      bffClient.security.getWebhookSecret(),
      expiredTs
    );
    const replayReq = new Request('http://localhost:3000/api/checkout/simulate-webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-webhook-signature': expiredSig,
      },
      body: payload,
    });
    const replayRes = await simulateWebhookPost(replayReq);
    expect(replayRes.status).toBe(401);
  });
});
