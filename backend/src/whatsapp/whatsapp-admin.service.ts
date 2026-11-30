import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { WhatsAppService } from './whatsapp.service';
import { WHATSAPP_ALERTS, WhatsAppAlert } from './whatsapp.config';
import { WhatsAppNotifierService } from './whatsapp-notifier.service';

@Injectable()
export class WhatsAppAdminService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly channel: WhatsAppService,
    private readonly notifier: WhatsAppNotifierService,
  ) {}

  async status() {
    const s = this.channel.status();
    const c = this.channel.config;
    const [counts] = await this.dataSource.query(
      `SELECT
         (SELECT count(*)::int FROM whatsapp_client_settings WHERE enabled) AS enabled_clients,
         (SELECT count(*)::int FROM whatsapp_phone_opt_outs) AS opted_out_numbers,
         (SELECT count(*)::int FROM whatsapp_delivery_log WHERE created_at > now() - interval '7 days') AS sent_7d,
         (SELECT count(*)::int FROM whatsapp_delivery_log WHERE created_at > now() - interval '7 days' AND status='FAILED') AS failed_7d`,
    );
    return {
      ...s,
      ready: s.enabled && s.configured,
      webhookConfigured: !!c.appSecret && !!c.verifyToken,
      apiVersion: c.apiVersion,
      language: c.language,
      templates: (Object.keys(WHATSAPP_ALERTS) as WhatsAppAlert[]).map(
        (kind) => ({
          alert: kind,
          label: WHATSAPP_ALERTS[kind].label,
          template: c.templates[kind],
          params: WHATSAPP_ALERTS[kind].params,
          hasLink: kind !== 'TEST',
        }),
      ),
      enabledClients: counts?.enabled_clients ?? 0,
      optedOutNumbers: counts?.opted_out_numbers ?? 0,
      attemptsLast7Days: counts?.sent_7d ?? 0,
      failedLast7Days: counts?.failed_7d ?? 0,
    };
  }

  listClients(search?: string) {
    const q = (search || '').trim();
    return this.dataSource.query(
      `SELECT c.id AS "clientId", c.client_name AS "clientName", c.client_code AS "clientCode",
              COALESCE(w.enabled,false) AS enabled, w.updated_at AS "updatedAt"
         FROM clients c
         LEFT JOIN whatsapp_client_settings w ON w.client_id = c.id
        WHERE c.deleted_at IS NULL
          AND ($1 = '' OR c.client_name ILIKE '%' || $1 || '%' OR c.client_code ILIKE '%' || $1 || '%')
        ORDER BY COALESCE(w.enabled,false) DESC, c.client_name ASC
        LIMIT 500`,
      [q],
    );
  }

  async setClientEnabled(
    clientId: string,
    enabled: boolean,
    adminUserId: string,
  ) {
    const exists = await this.dataSource.query(
      `SELECT id FROM clients WHERE id=$1 AND deleted_at IS NULL`,
      [clientId],
    );
    if (!exists.length) throw new NotFoundException('Client not found');
    await this.dataSource.query(
      `INSERT INTO whatsapp_client_settings (client_id, enabled, updated_by, updated_at)
       VALUES ($1,$2,$3,now())
       ON CONFLICT (client_id) DO UPDATE SET enabled=EXCLUDED.enabled, updated_by=EXCLUDED.updated_by, updated_at=now()`,
      [clientId, enabled, adminUserId],
    );
    return { clientId, enabled };
  }

  deliveries(q: { status?: string; alertType?: string; limit?: number }) {
    return this.dataSource.query(
      `SELECT l.id, l.created_at AS "createdAt", l.updated_at AS "updatedAt", l.alert_type AS "alertType",
              l.template_name AS "template", l.status, l.error,
              CASE WHEN l.phone_last4 IS NULL THEN NULL ELSE '••••' || l.phone_last4 END AS phone,
              u.name AS "userName", c.client_name AS "clientName"
         FROM whatsapp_delivery_log l
         LEFT JOIN users u ON u.id = l.user_id
         LEFT JOIN clients c ON c.id = l.client_id
        WHERE ($1::text IS NULL OR l.status = $1)
          AND ($2::text IS NULL OR l.alert_type = $2)
        ORDER BY l.created_at DESC
        LIMIT $3`,
      [q.status ?? null, q.alertType ?? null, q.limit ?? 100],
    );
  }

  sendTest(adminUserId: string) {
    return this.notifier.sendTest(adminUserId);
  }
}
