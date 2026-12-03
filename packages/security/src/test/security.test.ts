import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { describe, expect, it, vi } from 'vitest';
import {
  assertSafeExternalUrl,
  createJwtVerifier,
  decryptProviderSecret,
  encryptProviderSecret,
  enforceRateLimit,
  evaluateOrderFraudRisk,
  ForbiddenError,
  InMemoryAuditLogWriter,
  InMemorySlidingWindowStore,
  InvalidOtpError,
  issueSignedOtpToken,
  MfaRequiredError,
  RateLimitExceededError,
  requireStaffWithMFA,
  sanitizeExternalSupplierHtml,
  SsrfBlockedError,
  UnauthorizedError,
  UpstashRedisRateLimitStore,
  verifyHmacWebhook,
  verifySignedOtpToken,
  WebhookVerificationError,
  writeAuditLog,
} from '../index';

describe('Equipo 5 (@repo/security): Auth/MFA, HMAC, AES-256-GCM, Rate Limit, XSS/SSRF, Antifraude y Audit', () => {
  it('requireStaffWithMFA valida firma JWT, exige app_metadata.role (ignora user_metadata) y exige MFA aal2', async () => {
    const secret = 'super-secret-jwt-key-32-chars-min!';
    const verifier = createJwtVerifier({ hs256Secret: secret });
    const staffId = randomUUID();

    const signJwt = async (claims: Record<string, unknown>) =>
      new SignJWT(claims)
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(staffId)
        .setIssuedAt()
        .setExpirationTime('10m')
        .sign(new TextEncoder().encode(secret));

    // Staff válido con app_metadata.role = 'admin' y aal2
    const validAdminJwt = await signJwt({
      email: 'admin@pctienda.mx',
      aal: 'aal2',
      app_metadata: { role: 'admin' },
    });
    const staff = await requireStaffWithMFA(
      { authorizationHeader: `Bearer ${validAdminJwt}`, verifier },
      ['admin', 'ops']
    );
    expect(staff.staffRole).toBe('admin');
    expect(staff.aal).toBe('aal2');

    // Ataque: cliente inyecta role='admin' en user_metadata sin app_metadata
    const forgedMetadataJwt = await signJwt({
      email: 'attacker@example.com',
      aal: 'aal2',
      user_metadata: { role: 'admin' },
      app_metadata: { role: 'customer' },
    });
    await expect(
      requireStaffWithMFA(
        { authorizationHeader: `Bearer ${forgedMetadataJwt}`, verifier },
        ['admin']
      )
    ).rejects.toBeInstanceOf(ForbiddenError);

    // Staff sin MFA (aal1) bloqueado
    const noMfaJwt = await signJwt({
      email: 'tech@pctienda.mx',
      aal: 'aal1',
      app_metadata: { role: 'technician' },
    });
    await expect(
      requireStaffWithMFA(
        { authorizationHeader: `Bearer ${noMfaJwt}`, verifier },
        ['technician']
      )
    ).rejects.toBeInstanceOf(MfaRequiredError);

    // Firma inválida bloqueada (401)
    await expect(
      requireStaffWithMFA(
        { authorizationHeader: `Bearer ${validAdminJwt}tampered`, verifier },
        ['admin']
      )
    ).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it('OTP firmado para aprobación de cotizaciones de taller', () => {
    const secret = 'otp-signing-secret-at-least-32-bytes';
    const quoteId = randomUUID();
    const now = 1_760_000_000;

    const issued = issueSignedOtpToken({
      subjectId: quoteId,
      purpose: 'REPAIR_QUOTE_APPROVAL',
      secret,
      ttlSeconds: 300,
      nowEpochSeconds: now,
    });

    const verified = verifySignedOtpToken({
      challengeToken: issued.challengeToken,
      otpCode: issued.otpCode,
      expectedSubjectId: quoteId,
      expectedPurpose: 'REPAIR_QUOTE_APPROVAL',
      secret,
      nowEpochSeconds: now + 60,
    });
    expect(verified.valid).toBe(true);

    // OTP incorrecto
    expect(() =>
      verifySignedOtpToken({
        challengeToken: issued.challengeToken,
        otpCode: issued.otpCode === '000000' ? '111111' : '000000',
        expectedSubjectId: quoteId,
        expectedPurpose: 'REPAIR_QUOTE_APPROVAL',
        secret,
        nowEpochSeconds: now + 60,
      })
    ).toThrow(InvalidOtpError);

    // OTP expirado
    expect(() =>
      verifySignedOtpToken({
        challengeToken: issued.challengeToken,
        otpCode: issued.otpCode,
        expectedSubjectId: quoteId,
        expectedPurpose: 'REPAIR_QUOTE_APPROVAL',
        secret,
        nowEpochSeconds: now + 301,
      })
    ).toThrow(InvalidOtpError);
  });

  it('verifyHmacWebhook acepta rawBuffer válido y bloquea firmas alteradas o replay > 300s', () => {
    const secret = 'whsec_test_secret_123456';
    const rawBody = Buffer.from('{"id":"evt_1","type":"payment_intent.succeeded"}', 'utf8');
    const now = 1_760_000_000;
    const sig = createHmac('sha256', secret)
      .update(Buffer.concat([Buffer.from(`${now}.`, 'utf8'), rawBody]))
      .digest('hex');

    const ok = verifyHmacWebhook({
      rawBody,
      signatureHeader: `t=${now},v1=${sig}`,
      secret,
      nowEpochSeconds: now + 30,
    });
    expect(ok.valid).toBe(true);

    // Body alterado -> 401
    expect(() =>
      verifyHmacWebhook({
        rawBody: Buffer.from('{"id":"evt_1","amount":1}', 'utf8'),
        signatureHeader: `t=${now},v1=${sig}`,
        secret,
        nowEpochSeconds: now + 30,
      })
    ).toThrow(WebhookVerificationError);

    // Replay > 300s (hace 10 min) -> 401
    expect(() =>
      verifyHmacWebhook({
        rawBody,
        signatureHeader: `t=${now},v1=${sig}`,
        secret,
        nowEpochSeconds: now + 600,
      })
    ).toThrow(WebhookVerificationError);
  });

  it('cifra y descifra credenciales de proveedores con AES-256-GCM detectando tampering', () => {
    const masterKeyHex = randomBytes(32).toString('hex');
    const secretPayload = JSON.stringify({ cliente: 'HMO0001', rfc: 'XAXX010101000' });

    const blob1 = encryptProviderSecret(secretPayload, 1, masterKeyHex);
    const blob2 = encryptProviderSecret(secretPayload, 1, masterKeyHex);

    expect(blob1.ivB64).not.toBe(blob2.ivB64);
    expect(decryptProviderSecret(blob1, masterKeyHex)).toBe(secretPayload);

    // Alteración de keyVersion rompe AAD
    expect(() =>
      decryptProviderSecret({ ...blob1, keyVersion: 2 }, { 1: masterKeyHex, 2: masterKeyHex })
    ).toThrow();
  });

  it('enforceRateLimit aplica ventana deslizante en memoria y soporta UpstashRedisRateLimitStore', async () => {
    const store = new InMemorySlidingWindowStore();
    const t0 = 1_760_000_000_000;

    for (let i = 0; i < 5; i += 1) {
      const res = await enforceRateLimit('user:123', 'REPAIR_QUOTE_OTP', { store, nowMs: t0 + i });
      expect(res.allowed).toBe(true);
    }

    await expect(
      enforceRateLimit('user:123', 'REPAIR_QUOTE_OTP', { store, nowMs: t0 + 10 })
    ).rejects.toBeInstanceOf(RateLimitExceededError);

    // Tras vencer la ventana (5 min), vuelve a permitir
    const afterWindow = await enforceRateLimit('user:123', 'REPAIR_QUOTE_OTP', {
      store,
      nowMs: t0 + 300_005,
    });
    expect(afterWindow.allowed).toBe(true);

    // Verifica flujo Upstash Redis pipeline
    const fakePipeline = {
      zremrangebyscore: vi.fn(),
      zcard: vi.fn(),
      zadd: vi.fn(),
      pexpire: vi.fn(),
      exec: vi.fn(async () => [0, 0]),
    };
    const fakeRedis = {
      pipeline: vi.fn(() => fakePipeline),
      zrange: vi.fn(async () => []),
    };
    const upstashStore = new UpstashRedisRateLimitStore({
      client: fakeRedis as unknown as ConstructorParameters<typeof UpstashRedisRateLimitStore>[0] extends {
        client?: infer C;
      }
        ? NonNullable<C>
        : never,
    });
    const redisRes = await enforceRateLimit('ip:1.2.3.4', 'AUTH_LOGIN', {
      store: upstashStore,
      nowMs: t0,
    });
    expect(redisRes.allowed).toBe(true);
    expect(redisRes.remaining).toBe(9);
  });

  it('sanitiza XSS en HTML de proveedores y bloquea SSRF hacia localhost / metadata / redes privadas', async () => {
    const dirty =
      '<p>Tarjeta <strong>RTX 5070</strong></p><script>alert(1)</script><img src=x onerror="fetch(\'evil\')"><iframe src="https://evil.com"></iframe><a href="javascript:alert(1)">malo</a><a href="https://ctonline.mx/ficha">Ficha</a>';
    const clean = sanitizeExternalSupplierHtml(dirty);

    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('<iframe');
    expect(clean).not.toContain('onerror');
    expect(clean).not.toContain('javascript:');
    expect(clean).toContain('<p>Tarjeta <strong>RTX 5070</strong></p>');
    expect(clean).toContain('rel="noopener noreferrer nofollow"');

    const ssrfTargets = [
      'http://169.254.169.254/latest/meta-data',
      'http://127.0.0.1:8080/admin',
      'http://localhost:3000/api/internal',
      'http://10.0.0.12/internal',
      'http://172.16.4.2/secret',
      'http://192.168.1.1/router',
      'http://[::1]/',
      'http://[::ffff:127.0.0.1]/',
      'file:///etc/passwd',
    ];

    for (const target of ssrfTargets) {
      await expect(assertSafeExternalUrl(target)).rejects.toBeInstanceOf(SsrfBlockedError);
    }

    // DNS rebinding / host público que resuelve a IP interna
    await expect(
      assertSafeExternalUrl('https://evil-cdn.example.com/img.png', {
        dnsLookup: async () => [{ address: '169.254.169.254', family: 4 }],
      })
    ).rejects.toBeInstanceOf(SsrfBlockedError);

    // Host público legítimo con IP pública permitida
    const safeUrl = await assertSafeExternalUrl('https://cdn.ctonline.mx/productos/rtx.png', {
      dnsLookup: async () => [{ address: '104.18.25.10', family: 4 }],
    });
    expect(safeUrl.hostname).toBe('cdn.ctonline.mx');
  });

  it('evalúa scoring antifraude PC hardware y enmascara secretos en writeAuditLog', async () => {
    const low = await evaluateOrderFraudRisk({
      orderId: 'ord-1',
      amountUsdCents: 25_000,
      isFirstOrder: false,
      billingSameAsShipping: true,
      failedCardAttemptsLast30m: 0,
      customerEmail: 'cliente@gmail.com',
      ipCountry: 'MX',
      cardBinCountry: 'MX',
    });
    expect(low).toEqual({
      score: 0,
      riskLevel: 'LOW',
      triggeredRules: [],
      action: 'AUTO_APPROVE',
    });

    const high = await evaluateOrderFraudRisk({
      orderId: 'ord-2',
      amountUsdCents: 180_000,
      isFirstOrder: true,
      billingSameAsShipping: false,
      failedCardAttemptsLast30m: 4,
      customerEmail: 'carder@mailinator.com',
      ipCountry: 'US',
      cardBinCountry: 'MX',
      distinctAccountsSameShipping24h: 3,
    });
    expect(high.riskLevel).toBe('HIGH');
    expect(high.action).toBe('HOLD_FOR_MANUAL_REVIEW');
    expect(high.score).toBe(100);
    expect(high.triggeredRules).toContain('HIGH_TICKET_FIRST_ORDER_ADDR_MISMATCH');
    expect(high.triggeredRules).toContain('CARD_VELOCITY_FAILURES');

    const writer = new InMemoryAuditLogWriter();
    const logged = await writeAuditLog(
      {
        actorId: randomUUID(),
        actorRole: 'admin',
        action: 'UPDATE_SUPPLIER_CREDS',
        entityType: 'supplier',
        entityId: 'ct_internacional',
        beforeState: { apiKey: 'raw-secret-1', email: 'ecom@tienda.mx' },
        afterState: { apiKey: 'raw-secret-2', nested: { token: 'jwt-abc', enabled: true } },
        ipAddress: '189.203.10.5',
        correlationId: randomUUID(),
      },
      { writer, ipHashSalt: 'test-salt' }
    );

    expect(logged.afterState).toEqual({
      apiKey: '***REDACTED***',
      nested: { token: '***REDACTED***', enabled: true },
    });
    expect(logged.ipHash).toBeTruthy();
    expect(logged.ipHash).not.toContain('189.203.10.5');
    expect(writer.entries).toHaveLength(1);
  });
});
