import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AccessScopeService, ReqUser } from '../access/access-scope.service';
import { AiCoreService } from '../ai/ai-core.service';
import { EmailService } from '../email/email.service';
import {
  computeCeoFacts,
  computeClientFacts,
  MonthFacts,
  parsePeriod,
  QueryFn,
  ReportSection,
} from './monthly-report.facts';
import {
  allowedNumbers,
  guardNarrative,
  Narrative,
  NARRATIVE_KEYS,
  unsupportedNumbers,
} from './monthly-report.narrative';
import { factRows, renderMonthlyReportPdf } from './monthly-report.pdf';

export type ReportKind = 'CLIENT' | 'CEO';
export type ReportStatus = 'DRAFT' | 'APPROVED' | 'SENT';

/**
 * Other modules (e.g. predictive compliance risk) can contribute a section by
 * providing this token. Their rows become part of the frozen facts.
 */
export const MONTHLY_REPORT_SECTION_PROVIDERS =
  'MONTHLY_REPORT_SECTION_PROVIDERS';
export interface MonthlyReportSectionProvider {
  section(args: {
    kind: ReportKind;
    clientId: string | null;
    period: string;
  }): Promise<ReportSection | null>;
}

export interface MonthlyReportRow {
  id: string;
  kind: ReportKind;
  clientId: string | null;
  clientName?: string | null;
  period: string;
  status: ReportStatus;
  facts: MonthFacts;
  narrative: Narrative;
  narrativeSource: 'AI' | 'TEMPLATE' | 'EDITED';
  aiRejected: Array<{ key: string; numbers: string[] }> | null;
  revision: number;
  generatedAt: string;
  approvedAt: string | null;
  sentAt: string | null;
  sentTo: string | null;
  sendStatus: string | null;
  sendError: string | null;
}

const SELECT = `
  SELECT r.id, r.kind, r.client_id AS "clientId", c.client_name AS "clientName",
         to_char(r.period_month, 'YYYY-MM') AS period, r.status, r.facts, r.narrative,
         r.narrative_source AS "narrativeSource", r.ai_rejected AS "aiRejected",
         r.revision, r.generated_at AS "generatedAt", r.approved_at AS "approvedAt",
         r.sent_at AS "sentAt", r.sent_to AS "sentTo", r.send_status AS "sendStatus",
         r.send_error AS "sendError"
    FROM monthly_reports r
    LEFT JOIN clients c ON c.id = r.client_id`;

const SYSTEM_PROMPT = `You write short monthly compliance reports for Indian labour-law compliance clients.
You receive FACTS as JSON. Write exactly three short paragraphs (2-4 sentences each) as JSON:
{"whatChanged": "...", "atRisk": "...", "nextSteps": "..."}.
Rules: use ONLY numbers that appear in FACTS, copied exactly; never calculate, round or invent numbers;
if a figure is not in FACTS, describe it without a number. Plain, professional English. No markdown.`;

@Injectable()
export class MonthlyReportsService {
  private readonly log = new Logger(MonthlyReportsService.name);

  constructor(
    private readonly ds: DataSource,
    private readonly access: AccessScopeService,
    private readonly ai: AiCoreService,
    private readonly email: EmailService,
    @Optional()
    @Inject(MONTHLY_REPORT_SECTION_PROVIDERS)
    private readonly sectionProviders:
      | MonthlyReportSectionProvider[]
      | null = null,
  ) {}

  private get q(): QueryFn {
    return (sql, params) => this.ds.query(sql, params);
  }

  /* ---------------------------- generation ---------------------------- */

  async computeFacts(
    kind: ReportKind,
    clientId: string | null,
    period: string,
  ): Promise<MonthFacts> {
    let facts: MonthFacts;
    if (kind === 'CLIENT') {
      const [client] = await this.ds.query(
        `SELECT id, client_name AS name FROM clients WHERE id = $1 AND COALESCE(is_deleted,false) = false`,
        [clientId],
      );
      if (!client) throw new NotFoundException('Client not found');
      facts = await computeClientFacts(this.q, client, period);
    } else {
      facts = await computeCeoFacts(this.q, period);
    }
    for (const p of this.sectionProviders ?? []) {
      try {
        const s = await p.section({ kind, clientId, period });
        if (s) facts.sections.push(s);
      } catch (e) {
        this.log.warn(`Report section skipped: ${(e as Error).message}`);
      }
    }
    return facts;
  }

