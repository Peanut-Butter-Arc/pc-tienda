import dns from 'node:dns/promises';
import net from 'node:net';
import { SsrfBlockedError, type MoneyCents } from '../contracts/index.js';
import type {
  AddressDTO,
  FulfillmentOrderRecord,
  FulfillmentStatus,
  MasterProductRecord,
  NormalizedSupplierOffer,
  PlannedFulfillmentItem,
} from '../contracts/types.js';

/**
 * Puerto de Caché y Lock Distribuido (implementado en producción sobre Redis / Upstash por Equipo 3/5).
 */
export interface DistributedCachePort {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
  /**
   * Adquiere lock single-flight; devuelve token de lock si tuvo éxito, null si ya está tomado.
   */
  acquireLock(key: string, ttlMs: number): Promise<string | null>;
  releaseLock(key: string, lockToken: string): Promise<void>;
}

/**
 * R-SEC-07: Puerto de sanitización HTML anti-XSS para descripciones de proveedores.
 */
export interface HtmlSanitizerPort {
  sanitizeSupplierHtml(dirtyHtml: string): string;
}

const ALLOWED_HTML_TAGS = new Set([
  'p',
  'br',
  'b',
  'strong',
  'i',
  'em',
  'u',
  'ul',
  'ol',
  'li',
  'h3',
  'h4',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'span',
]);

export class DefaultStrictHtmlSanitizer implements HtmlSanitizerPort {
  public sanitizeSupplierHtml(dirtyHtml: string): string {
    if (!dirtyHtml) return '';

    // Elimina bloques completos peligrosos primero (script, style, iframe, object, embed, svg)
    let cleaned = dirtyHtml.replace(
      /<\s*(script|style|iframe|object|embed|svg|math|form|meta|link)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,
      '',
    );
    cleaned = cleaned.replace(
      /<\s*(script|style|iframe|object|embed|svg|math|form|meta|link)\b[^>]*\/?>/gi,
      '',
    );

    // Filtra cualquier etiqueta restante dejando solo whitelist sin atributos peligrosos
    cleaned = cleaned.replace(/<\/?([a-zA-Z0-9]+)(?:\s+[^>]*)?>/g, (fullMatch, rawTag: string) => {
      const tag = rawTag.toLowerCase();
      if (!ALLOWED_HTML_TAGS.has(tag)) {
        return '';
      }
      const isClosing = fullMatch.startsWith('</');
      if (isClosing) {
        return `</${tag}>`;
      }
      return tag === 'br' ? '<br>' : `<${tag}>`;
    });

    return cleaned.trim();
  }
}

/**
 * R-SEC-07: Puerto de validación anti-SSRF antes de descargar imágenes o feeds externos.
 */
export interface UrlSecurityGuardPort {
  assertSafeExternalUrl(rawUrl: string): Promise<URL>;
}

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return 0;
  }
  const [a = 0, b = 0, c = 0, d = 0] = parts;
  return (((a << 24) >>> 0) + ((b << 16) >>> 0) + ((c << 8) >>> 0) + d) >>> 0;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const num = ipv4ToInt(ip);
    const inRange = (cidrStart: string, prefix: number): boolean => {
      const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
      return (num & mask) === (ipv4ToInt(cidrStart) & mask);
    };
    return (
      inRange('0.0.0.0', 8) ||
      inRange('10.0.0.0', 8) ||
      inRange('100.64.0.0', 10) ||
      inRange('127.0.0.0', 8) ||
      inRange('169.254.0.0', 16) ||
      inRange('172.16.0.0', 12) ||
      inRange('192.0.0.0', 24) ||
      inRange('192.168.0.0', 16) ||
      inRange('198.18.0.0', 15) ||
      inRange('224.0.0.0', 4) ||
      inRange('240.0.0.0', 4)
    );
  }

  if (net.isIPv6(ip)) {
    const normalized = ip.toLowerCase();
    if (normalized === '::1' || normalized === '::') return true;
    if (normalized.startsWith('::ffff:')) {
      return isPrivateOrReservedIp(normalized.slice('::ffff:'.length));
    }
    // fc00::/7 (ULA) y fe80::/10 (link-local)
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
    if (
      normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') ||
      normalized.startsWith('fea') ||
      normalized.startsWith('feb')
    ) {
      return true;
    }
    return false;
  }

  return true;
}

