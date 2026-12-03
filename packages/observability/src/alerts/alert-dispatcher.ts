import crypto from 'node:crypto';
import { assertSafeExternalUrl } from '@repo/security';
import type {
  AlertDeliveryResult,
  ObservabilityAlertInput,
  ObservabilityAlertRecord,
} from '../contracts/index.js';
import { sanitizeLogMeta, sanitizeLogText } from '../logging/redactor.js';
import type {
  EmailAlertTransport,
  ObservabilityAlertChannel,
  ObservabilityAlertStore,
  ObservabilityAuditPort,
  StructuredLogger,
} from '../ports/observability-ports.js';
import type { OTelMetricsRegistry } from '../telemetry/otel.js';

function formatSlackBlocks(alert: ObservabilityAlertInput, safeMessage: string) {
  const emoji = alert.severity === 'P1' || alert.severity === 'CRITICAL' ? '🚨' : '⚠️';
  const summary = `${emoji} [${alert.severity}] ${alert.title} | cat=${alert.category} | corr=${alert.correlationId}`;
  return {
    text: summary,
    blocks: [
      {
        type: 'header',
        text: {
          type: 'plain_text',
          text: `${emoji} ${alert.severity}: ${alert.title}`.slice(0, 150),
        },
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `${safeMessage}\n• *Categoría:* \`${alert.category}\`\n• *Correlation ID:* \`${alert.correlationId}\`\n• *Fecha:* ${alert.occurredAtIso ?? new Date().toISOString()}`,
        },
      },
    ],
  };
}

function formatDiscordEmbed(alert: ObservabilityAlertInput, safeMessage: string) {
  const isCritical = alert.severity === 'P1' || alert.severity === 'CRITICAL';
  return {
    content: `[${alert.severity}] ${alert.title} (corr=${alert.correlationId})`,
    embeds: [
      {
        title: alert.title.slice(0, 256),
        description: safeMessage.slice(0, 2000),
        color: isCritical ? 15158332 : alert.severity === 'WARNING' ? 15105570 : 3447003,
        fields: [
          { name: 'Severidad', value: alert.severity, inline: true },
          { name: 'Categoría', value: alert.category, inline: true },
          { name: 'Correlation ID', value: alert.correlationId, inline: false },
        ],
        timestamp: alert.occurredAtIso ?? new Date().toISOString(),
      },
    ],
  };
}

export interface WebhookChannelOptions {
  webhookUrl: string;
  channelType?: 'slack' | 'discord' | 'webhook' | undefined;
  timeoutMs?: number | undefined;
  allowHttpInTests?: boolean | undefined;
  fetcher?: typeof fetch | undefined;
  dnsLookup?: ((hostname: string) => Promise<Array<{ address: string; family: number }>>) | undefined;
}

/**
 * Canal de alertas HTTP para Slack, Discord o webhook genérico con protección anti-SSRF (R-SEC-07)
 * y enmascaramiento automático de PII/secretos.
 */
export class SafeWebhookAlertChannel implements ObservabilityAlertChannel {
  public readonly channel: 'slack' | 'discord' | 'webhook';
  private readonly timeoutMs: number;
  private readonly allowHttpInTests: boolean;
  private readonly fetcher: typeof fetch;
  private readonly dnsLookup: ((hostname: string) => Promise<Array<{ address: string; family: number }>>) | undefined;

  constructor(private readonly options: WebhookChannelOptions) {
    this.channel = options.channelType ?? this.detectChannel(options.webhookUrl);
    this.timeoutMs = options.timeoutMs ?? 3000;
    this.allowHttpInTests = options.allowHttpInTests ?? false;
    this.fetcher = options.fetcher ?? fetch;
    this.dnsLookup = options.dnsLookup;
  }

  private detectChannel(url: string): 'slack' | 'discord' | 'webhook' {
    const lower = url.toLowerCase();
    if (lower.includes('hooks.slack.com')) return 'slack';
    if (lower.includes('discord.com/api/webhooks') || lower.includes('discordapp.com/api/webhooks')) {
      return 'discord';
    }
    return 'webhook';
  }

