import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { InvalidOtpError, ValidationError } from '../contracts/index.js';

const OtpIssueInputSchema = z.object({
  subjectId: z.string().min(1),
  purpose: z.enum(['REPAIR_QUOTE_APPROVAL', 'COUNTER_PICKUP']),
  secret: z.string().min(16),
  ttlSeconds: z.number().int().min(60).max(86400).default(900),
  nowEpochSeconds: z.number().int().positive().optional(),
});

export interface IssuedOtpToken {
  otpCode: string;
  challengeToken: string;
  otpHash: string;
  expiresAtEpochSeconds: number;
}

export function hashOtpChallenge(otpCode: string, subjectId: string, secret: string): string {
  return createHmac('sha256', secret)
    .update(`otp:${subjectId}:${otpCode}`)
    .digest('hex');
}

export function issueSignedOtpToken(rawInput: z.input<typeof OtpIssueInputSchema>): IssuedOtpToken {
  const parsed = OtpIssueInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new ValidationError('Parámetros inválidos al emitir OTP', {
      issues: parsed.error.issues,
    });
  }

  const { subjectId, purpose, secret, ttlSeconds } = parsed.data;
  const now = parsed.data.nowEpochSeconds ?? Math.floor(Date.now() / 1000);
  const expiresAtEpochSeconds = now + ttlSeconds;
  const otpCode = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const otpHash = hashOtpChallenge(otpCode, subjectId, secret);

  const payload = `${subjectId}.${purpose}.${expiresAtEpochSeconds}.${otpHash}`;
  const mac = createHmac('sha256', secret).update(payload).digest('hex');

  return {
    otpCode,
    challengeToken: Buffer.from(`${payload}.${mac}`, 'utf8').toString('base64url'),
    otpHash,
    expiresAtEpochSeconds,
  };
}

export function verifySignedOtpToken(input: {
  challengeToken: string;
  otpCode: string;
  expectedSubjectId: string;
  expectedPurpose: 'REPAIR_QUOTE_APPROVAL' | 'COUNTER_PICKUP';
  secret: string;
  nowEpochSeconds?: number;
}): { valid: true; otpHash: string } {
  if (!/^\d{6}$/.test(input.otpCode)) {
    throw new InvalidOtpError('El código OTP debe tener exactamente 6 dígitos');
  }

  let decoded: string;
  try {
    decoded = Buffer.from(input.challengeToken, 'base64url').toString('utf8');
  } catch {
    throw new InvalidOtpError('Token OTP malformado');
  }

  const parts = decoded.split('.');
  if (parts.length !== 5) {
    throw new InvalidOtpError('Estructura de token OTP inválida');
  }

  const [subjectId, purpose, expRaw, otpHash, providedMac] = parts;
  if (!subjectId || !purpose || !expRaw || !otpHash || !providedMac) {
    throw new InvalidOtpError('Campos OTP incompletos');
  }

  if (subjectId !== input.expectedSubjectId || purpose !== input.expectedPurpose) {
    throw new InvalidOtpError('El token OTP no corresponde al recurso solicitado');
  }

  const expiresAt = Number(expRaw);
  const now = input.nowEpochSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(expiresAt) || now > expiresAt) {
    throw new InvalidOtpError('El código OTP ha expirado');
  }

  const payload = `${subjectId}.${purpose}.${expRaw}.${otpHash}`;
  const expectedMac = createHmac('sha256', input.secret).update(payload).digest('hex');
  const macA = Buffer.from(providedMac, 'utf8');
  const macB = Buffer.from(expectedMac, 'utf8');
  if (macA.length !== macB.length || !timingSafeEqual(macA, macB)) {
    throw new InvalidOtpError('Firma del token OTP inválida');
  }

  const computedOtpHash = hashOtpChallenge(input.otpCode, input.expectedSubjectId, input.secret);
  const hashA = Buffer.from(otpHash, 'utf8');
  const hashB = Buffer.from(computedOtpHash, 'utf8');
  if (hashA.length !== hashB.length || !timingSafeEqual(hashA, hashB)) {
    throw new InvalidOtpError('Código OTP incorrecto');
  }

  return { valid: true, otpHash };
}
