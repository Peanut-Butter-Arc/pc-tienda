import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  WebhookVerificationError,
  type WebhookSafeVerificationResult,
  type WebhookVerificationResult,
} from '../contracts/index.js';

const DEV_FALLBACK_WEBHOOK_SECRET = 'whsec_sandbox_hmac_secret_change_in_prod';

export function resolveWebhookSecret(explicitSecret?: string): string {
  if (explicitSecret && explicitSecret.length >= 8) {
    return explicitSecret;
  }
  const envSecret =
    process.env['STRIPE_WEBHOOK_SECRET'] ?? process.env['SANDBOX_WEBHOOK_HMAC_SECRET'];
  if (envSecret && envSecret.length >= 8) {
    return envSecret;
  }
  if (process.env['NODE_ENV'] === 'production' && process.env['SANDBOX_MODE'] === 'false') {
    throw new WebhookVerificationError(
      'STRIPE_WEBHOOK_SECRET o SANDBOX_WEBHOOK_HMAC_SECRET requerido en producción'
    );
  }
  return DEV_FALLBACK_WEBHOOK_SECRET;
}

export function signWebhookPayload(
  rawBody: Buffer | string,
  secret?: string,
  timestampEpochSeconds?: number
): string {
  const ts = timestampEpochSeconds ?? Math.floor(Date.now() / 1000);
  const resolvedSecret = resolveWebhookSecret(secret);
  const bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
  const signedPayload = Buffer.concat([Buffer.from(`${ts}.`, 'utf8'), bodyBuf]);
  const sig = createHmac('sha256', resolvedSecret).update(signedPayload).digest('hex');
  return `t=${ts},v1=${sig}`;
}

function parseSignatureHeader(headerValue: string): {
  timestamp: number;
  signatures: string[];
} {
  const parts = headerValue
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);

  let timestamp: number | null = null;
  const signatures: string[] = [];

  for (const part of parts) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = part.slice(0, eqIndex).trim();
    const val = part.slice(eqIndex + 1).trim();
    if (key === 't') {
      const parsed = Number(val);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        timestamp = parsed;
      }
    } else if (key === 'v1' && val.length > 0) {
      signatures.push(val.toLowerCase());
    }
  }

  if (timestamp === null || signatures.length === 0) {
    throw new WebhookVerificationError('Encabezado de firma webhook inválido o incompleto');
  }

  return { timestamp, signatures };
}

/**
 * Verificación criptográfica HMAC-SHA256 sobre rawBody Buffer + ventana anti-replay <= 300s (R-SEC-04).
 * Compara firmas exclusivamente con crypto.timingSafeEqual.
 */
export function verifyHmacWebhook(input: {
  rawBody: Buffer;
  signatureHeader: string;
  secret: string;
  toleranceSeconds?: number;
  nowEpochSeconds?: number;
}): WebhookVerificationResult {
  if (!Buffer.isBuffer(input.rawBody)) {
    throw new WebhookVerificationError(
      'rawBody debe ser un Buffer crudo sin parsear como JSON previamente'
    );
  }

  if (!input.secret || input.secret.length < 8) {
    throw new WebhookVerificationError('Secreto de webhook ausente o demasiado corto');
  }

  if (!input.signatureHeader || input.signatureHeader.trim().length === 0) {
    throw new WebhookVerificationError('Falta encabezado de firma del webhook');
  }

  const tolerance = input.toleranceSeconds ?? 300;
  const now = input.nowEpochSeconds ?? Math.floor(Date.now() / 1000);
  const { timestamp, signatures } = parseSignatureHeader(input.signatureHeader);

  if (Math.abs(now - timestamp) > tolerance) {
    throw new WebhookVerificationError(
      `Webhook fuera de ventana anti-replay (${tolerance}s)`,
      { timestamp, now, tolerance }
    );
  }

  const signedPayload = Buffer.concat([
    Buffer.from(`${timestamp}.`, 'utf8'),
    input.rawBody,
  ]);

  const expectedHex = createHmac('sha256', input.secret)
    .update(signedPayload)
    .digest('hex')
    .toLowerCase();
  const expectedBuf = Buffer.from(expectedHex, 'hex');

  for (const sigHex of signatures) {
    if (!/^[0-9a-f]+$/.test(sigHex) || sigHex.length !== expectedHex.length) {
      continue;
    }
    const candidateBuf = Buffer.from(sigHex, 'hex');
    if (candidateBuf.length === expectedBuf.length && timingSafeEqual(candidateBuf, expectedBuf)) {
      return {
        valid: true,
        timestampEpochSeconds: timestamp,
        matchedSignature: sigHex,
      };
    }
  }

  throw new WebhookVerificationError('Firma HMAC de webhook inválida');
}

/**
 * Variante no-lanzadora de verifyHmacWebhook que utiliza resolveWebhookSecret() en modo híbrido.
 */
export function verifyHmacWebhookSafe(input: {
  rawBody: Buffer;
  signatureHeader: string | null | undefined;
  secret?: string;
  toleranceSeconds?: number;
  nowEpochSeconds?: number;
}): WebhookSafeVerificationResult {
  try {
    return verifyHmacWebhook({
      rawBody: input.rawBody,
      signatureHeader: input.signatureHeader ?? '',
      secret: resolveWebhookSecret(input.secret),
      ...(input.toleranceSeconds !== undefined ? { toleranceSeconds: input.toleranceSeconds } : {}),
      ...(input.nowEpochSeconds !== undefined ? { nowEpochSeconds: input.nowEpochSeconds } : {}),
    });
  } catch (err) {
    if (err instanceof WebhookVerificationError) {
      return { valid: false, reason: err.message };
    }
    throw err;
  }
}