  public async send(alert: ObservabilityAlertInput): Promise<void> {
    const safeUrl = await assertSafeExternalUrl(this.options.webhookUrl, {
      allowedProtocols: this.allowHttpInTests ? ['https:', 'http:'] : ['https:'],
      ...(this.dnsLookup ? { dnsLookup: this.dnsLookup } : {}),
    });

    const safeTitle = sanitizeLogText(alert.title).text;
    const safeMsg = sanitizeLogText(alert.message).text;
    const safeMeta = sanitizeLogMeta(alert.metadata).sanitized;
    const cleanAlert: ObservabilityAlertInput = {
      ...alert,
      title: safeTitle,
      message: safeMsg,
      metadata: safeMeta,
    };

    const body =
      this.channel === 'slack'
        ? formatSlackBlocks(cleanAlert, safeMsg)
        : this.channel === 'discord'
          ? formatDiscordEmbed(cleanAlert, safeMsg)
          : cleanAlert;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetcher(safeUrl.toString(), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`Alert webhook (${this.channel}) respondió HTTP ${response.status}`);
      }
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Canal de email crítico (por ejemplo Resend/SendGrid/SMTP bridge o webhook de correo)
 * que envía únicamente cuando la severidad alcanza el mínimo configurado (default: P1/CRITICAL).
 */
export class CriticalEmailAlertChannel implements ObservabilityAlertChannel {
  public readonly channel = 'email' as const;
  private readonly recipients: string[];
  private readonly minSeverities: Set<ObservabilityAlertInput['severity']>;

  constructor(
    private readonly transport: EmailAlertTransport,
    options: {
      recipients: string[];
      includeWarnings?: boolean | undefined;
    },
  ) {
    this.recipients = options.recipients.filter((r) => r.trim().length > 0);
    this.minSeverities = new Set(
      options.includeWarnings ? ['P1', 'CRITICAL', 'WARNING'] : ['P1', 'CRITICAL'],
    );
  }

  public async send(alert: ObservabilityAlertInput): Promise<void> {
    if (this.recipients.length === 0 || !this.minSeverities.has(alert.severity)) {
      return;
    }
    const safeTitle = sanitizeLogText(alert.title).text;
    const safeMsg = sanitizeLogText(alert.message).text;
    const safeMeta = sanitizeLogMeta(alert.metadata).sanitized;
    const subject = `[${alert.severity}][PC-TIENDA] ${safeTitle}`;
    const text = [
      `Severidad: ${alert.severity}`,
      `Categoría: ${alert.category}`,
      `Correlation ID: ${alert.correlationId}`,
      `Fecha: ${alert.occurredAtIso ?? new Date().toISOString()}`,
      '',
      safeMsg,
      '',
      safeMeta ? `Detalles: ${JSON.stringify(safeMeta, null, 2)}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const html = `<div style="font-family:sans-serif;line-height:1.5">
      <h2 style="color:#b91c1c">[${alert.severity}] ${escapeHtmlBasic(safeTitle)}</h2>
      <p><strong>Categoría:</strong> ${escapeHtmlBasic(alert.category)}<br/>
      <strong>Correlation ID:</strong> <code>${escapeHtmlBasic(alert.correlationId)}</code></p>
      <p>${escapeHtmlBasic(safeMsg)}</p>
    </div>`;

    await this.transport.sendCriticalEmail({
      to: this.recipients,
      subject,
      text,
      html,
      correlationId: alert.correlationId,
      severity: alert.severity,
    });
  }
}

function escapeHtmlBasic(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class HttpEmailAlertTransport implements EmailAlertTransport {
  private readonly timeoutMs: number;
  private readonly allowHttpInTests: boolean;
  private readonly fetcher: typeof fetch;
  private readonly apiKey: string | undefined;

  constructor(
    private readonly endpointUrl: string,
    options: {
      apiKey?: string | undefined;
      fromEmail?: string | undefined;
      timeoutMs?: number | undefined;
      allowHttpInTests?: boolean | undefined;
      fetcher?: typeof fetch | undefined;
    } = {},
  ) {
    this.apiKey = options.apiKey;
    this.fromEmail = options.fromEmail ?? 'alertas@pctienda.mx';
    this.timeoutMs = options.timeoutMs ?? 3000;
    this.allowHttpInTests = options.allowHttpInTests ?? false;
    this.fetcher = options.fetcher ?? fetch;
  }

  private readonly fromEmail: string;

  public async sendCriticalEmail(input: {
    to: string[];
    subject: string;
    text: string;
    html: string;
    correlationId: string;
    severity: string;
  }): Promise<void> {
    const safeUrl = await assertSafeExternalUrl(this.endpointUrl, {
      allowedProtocols: this.allowHttpInTests ? ['https:', 'http:'] : ['https:'],
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetcher(safeUrl.toString(), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
        },
        body: JSON.stringify({
          from: this.fromEmail,
          to: input.to,
          subject: input.subject,
          text: input.text,
          html: input.html,
          headers: { 'X-Correlation-Id': input.correlationId },
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Email alert endpoint respondió HTTP ${res.status}`);
      }
    } finally {
      clearTimeout(timer);
    }
  }
}

export class InMemoryAlertChannel implements ObservabilityAlertChannel {
  public readonly channel = 'memory' as const;
  public readonly sent: ObservabilityAlertInput[] = [];

