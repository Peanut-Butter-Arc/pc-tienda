export interface RedactionReport {
  value: unknown;
  secretsRedacted: number;
  piiMasked: number;
}

const SAFE_META_KEYS = new Set([
  'correlationid',
  'idempotencykey',
  'traceid',
  'spanid',
  'parentspanid',
  'tokencount',
  'tokentype',
  'tokenexpired',
  'paymentmethodkind',
  'gatewaypaymentid',
  'orderid',
  'fulfillmentorderid',
  'supplierid',
  'supplierorderid',
  'ticketid',
  'productid',
]);

const SECRET_KEY_PATTERN =
  /passw(?:or)?d|passphrase|secret|jwt|api_?key|service_?role|authorization|x[-_]?auth|bearer|cvv|cvc|pan|card_?number|private_?key|signing_?key|encryption_?key|otp_?(?:hash|code|token)|approval_?otp|webhook_?secret|client_?secret|access_?token|refresh_?token|session_?token|auth_?token|token|cookie|credential/i;

const EMAIL_KEY_PATTERN = /(?:^|[_-])(e?mail|correo)(?:$|[_-])/i;
const PHONE_KEY_PATTERN = /(?:^|[_-])(phone|telefono|tel|celular|mobile|whatsapp)(?:$|[_-])/i;
const PII_ADDRESS_KEY_PATTERN =
  /^(?:shipping_?address|billing_?address|address|direccion|calle|street|colonia|neighborhood|rfc|curp|full_?name|recipient_?name)$/i;

const EMAIL_REGEX = /([A-Z0-9._%+-])[A-Z0-9._%+-]*@([A-Z0-9.-]+\.[A-Z]{2,})/gi;
const FORMATTED_PHONE_REGEX =
  /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,3}\)[\s.-]?|\b\d{2,3}[\s.-])\d{3,4}[\s.-]?\d{4}\b/g;