  async writeNarrative(facts: MonthFacts, userId?: string) {
    let aiJson: Record<string, unknown> | null = null;
    let model: string | null = null;
    try {
      if (await this.ai.isReady()) {
        const res = await this.ai.completeWithTracking(
          SYSTEM_PROMPT,
          `FACTS:\n${JSON.stringify(facts)}`,
          {
            clientId: facts.kind === 'CLIENT' ? facts.clientId : undefined,
            userId,
            module: 'monthly-report',
          },
        );
        if (res) {
          aiJson = JSON.parse(res.content) as Record<string, unknown>;
          model = res.model;
        }
      }
    } catch (e) {
      this.log.warn(
        `AI narrative unavailable, using template: ${(e as Error).message}`,
      );
      aiJson = null;
    }
    const guarded = guardNarrative(aiJson, facts);
    return {
      narrative: guarded.narrative,
      source: guarded.usedAi ? ('AI' as const) : ('TEMPLATE' as const),
      rejected: guarded.rejected,
      model: guarded.usedAi ? model : null,
    };
  }

  /**
   * Create or refresh the DRAFT for one report. A SENT report is history and
   * is never overwritten; an APPROVED one returns to DRAFT for re-review.
   */
  async generate(
    kind: ReportKind,
    clientId: string | null,
    period: string,
    actor: string,
    userId?: string,
  ) {
    const p = parsePeriod(period);
    const facts = await this.computeFacts(kind, clientId, period);
    const text = await this.writeNarrative(facts, userId);
    const where =
      kind === 'CLIENT'
        ? `kind = 'CLIENT' AND client_id = $1 AND period_month = $2`
        : `kind = 'CEO' AND period_month = $2`;
    const [existing] = await this.ds.query(
      `SELECT id, status FROM monthly_reports WHERE ${where}`,
      [clientId, p.start],
    );
    if (existing?.status === 'SENT')
      throw new ConflictException(
        'This report has already been sent and is kept as history.',
      );
    const params = [
      kind,
      clientId,
      p.start,
      JSON.stringify(facts),
      JSON.stringify(text.narrative),
      text.source,
      text.model,
      text.rejected.length ? JSON.stringify(text.rejected) : null,
      actor.slice(0, 60),
    ];
    let id: string;
    if (existing) {
      await this.ds.query(
        `UPDATE monthly_reports SET status='DRAFT', facts=$4::jsonb, narrative=$5::jsonb, narrative_source=$6,
           ai_model=$7, ai_rejected=$8::jsonb, generated_by=$9, generated_at=now(), revision=revision+1,
           approved_by=NULL, approved_at=NULL, edited_by=NULL, edited_at=NULL, updated_at=now()
         WHERE id=$10 AND kind=$1 AND client_id IS NOT DISTINCT FROM $2 AND period_month=$3`,
        [...params, existing.id],
      );
      id = existing.id;
    } else {
      const [row] = await this.ds.query(
        `INSERT INTO monthly_reports (kind, client_id, period_month, facts, narrative, narrative_source, ai_model, ai_rejected, generated_by)
         VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8::jsonb,$9) RETURNING id`,
        params,
      );
      id = row.id;
    }
    return this.byId(id);
  }

  /** Cron entry: drafts for every active client and the CEO, skipping existing ones. */
  async generateAllDrafts(period: string) {
    const p = parsePeriod(period);
    const clients: Array<{ id: string }> = await this.ds.query(
      `SELECT c.id FROM clients c
        WHERE c.is_active = true AND COALESCE(c.is_deleted,false) = false
          AND NOT EXISTS (SELECT 1 FROM monthly_reports r
                           WHERE r.kind='CLIENT' AND r.client_id=c.id AND r.period_month=$1)`,
      [p.start],
    );
    let created = 0;
    let failed = 0;
    for (const c of clients) {
      try {
        await this.generate('CLIENT', c.id, period, 'CRON');
        created++;
      } catch (e) {
        failed++;
        this.log.error(
          `Monthly report draft failed for client ${c.id}: ${(e as Error).message}`,
        );
      }
    }
    const [ceo] = await this.ds.query(
      `SELECT 1 FROM monthly_reports WHERE kind='CEO' AND period_month=$1`,
      [p.start],
    );
    if (!ceo) {
      await this.generate('CEO', null, period, 'CRON');
      created++;
    }
    return { created, failed };
  }

