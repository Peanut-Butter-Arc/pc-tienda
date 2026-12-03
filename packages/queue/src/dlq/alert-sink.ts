import dns from 'node:dns/promises';
import net from 'node:net';
import { DomainError } from '@repo/contracts';
import type {
  AlertPayload,
  AlertSinkPort,
  QueueAuditPort,
  QueueLoggerPort,
} from '../ports/queue-ports.js';

function maskSensitiveText(raw: string): string {
  return raw
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]')
    .replace(/(bearer\s+|sk_live_|sk_test_|whsec_|x-auth[:=]\s*)[A-Za-z0-9._-]+/gi, '$1[redacted-secret]');
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const octets = ip.split('.').map((part) => Number.parseInt(part, 10));
    if (octets.length !== 4 || octets.some((n) => Number.isNaN(n))) return true;
    const [a = 0, b = 0] = octets;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (net.isIPv6(ip)) {
    const norm = ip.toLowerCase();
    if (norm === '::1' || norm === '::') return true;
    if (norm.startsWith('::ffff:')) return isPrivateIp(norm.slice(7));
    return norm.startsWith('fc') || norm.startsWith('fd') || norm.startsWith('fe8') || norm.startsWith('fe9') || norm.startsWith('fea') || norm.startsWith('feb');
  }
  return true;
}

async function assertSafeWebhookUrl(
  rawUrl: string,
  allowHttpInTests: boolean,
  resolver: (hostname: string) => Promise<Array<{ address: string }>>,
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new DomainError('VALIDATION_ERROR', 'URL de webhook de alerta inválida', 400);
  }

  const allowedProtocols = allowHttpInTests ? ['https:', 'http:'] : ['https:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new DomainError('FORBIDDEN', `Protocolo de webhook bloqueado: ${parsed.protocol}`, 403);
  }

  if (parsed.username || parsed.password) {
    throw new DomainError('FORBIDDEN', 'Credenciales embebidas en URL de webhook prohibidas', 403);
  }

  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new DomainError('FORBIDDEN', `Hostname interno bloqueado por anti-SSRF: ${host}`, 403);
  }

  if (net.isIP(host) !== 0) {
    if (isPrivateIp(host)) {
      throw new DomainError('FORBIDDEN', `IP privada bloqueada por anti-SSRF: ${host}`, 403);
    }
    return parsed;
  }

  const resolved = await resolver(host);
  if (resolved.length === 0 || resolved.some((r) => isPrivateIp(r.address))) {
    throw new DomainError('FORBIDDEN', `Resolución DNS privada bloqueada para webhook: ${host}`, 403);
  }
  return parsed;
}

/**
 * Sink de alertas críticas en logs JSON estructurados con enmascaramiento de PII/secretos.
 */
export class ConsoleStructuredAlertSink implements AlertSinkPort {
  constructor(private readonly logger?: QueueLoggerPort | undefined) {}

  public async sendAlert(payload: AlertPayload): Promise<void> {
    const sanitizedError = maskSensitiveText(payload.errorMessage);
    const meta = {
      severity: payload.severity,
      title: payload.title,
      topic: payload.topic,
      dlqId: payload.dlqId,
      correlationId: payload.correlationId,
      attempts: payload.attempts,
      errorMessage: sanitizedError,
      occurredAtIso: payload.occurredAtIso,
      ...(payload.metadata ? { metadata: payload.metadata } : {}),
    };

    if (this.logger) {
      this.logger.error(`[DLQ-ALERT] ${payload.message}`, meta);
      return;
    }

    process.stderr.write(`${JSON.stringify({ level: 'error', component: 'queue-dlq', ...meta })}\n`);
  }
}

/**
 * Sink que deja constancia forense en `audit_logs` cuando ocurre una alerta crítica de DLQ.
 */
export class AuditAlertSink implements AlertSinkPort {
  constructor(private readonly auditPort: QueueAuditPort) {}

  public async sendAlert(payload: AlertPayload): Promise<void> {
    await this.auditPort.writeAuditLog({
      actorId: null,
      actorRole: 'system',
      action: 'DLQ_CRITICAL_ALERT',
      entityType: 'dead_letter_job',
      entityId: payload.dlqId ?? payload.topic,
      afterState: {
        severity: payload.severity,
        title: payload.title,
        topic: payload.topic,
        attempts: payload.attempts,
        errorMessage: maskSensitiveText(payload.errorMessage),
        occurredAtIso: payload.occurredAtIso,
      },
      correlationId: payload.correlationId,
    });
  }
}

