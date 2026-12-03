import { toMoneyCents, type MoneyCents } from '../contracts/money.js';
import type { ShippingLabelRequest, ShippingLabelResult } from '../contracts/types.js';
import type { ShippingCarrierAdapter } from '../ports/shipping-carrier.interface.js';

/**
 * Simulador determinista de paquetería (Skydropx / Envía / Estafeta / FedEx)
 * para generar guías propias en Base64 listas para `POST /pedido/guias` en CT.
 */
export class MockShippingCarrierAdapter implements ShippingCarrierAdapter {
  public readonly providerName = 'mock-skydropx-carrier';
  private seq = 500000;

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
    const volumetricWeight = (input.lengthCm * input.widthCm * input.heightCm) / 5000;
    const billableKg = Math.max(1, Math.ceil(Math.max(input.weightKg, volumetricWeight)));
    const sameZone = input.originZip.slice(0, 2) === input.destZip.slice(0, 2);
    const baseCents = sameZone ? 12900 : 18500;
    const extraKgCents = Math.max(0, billableKg - 2) * 2500;

    return {
      carrier: sameZone ? 'estafeta' : 'fedex',
      costCents: toMoneyCents(baseCents + extraKgCents, 'MXN'),
      estimatedDays: sameZone ? 2 : 4,
    };
  }

  public async createShippingLabel(request: ShippingLabelRequest): Promise<ShippingLabelResult> {
    this.seq += 1;
    const totalWeight = request.packages.reduce((acc, p) => acc + p.weightKg, 0);
    const firstPkg = request.packages[0] ?? {
      weightKg: 1,
      lengthCm: 30,
      widthCm: 20,
      heightCm: 15,
    };
    const quote = await this.quoteShippingRate({
      originZip: request.originZip,
      destZip: request.destination.postalCode,
      weightKg: totalWeight || firstPkg.weightKg,
      lengthCm: firstPkg.lengthCm,
      widthCm: firstPkg.widthCm,
      heightCm: firstPkg.heightCm,
    });

    const carrier = (
      request.preferredCarrier &&
      ['estafeta', 'fedex', 'dhl', 'paquetexpress'].includes(request.preferredCarrier)
        ? request.preferredCarrier
        : quote.carrier
    ) as ShippingLabelResult['carrier'];

    const trackingNumber = `GUIA-${carrier.toUpperCase()}-${this.seq}`;
    const fakePdfContent = `%PDF-1.4\n% Mock Label for ${request.referenceFolio} / ${trackingNumber}\n%%EOF`;
    const labelPdfBase64 = Buffer.from(fakePdfContent, 'utf8').toString('base64');

    return {
      carrier,
      trackingNumber,
      labelPdfBase64,
      costCents: quote.costCents,
      currency: 'MXN',
    };
  }
}
