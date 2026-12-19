import { branchCorrectionRecipient } from './audit-correction-recipient';
import { NonComplianceEngineService } from '../automation/services/non-compliance-engine.service';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { ReqUser } from '../access/access-scope.service';
import { AssignmentsService } from '../assignments/assignments.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  CATALOGUE_VERSION,
  ENTRY_CATEGORIES,
  EntryItem,
  entryScore,
} from './statutory-audit-entry.catalogue';

const POINT_STATUSES = ['COMPLIED', 'NON_COMPLIED', 'NOT_APPLICABLE'];
/** The audit is with the CRM for review: submitted, and not yet closed. */
const UNDER_REVIEW = ['SUBMITTED', 'CORRECTION_PENDING'];
export const NC_WITHDRAWN_NOTE =
  'Withdrawn: the auditor corrected this point after a CRM query, and the CRM accepted the correction.';

export interface PointChange {
  status: string;
  answer: string;
  remarks?: string;
}

/**
 * CRM queries on single points of a submitted statutory checklist.
 *
 * A submitted checklist stays locked. The one way a point changes afterwards
 * is here: the CRM asks about it, the auditor replies and may correct that
 * point, and the CRM accepts. Non-compliances already sent to the client are
 * raised or withdrawn only when the CRM accepts, never on the auditor's reply
 * alone.
 */
@Injectable()
export class StatutoryEntryPointQueriesService {
  private readonly logger = new Logger(StatutoryEntryPointQueriesService.name);
  constructor(
    private readonly ds: DataSource,
    private readonly assignments: AssignmentsService,
    private readonly notifications: NotificationsService,
    @Optional() private readonly ncEngine?: NonComplianceEngineService,
  ) {}

