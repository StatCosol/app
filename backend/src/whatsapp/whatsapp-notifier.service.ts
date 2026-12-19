import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DataSource } from 'typeorm';
import { WhatsAppService } from './whatsapp.service';
import { WHATSAPP_ALERTS, WhatsAppAlert } from './whatsapp.config';
import { maskPhone, normaliseE164 } from './phone';

export interface WhatsAppAlertRequest {
  alert: Exclude<WhatsAppAlert, 'TEST'>;
  userIds: Array<string | null | undefined>;
  /** Client the alert is about; WhatsApp is enabled per client. */
  clientId: string | null | undefined;
  params: string[];
  /** Deep link path (no host), or one per recipient role. */
  link?: string | ((role: string) => string);
  /**
   * Same identity the email/in-app reminder uses for de-duplication. A claim
   * on automation_delivery_receipts under channel "whatsapp" makes a repeat
   * run (or a second replica) a no-op.
   */
  dedup: unknown[];
}

export interface NotifyResult {
  sent: number;
  skipped: number;
  failed: number;
}

interface RecipientRow {
  id: string;
  role: string;
  mobile: string | null;
  employee_phone: string | null;
  opted_in: boolean | null;
}

const ROLE_HOME: Record<string, string> = {
  ADMIN: 'admin',
  CRM: 'crm',
  AUDITOR: 'auditor',
  CLIENT: 'client',
  BRANCH_DESK: 'branch',
  CONTRACTOR: 'contractor',
  EMPLOYEE: 'ess',
  PAYROLL: 'payroll',
  CEO: 'ceo',
  CCO: 'cco',
};

/** Role's portal root, so a link lands on a page that role can open. */
export function roleHome(role: string): string {
  return ROLE_HOME[String(role || '').toUpperCase()] ?? 'login';
}

/** Short app path (appended to the template's https://app.statcosol.com/ button). */
export function defaultLink(alert: WhatsAppAlert, role: string): string {
  const home = roleHome(role);
  const byAlert: Partial<Record<WhatsAppAlert, Record<string, string>>> = {
    DOCUMENT_EXPIRY: {
      client: 'client/renewals',
      crm: 'crm/renewals',
      contractor: 'contractor/tasks',
    },
    COMPLIANCE_DUE: { contractor: 'contractor/tasks' },
    COMPLIANCE_OVERDUE: { contractor: 'contractor/tasks' },
    AUDIT_NC: {
      auditor: 'auditor/audits',
      client: 'client/audits',
      contractor: 'contractor/audit-documents',
    },
    APPROVAL_REQUEST: { client: 'client/approvals' },
    PAYSLIP_AVAILABLE: { ess: 'ess/payslips' },
  };
  return (
    byAlert[alert]?.[home] ?? (home === 'login' ? 'login' : `${home}/dashboard`)
  );
}

/** ESS employees must opt in; everyone else is on until they opt out. */
export function consentAllows(role: string, optedIn: boolean | null): boolean {
  if (optedIn === false) return false;
  if (optedIn === true) return true;
  return String(role).toUpperCase() !== 'EMPLOYEE';
}

const STOP_WORDS = new Set([
  'STOP',
  'STOP ALL',
  'UNSUBSCRIBE',
  'CANCEL',
  'OPT OUT',
  'OPTOUT',
  'END',
  'QUIT',
]);
const START_WORDS = new Set([
  'START',
  'SUBSCRIBE',
  'OPT IN',
  'OPTIN',
  'UNSTOP',
]);
const STATUS_RANK: Record<string, number> = {
  SENDING: 0,
  FAILED: 1,
  SENT: 2,
  DELIVERED: 3,
  READ: 4,
};

/**
 * Decides who gets a WhatsApp alert and records every attempt. Alongside the
 * existing email and in-app notifications, never instead of them, and never
 * throws into the job that called it.
 */
@Injectable()
export class WhatsAppNotifierService {
  private readonly log = new Logger(WhatsAppNotifierService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly channel: WhatsAppService,
  ) {}