export class DefaultSsrfUrlGuard implements UrlSecurityGuardPort {
  private readonly allowHttpInTests: boolean;
  private readonly resolver: (hostname: string) => Promise<Array<{ address: string; family: number }>>;

  constructor(options?: {
    allowHttpInTests?: boolean | undefined;
    resolver?: ((hostname: string) => Promise<Array<{ address: string; family: number }>>) | undefined;
  }) {
    this.allowHttpInTests = options?.allowHttpInTests ?? false;
    this.resolver =
      options?.resolver ??
      ((hostname: string) => dns.lookup(hostname, { all: true, verbatim: true }));
  }

  public async assertSafeExternalUrl(rawUrl: string): Promise<URL> {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new SsrfBlockedError(`URL externa malformada: ${rawUrl}`);
    }

    const allowedProtocols = this.allowHttpInTests ? ['https:', 'http:'] : ['https:'];
    if (!allowedProtocols.includes(parsed.protocol)) {
      throw new SsrfBlockedError(`Protocolo prohibido para recurso externo: ${parsed.protocol}`, {
        url: rawUrl,
      });
    }

    if (parsed.username || parsed.password) {
      throw new SsrfBlockedError('Credenciales embebidas en URL externa no permitidas');
    }

    const hostname = parsed.hostname.toLowerCase();
    if (
      hostname === 'localhost' ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal') ||
      hostname === 'metadata.google.internal'
    ) {
      throw new SsrfBlockedError(`Hostname interno bloqueado por anti-SSRF: ${hostname}`);
    }

    if (net.isIP(hostname) !== 0) {
      if (isPrivateOrReservedIp(hostname)) {
        throw new SsrfBlockedError(`IP privada o reservada bloqueada: ${hostname}`);
      }
      return parsed;
    }

    const resolved = await this.resolver(hostname);
    if (resolved.length === 0) {
      throw new SsrfBlockedError(`No se pudo resolver DNS para ${hostname}`);
    }
    for (const entry of resolved) {
      if (isPrivateOrReservedIp(entry.address)) {
        throw new SsrfBlockedError(
          `Resolución DNS de ${hostname} apunta a IP privada/reservada (${entry.address})`,
        );
      }
    }
    return parsed;
  }
}

export interface SupplierProfile {
  supplierId: string;
  priorityRank: number;
  slaScore: number; // 0..100
  rmaRiskBps: number; // ej. 150 = 1.5%
  estimatedShippingCents: MoneyCents;
  isActive: boolean;
}

export interface DropshipCatalogRepository {
  findMasterProductByIdentifiers(query: {
    mpn: string;
    brandNormalized: string;
    upc?: string | null | undefined;
    ean?: string | null | undefined;
  }): Promise<MasterProductRecord | null>;
  getMasterProductById(masterProductId: string): Promise<MasterProductRecord | null>;
  getLocalAvailableQuantity(masterProductId: string): Promise<number>;
  getLocalUnitCostCents(masterProductId: string): Promise<MoneyCents | null>;
  listOffersForProduct(masterProductId: string): Promise<NormalizedSupplierOffer[]>;
  getOfferBySupplierAndMasterProduct(
    supplierId: string,
    masterProductId: string,
  ): Promise<NormalizedSupplierOffer | null>;
  listActiveSuppliers(): Promise<SupplierProfile[]>;
  upsertNormalizedOffers(offers: NormalizedSupplierOffer[]): Promise<{
    changedOffers: Array<{
      masterProductId: string;
      supplierId: string;
      isSellable: boolean;
      retailPriceCents: MoneyCents;
      publishableStock: number;
    }>;
  }>;
  saveProductVolumetryAndBarcodes(input: {
    supplierId: string;
    supplierSku: string;
    weightKg: number;
    lengthCm: number;
    heightCm: number;
    widthCm: number;
    upc: string | null;
    ean: string | null;
  }): Promise<void>;
  saveExchangeRate(pair: string, rate: number, updatedAtIso: string): Promise<void>;
}

export interface PurchaseAttemptRecord {
  idempotencyKey: string;
  fulfillmentOrderId: string;
  supplierId: string;
  status: 'IN_FLIGHT' | 'ACCEPTED' | 'FAILED_RETRYABLE' | 'FAILED_TERMINAL';
  supplierOrderId?: string | null | undefined;
  errorMessage?: string | null | undefined;
}