const LABELED_PHONE_REGEX =
  /((?:tel(?:efono)?|phone|cel(?:ular)?|whatsapp)\s*[:=]\s*["']?)(\+?\d[\d\s()-]{7,16}\d)/gi;
const CARD_PAN_REGEX = /\b(?:\d{4}[-\s]?){3}\d{3,4}\b/g;

const JWT_REGEX = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const PROVIDER_SECRET_PREFIX_REGEX =
  /\b(?:sk_live_|sk_test_|rk_live_|rk_test_|whsec_|sb_secret_|APP_USR-)[A-Za-z0-9._-]{6,}/g;
const AUTH_HEADER_SECRET_REGEX =
  /\b(bearer\s+|basic\s+|x-auth\s*[:=]\s*|api[_-]?key\s*[:=]\s*)([A-Za-z0-9._+/=-]{6,})/gi;

export function maskPartialEmail(email: string): string {
  const atIndex = email.indexOf('@');
  if (atIndex <= 0) {
    return '***@***';
  }
  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

export function maskPhoneDigits(rawPhone: string): string {
  const digits = rawPhone.replace(/\D/g, '');
  if (digits.length < 4) {
    return '[REDACTED_PHONE]';
  }
  const tail = digits.slice(-4);
  return `******${tail}`;
}

export function redactStringValue(raw: string): {
  text: string;
  secretsRedacted: number;
  piiMasked: number;
} {
  let secretsRedacted = 0;
  let piiMasked = 0;
  let text = raw;

  text = text.replace(JWT_REGEX, () => {
    secretsRedacted += 1;
    return '[REDACTED_SECRET]';
  });

  text = text.replace(PROVIDER_SECRET_PREFIX_REGEX, () => {
    secretsRedacted += 1;
    return '[REDACTED_SECRET]';
  });

  text = text.replace(AUTH_HEADER_SECRET_REGEX, (_full, prefix: string) => {
    secretsRedacted += 1;
    return `${prefix}[REDACTED_SECRET]`;
  });

  text = text.replace(CARD_PAN_REGEX, (match) => {
    const digitsOnly = match.replace(/\D/g, '');
    if (digitsOnly.length >= 13 && digitsOnly.length <= 19) {
      secretsRedacted += 1;
      return '[REDACTED_PAN]';
    }
    return match;
  });

  text = text.replace(EMAIL_REGEX, (fullMatch) => {
    piiMasked += 1;
    return maskPartialEmail(fullMatch);
  });

  text = text.replace(LABELED_PHONE_REGEX, (_full, prefix: string, phone: string) => {
    piiMasked += 1;
    return `${prefix}${maskPhoneDigits(phone)}`;
  });

  text = text.replace(FORMATTED_PHONE_REGEX, (match) => {
    piiMasked += 1;
    return maskPhoneDigits(match);
  });

  return { text, secretsRedacted, piiMasked };
}

function redactRecursive(
  input: unknown,
  seen: WeakSet<object>,
  depth: number,
  counters: { secretsRedacted: number; piiMasked: number },
): unknown {
  if (depth > 8) {
    return '[MAX_DEPTH_TRUNCATED]';
  }
  if (input === null || input === undefined) {
    return input;
  }
  if (typeof input === 'string') {
    const res = redactStringValue(input);
    counters.secretsRedacted += res.secretsRedacted;
    counters.piiMasked += res.piiMasked;
    return res.text;
  }
  if (typeof input === 'number' || typeof input === 'boolean') {
    return input;
  }
  if (typeof input === 'bigint') {
    return input.toString();
  }
  if (input instanceof Date) {
    return input.toISOString();
  }
  if (input instanceof Error) {
    const msgRes = redactStringValue(input.message);
    counters.secretsRedacted += msgRes.secretsRedacted;
    counters.piiMasked += msgRes.piiMasked;
    const base: Record<string, unknown> = {
      name: input.name,
      message: msgRes.text,
    };
    if (input.stack) {
      const stackRes = redactStringValue(input.stack);
      counters.secretsRedacted += stackRes.secretsRedacted;
      counters.piiMasked += stackRes.piiMasked;
      base['stack'] = stackRes.text;
    }
    return base;
  }
  if (Array.isArray(input)) {
    if (seen.has(input)) return '[CIRCULAR]';
    seen.add(input);
    return input.map((item) => redactRecursive(item, seen, depth + 1, counters));
  }
  if (typeof input === 'object') {
    if (seen.has(input)) return '[CIRCULAR]';
    seen.add(input);
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(input)) {
      const normalizedKey = key.replace(/[\s_-]/g, '').toLowerCase();
      if (!SAFE_META_KEYS.has(normalizedKey)) {
        if (SECRET_KEY_PATTERN.test(key)) {
          counters.secretsRedacted += 1;
          out[key] = '[REDACTED_SECRET]';
          continue;
        }
        if (EMAIL_KEY_PATTERN.test(key) && typeof val === 'string') {
          counters.piiMasked += 1;
          out[key] = val.includes('@') ? maskPartialEmail(val) : '[REDACTED_EMAIL]';
          continue;
        }
        if (PHONE_KEY_PATTERN.test(key) && (typeof val === 'string' || typeof val === 'number')) {
          counters.piiMasked += 1;
          out[key] = maskPhoneDigits(String(val));
          continue;
        }
        if (PII_ADDRESS_KEY_PATTERN.test(key) && val !== null && val !== undefined) {
          counters.piiMasked += 1;
          out[key] = '[REDACTED_PII]';
          continue;
        }
      }
      out[key] = redactRecursive(val, seen, depth + 1, counters);
    }
    return out;
  }
  return String(input);
}

export function sanitizeLogMeta(meta?: Record<string, unknown>): {
  sanitized: Record<string, unknown> | undefined;
  secretsRedacted: number;
  piiMasked: number;
} {
  if (!meta) {
    return { sanitized: undefined, secretsRedacted: 0, piiMasked: 0 };
  }
  const counters = { secretsRedacted: 0, piiMasked: 0 };
  const sanitized = redactRecursive(meta, new WeakSet(), 0, counters) as Record<string, unknown>;
  return {
    sanitized,
    secretsRedacted: counters.secretsRedacted,
    piiMasked: counters.piiMasked,
  };
}

export function sanitizeLogText(text: string): {
  text: string;
  secretsRedacted: number;
  piiMasked: number;
} {
  return redactStringValue(text);
}