  /* ------------------------------ access ------------------------------ */

  private async byId(id: string): Promise<MonthlyReportRow> {
    const [row] = await this.ds.query(`${SELECT} WHERE r.id = $1`, [id]);
    if (!row) throw new NotFoundException('Report not found');
    return row;
  }

  /** Who may review (edit/approve/send/regenerate) a report. */
  private async assertReviewer(
    user: ReqUser,
    kind: ReportKind,
    clientId: string | null,
  ) {
    if (user.roleCode === 'ADMIN') return;
    if (kind === 'CEO' && user.roleCode === 'CCO') return;
    if (kind === 'CLIENT' && user.roleCode === 'CRM' && clientId) {
      await this.access.assertClientAllowed(user, clientId);
      return;
    }
    throw new ForbiddenException('You cannot review this report');
  }

  /** Who may read a report, and whether drafts are visible to them. */
  private async assertReader(user: ReqUser, row: MonthlyReportRow) {
    const published = row.status !== 'DRAFT';
    if (row.kind === 'CEO') {
      if (['ADMIN', 'CCO'].includes(user.roleCode)) return;
      if (user.roleCode === 'CEO' && published) return;
      throw new NotFoundException('Report not found');
    }
    if (user.roleCode === 'CLIENT') {
      if (
        published &&
        user.userType !== 'BRANCH' &&
        user.clientId === row.clientId
      )
        return;
      throw new NotFoundException('Report not found');
    }
    if (user.roleCode === 'ADMIN') return;
    if (user.roleCode === 'CRM') {
      await this.access.assertClientAllowed(user, row.clientId as string);
      return;
    }
    if (user.roleCode === 'CCO') {
      await this.access.assertCcoClientAllowed(user, row.clientId as string);
      return;
    }
    if (user.roleCode === 'CEO' && published) return;
    throw new NotFoundException('Report not found');
  }

  async get(user: ReqUser, id: string) {
    const row = await this.byId(id);
    await this.assertReader(user, row);
    return { ...row, factRows: factRows(row.facts) };
  }

  async pdf(user: ReqUser, id: string) {
    const row = await this.byId(id);
    await this.assertReader(user, row);
    const buf = await renderMonthlyReportPdf({
      facts: row.facts,
      narrative: row.narrative,
      status: row.status,
      approvedAt: row.approvedAt,
    });
    const name =
      row.kind === 'CEO'
        ? 'ceo'
        : (row.clientName || 'client').replace(/[^A-Za-z0-9]+/g, '-');
    return { buf, filename: `monthly-report-${name}-${row.period}.pdf` };
  }

  /** Staff list. CRM: assigned clients only. CCO/ADMIN: everything they review. CEO: published. */
  async listForStaff(
    user: ReqUser,
    query: { kind?: string; period?: string; clientId?: string },
  ) {
    const params: unknown[] = [];
    const where: string[] = [];
    const kind =
      query.kind === 'CEO' ? 'CEO' : query.kind === 'CLIENT' ? 'CLIENT' : null;
    if (kind) {
      params.push(kind);
      where.push(`r.kind = $${params.length}`);
    }
    if (query.period) {
      params.push(parsePeriod(query.period).start);
      where.push(`r.period_month = $${params.length}`);
    }
    if (query.clientId) {
      params.push(query.clientId);
      where.push(`r.client_id = $${params.length}`);
    }
    if (user.roleCode === 'CRM') {
      const scope = await this.access.getScope(user);
      params.push(scope.clientIds ?? []);
      where.push(
        `r.kind = 'CLIENT' AND r.client_id = ANY($${params.length}::uuid[])`,
      );
    } else if (user.roleCode === 'CCO') {
      params.push(await this.access.getCcoClientIds(user.userId ?? user.id));
      where.push(
        `(r.kind = 'CEO' OR r.client_id = ANY($${params.length}::uuid[]))`,
      );
    } else if (user.roleCode === 'CEO') {
      where.push(`r.status <> 'DRAFT'`);
    } else if (user.roleCode !== 'ADMIN') {
      throw new ForbiddenException();
    }
    const rows: MonthlyReportRow[] = await this.ds.query(
      `${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY r.period_month DESC, r.kind DESC, c.client_name LIMIT 500`,
      params,
    );
    return rows.map(({ facts, narrative, ...rest }) => ({
      ...rest,
      complianceScore: facts?.complianceScore ?? null,
      scoreChange: facts?.scoreChange ?? null,
    }));
  }

