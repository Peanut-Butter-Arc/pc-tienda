import { lookup } from 'node:dns/promises';
import { isIPv4, isIPv6 } from 'node:net';
import { ExternalAssetFetchError, SsrfBlockedError } from '../contracts/index.js';

export interface DnsLookupRecord {
  address: string;
  family: number;
}

export type DnsLookupFn = (hostname: string) => Promise<DnsLookupRecord[]>;

export interface SafeUrlOptions {
  allowedProtocols?: readonly string[];
  allowedHosts?: readonly string[];
  dnsLookup?: DnsLookupFn;
}

function ipv4ToUint32(ip: string): number {
  const parts = ip.split('.').map(Number);
  return (
    (((parts[0] ?? 0) << 24) |
      ((parts[1] ?? 0) << 16) |
      ((parts[2] ?? 0) << 8) |
      (parts[3] ?? 0)) >>>
    0
  );
}

function inCidr4(ipNum: number, networkIp: string, prefixLen: number): boolean {
  const netNum = ipv4ToUint32(networkIp);
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipNum & mask) === (netNum & mask);
}

export function isPrivateOrReservedIpv4(ip: string): boolean {
  if (!isIPv4(ip)) {
    return true;
  }
  const num = ipv4ToUint32(ip);
  return (
    inCidr4(num, '0.0.0.0', 8) ||
    inCidr4(num, '10.0.0.0', 8) ||
    inCidr4(num, '100.64.0.0', 10) || // CGNAT RFC 6598
    inCidr4(num, '127.0.0.0', 8) || // Loopback
    inCidr4(num, '169.254.0.0', 16) || // Cloud metadata / link-local
    inCidr4(num, '172.16.0.0', 12) || // Private RFC 1918
    inCidr4(num, '192.0.0.0', 24) ||
    inCidr4(num, '192.0.2.0', 24) ||
    inCidr4(num, '192.168.0.0', 16) || // Private RFC 1918
    inCidr4(num, '198.18.0.0', 15) ||
    inCidr4(num, '198.51.100.0', 24) ||
    inCidr4(num, '203.0.113.0', 24) ||
    inCidr4(num, '224.0.0.0', 4) || // Multicast
    inCidr4(num, '240.0.0.0', 4) // Reserved / broadcast
  );
}

function extractMappedIpv4FromIpv6(normalizedIp: string): string | null {
  const lower = normalizedIp.toLowerCase();
  if (lower.startsWith('::ffff:')) {
    const rest = lower.slice('::ffff:'.length);
    if (isIPv4(rest)) {
      return rest;
    }
    const hexParts = rest.split(':');
    if (hexParts.length === 2 && hexParts[0] && hexParts[1]) {
      const high = Number.parseInt(hexParts[0], 16);
      const low = Number.parseInt(hexParts[1], 16);
      if (Number.isFinite(high) && Number.isFinite(low)) {
        return `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`;
      }
    }
  }
  return null;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  if (isIPv4(ip)) {
    return isPrivateOrReservedIpv4(ip);
  }
  if (!isIPv6(ip)) {
    return true;
  }

  const normalized = ip.toLowerCase();
  const mappedV4 = extractMappedIpv4FromIpv6(normalized);
  if (mappedV4) {
    return isPrivateOrReservedIpv4(mappedV4);
  }

  if (normalized === '::' || normalized === '::1') {
    return true;
  }
  // Unique Local Addresses fc00::/7 (fc.. / fd..), link-local fe80::/10, multicast ff00::/8
  if (/^(fc|fd|fe[89ab]|ff)/.test(normalized)) {
    return true;
  }
  return false;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
]);

/**
 * Valida URL y resolución DNS antes de ejecutar fetch hacia activos externos de proveedores (R-SEC-07).
 * Bloquea loopback, IPs privadas RFC1918, metadatos cloud (169.254.169.254), IPv6 local y esquemas peligrosos.
 */
export async function assertSafeExternalUrl(
  rawUrl: string,
  options: SafeUrlOptions = {}
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError(rawUrl, 'URL malformada');
  }

  const allowedProtocols = options.allowedProtocols ?? ['https:', 'http:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new SsrfBlockedError(rawUrl, `Protocolo no permitido: ${parsed.protocol}`);
  }

  if (parsed.username || parsed.password) {
    throw new SsrfBlockedError(rawUrl, 'Prohibidas credenciales embebidas en la URL');
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname) {
    throw new SsrfBlockedError(rawUrl, 'Hostname vacío');
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new SsrfBlockedError(rawUrl, `Hostname interno bloqueado: ${hostname}`);
  }

  if (options.allowedHosts && options.allowedHosts.length > 0) {
    const normalizedAllowlist = options.allowedHosts.map((h) => h.toLowerCase());
    const matchesAllowlist = normalizedAllowlist.some(
      (allowed) => hostname === allowed || hostname.endsWith(`.${allowed}`)
    );
    if (!matchesAllowlist) {
      throw new SsrfBlockedError(rawUrl, `Host ${hostname} fuera de allowlist`);
    }
  }

  // Si el hostname ya es literal IP (IPv4, IPv6 o decimal/hex obfuscada rechazada por URL/isIP)
  if (isIPv4(hostname) || isIPv6(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new SsrfBlockedError(rawUrl, `IP privada o reservada bloqueada: ${hostname}`);
    }
    return parsed;
  }

  const resolveDns: DnsLookupFn =
    options.dnsLookup ?? ((host: string) => lookup(host, { all: true }));

  let records: DnsLookupRecord[];
  try {
    records = await resolveDns(hostname);
  } catch {
    throw new SsrfBlockedError(rawUrl, `Fallo de resolución DNS para ${hostname}`);
  }

  if (records.length === 0) {
    throw new SsrfBlockedError(rawUrl, `DNS sin registros para ${hostname}`);
  }

  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new SsrfBlockedError(
        rawUrl,
        `Resolución DNS apunta a IP privada o reservada (${record.address})`
      );
    }
  }

  return parsed;
}

