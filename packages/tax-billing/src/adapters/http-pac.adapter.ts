import { z } from 'zod';
import {
  assertSafeExternalUrl,
  decryptProviderSecret,
  type EncryptedBlob,
} from '@repo/security';
import { TaxBillingDomainError } from '../contracts/index.js';
import type {
  PacCancelRequest,
  PacCancelResponse,
  PacProviderAdapterPort,
  PacStampRequest,
  PacStampResponse,
} from '../ports/tax-billing-ports.js';

const PacStampApiResponseSchema = z.object({
  fiscalUuid: z.string().min(8),
  satCertNumber: z.string().min(8),
  digitalSeal: z.string().min(8),
  satStampDateIso: z.string().min(10),
  stampedXml: z.string().min(20),
});

const PacCancelApiResponseSchema = z.object({
  fiscalUuid: z.string().min(8),
  cancelledAtIso: z.string().min(10),
  cancellationAckXml: z.string().min(10),
});

export interface HttpPacAdapterOptions {
  providerName?: string | undefined;
  endpointUrl: string;
  encryptedApiKey?: EncryptedBlob | undefined;
  plainApiKey?: string | undefined;
  masterKeyOrKeyRing?: string | Buffer | Record<number, string | Buffer> | undefined;
  allowedHosts?: string[] | undefined;
  allowInsecureHttpInTests?: boolean | undefined;
  timeoutMs?: number | undefined;
  fetchFn?: typeof fetch | undefined;
}

/**
 * Adaptador HTTP para PAC autorizado (Facturama / SW Sapien / Finkok) con:
 * - Cifrado AES-256-GCM en reposo para credenciales (`R-SEC-03`)
 * - Validación anti-SSRF en cada llamada saliente (`R-SEC-07`)
 * - Idempotency-Key y Correlation-Id en cabeceras (`R-ARCH-06`, `R-OPS-01`)
 */
export class HttpPacProviderAdapter implements PacProviderAdapterPort {
  public readonly providerName: string;
  private readonly endpointUrl: string;
  private readonly encryptedApiKey?: EncryptedBlob | undefined;
  private readonly plainApiKey?: string | undefined;
  private readonly masterKeyOrKeyRing?:
    | string
    | Buffer
    | Record<number, string | Buffer>
    | undefined;
  private readonly allowedHosts?: string[] | undefined;
  private readonly allowInsecureHttpInTests: boolean;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(options: HttpPacAdapterOptions) {
    this.providerName = options.providerName ?? 'http_pac_provider';
    this.endpointUrl = options.endpointUrl.replace(/\/+$/, '');
    this.encryptedApiKey = options.encryptedApiKey;
    this.plainApiKey = options.plainApiKey;
    this.masterKeyOrKeyRing = options.masterKeyOrKeyRing;
    this.allowedHosts = options.allowedHosts;
    this.allowInsecureHttpInTests = options.allowInsecureHttpInTests ?? false;
    this.timeoutMs = Math.min(Math.max(options.timeoutMs ?? 8_000, 500), 30_000);
    this.fetchFn = options.fetchFn ?? fetch;
  }

  private resolveApiKey(): string {
    if (this.encryptedApiKey) {
      return decryptProviderSecret(this.encryptedApiKey, this.masterKeyOrKeyRing);
    }
    if (this.plainApiKey) {
      return this.plainApiKey;
    }
    throw new TaxBillingDomainError(
      'FISCAL_CONFIG_ERROR',
      'HttpPacProviderAdapter requiere encryptedApiKey o plainApiKey configurado',
      500,
    );
  }

  private async validateTargetUrl(path: string): Promise<URL> {
    const rawUrl = `${this.endpointUrl}${path}`;
    if (this.allowInsecureHttpInTests) {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new TaxBillingDomainError('FISCAL_CONFIG_ERROR', `Protocolo PAC inválido: ${parsed.protocol}`, 400);
      }
      return parsed;
    }