  async notify(req: WhatsAppAlertRequest): Promise<NotifyResult> {
    const result: NotifyResult = { sent: 0, skipped: 0, failed: 0 };
    const userIds = [...new Set(req.userIds.filter((x): x is string => !!x))];
    if (!userIds.length) return result;
    // Off or unconfigured: one log line, no queries, no throw.
    if (!this.channel.isReady()) {
      this.log.debug(
        `[WHATSAPP OFF] ${req.alert} for ${userIds.length} recipient(s) skipped`,
      );
      result.skipped = userIds.length;
      return result;
    }
    try {
      if (!req.clientId || !(await this.clientEnabled(req.clientId))) {
        result.skipped = userIds.length;
        return result;
      }
      const recipients = await this.loadRecipients(userIds);
      const optedOutPhones = await this.phoneOptOuts(recipients);
      for (const r of recipients) {
        const phone = this.phoneOf(r);
        if (
          !phone ||
          !consentAllows(r.role, r.opted_in) ||
          optedOutPhones.has(phone)
        ) {
          result.skipped++;
          continue;
        }
        const link =
          typeof req.link === 'function' ? req.link(r.role) : req.link;
        const outcome = await this.sendOne({
          alert: req.alert,
          userId: r.id,
          clientId: req.clientId,
          phone,
          params: req.params,
          link: link ?? defaultLink(req.alert, r.role),
          dedupKey: this.dedupKey(req.dedup, r.id),
        });
        result[outcome]++;
      }
      result.skipped += userIds.length - recipients.length;
    } catch (e) {
      this.log.error(
        `WhatsApp ${req.alert} notify failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    return result;
  }

  /** Admin's "send test message to my number". Explicit action, so no client/consent gate. */
  async sendTest(
    userId: string,
  ): Promise<{ ok: boolean; status: string; error?: string; phone?: string }> {
    const s = this.channel.status();
    if (!s.enabled || !s.configured)
      return {
        ok: false,
        status: 'NOT_CONFIGURED',
        error: 'WhatsApp is not enabled and configured.',
      };
    const [r] = await this.loadRecipients([userId]);
    const phone = r ? this.phoneOf(r) : null;
    if (!phone)
      return {
        ok: false,
        status: 'NO_PHONE',
        error: 'Your user profile has no valid mobile number.',
      };
    const outcome = await this.sendOne({
      alert: 'TEST',
      userId,
      clientId: null,
      phone,
      params: [],
      link: null,
      dedupKey: null,
    });
    const [row] = await this.dataSource.query(
      `SELECT status, error FROM whatsapp_delivery_log WHERE user_id=$1 AND alert_type='TEST' ORDER BY created_at DESC LIMIT 1`,
      [userId],
    );
    return {
      ok: outcome === 'sent',
      status: row?.status ?? outcome.toUpperCase(),
      error: row?.error ?? undefined,
      phone: maskPhone(phone),
    };
  }

  private async sendOne(p: {
    alert: WhatsAppAlert;
    userId: string;
    clientId: string | null;
    phone: string;
    params: string[];
    link: string | null;
    dedupKey: string | null;
  }): Promise<keyof NotifyResult> {
    if (p.dedupKey) {
      const claimed = await this.dataSource.query(
        `INSERT INTO automation_delivery_receipts (delivery_key) VALUES ($1)
         ON CONFLICT (delivery_key) DO NOTHING RETURNING delivery_key`,
        [p.dedupKey],
      );
      if (!claimed.length) return 'skipped';
    }
    const template =
      this.channel.config.templates[p.alert] ||
      WHATSAPP_ALERTS[p.alert].template;
    const [logRow] = await this.dataSource.query(
      `INSERT INTO whatsapp_delivery_log (alert_type, template_name, user_id, client_id, phone_last4, delivery_key, status)
       VALUES ($1,$2,$3,$4,$5,$6,'SENDING') RETURNING id`,
      [p.alert, template, p.userId, p.clientId, p.phone.slice(-4), p.dedupKey],
    );
    const res = await this.channel.sendTemplate({
      to: p.phone,
      template,
      language: this.channel.config.language,
      bodyParams: p.params,
      linkSuffix: p.link,
    });
    if (res.ok) {
      await this.dataSource.query(
        `UPDATE whatsapp_delivery_log SET status='SENT', provider_message_id=$2, updated_at=now() WHERE id=$1`,
        [logRow.id, res.providerMessageId],
      );
      return 'sent';
    }
    await this.dataSource.query(
      `UPDATE whatsapp_delivery_log SET status='FAILED', error=$2, updated_at=now() WHERE id=$1`,
      [logRow.id, res.error],
    );
    // Release the claim on a transient failure so the next run retries;
    // a permanent one (bad template/number) stays claimed to avoid repeats.
    if (res.retryable && p.dedupKey)
      await this.dataSource.query(
        `DELETE FROM automation_delivery_receipts WHERE delivery_key=$1`,
        [p.dedupKey],
      );
    return 'failed';
  }

  dedupKey(scope: unknown[], userId: string): string {
    return createHash('sha256')
      .update(JSON.stringify(['whatsapp', ...scope, userId]))
      .digest('hex');
  }

  private phoneOf(r: RecipientRow): string | null {
    const cc = this.channel.config.defaultCountryCode;
    return normaliseE164(r.mobile, cc) ?? normaliseE164(r.employee_phone, cc);
  }

  private async clientEnabled(clientId: string): Promise<boolean> {
    const rows = await this.dataSource.query(
      `SELECT enabled FROM whatsapp_client_settings WHERE client_id=$1`,
      [clientId],
    );
    return rows[0]?.enabled === true;
  }

  private loadRecipients(userIds: string[]): Promise<RecipientRow[]> {
    return this.dataSource.query(
      `SELECT u.id, r.code AS role, u.mobile, e.phone AS employee_phone, p.opted_in
         FROM users u
         JOIN roles r ON r.id = u.role_id
         LEFT JOIN employees e ON e.id = u.employee_id
         LEFT JOIN whatsapp_user_preferences p ON p.user_id = u.id
        WHERE u.id = ANY($1::uuid[]) AND u.is_active = true AND u.deleted_at IS NULL`,
      [userIds],
    );
  }

  private async phoneOptOuts(recipients: RecipientRow[]): Promise<Set<string>> {
    const phones = recipients
      .map((r) => this.phoneOf(r))
      .filter((x): x is string => !!x);
    if (!phones.length) return new Set();
    const rows: Array<{ phone_e164: string }> = await this.dataSource.query(
      `SELECT phone_e164 FROM whatsapp_phone_opt_outs WHERE phone_e164 = ANY($1::text[])`,
      [phones],
    );
    return new Set(rows.map((r) => r.phone_e164));
  }

  // ── Per-user preference ───────────────────────────────────────────────

  async getPreference(userId: string) {
    const [r] = await this.loadRecipients([userId]);
    const phone = r ? this.phoneOf(r) : null;
    const blocked = phone ? (await this.phoneOptOuts([r])).has(phone) : false;
    return {
      channelAvailable: this.channel.isReady(),
      phoneOnFile: phone ? maskPhone(phone) : null,
      optedIn: r ? consentAllows(r.role, r.opted_in) && !blocked : false,
      explicitChoice: r?.opted_in ?? null,
    };
  }

  async setPreference(
    userId: string,
    optedIn: boolean,
    source: 'APP' | 'WHATSAPP' | 'ADMIN' = 'APP',
  ) {
    await this.dataSource.query(
      `INSERT INTO whatsapp_user_preferences (user_id, opted_in, source, updated_at)
       VALUES ($1,$2,$3,now())
       ON CONFLICT (user_id) DO UPDATE SET opted_in=EXCLUDED.opted_in, source=EXCLUDED.source, updated_at=now()`,
      [userId, optedIn, source],
    );
    if (optedIn) {
      // An explicit opt-in in the app lifts an earlier STOP for that number.
      const [r] = await this.loadRecipients([userId]);
      const phone = r ? this.phoneOf(r) : null;
      if (phone)
        await this.dataSource.query(
          `DELETE FROM whatsapp_phone_opt_outs WHERE phone_e164=$1`,
          [phone],
        );
    }
    return this.getPreference(userId);
  }

  // ── Inbound webhook (already signature-verified by the controller) ────

  async handleWebhook(
    payload: unknown,
  ): Promise<{ statuses: number; optOuts: number; optIns: number }> {
    const out = { statuses: 0, optOuts: 0, optIns: 0 };
    const entries = (payload as { entry?: unknown[] })?.entry;
    if (!Array.isArray(entries)) return out;
    for (const entry of entries as Array<{
      changes?: Array<{ value?: any }>;
    }>) {
      for (const change of entry?.changes ?? []) {
        const value = change?.value ?? {};
        for (const st of Array.isArray(value.statuses) ? value.statuses : []) {
          if (await this.applyStatus(st)) out.statuses++;
        }
        for (const m of Array.isArray(value.messages) ? value.messages : []) {
          const text = String(
            m?.text?.body ??
              m?.button?.text ??
              m?.interactive?.button_reply?.title ??
              '',
          )
            .trim()
            .toUpperCase()
            .replace(/[^A-Z ]/g, '')
            .replace(/\s+/g, ' ');
          const phone = normaliseE164(
            `+${String(m?.from ?? '').replace(/\D/g, '')}`,
          );
          if (!phone) continue;
          if (STOP_WORDS.has(text)) {
            await this.optOutPhone(phone);
            out.optOuts++;
          } else if (START_WORDS.has(text)) {
            await this.optInPhone(phone);
            out.optIns++;
          }
        }
      }
    }
    return out;
  }

  private async applyStatus(st: any): Promise<boolean> {
    const id = typeof st?.id === 'string' ? st.id : null;
    const status = String(st?.status ?? '').toUpperCase();
    if (!id || !(status in STATUS_RANK)) return false;
    const err =
      Array.isArray(st.errors) && st.errors[0]
        ? `${st.errors[0].code ?? ''} ${st.errors[0].title ?? st.errors[0].message ?? ''}`
            .trim()
            .slice(0, 500)
        : null;
    // Webhooks arrive out of order; never move READ back to DELIVERED.
    const rows = await this.dataSource.query(
      `UPDATE whatsapp_delivery_log SET status=$2, error=COALESCE($3, error), updated_at=now()
        WHERE provider_message_id=$1
          AND (CASE status WHEN 'SENDING' THEN 0 WHEN 'FAILED' THEN 1 WHEN 'SENT' THEN 2 WHEN 'DELIVERED' THEN 3 WHEN 'READ' THEN 4 ELSE 0 END) < $4
        RETURNING id`,
      [id, status, err, STATUS_RANK[status]],
    );
    return Array.isArray(rows) && rows.length > 0;
  }

  /** Users whose mobile (or linked employee phone) is this number. */
  private async usersWithPhone(phone: string): Promise<string[]> {
    const last10 = phone.replace(/\D/g, '').slice(-10);
    const rows: Array<{
      id: string;
      mobile: string | null;
      employee_phone: string | null;
    }> = await this.dataSource.query(
      `SELECT u.id, u.mobile, e.phone AS employee_phone
           FROM users u LEFT JOIN employees e ON e.id = u.employee_id
          WHERE u.deleted_at IS NULL
            AND (regexp_replace(COALESCE(u.mobile,''), '\\D', '', 'g') LIKE '%' || $1
              OR regexp_replace(COALESCE(e.phone,''), '\\D', '', 'g') LIKE '%' || $1)`,
      [last10],
    );
    const cc = this.channel.config.defaultCountryCode;
    return rows
      .filter(
        (r) =>
          normaliseE164(r.mobile, cc) === phone ||
          normaliseE164(r.employee_phone, cc) === phone,
      )
      .map((r) => r.id);
  }

  async optOutPhone(phone: string) {
    await this.dataSource.query(
      `INSERT INTO whatsapp_phone_opt_outs (phone_e164) VALUES ($1) ON CONFLICT (phone_e164) DO UPDATE SET opted_out_at=now()`,
      [phone],
    );
    for (const id of await this.usersWithPhone(phone))
      await this.setPreference(id, false, 'WHATSAPP');
    this.log.log(`WhatsApp opt-out recorded for ${maskPhone(phone)}`);
  }

  private async optInPhone(phone: string) {
    await this.dataSource.query(
      `DELETE FROM whatsapp_phone_opt_outs WHERE phone_e164=$1`,
      [phone],
    );
    for (const id of await this.usersWithPhone(phone))
      await this.setPreference(id, true, 'WHATSAPP');
  }
}