  /** Client portal history: approved/sent reports of the user's own client only. */
  async listForClient(user: ReqUser) {
    if (
      user.roleCode !== 'CLIENT' ||
      !user.clientId ||
      user.userType === 'BRANCH'
    )
      throw new ForbiddenException();
    const rows: MonthlyReportRow[] = await this.ds.query(
      `${SELECT} WHERE r.kind = 'CLIENT' AND r.client_id = $1 AND r.status IN ('APPROVED','SENT')
       ORDER BY r.period_month DESC`,
      [user.clientId],
    );
    return rows.map(({ facts, narrative, aiRejected, ...rest }) => ({
      ...rest,
      complianceScore: facts?.complianceScore ?? null,
      scoreChange: facts?.scoreChange ?? null,
    }));
  }

  /* ----------------------------- workflow ----------------------------- */

  async regenerate(user: ReqUser, id: string) {
    const row = await this.byId(id);
    await this.assertReviewer(user, row.kind, row.clientId);
    return this.generate(
      row.kind,
      row.clientId,
      row.period,
      `USER:${user.id}`.slice(0, 60),
      user.id,
    );
  }

  async generateFor(
    user: ReqUser,
    kind: ReportKind,
    clientId: string | null,
    period: string,
  ) {
    await this.assertReviewer(user, kind, kind === 'CLIENT' ? clientId : null);
    if (kind === 'CLIENT' && !clientId)
      throw new BadRequestException('clientId is required');
    return this.generate(
      kind,
      kind === 'CLIENT' ? clientId : null,
      period,
      `USER:${user.id}`.slice(0, 60),
      user.id,
    );
  }

  async updateNarrative(user: ReqUser, id: string, text: Narrative) {
    const row = await this.byId(id);
    await this.assertReviewer(user, row.kind, row.clientId);
    if (row.status !== 'DRAFT')
      throw new ConflictException(
        'Only a draft can be edited. Regenerate to start a new draft.',
      );
    const allowed = allowedNumbers(row.facts);
    const warnings = NARRATIVE_KEYS.flatMap((k) =>
      unsupportedNumbers(text[k], allowed).map((num) => ({
        key: k,
        number: num,
      })),
    );
    await this.ds.query(
      `UPDATE monthly_reports SET narrative=$2::jsonb, narrative_source='EDITED', edited_by=$3, edited_at=now(), updated_at=now()
        WHERE id=$1 AND status='DRAFT'`,
      [id, JSON.stringify(text), user.id],
    );
    return { ...(await this.get(user, id)), warnings };
  }

  async approve(user: ReqUser, id: string) {
    const row = await this.byId(id);
    await this.assertReviewer(user, row.kind, row.clientId);
    const res = await this.ds.query(
      `UPDATE monthly_reports SET status='APPROVED', approved_by=$2, approved_at=now(), updated_at=now()
        WHERE id=$1 AND status='DRAFT' RETURNING id`,
      [id, user.id],
    );
    if (!res.length)
      throw new ConflictException('Only a draft can be approved.');
    return this.get(user, id);
  }

