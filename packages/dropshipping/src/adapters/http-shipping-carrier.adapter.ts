import {
  DomainError,
  fromDecimalToCents,
  toMoneyCents,
  type MoneyCents,
  type ShippingLabelRequest,
  type ShippingLabelResult,
} from '../contracts/index.js';
import type { ScopedLoggerPort, UrlSecurityGuardPort } from '../ports/runtime-ports.js';
import type { ShippingCarrierAdapter } from '../ports/shipping-carrier.interface.js';
import type { FetchLike } from './ct-online/ct.token-provider.js';
import { MockShippingCarrierAdapter } from './mock-shipping-carrier.adapter.js';

export type CarrierProviderKind = 'skydropx' | 'envia' | 'custom_http';

export interface HttpShippingCarrierConfig {
  providerName?: CarrierProviderKind | undefined;
  apiUrl?: string | undefined;
  apiKey?: string | undefined;
  timeoutMs?: number | undefined;
  allowSandboxFallbackWhenUnconfigured?: boolean | undefined;
}

type CarrierName = ShippingLabelResult['carrier'];

function normalizeCarrierName(raw: string | undefined): CarrierName {
  const normalized = (raw ?? 'estafeta').trim().toLowerCase();
  if (normalized.includes('fedex')) return 'fedex';
  if (normalized.includes('dhl')) return 'dhl';
  if (normalized.includes('paquet')) return 'paquetexpress';
  return 'estafeta';
}

interface GenericQuoteResponse {
  carrier?: string;
  provider?: string;
  cost_cents?: number;
  total_pricing?: number;
  amount?: number;
  estimated_days?: number;
  days?: number;
}

interface GenericLabelResponse {
  carrier?: string;
  tracking_number?: string;
  trackingNumber?: string;
  label_pdf_base64?: string;
  labelPdfBase64?: string;
  label_url?: string;
  labelUrl?: string;
  cost_cents?: number;
  amount?: number;
  currency?: string;
}

/**
 * Adaptador HTTP configurable para paqueterías mexicanas (Skydropx / Envía / API propia)
 * que genera cotizaciones y guías PDF Base64 protegidas por anti-SSRF antes de descargar URLs.
 */
export class HttpShippingCarrierAdapter implements ShippingCarrierAdapter {
  public readonly providerName: string;
  private readonly apiUrl: string | undefined;
  private readonly apiKey: string | undefined;
  private readonly timeoutMs: number;
  private readonly allowSandboxFallback: boolean;
  private readonly fallbackMock = new MockShippingCarrierAdapter();
  private readonly fetcher: FetchLike;

  constructor(
    config: HttpShippingCarrierConfig,
    private readonly urlGuard: UrlSecurityGuardPort,
    private readonly logger?: ScopedLoggerPort | undefined,
    fetcher?: FetchLike,
  ) {
    this.providerName = config.providerName ?? 'skydropx';
    this.apiUrl = config.apiUrl?.replace(/\/+$/, '');
    this.apiKey = config.apiKey;
    this.timeoutMs = config.timeoutMs ?? 8000;
    this.allowSandboxFallback = config.allowSandboxFallbackWhenUnconfigured ?? false;
    this.fetcher = fetcher ?? ((url, init) => fetch(url, init));
  }

  private assertConfigured(): boolean {
    if (this.apiUrl && this.apiKey) {
      return true;
    }
    if (this.allowSandboxFallback) {
      return false;
    }
    throw new DomainError(
      'SUPPLIER_UNAVAILABLE',
      'Faltan CARRIER_API_URL y CARRIER_API_KEY para cotizar o generar guías reales de envío.',
      503,
      { providerName: this.providerName },
    );
  }