export interface SafeFetchExternalAssetOptions extends SafeUrlOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  allowedContentTypes?: readonly string[];
  headers?: Record<string, string>;
  fetchFn?: typeof fetch;
}

export interface SafeExternalAssetResult {
  url: URL;
  status: number;
  contentType: string | null;
  bytes: Buffer;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

async function readResponseWithByteLimit(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.body) {
    const arr = await response.arrayBuffer();
    if (arr.byteLength > maxBytes) {
      throw new ExternalAssetFetchError(
        `Activo externo excede el límite permitido de ${maxBytes} bytes`,
        413,
        { receivedBytes: arr.byteLength, maxBytes }
      );
    }
    return Buffer.from(arr);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (value) {
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ExternalAssetFetchError(
          `Activo externo excede el límite permitido de ${maxBytes} bytes`,
          413,
          { receivedBytes: totalBytes, maxBytes }
        );
      }
      chunks.push(value);
    }
  }

  return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}

/**
 * Descarga un activo externo (imagen/feed XML/JSON) validando SSRF en cada salto (R-SEC-07):
 * - Revalida protocolo, allowlist y resolución DNS en cada redirect (`redirect: 'manual'`)
 * - Impone timeout estricto y límite de bytes en streaming para prevenir DoS.
 */
export async function safeFetchExternalAsset(
  rawUrl: string,
  options: SafeFetchExternalAssetOptions = {}
): Promise<SafeExternalAssetResult> {
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? 5_000, 100), 30_000);
  const maxBytes = Math.max(options.maxBytes ?? 5 * 1024 * 1024, 1);
  const maxRedirects = Math.max(options.maxRedirects ?? 3, 0);
  const fetchImpl = options.fetchFn ?? fetch;

  let currentUrl = rawUrl;
  let finalUrl: URL | null = null;
  let response: Response | null = null;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const validatedUrl = await assertSafeExternalUrl(currentUrl, {
      ...(options.allowedProtocols ? { allowedProtocols: options.allowedProtocols } : {}),
      ...(options.allowedHosts ? { allowedHosts: options.allowedHosts } : {}),
      ...(options.dnsLookup ? { dnsLookup: options.dnsLookup } : {}),
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      response = await fetchImpl(validatedUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        ...(options.headers ? { headers: options.headers } : {}),
      });
    } catch (err) {
      throw new ExternalAssetFetchError(
        `Error al descargar activo externo: ${err instanceof Error ? err.message : 'fetch_failed'}`,
        502,
        { url: validatedUrl.toString() }
      );
    } finally {
      clearTimeout(timer);
    }

    if (REDIRECT_STATUSES.has(response.status)) {
      if (hop === maxRedirects) {
        throw new SsrfBlockedError(
          validatedUrl.toString(),
          `Se excedió el límite de ${maxRedirects} redirecciones externas`
        );
      }
      const location = response.headers.get('location');
      if (!location) {
        throw new SsrfBlockedError(
          validatedUrl.toString(),
          'Redirección HTTP sin encabezado Location'
        );
      }
      currentUrl = new URL(location, validatedUrl).toString();
      continue;
    }

    finalUrl = validatedUrl;
    break;
  }

  if (!response || !finalUrl) {
    throw new ExternalAssetFetchError('No se obtuvo respuesta válida del origen externo', 502);
  }

  if (!response.ok) {
    throw new ExternalAssetFetchError(
      `Origen externo respondió con HTTP ${response.status}`,
      502,
      { status: response.status, url: finalUrl.toString() }
    );
  }

  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      throw new ExternalAssetFetchError(
        `Content-Length (${declaredLength}) excede el límite de ${maxBytes} bytes`,
        413,
        { declaredLength, maxBytes }
      );
    }
  }

  const contentType = response.headers.get('content-type');
  if (options.allowedContentTypes && options.allowedContentTypes.length > 0) {
    const normalizedCt = contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
    const allowed = options.allowedContentTypes.some((pattern) => {
      const normalizedPattern = pattern.trim().toLowerCase();
      if (normalizedPattern.endsWith('/*')) {
        return normalizedCt.startsWith(normalizedPattern.slice(0, -1));
      }
      return normalizedCt === normalizedPattern || normalizedCt.startsWith(normalizedPattern);
    });
    if (!allowed) {
      throw new ExternalAssetFetchError(
        `Content-Type no permitido: ${contentType ?? 'desconocido'}`,
        415,
        { contentType, allowedContentTypes: options.allowedContentTypes }
      );
    }
  }

  const bytes = await readResponseWithByteLimit(response, maxBytes);
  return {
    url: finalUrl,
    status: response.status,
    contentType,
    bytes,
  };
}