  async recipients(
    row: MonthlyReportRow,
  ): Promise<{ to: string[]; reason?: string }> {
    if (row.kind === 'CEO') {
      const rows: Array<{ email: string }> = await this.ds.query(
        `SELECT DISTINCT LOWER(u.email) AS email FROM users u JOIN roles r ON r.id = u.role_id
          WHERE r.code = 'CEO' AND u.is_active = true AND u.deleted_at IS NULL AND COALESCE(u.email,'') <> ''`,
        [],
      );
      return { to: rows.map((r) => r.email) };
    }
    const [policy] = await this.ds.query(
      `SELECT enabled FROM client_communication_policies WHERE client_id=$1 AND comm_type='MONTHLY_REPORT'`,
      [row.clientId],
    );
    if (policy && policy.enabled === false)
      return {
        to: [],
        reason:
          'Monthly report emails are switched off in this client’s communication settings.',
      };
    const rows: Array<{ email: string }> = await this.ds.query(
      `SELECT DISTINCT LOWER(TRIM(email)) AS email FROM client_department_contacts
        WHERE client_id=$1 AND department='COMPLIANCE' AND is_active=true AND COALESCE(TRIM(email),'') <> ''`,
      [row.clientId],
    );
    return rows.length
      ? { to: rows.map((r) => r.email) }
      : {
          to: [],
          reason:
            'No active compliance contacts are configured for this client.',
        };
  }

  /** Explicit, reviewer-initiated send. Nothing is ever emailed before approval. */
  async send(user: ReqUser, id: string) {
    const row = await this.byId(id);
    await this.assertReviewer(user, row.kind, row.clientId);
    if (row.status !== 'APPROVED')
      throw new ConflictException(
        row.status === 'SENT'
          ? 'This report was already sent.'
          : 'Approve the report before sending it.',
      );
    const { to, reason } = await this.recipients(row);
    if (!to.length) throw new BadRequestException(reason || 'No recipients.');
    const pdf = await renderMonthlyReportPdf({
      facts: row.facts,
      narrative: row.narrative,
      status: row.status,
    });
    const who =
      row.kind === 'CLIENT'
        ? row.facts.kind === 'CLIENT'
          ? row.facts.clientName
          : ''
        : 'StatCo portfolio';
    const esc = (s: string) =>
      s.replace(
        /[&<>"]/g,
        (ch) =>
          ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[
            ch
          ] as string,
      );
    const body =
      NARRATIVE_KEYS.map((k) => `<p>${esc(row.narrative[k])}</p>`).join('') +
      `<table style="border-collapse:collapse;font-size:13px">${factRows(
        row.facts,
      )
        .map(
          ([a, b]) =>
            `<tr><td style="padding:4px 12px 4px 0;color:#555">${esc(a)}</td><td style="padding:4px 0"><b>${esc(b)}</b></td></tr>`,
        )
        .join('')}</table><p>The full report is attached as a PDF.</p>`;
    const result = await this.email.send(
      to,
      `Monthly compliance report — ${who} — ${row.facts.periodLabel}`,
      `Monthly compliance report · ${row.facts.periodLabel}`,
      body,
      undefined,
      {
        attachments: [
          {
            filename: `monthly-report-${row.period}.pdf`,
            content: pdf,
            contentType: 'application/pdf',
          },
        ],
      },
    );
    const ok = 'ok' in result && result.ok;
    const skipped = 'skipped' in result;
    const sendStatus = ok ? 'SENT' : skipped ? 'SKIPPED' : 'FAILED';
    await this.ds.query(
      `UPDATE monthly_reports SET status = CASE WHEN $2 = 'SENT' THEN 'SENT' ELSE status END,
         sent_at = CASE WHEN $2 = 'SENT' THEN now() ELSE sent_at END, sent_by=$3, sent_to=$4,
         send_status=$2, send_error=$5, updated_at=now()
       WHERE id=$1 AND status='APPROVED'`,
      [
        id,
        sendStatus,
        user.id,
        to.join(','),
        ok
          ? null
          : skipped
            ? 'Email is disabled on this server (EMAIL_ENABLED is not true).'
            : ((result as { error?: string }).error ?? 'Unknown error'),
      ],
    );
    return this.get(user, id);
  }
}
