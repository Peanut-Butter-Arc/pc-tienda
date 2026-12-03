import type { MoneyCents } from '../contracts/money.js';
import type { ShippingLabelRequest, ShippingLabelResult } from '../contracts/types.js';

/**
 * Puerto para paqueterías (Skydropx / Envía / Estafeta / FedEx) para generar guías
 * que luego se adjuntan en CT mediante `POST /pedido/guias`.
 */
export interface ShippingCarrierAdapter {
  readonly providerName: string;

  quoteShippingRate(input: {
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
  }>;

  createShippingLabel(request: ShippingLabelRequest): Promise<ShippingLabelResult>;
}