export interface WebhookAlertSinkOptions {
  webhookUrl: string;
  provider?: 'slack' | 'discord' | 'generic' | undefined;
  timeoutMs?: number | undefined;
  allowHttpInTests?: boolean | undefined;
  fetcher?: typeof fetch | undefined;
  dnsResolver?: ((hostname: string) => Promise<Array<{ address: string }>>) | undefined;
}

/**
 * Sink HTTP compatible con Slack, Discord o webhook genérico con protección anti-SSRF (R-SEC-07).
 */
export class WebhookAlertSink implements AlertSinkPort {
  private readonly provider: 'slack' | 'discord' | 'generic';
  private readonly timeoutMs: number;
  private readonly allowHttpInTests: boolean;
  private readonly fetcher: typeof fetch;
  private readonly dnsResolver: (hostname: string) => Promise<Array<{ address: string }>>;

  constructor(private readonly options: WebhookAlertSinkOptions) {
    this.provider = options.provider ?? this.detectProvider(options.webhookUrl);
    this.timeoutMs = options.timeoutMs ?? 3000;
    this.allowHttpInTests = options.allowHttpInTests ?? false;
    this.fetcher = options.fetcher ?? fetch;
    this.dnsResolver =
      options.dnsResolver ?? ((hostname: string) => dns.lookup(hostname, { all: true, verbatim: true }));
  }

  private detectProvider(url: string): 'slack' | 'discord' | 'generic' {
    const lower = url.toLowerCase();
    if (lower.includes('hooks.slack.com')) return 'slack';
    if (lower.includes('discord.com/api/webhooks') || lower.includes('discordapp.com/api/webhooks')) {
      return 'discord';
    }
    return 'generic';
  }

  public async sendAlert(payload: AlertPayload): Promise<void> {
    const safeUrl = await assertSafeWebhookUrl(
      this.options.webhookUrl,
      this.allowHttpInTests,
      this.dnsResolver,
    );

    const safeError = maskSensitiveText(payload.errorMessage);
    const summaryText = `[${payload.severity}] ${payload.title} | topic=${payload.topic} | attempts=${payload.attempts} | corr=${payload.correlationId} | err=${safeError}`;

    const body =
      this.provider === 'discord'
        ? {
            content: summaryText,
            embeds: [
              {
                title: payload.title,
                description: payload.message,
                color: payload.severity === 'CRITICAL' ? 15158332 : 15105570,
                fields: [
                  { name: 'Topic', value: payload.topic, inline: true },
                  { name: 'Attempts', value: String(payload.attempts), inline: true },
                  { name: 'Correlation ID', value: payload.correlationId, inline: false },
                  { name: 'Error', value: safeError.slice(0, 1000), inline: false },
                ],
                timestamp: payload.occurredAtIso,
              },
            ],
          }
        : this.provider === 'slack'
          ? {
              text: summaryText,
              blocks: [
                {
                  type: 'section',
                  text: {
                    type: 'mrkdwn',
                    text: `*${payload.severity}: ${payload.title}*\n${payload.message}\n• *Topic:* \`${payload.topic}\`\n• *Attempts:* ${payload.attempts}\n• *Correlation:* \`${payload.correlationId}\`\n• *Error:* \`${safeError.slice(0, 500)}\``,
                  },
                },
              ],
            }
          : {
              ...payload,
              errorMessage: safeError,
            };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const res = await this.fetcher(safeUrl.toString(), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error(`Webhook alert responded HTTP ${res.status}`);
      }
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Ejecuta múltiples AlertSinks tolerando fallos individuales sin abortar la persistencia DLQ.
 */
export class CompositeAlertSink implements AlertSinkPort {
  constructor(
    private readonly sinks: AlertSinkPort[],
    private readonly logger?: QueueLoggerPort | undefined,
  ) {}

  public async sendAlert(payload: AlertPayload): Promise<void> {
    const results = await Promise.allSettled(this.sinks.map((sink) => sink.sendAlert(payload)));
    for (const res of results) {
      if (res.status === 'rejected') {
        this.logger?.warn('Fallo parcial entregando alerta DLQ en uno de los sinks', {
          error: res.reason instanceof Error ? res.reason.message : String(res.reason),
          correlationId: payload.correlationId,
        });
      }
    }
  }
}

export class InMemoryAlertSink implements AlertSinkPort {
  public readonly alerts: AlertPayload[] = [];

  public async sendAlert(payload: AlertPayload): Promise<void> {
    this.alerts.push(payload);
  }
}