  private async audit(em: EntityManager, id: string, lock = false) {
    const [audit] = await em.query(
      `SELECT id, status, audit_code, client_id, branch_id, assigned_auditor_id, contractor_user_id
         FROM audits WHERE id=$1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    if (!audit) throw new NotFoundException('Audit not found');
    return audit;
  }

  private async forCrm(
    user: ReqUser,
    em: EntityManager,
    id: string,
    lock = false,
  ) {
    if (user.roleCode !== 'CRM')
      throw new ForbiddenException('CRM access only');
    const audit = await this.audit(em, id, lock);
    if (
      !(await this.assignments.isClientAssignedToCrm(
        audit.client_id,
        user.userId,
      ))
    )
      throw new ForbiddenException('Client not assigned to this CRM');
    return audit;
  }

  private async forAuditor(
    user: ReqUser,
    em: EntityManager,
    id: string,
    lock = false,
  ) {
    if (user.roleCode !== 'AUDITOR')
      throw new ForbiddenException('Auditor access only');
    const audit = await this.audit(em, id, lock);
    if (audit.assigned_auditor_id !== user.userId)
      throw new ForbiddenException('Not your audit');
    return audit;
  }

  private async session(em: EntityManager, id: string) {
    const [session] = await em.query(
      'SELECT * FROM audit_entry_sessions WHERE audit_id=$1',
      [id],
    );
    if (!session)
      throw new BadRequestException('This audit has no statutory checklist');
    if (session.catalogue_version !== CATALOGUE_VERSION)
      throw new ConflictException(
        'Checklist version changed; contact your administrator',
      );
    return session;
  }

  private items(session: any): (EntryItem & { category: string })[] {
    return ENTRY_CATEGORIES.filter((c) =>
      session.categories.includes(c.name),
    ).flatMap((c) => c.items.map((item) => ({ ...item, category: c.name })));
  }

  /** A point may be queried or corrected only while the report is not yet approved. */
  private async assertOpenForReview(
    em: EntityManager,
    audit: any,
    session: any,
  ) {
    if (!session.submitted_at || !UNDER_REVIEW.includes(audit.status))
      throw new ConflictException(
        'Points can be queried only after the checklist is submitted and before the audit is closed',
      );
    const [report] = await em.query(
      'SELECT status, held_at FROM audit_reports WHERE audit_id=$1 ORDER BY updated_at DESC LIMIT 1',
      [audit.id],
    );
    if (report && ['APPROVED', 'PUBLISHED'].includes(report.status))
      throw new ConflictException(
        'The report is already approved; send it back before querying a point',
      );
  }

  private view(rows: any[], answers: any[]) {
    return rows.map((q) => {
      const now = answers.find((a) => a.item_id === q.item_id);
      const before = q.snapshot || {};
      return {
        id: q.id,
        itemId: q.item_id,
        question: q.question,
        status: q.status,
        raisedAt: q.raised_at,
        raisedByName: q.raised_by_name || null,
        reply: q.reply,
        repliedAt: q.replied_at,
        repliedByName: q.replied_by_name || null,
        resolvedAt: q.resolved_at,
        resolutionNote: q.resolution_note,
        before: {
          status: before.status ?? null,
          answer: before.answer ?? null,
          remarks: before.remarks ?? null,
        },
        // Only an unresolved query compares against the live point; a resolved
        // one keeps what was recorded when it was closed.
        changed:
          q.status === 'RESOLVED'
            ? !!before.changedTo
            : !!now &&
              (now.status !== before.status ||
                now.answer !== before.answer ||
                (now.remarks || '') !== (before.remarks || '')),
        after: q.status === 'RESOLVED' ? before.changedTo || null : null,
      };
    });
  }

  private queryRows(em: EntityManager, id: string) {
    return em.query(
      `SELECT q.*, r.name AS raised_by_name, p.name AS replied_by_name
         FROM audit_entry_point_queries q
         LEFT JOIN users r ON r.id = q.raised_by
         LEFT JOIN users p ON p.id = q.replied_by
        WHERE q.audit_id=$1
        ORDER BY (q.status='RESOLVED'), q.raised_at`,
      [id],
    );
  }

  /** CRM: the whole submitted checklist, read-only, with every query on it. */
  async crmRead(user: ReqUser, id: string) {
    const em = this.ds.manager;
    const audit = await this.forCrm(user, em, id);
    const session = await this.session(em, id);
    const [
      answers,
      evidence,
      documents,
      rows,
      [report],
      voiceNotes,
      siteCheckins,
    ] = await Promise.all([
      em.query(
        'SELECT item_id, answer, status, remarks, version, updated_at FROM audit_entry_answers WHERE audit_id=$1',
        [id],
      ),
      em.query(
        'SELECT item_id, filename, artifact_brief, captured_at, uploaded_at, latitude, longitude, accuracy_m FROM audit_entry_evidence WHERE audit_id=$1',
        [id],
      ),
      em.query(
        'SELECT DISTINCT ON (item_id) item_id, filename, review_status FROM audit_entry_documents WHERE audit_id=$1 ORDER BY item_id, revision DESC',
        [id],
      ),
      this.queryRows(em, id),
      em.query(
        'SELECT status FROM audit_reports WHERE audit_id=$1 ORDER BY updated_at DESC LIMIT 1',
        [id],
      ),
      // What the auditor's device recorded onsite. Never the recording itself.
      em.query(
        'SELECT item_id, duration_s, recorded_at FROM audit_entry_voice_notes WHERE audit_id=$1',
        [id],
      ),
      em.query(
        'SELECT c.id, c.checked_in_at, c.latitude, c.longitude, c.accuracy_m, u.name AS auditor_name FROM audit_entry_site_checkins c LEFT JOIN users u ON u.id=c.user_id WHERE c.audit_id=$1 ORDER BY c.checked_in_at',
        [id],
      ),
    ]);
    const canQuery =
      !!session.submitted_at &&
      UNDER_REVIEW.includes(audit.status) &&
      !['APPROVED', 'PUBLISHED'].includes(report?.status);
    return {
      audit: { id: audit.id, code: audit.audit_code, status: audit.status },
      mode: session.audit_mode,
      submittedAt: session.submitted_at,
      canQuery,
      siteCheckins: (siteCheckins || []).map((c: any) => ({
        id: c.id,
        checked_in_at: c.checked_in_at,
        latitude: c.latitude,
        longitude: c.longitude,
        accuracy_m: c.accuracy_m,
        auditorName: c.auditor_name || null,
      })),
      items: this.items(session).map((item) => {
        const answer = answers.find((a: any) => a.item_id === item.id) || null;
        const artifact = evidence.find((e: any) => e.item_id === item.id);
        const document = documents.find((d: any) => d.item_id === item.id);
        const voice = (voiceNotes || []).find(
          (v: any) => v.item_id === item.id,
        );
        return {
          id: item.id,
          serial: item.serial,
          category: item.category,
          statute: item.statute,
          legalProvision: item.legalProvision,
          description: item.description,
          riskType: item.riskType,
          answer,
          artifact: artifact
            ? {
                filename: artifact.filename,
                brief: artifact.artifact_brief || '',
                captured_at: artifact.captured_at ?? null,
                uploaded_at: artifact.uploaded_at ?? null,
                latitude: artifact.latitude ?? null,
                longitude: artifact.longitude ?? null,
                accuracy_m: artifact.accuracy_m ?? null,
              }
            : null,
          voiceNote: voice
            ? { durationS: voice.duration_s, recordedAt: voice.recorded_at }
            : null,
          document: document
            ? {
                filename: document.filename,
                reviewStatus: document.review_status,
              }
            : null,
        };
      }),
      queries: this.view(rows, answers),
    };
  }

  /** CRM: the auditor's spoken note on one point, to listen to during review. */
  async crmVoiceNote(user: ReqUser, id: string, itemId: string) {
    const em = this.ds.manager;
    await this.forCrm(user, em, id);
    const session = await this.session(em, id);
    if (!this.items(session).some((item) => item.id === itemId))
      throw new NotFoundException('Voice note not found');
    const [note] = await em.query(
      'SELECT mime_type, content FROM audit_entry_voice_notes WHERE audit_id=$1 AND item_id=$2',
      [id, itemId],
    );
    if (!note) throw new NotFoundException('Voice note not found');
    return note as { mime_type: string; content: Buffer };
  }

  /** CRM: ask the auditor about one point. */
  async raise(user: ReqUser, id: string, itemId: string, question: string) {
    const text = typeof question === 'string' ? question.trim() : '';
    if (text.length < 5 || text.length > 2000)
      throw new BadRequestException(
        'Write a query between 5 and 2000 characters',
      );
    const result = await this.ds.transaction(async (em) => {
      const audit = await this.forCrm(user, em, id, true);
      const session = await this.session(em, id);
      await this.assertOpenForReview(em, audit, session);
      const item = this.items(session).find((i) => i.id === itemId);
      if (!item)
        throw new BadRequestException('Point is outside this audit scope');
      const [answer] = await em.query(
        'SELECT answer, status, remarks, version FROM audit_entry_answers WHERE audit_id=$1 AND item_id=$2',
        [id, itemId],
      );
      if (!answer)
        throw new BadRequestException('This point has no saved answer');
      const inserted = await em.query(
        `INSERT INTO audit_entry_point_queries(audit_id,item_id,question,snapshot,raised_by)
         VALUES($1,$2,$3,$4::jsonb,$5)
         ON CONFLICT (audit_id,item_id) WHERE status <> 'RESOLVED' DO NOTHING
         RETURNING id`,
        [id, itemId, text, JSON.stringify(answer), user.userId],
      );
      if (!inserted.length)
        throw new ConflictException(
          'This point already has a query in progress; resolve it first',
        );
      return { id: inserted[0].id as string, audit, item };
    });
    await this.tell(
      result.audit.assigned_auditor_id,
      user,
      'CRM',
      result.audit,
      {
        subject:
          `CRM query on audit ${result.audit.audit_code || ''}: point ${result.item.serial}`.trim(),
        message: `${result.item.description}\n\nQuery: ${text}\n\nOpen the audit's statutory checklist and choose "CRM queries" to reply.`,
      },
    );
    return { id: result.id, status: 'OPEN' };
  }

  /** Auditor: the queries on one audit, each with the point it is about. */
  async auditorRead(user: ReqUser, id: string) {
    const em = this.ds.manager;
    const audit = await this.forAuditor(user, em, id);
    const [session] = await em.query(
      'SELECT * FROM audit_entry_sessions WHERE audit_id=$1',
      [id],
    );
    if (!session)
      return {
        audit: { id, code: audit.audit_code, status: audit.status },
        mode: null,
        queries: [],
      };
    const [answers, rows] = await Promise.all([
      em.query(
        'SELECT item_id, answer, status, remarks, version FROM audit_entry_answers WHERE audit_id=$1',
        [id],
      ),
      this.queryRows(em, id),
    ]);
    const items = this.items(session);
    return {
      audit: { id, code: audit.audit_code, status: audit.status },
      mode: session.audit_mode,
      queries: this.view(rows, answers).map((q) => {
        const item = items.find((i) => i.id === q.itemId);
        return {
          ...q,
          item: item
            ? {
                serial: item.serial,
                category: item.category,
                statute: item.statute,
                description: item.description,
                answerOptions: item.answerOptions,
              }
            : null,
          current: answers.find((a: any) => a.item_id === q.itemId) || null,
        };
      }),
    };
  }

  /** Auditor: reply to a query and, if the point was wrong, correct that one point. */
  async reply(
    user: ReqUser,
    id: string,
    queryId: string,
    reply: string,
    change?: PointChange | null,
  ) {
    const text = typeof reply === 'string' ? reply.trim() : '';
    if (text.length < 5 || text.length > 2000)
      throw new BadRequestException(
        'Write a reply between 5 and 2000 characters',
      );
    const result = await this.ds.transaction(async (em) => {
      const audit = await this.forAuditor(user, em, id, true);
      const session = await this.session(em, id);
      const [query] = await em.query(
        'SELECT * FROM audit_entry_point_queries WHERE id=$1 AND audit_id=$2 FOR UPDATE',
        [queryId, id],
      );
      if (!query) throw new NotFoundException('Query not found');
      if (query.status !== 'OPEN')
        throw new ConflictException('This query has already been answered');
      let changed = false;
      if (change) {
        await this.assertOpenForReview(em, audit, session);
        const item = this.items(session).find((i) => i.id === query.item_id);
        if (!item)
          throw new BadRequestException('Point is outside this audit scope');
        const answer =
          typeof change.answer === 'string' ? change.answer.trim() : '';
        const remarks =
          typeof change.remarks === 'string' ? change.remarks.trim() : '';
        if (!answer || !POINT_STATUSES.includes(change.status))
          throw new BadRequestException(
            'Answer and compliance status are required',
          );
        if (change.status !== 'COMPLIED' && !remarks)
          throw new BadRequestException(
            'Explain non-compliance or non-applicability in remarks',
          );
        if (item.answerOptions?.length && !item.answerOptions.includes(answer))
          throw new BadRequestException('Select a listed answer');
        if (session.audit_mode === 'ONLINE' && change.status === 'COMPLIED') {
          const [document] = await em.query(
            'SELECT review_status FROM audit_entry_documents WHERE audit_id=$1 AND item_id=$2 ORDER BY revision DESC LIMIT 1',
            [id, query.item_id],
          );
          if (document?.review_status !== 'APPROVED')
            throw new BadRequestException(
              'Online compliance requires an approved auditee document',
            );
        }
        const updated = await em.query(
          `WITH changed AS (UPDATE audit_entry_answers
              SET answer=$3, status=$4, remarks=$5, updated_by=$6, updated_at=now(), version=version+1
            WHERE audit_id=$1 AND item_id=$2
              AND (answer, status, remarks) IS DISTINCT FROM ($3, $4, $5)
            RETURNING item_id) SELECT item_id FROM changed`,
          [id, query.item_id, answer, change.status, remarks, user.userId],
        );
        changed = updated.length > 0;
        if (changed) {
          const answers = await em.query(
            'SELECT item_id, status FROM audit_entry_answers WHERE audit_id=$1',
            [id],
          );
          // A submitted score is locked in the database; this transaction may
          // change it for this audit only (20261217_audit_query_correction_score.sql).
          // The id is read back from the row: the rule compares it as text, and
          // the id in the address may be typed in capitals.
          await em.query(
            `SELECT set_config('statco.audit_query_correction', id::text, true) FROM audits WHERE id=$1`,
            [id],
          );
          await em.query(
            'UPDATE audits SET score=$2, score_calculated_at=now(), updated_at=now() WHERE id=$1',
            [id, entryScore(this.items(session), answers).percentage],
          );
        }
      }
      await em.query(
        `UPDATE audit_entry_point_queries SET status='ANSWERED', reply=$2, replied_by=$3, replied_at=now() WHERE id=$1`,
        [queryId, text, user.userId],
      );
      return { audit, raisedBy: query.raised_by as string, changed };
    });
    await this.tell(result.raisedBy, user, 'AUDITOR', result.audit, {
      subject:
        `Auditor replied to your query on audit ${result.audit.audit_code || ''}`.trim(),
      message: `${text}\n\n${result.changed ? "The auditor corrected the point. Review the change and accept it from the audit's statutory points." : 'The point was not changed.'}`,
    });
    return { id: queryId, status: 'ANSWERED', changed: result.changed };
  }

  /**
   * CRM: close a query. If the auditor corrected the point, this is where the
   * correction reaches the client: a new non-compliance is raised, or the one
   * already sent is withdrawn.
   */
  async resolve(user: ReqUser, id: string, queryId: string, note?: string) {
    const text = typeof note === 'string' ? note.trim().slice(0, 2000) : '';
    return this.ds.transaction(async (em) => {
      const audit = await this.forCrm(user, em, id, true);
      const session = await this.session(em, id);
      const [query] = await em.query(
        'SELECT * FROM audit_entry_point_queries WHERE id=$1 AND audit_id=$2 FOR UPDATE',
        [queryId, id],
      );
      if (!query) throw new NotFoundException('Query not found');
      if (query.status === 'RESOLVED')
        throw new ConflictException('This query is already resolved');
      const [answer] = await em.query(
        'SELECT answer, status, remarks FROM audit_entry_answers WHERE audit_id=$1 AND item_id=$2',
        [id, query.item_id],
      );
      const before = query.snapshot || {};
      const changed =
        !!answer &&
        (answer.status !== before.status ||
          answer.answer !== before.answer ||
          (answer.remarks || '') !== (before.remarks || ''));
      let nonCompliance: 'RAISED' | 'WITHDRAWN' | 'UPDATED' | null = null;
      if (
        changed &&
        answer.status === before.status &&
        answer.status === 'NON_COMPLIED'
      ) {
        // Still non-complied, but the finding was reworded: the client must
        // read the accepted wording, not the one sent at submission.
        await this.assertOpenForReview(em, audit, session);
        const item = this.items(session).find((i) => i.id === query.item_id)!;
        const updated = await em.query(
          `WITH changed AS (UPDATE audit_non_compliances SET remark=$3, updated_at=now()
            WHERE audit_id=$1 AND entry_item_id=$2 AND status NOT IN ('ACCEPTED','CLOSED')
              AND remark IS DISTINCT FROM $3
            RETURNING id) SELECT id FROM changed`,
          [id, item.id, this.ncRemark(item, answer)],
        );
        if (updated.length) nonCompliance = 'UPDATED';
        else {
          // The correction was already accepted, and the auditor then saved the
          // point as Non-complied again: the finding still stands. Same rule as
          // a second submission. A change made before the acceptance was dealt
          // with by it, and an unchanged point never gets here.
          const [reopened] = await em.query(
            `WITH changed AS (UPDATE audit_non_compliances nc
                SET status='NC_RAISED', remark=$3, closed_at=NULL, due_date=NULL,
                    vendor_window_until=NULL, published_at=now(), updated_at=now()
               FROM audit_entry_answers a
              WHERE nc.audit_id=$1 AND nc.entry_item_id=$2
                AND a.audit_id=nc.audit_id AND a.item_id=nc.entry_item_id
                AND nc.status IN ('ACCEPTED','CLOSED') AND nc.closed_at < a.updated_at
              RETURNING nc.id) SELECT id FROM changed`,
            [id, item.id, this.ncRemark(item, answer)],
          );
          if (reopened) {
            nonCompliance = 'RAISED';
            await this.ncEngine?.createTaskForNc(reopened.id, em);
            await em.query(
              `INSERT INTO audit_logs(entity_type,entity_id,action,performed_by,snapshot) VALUES('AUDIT_NC',$1,'NC_RAISED_AGAIN',$2,$3::jsonb)`,
              [
                reopened.id,
                user.userId,
                JSON.stringify({ auditId: id, queryId }),
              ],
            );
          }
        }
      }
      if (changed && answer.status !== before.status) {
        await this.assertOpenForReview(em, audit, session);
        const item = this.items(session).find((i) => i.id === query.item_id)!;
        if (answer.status === 'NON_COMPLIED') {
          const raised = await em.query(
            `INSERT INTO audit_non_compliances(audit_id,entry_item_id,document_name,remark,requested_to_role,requested_to_user_id,status,published_at)
             VALUES($1,$2,$3,$4,$5,$6,'NC_RAISED',now())
             ON CONFLICT(audit_id,entry_item_id) WHERE entry_item_id IS NOT NULL
             DO UPDATE SET status='NC_RAISED', remark=EXCLUDED.remark, closed_at=NULL, published_at=now(), updated_at=now()
               WHERE audit_non_compliances.status IN ('ACCEPTED','CLOSED')
             RETURNING id`,
            [
              id,
              item.id,
              item.description.slice(0, 512),
              this.ncRemark(item, answer),
              audit.contractor_user_id ? 'CONTRACTOR' : 'BRANCH',
              audit.contractor_user_id ||
                (await branchCorrectionRecipient(
                  em,
                  audit.client_id,
                  audit.branch_id,
                )),
            ],
          );
          if (raised.length) {
            nonCompliance = 'RAISED';
            await this.ncEngine?.createTaskForNc(raised[0].id, em);
          }
        } else if (before.status === 'NON_COMPLIED') {
          const withdrawn = await em.query(
            `WITH changed AS (UPDATE audit_non_compliances
                SET status='CLOSED', closed_at=now(), updated_at=now(),
                    remark=concat_ws(E'\n', remark, $3::text)
              WHERE audit_id=$1 AND entry_item_id=$2 AND status NOT IN ('ACCEPTED','CLOSED')
              RETURNING id) SELECT id FROM changed`,
            [id, item.id, NC_WITHDRAWN_NOTE],
          );
          if (withdrawn.length) {
            nonCompliance = 'WITHDRAWN';
            await this.ncEngine?.closeTasksForNc(withdrawn[0].id, em);
          }
        }
      }
      if (nonCompliance === 'RAISED' || nonCompliance === 'WITHDRAWN') {
        const [open] = await em.query(
          `SELECT (SELECT count(*)::int FROM audit_non_compliances WHERE audit_id=$1 AND status NOT IN ('ACCEPTED','CLOSED')) AS ncs,
                  EXISTS(SELECT 1 FROM audit_checklist_items WHERE audit_id=$1 AND status='NON_COMPLIED') AS workspace`,
          [id],
        );
        const status =
          open.ncs > 0 || open.workspace ? 'CORRECTION_PENDING' : 'SUBMITTED';
        if (status !== audit.status)
          await em.query(
            'UPDATE audits SET status=$2, updated_at=now() WHERE id=$1',
            [id, status],
          );
      }
      await em.query(
        `UPDATE audit_entry_point_queries
            SET status='RESOLVED', resolved_by=$2, resolved_at=now(), resolution_note=$3,
                snapshot = snapshot || $4::jsonb
          WHERE id=$1`,
        [
          queryId,
          user.userId,
          text || null,
          JSON.stringify(changed ? { changedTo: answer } : {}),
        ],
      );
      return { id: queryId, status: 'RESOLVED', changed, nonCompliance };
    });
  }

  /** The wording the client reads; same shape as checklist submission writes. */
  private ncRemark(item: EntryItem, answer: any): string {
    return [item.statute, item.legalProvision, answer.answer, answer.remarks]
      .filter(Boolean)
      .join('\n');
  }

  /** A notice that fails to send never undoes the saved query or reply. */
  private async tell(
    to: string | null,
    from: ReqUser,
    fromRole: string,
    audit: any,
    notice: { subject: string; message: string },
  ) {
    if (!to) return;
    try {
      await this.notifications.notifyUser(
        to,
        {
          queryType: 'AUDIT',
          subject: notice.subject,
          message: notice.message,
          clientId: audit.client_id,
          branchId: audit.branch_id || undefined,
        },
        { fromUserId: from.userId, fromRole },
      );
    } catch {
      this.logger.warn(`Point query notice for audit ${audit.id} was not sent`);
    }
  }
}
