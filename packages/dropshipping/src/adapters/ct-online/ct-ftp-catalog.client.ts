import net from 'node:net';
import { z } from 'zod';
import { DomainError, SupplierIntegrationError } from '../../contracts/errors.js';

export const CtFtpConfigSchema = z.object({
  CT_FTP_HOST: z.string().min(1, 'CT_FTP_HOST es obligatorio'),
  CT_FTP_PORT: z.coerce.number().int().positive().max(65535).default(21),
  CT_FTP_USER: z.string().min(1, 'CT_FTP_USER es obligatorio'),
  CT_FTP_PASSWORD: z.string().min(1, 'CT_FTP_PASSWORD es obligatorio'),
  CT_FTP_DIRECTORY: z.string().default('catalogo_xml'),
  CT_FTP_FILENAME: z.string().default('productos.json'),
  CT_FTP_TIMEOUT_MS: z.coerce.number().int().positive().default(45_000),
});
export type CtFtpConfig = z.infer<typeof CtFtpConfigSchema>;

export function loadCtFtpConfig(
  env: Record<string, string | undefined> = process.env,
): CtFtpConfig {
  const parsed = CtFtpConfigSchema.safeParse({
    CT_FTP_HOST: env.CT_FTP_HOST,
    CT_FTP_PORT: env.CT_FTP_PORT || undefined,
    CT_FTP_USER: env.CT_FTP_USER,
    CT_FTP_PASSWORD: env.CT_FTP_PASSWORD,
    CT_FTP_DIRECTORY: env.CT_FTP_DIRECTORY || undefined,
    CT_FTP_FILENAME: env.CT_FTP_FILENAME || undefined,
    CT_FTP_TIMEOUT_MS: env.CT_FTP_TIMEOUT_MS || undefined,
  });

  if (!parsed.success) {
    throw new DomainError(
      'CT_FTP_CONFIG_INVALID',
      `Configuración FTP de CT inválida: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
      500,
    );
  }
  return parsed.data;
}

export const CtFtpSpecEntrySchema = z.object({
  tipo: z.string(),
  valor: z.union([z.string(), z.number()]).transform((v) => String(v)),
});

export const CtFtpPromoEntrySchema = z.object({
  tipo: z.string(),
  promocion: z.coerce.number(),
  vigencia: z
    .object({
      inicio: z.string().optional(),
      fin: z.string().optional(),
    })
    .optional(),
});

export const CtFtpProductSchema = z.object({
  idProducto: z.coerce.number().int(),
  clave: z.string().min(1),
  numParte: z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((v) => (v === null || v === undefined ? '' : String(v))),
  nombre: z.string().min(1),
  modelo: z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((v) => (v === null || v === undefined ? '' : String(v))),
  marca: z
    .union([z.string(), z.null()])
    .optional()
    .transform((v) => (v ? v.trim() : 'GENÉRICO')),
  categoria: z
    .union([z.string(), z.null()])
    .optional()
    .transform((v) => (v ? v.trim() : 'General')),
  subcategoria: z
    .union([z.string(), z.null()])
    .optional()
    .transform((v) => (v ? v.trim() : 'General')),
  descripcion_corta: z
    .union([z.string(), z.null()])
    .optional()
    .transform((v) => (v ? v.trim() : '')),
  ean: z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((v) => (v === null || v === undefined ? '' : String(v).trim())),
  upc: z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((v) => (v === null || v === undefined ? '' : String(v).trim())),
  activo: z.coerce.number().optional().default(1),
  protegido: z.coerce.number().optional().default(0),
  existencia: z.record(z.string(), z.coerce.number().int().nonnegative()).default({}),
  moneda: z.enum(['USD', 'MXN']).default('MXN'),
  tipoCambio: z.coerce.number().positive().default(1),
  especificaciones: z
    .array(CtFtpSpecEntrySchema)
    .nullable()
    .optional()
    .transform((v) => v ?? []),
  promociones: z
    .array(CtFtpPromoEntrySchema)
    .nullable()
    .optional()
    .transform((v) => v ?? []),
  imagen: z
    .string()
    .nullable()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : null)),
  precio: z.coerce.number().nonnegative(),
});
export type CtFtpProduct = z.infer<typeof CtFtpProductSchema>;

interface FtpReply {
  code: number;
  text: string;
}

class PassiveFtpSession {
  private socket: net.Socket | null = null;
  private buffer = '';
  private pending: Array<{
    resolve: (reply: FtpReply) => void;
    reject: (err: Error) => void;
  }> = [];

  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly timeoutMs: number,
  ) {}

  public async connect(): Promise<FtpReply> {
    return new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: this.host, port: this.port });
      this.socket = sock;
      sock.setTimeout(this.timeoutMs);
      sock.on('timeout', () => {
        const err = new Error(`Timeout conectando a FTP ${this.host}:${this.port}`);
        this.rejectAll(err);
        sock.destroy();
      });
      sock.on('error', (err) => {
        this.rejectAll(err);
      });
      sock.on('data', (chunk) => {
        this.buffer += chunk.toString('utf8');
        this.drainReplies();
      });
      this.pending.push({ resolve, reject });
    });
  }

  private rejectAll(err: Error): void {
    while (this.pending.length > 0) {
      const item = this.pending.shift();
      item?.reject(err);
    }
  }

  private drainReplies(): void {
    while (this.pending.length > 0) {
      const lines = this.buffer.split(/\r\n/);
      let completeIdx = -1;
      for (let i = 0; i < lines.length - 1; i += 1) {
        if (/^\d{3} /.test(lines[i] ?? '')) {
          completeIdx = i;
          break;
        }
      }
      if (completeIdx === -1) break;
      const replyLines = lines.slice(0, completeIdx + 1);
      this.buffer = lines.slice(completeIdx + 1).join('\r\n');
      const lastLine = replyLines[replyLines.length - 1] ?? '';
      const code = Number.parseInt(lastLine.slice(0, 3), 10);
      const item = this.pending.shift();
      item?.resolve({ code, text: replyLines.join('\n') });
    }
  }

  public async command(line: string): Promise<FtpReply> {
    if (!this.socket || this.socket.destroyed) {
      throw new Error('Conexión FTP cerrada');
    }
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
      this.socket?.write(`${line}\r\n`);
    });
  }

  private waitReply(): Promise<FtpReply> {
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
      this.drainReplies();
    });
  }

  public async downloadBinary(remoteFile: string): Promise<Buffer> {
    const pasv = await this.command('PASV');
    if (pasv.code !== 227) {
      throw new Error(`FTP PASV falló (${pasv.code}): ${pasv.text}`);
    }
    const match = /\((\d+),(\d+),(\d+),(\d+),(\d+),(\d+)\)/.exec(pasv.text);
    if (!match) {
      throw new Error(`No se pudo interpretar respuesta PASV: ${pasv.text}`);
    }

    const dataHost = `${match[1]}.${match[2]}.${match[3]}.${match[4]}`;
    const dataPort = Number.parseInt(match[5] ?? '0', 10) * 256 + Number.parseInt(match[6] ?? '0', 10);
    const dataSock = net.createConnection({ host: dataHost, port: dataPort });
    dataSock.setTimeout(this.timeoutMs);

    const chunks: Buffer[] = [];
    const dataPromise = new Promise<Buffer>((resolve, reject) => {
      dataSock.on('data', (chunk) => chunks.push(chunk));
      dataSock.on('end', () => resolve(Buffer.concat(chunks)));
      dataSock.on('timeout', () => {
        dataSock.destroy();
        reject(new Error(`Timeout descargando ${remoteFile} por FTP`));
      });
      dataSock.on('error', reject);
    });

    const retr = await this.command(`RETR ${remoteFile}`);
    if (retr.code >= 400) {
      dataSock.destroy();
      throw new Error(`FTP RETR ${remoteFile} falló (${retr.code}): ${retr.text}`);
    }

    const buf = await dataPromise;
    await this.waitReply().catch(() => undefined);
    return buf;
  }

  public close(): void {
    try {
      this.socket?.end();
      this.socket?.destroy();
    } catch {
      // Ignorar errores al cerrar socket FTP
    }
  }
}

export class CtFtpCatalogClient {
  constructor(
    private readonly config: CtFtpConfig,
    private readonly customDownloader?: () => Promise<Buffer>,
  ) {}

  public async fetchCatalogProducts(): Promise<CtFtpProduct[]> {
    let rawBuf: Buffer;
    if (this.customDownloader) {
      rawBuf = await this.customDownloader();
    } else {
      rawBuf = await this.downloadFromFtp();
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBuf.toString('utf8'));
    } catch (err) {
      throw new SupplierIntegrationError({
        supplierId: 'ct-online',
        code: 'CT_FTP_JSON_PARSE_ERROR',
        message: `Error parseando ${this.config.CT_FTP_FILENAME} desde FTP CT: ${err instanceof Error ? err.message : String(err)}`,
        retryable: true,
        upstreamStatus: 502,
      });
    }

    if (!Array.isArray(parsedJson)) {
      throw new SupplierIntegrationError({
        supplierId: 'ct-online',
        code: 'CT_FTP_SCHEMA_INVALID',
        message: 'El archivo productos.json del FTP de CT no es un arreglo JSON.',
        retryable: false,
        upstreamStatus: 502,
      });
    }

    const validProducts: CtFtpProduct[] = [];
    for (const row of parsedJson) {
      const checked = CtFtpProductSchema.safeParse(row);
      if (checked.success) {
        validProducts.push(checked.data);
      }
    }

    return validProducts;
  }

  private async downloadFromFtp(): Promise<Buffer> {
    const ftp = new PassiveFtpSession(
      this.config.CT_FTP_HOST,
      this.config.CT_FTP_PORT,
      this.config.CT_FTP_TIMEOUT_MS,
    );
    try {
      const banner = await ftp.connect();
      if (banner.code >= 400) {
        throw new Error(`FTP rechazó conexión (${banner.code}): ${banner.text}`);
      }
      await ftp.command(`USER ${this.config.CT_FTP_USER}`);
      const passRes = await ftp.command(`PASS ${this.config.CT_FTP_PASSWORD}`);
      if (passRes.code >= 400) {
        throw new Error(`Autenticación FTP fallida (${passRes.code}): ${passRes.text}`);
      }
      await ftp.command('TYPE I');
      if (this.config.CT_FTP_DIRECTORY.trim() !== '') {
        const cwd = await ftp.command(`CWD ${this.config.CT_FTP_DIRECTORY}`);
        if (cwd.code >= 400) {
          throw new Error(`FTP CWD ${this.config.CT_FTP_DIRECTORY} falló: ${cwd.text}`);
        }
      }
      return await ftp.downloadBinary(this.config.CT_FTP_FILENAME);
    } catch (err) {
      throw new SupplierIntegrationError({
        supplierId: 'ct-online',
        code: 'CT_FTP_DOWNLOAD_FAILED',
        message: `Fallo descargando catálogo CT vía FTP (${this.config.CT_FTP_HOST}): ${err instanceof Error ? err.message : String(err)}`,
        retryable: true,
        upstreamStatus: 502,
      });
    } finally {
      ftp.close();
    }
  }
}
