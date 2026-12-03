import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE_NAME, signSessionToken } from '@repo/security';
import { POST as uploadPost } from '@/app/api/admin/workshop/upload/route';
import { POST as stripeWebhookPost } from '@/app/api/webhooks/stripe/route';
import { POST as suppliersPost } from '@/app/api/admin/suppliers/route';
import { GET as sessionGet } from '@/app/api/auth/session/route';
import { resetSandboxStateForTests } from '@/lib/sandbox/store';
import { proxy } from '@/proxy';

describe('Rutas Live: Webhooks Stripe, Upload de Evidencias Taller y Sesiones', () => {
  afterEach(() => {
    resetSandboxStateForTests();
  });

  it('POST /api/webhooks/stripe rechaza peticiones sin cabecera stripe-signature con 401', async () => {
    const req = new Request('http://localhost:3000/api/webhooks/stripe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'evt_missing_sig' }),
    });

    const res = await stripeWebhookPost(req);
    expect(res.status).toBe(401);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe('UNAUTHORIZED');
  });

  it('POST /api/admin/workshop/upload rechaza anónimos/clientes y calcula SHA-256 para técnico MFA aal2', async () => {
    const fd = new FormData();
    fd.set('ticketId', 'tkt_demo_1');
    fd.append('files', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'frente.jpg', { type: 'image/jpeg' }));

    // 1. Anónimo rechazado por proxy()
    const anonProxyRes = await proxy(
      new NextRequest('http://localhost:3000/api/admin/workshop/upload', { method: 'POST' }),
    );
    expect(anonProxyRes.status).toBe(401);

    // 2. Técnico con MFA aal2 sube evidencia válida
    const techCookie = signSessionToken({
      userId: 'usr_tech_1',
      displayName: 'Tech MFA',
      email: 'tech@pctienda.mx',
      appMetadata: { role: 'technician' },
      aal: 'aal2',
    });

    const uploadReq = new Request('http://localhost:3000/api/admin/workshop/upload', {
      method: 'POST',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${techCookie}` },
      body: fd,
    });

    const res = await uploadPost(uploadReq);
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      uploadedMedia: Array<{ label: string; sha256Hash: string; storagePath: string }>;
      bucket: string;
    };
    expect(data.bucket).toBe('repair-intake-media');
    expect(data.uploadedMedia).toHaveLength(1);
    expect(data.uploadedMedia[0]?.sha256Hash).toHaveLength(64);
    expect(data.uploadedMedia[0]?.storagePath).toContain('repair-intake-media');
  });

  it('GET /api/auth/session expone estado de modo sandbox y configuración Supabase', async () => {
    const res = await sessionGet();
    expect(res.status).toBe(200);
    const data = (await res.json()) as { sandboxMode: boolean; supabaseConfigured: boolean };
    expect(data.sandboxMode).toBe(true);
    expect(typeof data.supabaseConfigured).toBe('boolean');
  });

  it('POST /api/admin/suppliers PROBE_CT reporta credenciales faltantes limpiamente sin exponer secretos', async () => {
    const prevEnv = {
      CT_EMAIL: process.env.CT_EMAIL,
      CT_CLIENTE: process.env.CT_CLIENTE,
      CT_RFC: process.env.CT_RFC,
      CT_EGRESS_PROXY_URL: process.env.CT_EGRESS_PROXY_URL,
    };
    delete process.env.CT_EMAIL;
    delete process.env.CT_CLIENTE;
    delete process.env.CT_RFC;
    delete process.env.CT_EGRESS_PROXY_URL;

    try {
      const adminCookie = signSessionToken({
        userId: 'usr_admin_1',
        displayName: 'Admin MFA',
        email: 'admin@pctienda.mx',
        appMetadata: { role: 'admin' },
        aal: 'aal2',
      });

      const res = await suppliersPost(
        new Request('http://localhost:3000/api/admin/suppliers', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: `${SESSION_COOKIE_NAME}=${adminCookie}`,
          },
          body: JSON.stringify({ action: 'PROBE_CT' }),
        }),
      );

      expect(res.status).toBe(200);
      const data = (await res.json()) as {
        ctProbe: { configured: boolean; missingVars: string[] };
      };
      expect(data.ctProbe.configured).toBe(false);
      expect(data.ctProbe.missingVars).toContain('CT_EMAIL');
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