  public async quoteShippingRate(input: {
    originZip: string;
    destZip: string;
    weightKg: number;
    lengthCm: number;
    widthCm: number;
    heightCm: number;
  }): Promise<{
    carrier: ShippingLabelResult['carrier'];
    costCents: MoneyCents;
    estimatedDays: number;
  }> {
    if (!this.assertConfigured() || !this.apiUrl || !this.apiKey) {
      return this.fallbackMock.quoteShippingRate(input);
    }

    const endpoint =
      this.providerName === 'envia' ? `${this.apiUrl}/ship/rate/` : `${this.apiUrl}/rates`;

    await this.urlGuard.assertSafeExternalUrl(endpoint);

    const response = await this.fetcher(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        origin: { postal_code: input.originZip, country: 'MX' },
        destination: { postal_code: input.destZip, country: 'MX' },
        parcel: {
          weight: Math.max(0.5, input.weightKg),
          length: Math.max(10, input.lengthCm),
          width: Math.max(10, input.widthCm),
          height: Math.max(10, input.heightCm),
          mass_unit: 'KG',
          distance_unit: 'CM',
        },
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      this.logger?.warn('Carrier quote error', {
        provider: this.providerName,
        status: response.status,
        body: body.slice(0, 300),
      });
      throw new DomainError(
        'SUPPLIER_UNAVAILABLE',
        `Error HTTP ${response.status} al cotizar paquetería ${this.providerName}`,
        502,
      );
    }

    const data = (await response.json()) as GenericQuoteResponse | { rates?: GenericQuoteResponse[] };
    const selected: GenericQuoteResponse = Array.isArray((data as { rates?: GenericQuoteResponse[] }).rates)
      ? ((data as { rates?: GenericQuoteResponse[] }).rates?.[0] ?? {})
      : (data as GenericQuoteResponse);

    const costCents =
      typeof selected.cost_cents === 'number'
        ? toMoneyCents(Math.round(selected.cost_cents), 'MXN')
        : fromDecimalToCents(selected.total_pricing ?? selected.amount ?? 189, 'MXN');

    return {
      carrier: normalizeCarrierName(selected.carrier ?? selected.provider),
      costCents,
      estimatedDays: Math.max(1, Math.round(selected.estimated_days ?? selected.days ?? 3)),
    };
  }

  public async createShippingLabel(request: ShippingLabelRequest): Promise<ShippingLabelResult> {
    if (!this.assertConfigured() || !this.apiUrl || !this.apiKey) {
      return this.fallbackMock.createShippingLabel(request);
    }

    const endpoint =
      this.providerName === 'envia' ? `${this.apiUrl}/ship/generate/` : `${this.apiUrl}/labels`;

    await this.urlGuard.assertSafeExternalUrl(endpoint);

    const response = await this.fetcher(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        reference: request.referenceFolio,
        carrier: request.preferredCarrier ?? 'estafeta',
        origin: {
          postal_code: request.originZip,
          country: 'MX',
        },
        destination: {
          name: request.destination.recipientName,
          street: `${request.destination.street} ${request.destination.exteriorNumber}`,
          neighborhood: request.destination.neighborhood,
          city: request.destination.city,
          state: request.destination.state,
          postal_code: request.destination.postalCode,
          phone: request.destination.phone,
          country: request.destination.countryCode ?? 'MX',
        },
        packages: request.packages,
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new DomainError(
        'SUPPLIER_UNAVAILABLE',
        `Error HTTP ${response.status} al emitir guía en ${this.providerName}: ${body.slice(0, 200)}`,
        502,
      );
    }

    const payload = (await response.json()) as GenericLabelResponse;
    const trackingNumber = payload.tracking_number ?? payload.trackingNumber;
    if (!trackingNumber) {
      throw new DomainError(
        'SUPPLIER_UNAVAILABLE',
        `Respuesta de ${this.providerName} sin tracking_number al crear guía`,
        502,
      );
    }

    let labelPdfBase64 = payload.label_pdf_base64 ?? payload.labelPdfBase64 ?? '';
    const labelUrl = payload.label_url ?? payload.labelUrl;
    if (!labelPdfBase64 && labelUrl) {
      await this.urlGuard.assertSafeExternalUrl(labelUrl);
      const pdfRes = await this.fetcher(labelUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!pdfRes.ok) {
        throw new DomainError(
          'SUPPLIER_UNAVAILABLE',
          `No se pudo descargar el PDF de guía desde ${this.providerName}`,
          502,
        );
      }
      const buffer = Buffer.from(await pdfRes.arrayBuffer());
      labelPdfBase64 = buffer.toString('base64');
    }

    const costCents =
      typeof payload.cost_cents === 'number'
        ? toMoneyCents(Math.round(payload.cost_cents), 'MXN')
        : fromDecimalToCents(payload.amount ?? 189, 'MXN');

    return {
      carrier: normalizeCarrierName(payload.carrier ?? request.preferredCarrier),
      trackingNumber,
      labelPdfBase64,
      costCents,
      currency: payload.currency === 'USD' ? 'USD' : 'MXN',
    };
  }
}