  public async send(alert: ObservabilityAlertInput): Promise<void> {
    this.sent.push({
      ...alert,
      title: sanitizeLogText(alert.title).text,
      message: sanitizeLogText(alert.message).text,
      metadata: sanitizeLogMeta(alert.metadata).sanitized,
    });
  }
}

export interface AlertDispatcherDeps {
  channels?: ObservabilityAlertChannel[] | undefined;
  alertStore?: ObservabilityAlertStore | undefined;
  auditPort?: ObservabilityAuditPort | undefined;
  metrics?: OTelMetricsRegistry | undefined;
  loggerFactory?: ((correlationId: string) => StructuredLogger) | undefined;
  now?: (() => Date) | undefined;
}

/**
 * Orquestador de alertas en tiempo real de Módulo 8:
 * envía en paralelo a Slack, Discord, Email crítico y persiste en DB + audit_logs.
 */
export class AlertDispatcherService {
  private readonly channels: ObservabilityAlertChannel[];
  private readonly now: () => Date;

  constructor(private readonly deps: AlertDispatcherDeps = {}) {
    this.channels = deps.channels ?? [];
    this.now = deps.now ?? (() => new Date());
  }

  public async dispatch(input: ObservabilityAlertInput): Promise<ObservabilityAlertRecord> {
    const occurredAtIso = input.occurredAtIso ?? this.now().toISOString();
    const safeTitle = sanitizeLogText(input.title).text;
    const safeMessage = sanitizeLogText(input.message).text;
    const safeMeta = sanitizeLogMeta(input.metadata).sanitized ?? {};

    const cleanAlert: ObservabilityAlertInput = {
      severity: input.severity,
      category: input.category,
      title: safeTitle,
      message: safeMessage,
      correlationId: input.correlationId,
      metadata: safeMeta,
      occurredAtIso,
    };

    const logger = this.deps.loggerFactory?.(input.correlationId);
    const deliveryResults: AlertDeliveryResult[] = [];
    const channelsNotified: string[] = [];

    const settled = await Promise.allSettled(
      this.channels.map(async (channel) => {
        await channel.send(cleanAlert);
        return channel.channel;
      }),
    );

    for (let i = 0; i < this.channels.length; i += 1) {
      const ch = this.channels[i];
      const res = settled[i];
      if (!ch || !res) continue;
      if (res.status === 'fulfilled') {
        channelsNotified.push(ch.channel);
        deliveryResults.push({ channel: ch.channel, delivered: true });
      } else {
        const errText = sanitizeLogText(
          res.reason instanceof Error ? res.reason.message : String(res.reason),
        ).text;
        deliveryResults.push({
          channel: ch.channel,
          delivered: false,
          errorMessage: errText,
        });
        logger?.warn(`Fallo parcial enviando alerta a canal ${ch.channel}`, {
          category: input.category,
          severity: input.severity,
          error: errText,
        });
      }
    }

    const record: ObservabilityAlertRecord = {
      id: crypto.randomUUID(),
      severity: input.severity,
      category: input.category,
      title: safeTitle,
      message: safeMessage,
      channelsNotified,
      deliveryResults,
      metadata: safeMeta,
      correlationId: input.correlationId,
      acknowledgedAtIso: null,
      acknowledgedBy: null,
      createdAtIso: occurredAtIso,
    };

    if (this.deps.alertStore) {
      await this.deps.alertStore.saveAlert(record);
      deliveryResults.push({ channel: 'database', delivered: true });
    }

    if (this.deps.auditPort) {
      await this.deps.auditPort.writeAuditLog({
        actorId: null,
        actorRole: 'system',
        action: `OBSERVABILITY_ALERT_${input.severity}`,
        entityType: 'observability_alert',
        entityId: record.id,
        afterState: {
          severity: record.severity,
          category: record.category,
          title: record.title,
          channelsNotified: record.channelsNotified,
          metadata: record.metadata,
        },
        correlationId: input.correlationId,
      });
      deliveryResults.push({ channel: 'audit_log', delivered: true });
    }

    this.deps.metrics?.incrementCounter('observability_alerts_dispatched_total', 1, {
      severity: input.severity,
      category: input.category,
    });

    if (input.severity === 'P1' || input.severity === 'CRITICAL') {
      logger?.error(`[${input.severity}] ${safeTitle}: ${safeMessage}`, {
        alertId: record.id,
        category: input.category,
        channelsNotified,
      });
    } else if (input.severity === 'WARNING') {
      logger?.warn(`[${input.severity}] ${safeTitle}: ${safeMessage}`, {
        alertId: record.id,
        category: input.category,
        channelsNotified,
      });
    } else {
      logger?.info(`[${input.severity}] ${safeTitle}: ${safeMessage}`, {
        alertId: record.id,
        category: input.category,
        channelsNotified,
      });
    }

    return record;
  }
}