    return assertSafeExternalUrl(rawUrl, {
      allowedProtocols: ['https:'],
      ...(this.allowedHosts ? { allowedHosts: this.allowedHosts } : {}),
    });
  }

  public async stampDocument(request: PacStampRequest): Promise<PacStampResponse> {
    const url = await this.validateTargetUrl('/cfdi40/stamp');
    const apiKey = this.resolveApiKey();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const res = await this.fetchFn(url.toString(), {
        method: 'POST',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'Idempotency-Key': request.idempotencyKey,
          'x-correlation-id': request.correlationId,
        },
        body: JSON.stringify({
          invoiceId: request.invoiceId,
          orderId: request.orderId,
          orderNumber: request.orderNumber,
          documentType: request.documentType,
          series: request.invoiceSeries,
          folio: request.invoiceFolio,
          emitterRfc: request.emitterRfc,
          receiverTaxId: request.receiverTaxId,
          xmlPayload: request.xmlPayload,
          cadenaOriginal: request.cadenaOriginal,
          totalCents: request.totalCents,
          currency: request.currency,
        }),
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new TaxBillingDomainError(
          'FISCAL_PAC_UNAVAILABLE',
          `PAC respondió HTTP ${res.status} al timbrar factura ${request.invoiceSeries}-${request.invoiceFolio}`,
          503,
          { status: res.status, bodyPreview: errBody.slice(0, 200) },
          request.correlationId,
        );
      }

      const rawJson: unknown = await res.json();
      const parsed = PacStampApiResponseSchema.safeParse(rawJson);
      if (!parsed.success) {
        throw new TaxBillingDomainError(
          'FISCAL_PAC_UNAVAILABLE',
          'Respuesta inválida del proveedor PAC al timbrar CFDI',
          503,
          { issues: parsed.error.issues },
          request.correlationId,
        );
      }

      return {
        pacProvider: this.providerName,
        ...parsed.data,
      };
    } catch (err) {
      if (err instanceof TaxBillingDomainError) throw err;
      throw new TaxBillingDomainError(
        'FISCAL_PAC_UNAVAILABLE',
        `Error de red/timeout comunicando con PAC: ${err instanceof Error ? err.message : 'unknown'}`,
        503,
        undefined,
        request.correlationId,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  public async cancelDocument(request: PacCancelRequest): Promise<PacCancelResponse> {
    const url = await this.validateTargetUrl('/cfdi40/cancel');
    const apiKey = this.resolveApiKey();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const res = await this.fetchFn(url.toString(), {
        method: 'POST',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'x-correlation-id': request.correlationId,
        },
        body: JSON.stringify({
          fiscalUuid: request.fiscalUuid,
          emitterRfc: request.emitterRfc,
          receiverTaxId: request.receiverTaxId,
          totalCents: request.totalCents,
          motive: request.motive,
          replacementFiscalUuid: request.replacementFiscalUuid ?? null,
        }),
      });

      if (!res.ok) {
        throw new TaxBillingDomainError(
          'FISCAL_PAC_UNAVAILABLE',
          `PAC respondió HTTP ${res.status} al cancelar UUID ${request.fiscalUuid}`,
          503,
          { status: res.status },
          request.correlationId,
        );
      }

      const rawJson: unknown = await res.json();
      const parsed = PacCancelApiResponseSchema.safeParse(rawJson);
      if (!parsed.success) {
        throw new TaxBillingDomainError(
          'FISCAL_PAC_UNAVAILABLE',
          'Respuesta inválida del PAC al cancelar CFDI',
          503,
          { issues: parsed.error.issues },
          request.correlationId,
        );
      }

      return {
        pacProvider: this.providerName,
        ...parsed.data,
      };
    } catch (err) {
      if (err instanceof TaxBillingDomainError) throw err;
      throw new TaxBillingDomainError(
        'FISCAL_PAC_UNAVAILABLE',
        `Error cancelando CFDI con PAC: ${err instanceof Error ? err.message : 'unknown'}`,
        503,
        undefined,
        request.correlationId,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
