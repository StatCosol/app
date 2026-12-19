import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  ChannelSendResult,
  ChannelStatus,
  HttpFetch,
  NotificationChannel,
  TemplateMessage,
  WHATSAPP_HTTP,
} from './notification-channel';
import {
  WhatsAppConfig,
  missingWhatsAppSettings,
  readWhatsAppConfig,
} from './whatsapp.config';
import { maskPhone } from './phone';

export const WHATSAPP_CONFIG = Symbol('WHATSAPP_CONFIG');

/** Meta's limits on a template text parameter. */
export function cleanTemplateParam(
  value: string | number | null | undefined,
  max = 120,
): string {
  const text = String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
  const capped = text.length > max ? text.slice(0, max - 1) + '…' : text;
  return capped || '-';
}

/**
 * Meta WhatsApp Cloud API adapter (template messages only).
 *
 * Shipped switched off: unless WHATSAPP_ENABLED=true and the phone-number id
 * and access token are set, every send is a logged no-op. It never throws into
 * the caller; cron jobs keep running whatever the provider does.
 */
@Injectable()
export class WhatsAppService implements NotificationChannel {
  readonly name = 'whatsapp';
  private readonly log = new Logger(WhatsAppService.name);
  private readonly http: HttpFetch;
  private readonly cfgOverride: WhatsAppConfig | null;

  constructor(
    @Optional() @Inject(WHATSAPP_HTTP) http?: HttpFetch,
    @Optional() @Inject(WHATSAPP_CONFIG) cfg?: WhatsAppConfig,
  ) {
    this.http = http ?? ((url, init) => fetch(url, init) as never);
    this.cfgOverride = cfg ?? null;
  }

  /** Read on each call so an env change on restart is all it takes. */
  get config(): WhatsAppConfig {
    return this.cfgOverride ?? readWhatsAppConfig(process.env);
  }

  status(): ChannelStatus {
    const c = this.config;
    const missing = missingWhatsAppSettings(c);
    return {
      channel: this.name,
      enabled: c.enabled,
      configured: missing.length === 0,
      missing,
    };
  }

  /** Enabled AND configured: the only state in which a message leaves. */
  isReady(): boolean {
    const s = this.status();
    return s.enabled && s.configured;
  }

  async sendTemplate(msg: TemplateMessage): Promise<ChannelSendResult> {
    const s = this.status();
    if (!s.enabled || !s.configured) {
      this.log.log(
        `[WHATSAPP ${s.enabled ? 'MISCONFIGURED' : 'DISABLED'}] template=${msg.template} to=${maskPhone(msg.to)}` +
          (s.missing.length ? ` missing=${s.missing.join(',')}` : ''),
      );
      return {
        ok: false,
        error: s.enabled ? 'NOT_CONFIGURED' : 'DISABLED',
        retryable: false,
      };
    }
    const c = this.config;
    const components: Array<Record<string, unknown>> = [];
    if (msg.bodyParams.length)
      components.push({
        type: 'body',
        parameters: msg.bodyParams.map((p) => ({
          type: 'text',
          text: cleanTemplateParam(p),
        })),
      });
    if (msg.linkSuffix)
      components.push({
        type: 'button',
        sub_type: 'url',
        index: '0',
        parameters: [
          { type: 'text', text: msg.linkSuffix.replace(/^\/+/, '') },
        ],
      });

    const url = `https://graph.facebook.com/${c.apiVersion}/${c.phoneNumberId}/messages`;
    try {
      const res = await this.http(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${c.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: msg.to.replace(/^\+/, ''),
          type: 'template',
          template: {
            name: msg.template,
            language: { code: msg.language },
            ...(components.length ? { components } : {}),
          },
        }),
        signal: AbortSignal.timeout(15000),
      });
      const body = (await res.json().catch(() => ({}))) as {
        messages?: Array<{ id?: string }>;
        error?: { message?: string; code?: number };
      };
      if (res.ok)
        return { ok: true, providerMessageId: body.messages?.[0]?.id ?? null };
      const error = `HTTP ${res.status}${body.error?.code ? ` code ${body.error.code}` : ''}: ${body.error?.message ?? 'request failed'}`;
      this.log.warn(`WhatsApp send failed: ${error}`);
      // 429 / 5xx are worth another try next run; 4xx (bad template, bad
      // number, not opted in on Meta's side) will fail the same way again.
      return {
        ok: false,
        error: error.slice(0, 500),
        retryable: res.status === 429 || res.status >= 500,
      };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      this.log.warn(`WhatsApp send error: ${error}`);
      return { ok: false, error: error.slice(0, 500), retryable: true };
    }
  }
}
