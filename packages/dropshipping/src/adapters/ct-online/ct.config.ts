import { z } from 'zod';
import { DomainError } from '../../contracts/errors.js';

export const CtConfigSchema = z.object({
  CT_BASE_URL: z
    .string()
    .url('CT_BASE_URL debe ser una URL válida')
    .default('http://sandbox.ctonline.mx')
    .transform((url) => url.replace(/\/+$/, '')),
  CT_EMAIL: z.string().email('CT_EMAIL debe ser un correo válido'),
  CT_CLIENTE: z.string().min(1, 'CT_CLIENTE es obligatorio'),
  CT_RFC: z.string().min(10, 'CT_RFC debe tener formato RFC válido'),
  CT_EGRESS_PROXY_URL: z
    .string()
    .url('CT_EGRESS_PROXY_URL debe ser una URL válida')
    .optional()
    .or(z.literal('').transform(() => undefined)),
  CT_REQUIRE_EGRESS_PROXY: z.boolean().default(false),
  CT_READ_TIMEOUT_MS: z.coerce.number().int().positive().default(3000),
  CT_ORDER_TIMEOUT_MS: z.coerce.number().int().positive().default(8000),
  CT_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(3600),
  CT_TOKEN_REFRESH_MARGIN_SECONDS: z.coerce.number().int().nonnegative().default(300),
  CT_DEFAULT_TIPO_PAGO: z.string().min(1).default('99'),
  CT_DEFAULT_CFDI: z.string().min(3).default('G01'),
  CT_FX_SPREAD_BPS: z.coerce.number().int().nonnegative().default(150),
  CT_MAX_REQUESTS_PER_MINUTE: z.coerce.number().int().positive().default(60),
  CT_POSTAL_CODE_AS_STRING: z.boolean().default(true),
  CT_PREFERRED_WAREHOUSE: z.string().min(2).default('01A'),
});

export type CtConfig = z.infer<typeof CtConfigSchema>;

export function loadCtConfig(env: Record<string, string | undefined> = process.env): CtConfig {
  const parsed = CtConfigSchema.safeParse({
    CT_BASE_URL: env.CT_BASE_URL || undefined,
    CT_EMAIL: env.CT_EMAIL,
    CT_CLIENTE: env.CT_CLIENTE,
    CT_RFC: env.CT_RFC,
    CT_EGRESS_PROXY_URL: env.CT_EGRESS_PROXY_URL,
    CT_REQUIRE_EGRESS_PROXY: env.CT_REQUIRE_EGRESS_PROXY === 'true',
    CT_READ_TIMEOUT_MS: env.CT_READ_TIMEOUT_MS || undefined,
    CT_ORDER_TIMEOUT_MS: env.CT_ORDER_TIMEOUT_MS || undefined,
    CT_TOKEN_TTL_SECONDS: env.CT_TOKEN_TTL_SECONDS || undefined,
    CT_TOKEN_REFRESH_MARGIN_SECONDS: env.CT_TOKEN_REFRESH_MARGIN_SECONDS || undefined,
    CT_DEFAULT_TIPO_PAGO: env.CT_DEFAULT_TIPO_PAGO || undefined,
    CT_DEFAULT_CFDI: env.CT_DEFAULT_CFDI || undefined,
    CT_FX_SPREAD_BPS: env.CT_FX_SPREAD_BPS || undefined,
    CT_MAX_REQUESTS_PER_MINUTE: env.CT_MAX_REQUESTS_PER_MINUTE || undefined,
    CT_POSTAL_CODE_AS_STRING: env.CT_POSTAL_CODE_AS_STRING !== 'false',
    CT_PREFERRED_WAREHOUSE: env.CT_PREFERRED_WAREHOUSE || undefined,
  });

  if (!parsed.success) {
    throw new DomainError(
      'CT_CONFIG_INVALID',
      `Configuración de CT-Connect inválida: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
      500,
    );
  }

  if (parsed.data.CT_REQUIRE_EGRESS_PROXY && !parsed.data.CT_EGRESS_PROXY_URL) {
    throw new DomainError(
      'CT_EGRESS_PROXY_REQUIRED',
      'R-CT-01: CT_EGRESS_PROXY_URL es obligatorio cuando CT_REQUIRE_EGRESS_PROXY=true',
      500,
    );
  }

  return parsed.data;
}