export interface FulfillmentRepository {
  getFulfillmentOrderById(fulfillmentOrderId: string): Promise<FulfillmentOrderRecord | null>;
  listActiveSupplierShipments(limit: number): Promise<FulfillmentOrderRecord[]>;
  /**
   * R-OPS-01: Garantiza idempotencia antes de llamar al mayorista.
   * Devuelve `{ acquired: true }` si es el primer intento o reintento habilitado,
   * o `{ acquired: false, existing }` si ya fue procesado o está en curso.
   */
  acquirePurchaseAttempt(input: {
    idempotencyKey: string;
    fulfillmentOrderId: string;
    supplierId: string;
  }): Promise<{ acquired: boolean; existing?: PurchaseAttemptRecord | undefined }>;
  completePurchaseAttempt(input: {
    idempotencyKey: string;
    status: PurchaseAttemptRecord['status'];
    supplierOrderId?: string | null | undefined;
    errorMessage?: string | null | undefined;
  }): Promise<void>;
  markSupplierAccepted(input: {
    fulfillmentOrderId: string;
    supplierId: string;
    warehouseCode: string;
    supplierOrderId: string;
    exchangeRateUsed: number | null;
    frozenItems: PlannedFulfillmentItem[];
  }): Promise<void>;
  updateFulfillmentState(input: {
    fulfillmentOrderId: string;
    status: FulfillmentStatus;
    supplierId?: string | null | undefined;
    warehouseCode?: string | null | undefined;
    incrementAttempt?: boolean | undefined;
    trackingNumber?: string | null | undefined;
    carrierName?: string | null | undefined;
    cfdiUuid?: string | null | undefined;
  }): Promise<void>;
  recordSupplierSerials(input: {
    fulfillmentOrderId: string;
    invoiceNumber: string;
    items: Array<{ supplierSku: string; series: string[] }>;
  }): Promise<number>;
}

export interface PaymentRefundPort {
  captureAuthorizedOrderIfNeeded(orderId: string, correlationId: string): Promise<void>;
  issuePartialFulfillmentRefund(input: {
    fulfillmentOrderId: string;
    reason: 'SUPPLIER_OUT_OF_STOCK' | 'SUPPLIER_REJECTED' | 'CIRCUIT_OPEN';
    actorId: string;
    correlationId: string;
  }): Promise<{
    refundId: string;
    refundedCents: MoneyCents;
  }>;
}

export interface OutboxPublisherPort {
  publishEvent(event: {
    topic:
      | 'FULFILLMENT_RETRY_DISPATCH'
      | 'SUBORDER_FAILED_REFUND'
      | 'FULFILLMENT_DISPATCHED'
      | 'REPAIR_PARTS_ARRIVED'
      | 'SUPPLIER_CIRCUIT_OPENED';
    payload: Record<string, unknown>;
    correlationId: string;
    delaySeconds?: number | undefined;
  }): Promise<void>;
}

export interface RealtimeSignalPort {
  emitCoalescedCatalogAvailabilityChanges(
    events: Array<{
      masterProductId: string;
      availabilityStatus: 'IN_STOCK' | 'OUT_OF_STOCK';
      displayPriceCents: MoneyCents;
    }>,
  ): Promise<void>;
  emitFulfillmentStatusChange(input: {
    orderId: string;
    fulfillmentOrderId: string;
    status: FulfillmentStatus;
    trackingNumber?: string | null | undefined;
    linkedRepairTicketId?: string | null | undefined;
  }): Promise<void>;
}

export interface KillSwitchPort {
  isDropshippingEnabled(): Promise<boolean>;
  isSupplierEnabled(supplierId: string): Promise<boolean>;
  isCategoryEnabled(category: string): Promise<boolean>;
}

export interface ScopedLoggerPort {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
  debug(message: string, meta?: Record<string, unknown>): void;
}

export interface DropshippingBusinessConfig {
  storeBaseZip: string;
  preferredCtWarehouse: string;
  defaultStockBuffer: number;
  highRiskStockBuffer: number;
  minMarginBps: number;
  targetMarginBps: number;
  rmaReserveBps: number;
  paymentFeeBps: number;
  paymentFixedFeeCents: MoneyCents;
  taxBps: number;
  fxSpreadBps: number;
  liveCheckMaxAgeMinutes: number;
  liveCheckTimeoutMs: number;
  circuitErrorThresholdBps: number;
  circuitWindowMinutes: number;
  circuitCooldownSeconds: number;
  maxDispatchAttempts: number;
}

export type ShippingAddressForStore = AddressDTO;
