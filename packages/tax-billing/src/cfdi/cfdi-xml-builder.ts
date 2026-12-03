import { createHash } from 'node:crypto';
import type {
  FiscalDocumentType,
  SatFormaPago,
  SatMetodoPago,
  SatUsoCfdi,
  TaxableLineResult,
} from '../contracts/index.js';

function formatCentsAsDecimal(cents: number): string {
  const whole = Math.floor(cents / 100);
  const frac = Math.abs(cents % 100);
  return `${whole}.${String(frac).padStart(2, '0')}`;
}

function formatUnitValuePesos(subtotalExTaxCents: number, quantity: number): string {
  if (quantity <= 1 || subtotalExTaxCents % quantity === 0) {
    return formatCentsAsDecimal(Math.floor(subtotalExTaxCents / Math.max(1, quantity)));
  }
  // 4 decimales en pesos (centésimas de centavo) usando BigInt puro sin float
  const scaled10k = (BigInt(subtotalExTaxCents) * 100n + BigInt(quantity) / 2n) / BigInt(quantity);
  const whole = scaled10k / 10_000n;
  const frac = scaled10k % 10_000n;
  return `${whole.toString()}.${frac.toString().padStart(4, '0')}`;
}

function escapeXmlAttr(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function formatSatTasaOCuota(taxRateBps: number): string {
  // 1600 bps -> 0.160000, 800 bps -> 0.080000, 725 bps -> 0.072500
  const scaled = (taxRateBps / 10_000).toFixed(6);
  return scaled;
}

export interface CfdiXmlBuildInput {
  documentType: FiscalDocumentType;
  invoiceSeries: string;
  invoiceFolio: number;
  issuedAtIso: string;
  paymentFormSat: SatFormaPago;
  paymentMethodSat: SatMetodoPago;
  currency: 'MXN' | 'USD';
  exchangeRateMicros: number;
  exportacionCode: '01' | '02';
  emitter: {
    rfc: string;
    legalName: string;
    taxRegime: string;
    postalCode: string;
    satCertNumber: string;
  };
  receiver: {
    taxId: string;
    legalName: string;
    taxRegime: string;
    postalCode: string;
    usoCfdi: SatUsoCfdi;
  };
  lines: TaxableLineResult[];
  subtotalExTaxCents: number;
  taxTotalCents: number;
  grandTotalCents: number;
  jurisdictionCode: string;
}

export interface CfdiXmlBuildOutput {
  unsignedXml: string;
  cadenaOriginal: string;
  preStampHash: string;
}

export function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Construye XML canónico CFDI 4.0 (Anexo 20 SAT) o Comprobante Fiscal Internacional
 * con desglose por concepto (`HARDWARE` H87 vs `LABOR` E48 vs `SHIPPING` E48)
 * e importes exactos derivados de centavos enteros (`R-ARCH-01`, `R-REP-04`).
 */
export function buildFiscalDocumentXml(input: CfdiXmlBuildInput): CfdiXmlBuildOutput {
  const fechaLocalSat = input.issuedAtIso.slice(0, 19);
  const subTotalDec = formatCentsAsDecimal(input.subtotalExTaxCents);
  const totalDec = formatCentsAsDecimal(input.grandTotalCents);
  const tipoComprobante = input.documentType === 'CFDI_4_0_EGRESO' ? 'E' : 'I';

  const taxGroups = new Map<string, { tasa: string; baseCents: number; taxCents: number }>();

  const conceptosXml = input.lines
    .map((line) => {
      const valorUnitarioDec = formatUnitValuePesos(line.subtotalExTaxCents, line.quantity);
      const importeDec = formatCentsAsDecimal(line.subtotalExTaxCents);
      const baseDec = importeDec;
      const taxDec = formatCentsAsDecimal(line.taxCents);
      const tasa = formatSatTasaOCuota(line.taxRateBps);

      if (line.satTaxObject === '02') {
        const key = tasa;
        const current = taxGroups.get(key) ?? { tasa, baseCents: 0, taxCents: 0 };
        current.baseCents += line.subtotalExTaxCents;
        current.taxCents += line.taxCents;
        taxGroups.set(key, current);
      }

      const impuestosConcepto =
        line.satTaxObject === '02'
          ? `\n        <cfdi:Impuestos>\n          <cfdi:Traslados>\n            <cfdi:Traslado Base="${baseDec}" Impuesto="002" TipoFactor="Tasa" TasaOCuota="${tasa}" Importe="${taxDec}" />\n          </cfdi:Traslados>\n        </cfdi:Impuestos>`
          : '';

      return `      <cfdi:Concepto ClaveProdServ="${escapeXmlAttr(line.satProdServCode)}" NoIdentificacion="${escapeXmlAttr(line.mpn ?? line.productId ?? line.lineId)}" Cantidad="${line.quantity}" ClaveUnidad="${escapeXmlAttr(line.satUnitCode)}" Descripcion="${escapeXmlAttr(line.description)}" ValorUnitario="${valorUnitarioDec}" Importe="${importeDec}" ObjetoImp="${line.satTaxObject}">${impuestosConcepto}\n      </cfdi:Concepto>`;
    })
    .join('\n');

  const trasladosGlobalXml = Array.from(taxGroups.values())
    .map(
      (grp) =>
        `        <cfdi:Traslado Base="${formatCentsAsDecimal(grp.baseCents)}" Impuesto="002" TipoFactor="Tasa" TasaOCuota="${grp.tasa}" Importe="${formatCentsAsDecimal(grp.taxCents)}" />`,
    )
    .join('\n');

  const impuestosGlobalXml =
    taxGroups.size > 0
      ? `\n  <cfdi:Impuestos TotalImpuestosTrasladados="${formatCentsAsDecimal(input.taxTotalCents)}">\n    <cfdi:Traslados>\n${trasladosGlobalXml}\n    </cfdi:Traslados>\n  </cfdi:Impuestos>`
      : '';

  const tipoCambioAttr =
    input.currency === 'USD'
      ? ` TipoCambio="${(input.exchangeRateMicros / 1_000_000).toFixed(4)}"`
      : '';

  const unsignedXml = `<?xml version="1.0" encoding="UTF-8"?>
<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.sat.gob.mx/cfd/4 http://www.sat.gob.mx/sitio_internet/cfd/4/cfdv40.xsd" Version="4.0" Serie="${escapeXmlAttr(input.invoiceSeries)}" Folio="${input.invoiceFolio}" Fecha="${fechaLocalSat}" FormaPago="${input.paymentFormSat}" NoCertificado="${escapeXmlAttr(input.emitter.satCertNumber)}" SubTotal="${subTotalDec}" Moneda="${input.currency}"${tipoCambioAttr} Total="${totalDec}" TipoDeComprobante="${tipoComprobante}" Exportacion="${input.exportacionCode}" MetodoPago="${input.paymentMethodSat}" LugarExpedicion="${escapeXmlAttr(input.emitter.postalCode)}" JurisdiccionFiscal="${escapeXmlAttr(input.jurisdictionCode)}">
  <cfdi:Emisor Rfc="${escapeXmlAttr(input.emitter.rfc)}" Nombre="${escapeXmlAttr(input.emitter.legalName)}" RegimenFiscal="${escapeXmlAttr(input.emitter.taxRegime)}" />
  <cfdi:Receptor Rfc="${escapeXmlAttr(input.receiver.taxId)}" Nombre="${escapeXmlAttr(input.receiver.legalName)}" DomicilioFiscalReceptor="${escapeXmlAttr(input.receiver.postalCode)}" RegimenFiscalReceptor="${escapeXmlAttr(input.receiver.taxRegime)}" UsoCFDI="${escapeXmlAttr(input.receiver.usoCfdi)}" />
  <cfdi:Conceptos>
${conceptosXml}
  </cfdi:Conceptos>${impuestosGlobalXml}
  <!--TIMBRE_FISCAL_DIGITAL_PLACEHOLDER-->
</cfdi:Comprobante>`;

  const cadenaParts = [
    '4.0',
    input.invoiceSeries,
    String(input.invoiceFolio),
    fechaLocalSat,
    input.paymentFormSat,
    input.emitter.satCertNumber,
    subTotalDec,
    input.currency,
    totalDec,
    tipoComprobante,
    input.exportacionCode,
    input.paymentMethodSat,
    input.emitter.postalCode,
    input.emitter.rfc,
    input.emitter.taxRegime,
    input.receiver.taxId,
    input.receiver.postalCode,
    input.receiver.taxRegime,
    input.receiver.usoCfdi,
    ...input.lines.map(
      (l) =>
        `${l.satProdServCode}|${l.quantity}|${l.satUnitCode}|${formatCentsAsDecimal(l.subtotalExTaxCents)}|${formatCentsAsDecimal(l.taxCents)}`,
    ),
  ];

  const cadenaOriginal = `||${cadenaParts.join('|')}||`;
  return {
    unsignedXml,
    cadenaOriginal,
    preStampHash: sha256Hex(`${cadenaOriginal}:${unsignedXml}`),
  };
}

export function injectTimbreFiscalDigitalIntoXml(
  unsignedXml: string,
  timbre: {
    fiscalUuid: string;
    satStampDateIso: string;
    satCertNumber: string;
    digitalSeal: string;
    rfcProvCertif?: string;
  },
): string {
  const fechaTimbrado = timbre.satStampDateIso.slice(0, 19);
  const tfdBlock = `  <cfdi:Complemento>\n    <tfd:TimbreFiscalDigital xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital" Version="1.1" UUID="${escapeXmlAttr(timbre.fiscalUuid)}" FechaTimbrado="${fechaTimbrado}" RfcProvCertif="${escapeXmlAttr(timbre.rfcProvCertif ?? 'SPR190613I52')}" SelloCFD="${escapeXmlAttr(timbre.digitalSeal)}" NoCertificadoSAT="${escapeXmlAttr(timbre.satCertNumber)}" SelloSAT="${escapeXmlAttr(timbre.digitalSeal)}" />\n  </cfdi:Complemento>`;

  if (unsignedXml.includes('<!--TIMBRE_FISCAL_DIGITAL_PLACEHOLDER-->')) {
    return unsignedXml.replace('  <!--TIMBRE_FISCAL_DIGITAL_PLACEHOLDER-->', tfdBlock);
  }
  return unsignedXml.replace('</cfdi:Comprobante>', `${tfdBlock}\n</cfdi:Comprobante>`);
}
