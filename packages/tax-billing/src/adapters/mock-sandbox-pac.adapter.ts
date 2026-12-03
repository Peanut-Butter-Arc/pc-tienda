import { createHash } from 'node:crypto';
import { injectTimbreFiscalDigitalIntoXml } from '../cfdi/cfdi-xml-builder.js';
import type {
  PacCancelRequest,
  PacCancelResponse,
  PacProviderAdapterPort,
  PacStampRequest,
  PacStampResponse,
} from '../ports/tax-billing-ports.js';

function deterministicUuidFromSeed(seed: string): string {
  const digest = createHash('sha256').update(seed, 'utf8').digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`.toUpperCase();
}

/**
 * Adaptador PAC determinista para Sandbox y CI.
 * Produce Timbre Fiscal Digital (TFD) RFC 4122 UUID, sello SHA-256 base64 y XML CFDI 4.0 válido.
 */
export class MockSandboxPacAdapter implements PacProviderAdapterPort {
  public readonly providerName = 'mock_sandbox_pac';
  public readonly stampedRequests: PacStampRequest[] = [];
  public readonly cancelledRequests: PacCancelRequest[] = [];

  constructor(private readonly satCertNumber = '00001000000705123456') {}

  public async stampDocument(request: PacStampRequest): Promise<PacStampResponse> {
    this.stampedRequests.push(request);

    const fiscalUuid = deterministicUuidFromSeed(
      `pac-stamp:${request.idempotencyKey}:${request.invoiceSeries}:${request.invoiceFolio}`,
    );
    const digitalSeal = createHash('sha256')
      .update(`${fiscalUuid}|${request.cadenaOriginal}`, 'utf8')
      .digest('base64');

    const stampedXml = injectTimbreFiscalDigitalIntoXml(request.xmlPayload, {
      fiscalUuid,
      satStampDateIso: request.issuedAtIso,
      satCertNumber: this.satCertNumber,
      digitalSeal,
    });

    return {
      pacProvider: this.providerName,
      fiscalUuid,
      satCertNumber: this.satCertNumber,
      digitalSeal,
      satStampDateIso: request.issuedAtIso,
      stampedXml,
    };
  }

  public async cancelDocument(request: PacCancelRequest): Promise<PacCancelResponse> {
    this.cancelledRequests.push(request);
    const cancelledAtIso = new Date().toISOString();
    const cancellationAckXml = `<?xml version="1.0" encoding="UTF-8"?>
<AcuseCancelacionSAT UUID="${request.fiscalUuid}" Emisor="${request.emitterRfc}" Receptor="${request.receiverTaxId}" Motivo="${request.motive}" FolioSustitucion="${request.replacementFiscalUuid ?? ''}" Fecha="${cancelledAtIso}" Estatus="Cancelado" />`;

    return {
      pacProvider: this.providerName,
      fiscalUuid: request.fiscalUuid,
      cancelledAtIso,
      cancellationAckXml,
    };
  }
}
