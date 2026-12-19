import {
  documentSourceToken,
  evidenceSourceToken,
  interruptedDraft,
} from './statutory-draft-source';
import { auditChecklistEntries } from './audit-checklist-template.helpers';
import {
  ENTRY_CATEGORIES,
  entryTypeOf,
} from './statutory-audit-entry.catalogue';
import { Injectable, ForbiddenException } from '@nestjs/common';

import { DataSource } from 'typeorm';

import { ReqUser } from '../access/access-scope.service';

import {
  actualAuditSql,
  actualAuditNcDocumentSql,
  isTestContractorDocument,
} from '../common/actual-records';

import { operationalDate } from '../common/operational-date';

import { AuditDocumentReviewService } from './audit-document-review.service';

import {
  documentsForItem,
  CopilotDocument,
} from './copilot/audit-copilot-rules';

const categoryByItem = new Map(
  ENTRY_CATEGORIES.flatMap((category) =>
    category.items.map((item) => [item.id, category.name] as const),
  ),
);

export interface AuditDashboardAction {
  kind: string;
  text: string;
  tab: string;
  button: string;
}

/**
 * Lines are shown most urgent first: what an auditee just sent, then what the
 * auditor has to decide, then what is still awaited from others.
 */
const ACTION_ORDER = [
  'CRM_QUERY',
  'CORRECTION',
  'UPLOAD',
  'RETURNED',
  'AI_FAILED',
  'AI_READY',
  'REVIEW',
  'SITE_REVIEW',
  'STATUTORY',
  'REPORT',
  'CHECKLIST',
  'MISSING',
  'WAITING',
  'CONTINUE',
];
const actionRank = (kind: string) => {
  const rank = ACTION_ORDER.indexOf(kind);
  return rank < 0 ? ACTION_ORDER.length : rank;
};

/** "Telangana Factory_Part B_2018" reads as "Telangana Factory Part B". */
export function categoryLabel(name: string): string {
  return String(name || '')
    .replace(/[_ ]?2018$/, '')
    .replace(/_/g, ' ')
    .trim();
}

export interface StatutoryPending {
  name: string;
  pending: number;
}

/** Unanswered points per selected statutory category, in catalogue order. */
export function statutoryPending(
  selected: string[],
  answeredItemIds: string[],
): StatutoryPending[] {
  const answered = new Set(answeredItemIds.map(String));
  return ENTRY_CATEGORIES.filter((c) => selected.includes(c.name))
    .map((c) => ({
      name: categoryLabel(c.name),
      pending: c.items.filter((i) => !answered.has(String(i.id))).length,
    }))
    .filter((c) => c.pending > 0);
}

function statutoryText(parts: StatutoryPending[]): string {
  const total = parts.reduce((sum, p) => sum + p.pending, 0);
  const named = parts
    .slice(0, 3)
    .map((p) => `${p.name} (${p.pending})`)
    .join(', ');
  const more = parts.length > 3 ? ` and ${parts.length - 3} more` : '';
  return `Statutory checklist pending: ${total} point(s) awaiting review in ${named}${more}.`;
}

/** Audits with something newly received come first, then by due date. */
export function auditRank(actions: AuditDashboardAction[]): number {
  const kinds = actions.map((a) => a.kind);
  if (kinds.includes('CRM_QUERY')) return 0;
  if (kinds.includes('CORRECTION')) return 0;
  if (kinds.includes('UPLOAD')) return 1;
  if (kinds.includes('RETURNED')) return 2;
  return 3;
}

export function auditActions(
  items: any[],
  docs: CopilotDocument[],
  facts: any,
): AuditDashboardAction[] {
  const out: AuditDashboardAction[] = [];
  const sorted = () =>
    out
      .map((action, index) => ({ action, index }))
      .sort(
        (a, b) =>
          actionRank(a.action.kind) - actionRank(b.action.kind) ||
          a.index - b.index,
      )
      .map((x) => x.action);

  const add = (kind: string, text: string, tab: string, button: string) =>
    out.push({ kind, text, tab, button });

  if (+facts.resubmitted)
    add(
      'CORRECTION',
      `${facts.resubmitted} corrected document(s) resubmitted - verification pending.`,
      'corrected',
      'Verify corrections',
    );

  if (+facts.waiting)
    add(
      'WAITING',
      `${facts.waiting} correction request(s) awaiting upload.`,
      'corrected',
      'View pending corrections',
    );

  // A CRM query on a statutory point arrives after the report is submitted,
  // so it is listed ahead of the report lines that end this list early.
  if (+facts.crmQueries)
    add(
      'CRM_QUERY',
      +facts.crmQueries === 1
        ? 'CRM has asked about 1 statutory point. Reply, and correct the point if it needs it.'
        : `CRM has asked about ${+facts.crmQueries} statutory points. Reply to each, and correct the point if it needs it.`,
      'crm-queries',
      'Answer CRM queries',
    );

  // Corrections verified on a checklist audit: the checklist is locked, and the
  // one thing left is the final submit that lets CRM take the report.
  const finishDue =
    facts.auditStatus === 'IN_PROGRESS' &&
    !!facts.entrySubmitted &&
    !+facts.resubmitted &&
    !+facts.waiting;
  if (finishDue)
    add(
      'REPORT',
      'Corrections verified. Submit the audit to finish it, so CRM can review its report.',
      'submit',
      'Finish audit',
    );
  if (facts.held) {
    add(
      'REPORT',
      'CRM has held this report. Check the remarks before continuing.',
      'submit',
      'View CRM remarks',
    );
    return sorted();
  }

  if (facts.reportStatus && facts.reportStatus !== 'DRAFT') {
    // The client and branch are only ever given a CLIENT version. An internal
    // one can be approved and published and still leave them with nothing.
    const internal =
      !!facts.reportVersion && facts.reportVersion !== 'CLIENT'
        ? ' This is the internal version: the client will not receive it.'
        : '';
    add(
      'REPORT',
      (facts.reportStatus === 'SUBMITTED'
        ? 'Report submitted - awaiting CRM review.'
        : facts.reportStatus === 'PUBLISHED'
          ? 'Report published.'
          : 'CRM approved the report - publication pending.') + internal,
      'submit',
      'View report status',
    );

    return sorted();
  }

  if (facts.returned && facts.reportStatus === 'DRAFT')
    add(
      'RETURNED',
      'CRM returned this report for correction. Review the saved remarks and resubmit.',
      'submit',
      'Correct report',
    );

  // Fieldwork is done and the auditor's own report is what everyone waits for.
  const reportDue =
    facts.auditStatus === 'SUBMITTED' &&
    !(facts.returned && facts.reportStatus === 'DRAFT');
  if (reportDue)
    add(
      'REPORT',
      'Fieldwork submitted. Prepare and submit the report so CRM can review it.',
      'submit',
      'Prepare report',
    );

  // After submission the entry is read-only: there is nothing to start or
  // select, so those lines would send the auditor to a page that refuses.
  const editable =
    !facts.auditStatus ||
    ['PLANNED', 'ASSIGNED', 'IN_PROGRESS'].includes(facts.auditStatus);
  // A statutory checklist in use is the audit: it has been started.
  if (
    editable &&
    facts.templateCount &&
    !items.length &&
    !finishDue &&
    !facts.entryConfigured
  )
    add(
      'CHECKLIST',
      `Audit not started. ${facts.templateCount} checklist points are already available for this audit type.`,
      'checklist',
      'Start audit',
    );
  // A checklist that is merely available is not news. The statutory checklist
  // gets a line only while it needs the auditor: scope not chosen yet, or
  // points still unanswered, named by part.
  if (editable && facts.factoryCatalogue) {
    const parts: StatutoryPending[] = facts.statutoryPending || [];
    if (!facts.entryConfigured)
      add(
        'STATUTORY',
        'Statutory checklist scope not selected yet. Choose the categories that apply to this audit.',
        'statutory',
        'Select statutory scope',
      );
    else if (parts.length)
      add(
        'STATUTORY',
        statutoryText(parts),
        'statutory',
        'Continue statutory checklist',
      );
  }
  // With a statutory checklist in use, its points are the audit. An older
  // workspace point nobody touched is not work; one with evidence attached or
  // a generated remark still is. Same rule as the server's submit check.
  const statutoryInUse = !!facts.entryConfigured;
  const reviewPending = items.filter(
    (i) =>
      i.status === 'UPLOADED' ||
      (!statutoryInUse && i.status === 'PENDING') ||
      (i.automatedRemarks && !i.automationReviewed),
  );
  const sitePending = reviewPending.filter(
    (i) => i.kind === 'SITE_INSPECTION',
  ).length;
  if (sitePending)
    add(
      'SITE_REVIEW',
      `${sitePending} site inspection point(s) await the auditor's inspection or verification.`,
      'checklist',
      'Review site points',
    );
  const documentPending = reviewPending.length - sitePending;
  if (documentPending)
    add(
      'REVIEW',
      `${documentPending} document checklist point(s) await auditor review or verification.`,
      'checklist',
      'Review checklist points',
    );
  const evidenceItems = items.length ? items : facts.templateItems || [];
  const mapped = new Set(
    evidenceItems
      .flatMap((i) => documentsForItem(i, docs))
      .map((d) => `${d.sourceTable}:${d.id}`),
  );
  const uploaded = docs.filter(
    (d) =>
      mapped.has(`${d.sourceTable}:${d.id}`) &&
      !['APPROVED', 'REJECTED', 'NOT_APPLICABLE'].includes(d.status),
  ).length;

  if (uploaded)
    add(
      'UPLOAD',
      `${uploaded} document(s) uploaded - auditor review pending.`,
      'documents',
      'Review uploads',
    );

  if (editable && +facts.entryUploads)
    add(
      'UPLOAD',
      `${facts.entryUploads} document(s) uploaded for statutory points - auditor review pending.`,
      'statutory',
      'Review statutory uploads',
    );

  // Submission is refused until every received document has a decision, also
  // one that matches no checklist point. Without a line nobody could tell why.
  const unmatched = docs.filter(
    (d) => d.status === 'SUBMITTED' && !mapped.has(`${d.sourceTable}:${d.id}`),
  ).length;
  if (unmatched && facts.auditStatus !== 'SUBMITTED')
    add(
      'REVIEW',
      `${unmatched} other uploaded document(s) match no checklist point and still need your decision before submission.`,
      'documents',
      'Review other uploads',
    );

  const missing = evidenceItems.filter(
    (i) =>
      i.isRequired &&
      i.kind !== 'SITE_INSPECTION' &&
      i.status !== 'NOT_APPLICABLE' &&
      !+i.files &&
      !documentsForItem(i, docs).length,
  ).length;

  if (missing && !statutoryInUse)
    add(
      'MISSING',
      `${missing} required checklist point(s) have no uploaded evidence.`,
      'checklist',
      'View missing requirements',
    );

  if (+facts.aiFailed)
    add(
      'AI_FAILED',
      'AI review failed; rule-based drafts are available. Retry and verify in the audit page.',
      'checklist',
      'Review AI failure',
    );

  if (+facts.aiReady)
    add(
      'AI_READY',
      `${facts.aiReady} AI draft suggestion(s) ready - auditor verification required.`,
      'checklist',
      'Review AI drafts',
    );

  if (editable && +facts.entryAiFailed)
    add(
      'AI_FAILED',
      `AI could not scrutinise ${facts.entryAiFailed} statutory point(s). Open them to see why, then retry or review manually.`,
      'statutory',
      'Review AI failures',
    );

  if (editable && +facts.entryAiReady)
    add(
      'AI_READY',
      `${facts.entryAiReady} AI draft(s) waiting on statutory points - check and save each one.`,
      'statutory',
      'Review AI drafts',
    );

  if (!items.length && !facts.templateCount)
    add(
      'CHECKLIST',
      'No matching operational template is configured for this audit type. Review the assignment scope; do not reupload existing checklists.',
      'checklist',
      'Open checklist',
    );
  else if (
    items.length > 0 &&
    !reportDue &&
    !unmatched &&
    !reviewPending.length &&
    !uploaded &&
    !+facts.resubmitted &&
    !+facts.waiting &&
    !(statutoryInUse && (facts.statutoryPending || []).length)
  )
    add(
      'REPORT',
      'Checklist decisions recorded - report submission pending. Review blockers before submitting.',
      'submit',
      'Review submission',
    );

  if (!out.length)
    add(
      'CONTINUE',
      'Audit review is in progress.',
      'checklist',
      'Continue audit',
    );

  return sorted();
}

@Injectable()
export class AuditActionDashboardService {
  constructor(
    private readonly db: DataSource,
    private readonly documents: AuditDocumentReviewService,
  ) {}

  async list(user: ReqUser) {
    if (user.roleCode !== 'AUDITOR')
      throw new ForbiddenException('Auditor access only');

    const rows = await this.db.query(
      `SELECT a.id AS "auditId", a.audit_code AS "auditCode", a.client_id AS "clientId", c.client_name AS "clientName", a.branch_id AS "branchId", b.branchname AS "branchName", a.audit_type AS "auditType", a.contractor_user_id AS "contractorUserId", a.period_code AS "periodCode", a.status, a.due_date::text AS "dueDate", u.name AS "contractorName", p.id AS "scheduleId", p.title AS "scheduleTitle"

      FROM audits a JOIN clients c ON c.id=a.client_id LEFT JOIN client_branches b ON b.id=a.branch_id LEFT JOIN users u ON u.id=a.contractor_user_id

      LEFT JOIN audit_programme_members m ON m.audit_id=a.id LEFT JOIN audit_programmes p ON p.id=m.programme_id AND p.client_id=a.client_id

      WHERE a.assigned_auditor_id=$1 AND ${actualAuditSql('a')} AND COALESCE(p.is_test,false)=false AND COALESCE(c.is_deleted,false)=false AND a.status NOT IN ('CANCELLED','CLOSED')

      ORDER BY a.due_date NULLS LAST,c.client_name,a.id`,
      [user.userId || user.id],
    );

    if (!rows.length) {
      return { today: operationalDate(), items: [] };
    }

    const auditIds = rows.map((a: any) => a.auditId);
    const factoryAuditIds = rows
      .filter((a: any) => !!entryTypeOf(a))
      .map((a: any) => a.auditId);

    // Batch set-based reads across all assigned audits instead of N×8 per-audit queries.
    const [allItems, allFacts, allStatutory, allEntryDrafts, allCrmQueries] =
      await Promise.all([
        this.db.query(
          `SELECT
           i.audit_id AS "auditId",
           i.id,
           i.item_label AS "itemLabel",
           i.doc_type AS "docType",
           i.status,
           i.evidence_kind AS kind,
           i.automated_remarks AS "automatedRemarks",
           i.automation_reviewed AS "automationReviewed",
           i.is_required AS "isRequired",
           i.linked_doc_id AS "linkedDocId",
           i.linked_doc_table AS "linkedDocTable",
           COALESCE(ev.files, 0) AS files
         FROM audit_checklist_items i
         LEFT JOIN (
           SELECT audit_id, item_id, COUNT(*)::int AS files
           FROM audit_item_evidence
           WHERE audit_id = ANY($1::uuid[])
           GROUP BY audit_id, item_id
         ) ev ON ev.audit_id = i.audit_id AND ev.item_id = i.id
         WHERE i.audit_id = ANY($1::uuid[])`,
          [auditIds],
        ),
        this.db.query(
          `SELECT
           ids.audit_id AS "auditId",
           COALESCE(lr.returned, FALSE) AS returned,
           lr.status AS "reportStatus",
           lr.report_type AS "reportVersion",
           (es.audit_id IS NOT NULL) AS "entryConfigured",
           (es.submitted_at IS NOT NULL) AS "entrySubmitted",
           COALESCE(lr.held, FALSE) AS held,
           COALESCE(nc.resubmitted, 0) AS resubmitted,
           COALESCE(nc.waiting, 0) AS waiting,
           COALESCE(ai.ai_ready, 0) AS "aiReady",
           COALESCE(ai.ai_failed, 0) AS "aiFailed"
         FROM unnest($1::uuid[]) AS ids(audit_id)
         LEFT JOIN (
           SELECT DISTINCT ON (r.audit_id)
             r.audit_id,
             r.status,
             r.report_type,
             (r.held_at IS NOT NULL) AS held,
             EXISTS(
               SELECT 1 FROM audit_logs l
               WHERE l.entity_type = 'AUDIT'
                 AND l.entity_id = r.audit_id
                 AND l.action = 'RETURNED_FOR_CORRECTION'
                 AND l.snapshot->>'reportId' = r.id::text
             ) AS returned
           FROM audit_reports r
           WHERE r.audit_id = ANY($1::uuid[])
           ORDER BY r.audit_id, r.updated_at DESC, r.created_at DESC
         ) lr ON lr.audit_id = ids.audit_id
         LEFT JOIN (
           SELECT audit_id, MAX(submitted_at) AS submitted_at
           FROM audit_entry_sessions
           WHERE audit_id = ANY($1::uuid[])
           GROUP BY audit_id
         ) es ON es.audit_id = ids.audit_id
         LEFT JOIN (
           SELECT
             nc.audit_id,
             COUNT(*) FILTER (WHERE nc.status IN ('REUPLOADED','REVERIFICATION_PENDING')) AS resubmitted,
             COUNT(*) FILTER (WHERE nc.status IN ('NC_RAISED','AWAITING_REUPLOAD')) AS waiting
           FROM audit_non_compliances nc
           WHERE nc.audit_id = ANY($1::uuid[])
             AND ${actualAuditNcDocumentSql('nc')}
           GROUP BY nc.audit_id
         ) nc ON nc.audit_id = ids.audit_id
         LEFT JOIN (
           SELECT
             s.audit_id,
             COUNT(*) FILTER (WHERE s.source = 'AI') AS ai_ready,
             COUNT(*) FILTER (WHERE s.suggestion->>'aiFailed' = 'true') AS ai_failed
           FROM audit_copilot_suggestions s
           JOIN audit_checklist_items ci
             ON ci.id = s.item_id
            AND ci.audit_id = s.audit_id
            AND ci.evidence_revision = s.evidence_revision
           WHERE s.audit_id = ANY($1::uuid[])
             AND s.kind = 'CHECKLIST'
             AND s.outcome = 'PENDING'
           GROUP BY s.audit_id
         ) ai ON ai.audit_id = ids.audit_id`,
          [auditIds],
        ),
        factoryAuditIds.length
          ? this.db.query(
              `SELECT
               s.audit_id AS "auditId",
               s.categories,
               (SELECT COUNT(*)::int FROM audit_entry_documents d
                 WHERE d.audit_id = s.audit_id AND d.review_status = 'PENDING'
                   AND NOT EXISTS (
                     SELECT 1 FROM audit_entry_documents newer
                      WHERE newer.audit_id = d.audit_id
                        AND newer.item_id = d.item_id
                        AND newer.revision > d.revision)) AS uploads,
               COALESCE((
                 SELECT array_agg(w.item_id::text)
                 FROM audit_entry_answers w
                 WHERE w.audit_id = s.audit_id
                   AND (
                     s.audit_mode IS DISTINCT FROM 'ONLINE'
                     OR w.document_token = COALESCE((
                       SELECT d.id::text || ':' || d.review_version::text
                       FROM audit_entry_documents d
                       WHERE d.audit_id = w.audit_id AND d.item_id = w.item_id
                       ORDER BY d.revision DESC
                       LIMIT 1
                     ), '')
                   )
               ), ARRAY[]::text[]) AS answered
             FROM audit_entry_sessions s
             WHERE s.audit_id = ANY($1::uuid[])`,
              [factoryAuditIds],
            )
          : Promise.resolve([]),
        // AI drafts on statutory points with no saved decision, counted as the
        // audit page counts them: an answer about a replaced document is open
        // again, and one saved while AI was still writing is not waiting. Kept
        // apart, and allowed to fail, so the dashboard never depends on it.
        factoryAuditIds.length
          ? this.db
              .query(
                `SELECT d.audit_id AS "auditId", d.item_id, d.state, d.source_token, d.updated_at,
                        s.audit_mode, doc.id AS document_id, e.uploaded_at, e.artifact_brief
                 FROM audit_entry_ai_drafts d
                 JOIN audit_entry_sessions s
                   ON s.audit_id = d.audit_id AND s.submitted_at IS NULL
                 LEFT JOIN LATERAL (
                   SELECT f.id, f.review_version FROM audit_entry_documents f
                   WHERE s.audit_mode = 'ONLINE' AND f.audit_id = d.audit_id AND f.item_id = d.item_id
                   ORDER BY f.revision DESC LIMIT 1
                 ) doc ON TRUE
                 LEFT JOIN audit_entry_evidence e
                   ON s.audit_mode IS DISTINCT FROM 'ONLINE'
                  AND e.audit_id = d.audit_id AND e.item_id = d.item_id
                WHERE d.audit_id = ANY($1::uuid[])
                  AND NOT EXISTS (
                    SELECT 1 FROM audit_entry_answers w
                     WHERE w.audit_id = d.audit_id AND w.item_id = d.item_id
                       AND (s.audit_mode IS DISTINCT FROM 'ONLINE'
                         OR w.document_token = COALESCE(doc.id::text || ':' || doc.review_version::text, ''))
                  )`,
                [factoryAuditIds],
              )
              .catch(() => [])
          : Promise.resolve([]),
        // CRM queries on single statutory points still waiting for this
        // auditor's reply. Allowed to fail for the same reason.
        Promise.resolve()
          .then(() =>
            this.db.query(
              `SELECT q.audit_id AS "auditId", COUNT(*)::int AS open
               FROM audit_entry_point_queries q
              WHERE q.audit_id = ANY($1::uuid[]) AND q.status = 'OPEN'
              GROUP BY q.audit_id`,
              [auditIds],
            ),
          )
          .catch(() => []),
      ]);
    const crmQueriesByAudit = new Map<string, number>();
    for (const row of allCrmQueries || []) {
      crmQueriesByAudit.set(row.auditId, +row.open || 0);
    }
    const itemsByAudit = new Map<string, any[]>();
    for (const row of allItems || []) {
      const list = itemsByAudit.get(row.auditId) || [];
      list.push(row);
      itemsByAudit.set(row.auditId, list);
    }
    const factsByAudit = new Map<string, any>();
    for (const row of allFacts || []) {
      factsByAudit.set(row.auditId, row);
    }
    const statutoryByAudit = new Map<string, any>();
    for (const row of allStatutory || []) {
      statutoryByAudit.set(row.auditId, row);
    }

    // Only counts leave the service. Never load the evidence file or draft text.
    const entryDraftsByAudit = new Map<
      string,
      { ready: number; failed: number }
    >();
    for (const row of allEntryDrafts || []) {
      const category = categoryByItem.get(row.item_id);
      const selected = statutoryByAudit.get(row.auditId)?.categories;
      if (!category || !Array.isArray(selected) || !selected.includes(category))
        continue;
      const current =
        row.audit_mode === 'ONLINE'
          ? documentSourceToken(
              row.document_id ? { id: row.document_id } : null,
            )
          : evidenceSourceToken(row.uploaded_at ? row : null);
      if (row.source_token !== current) continue;
      const counts = entryDraftsByAudit.get(row.auditId) || {
        ready: 0,
        failed: 0,
      };
      if (row.state === 'READY') counts.ready++;
      if (row.state === 'FAILED' || interruptedDraft(row)) counts.failed++;
      entryDraftsByAudit.set(row.auditId, counts);
    }

    const templateCache = new Map<
      string,
      ReturnType<typeof auditChecklistEntries>
    >();
    const getEntries = (a: any) => {
      const key = `${a.auditType || ''}:${a.clientId || ''}:${a.contractorUserId || ''}`;
      let cached = templateCache.get(key);
      if (!cached) {
        cached = auditChecklistEntries(
          {
            auditType: a.auditType,
            clientId: a.clientId,
            contractorUserId: a.contractorUserId,
          },
          this.db,
        );
        templateCache.set(key, cached);
      }
      return cached;
    };

    const results: any[] = [];

    // Bound document-listing concurrency; use only read queries, never workspace initialization.
    for (let offset = 0; offset < rows.length; offset += 6) {
      results.push(
        ...(await Promise.all(
          rows.slice(offset, offset + 6).map(async (a: any) => {
            const factoryCatalogue = !!entryTypeOf(a);
            const [listed, entries] = await Promise.all([
              this.documents.listDocumentsForAudit(user, a.auditId),
              getEntries(a),
            ]);
            const items = itemsByAudit.get(a.auditId) || [];
            const facts = factsByAudit.get(a.auditId) || {};
            const statutory = statutoryByAudit.get(a.auditId);

            const docs = [
              ...listed.branchDocuments,
              ...listed.contractorDocuments,
            ].filter(
              (d: any) => !isTestContractorDocument(d.fileName, d.title),
            ) as unknown as CopilotDocument[];

            return {
              ...a,
              // Until its report is submitted, an audit waits for its auditor.
              deadlineActionable:
                !facts.held &&
                (!facts.reportStatus || facts.reportStatus === 'DRAFT'),
              actions: auditActions(items, docs, {
                ...facts,
                auditStatus: a.status,
                templateCount: entries.length,
                templateItems: entries.map(([itemLabel, docType, kind], i) => ({
                  id: `template-${i}`,
                  itemLabel,
                  docType,
                  kind: kind || 'DOCUMENT',
                  isRequired: true,
                  status: 'PENDING',
                  files: 0,
                })),
                factoryCatalogue,
                entryUploads: statutory?.uploads || 0,
                crmQueries: crmQueriesByAudit.get(a.auditId) || 0,
                entryAiReady: entryDraftsByAudit.get(a.auditId)?.ready || 0,
                entryAiFailed: entryDraftsByAudit.get(a.auditId)?.failed || 0,
                statutoryPending: statutory
                  ? statutoryPending(
                      Array.isArray(statutory.categories)
                        ? statutory.categories
                        : [],
                      statutory.answered || [],
                    )
                  : [],
              }),
            };
          }),
        )),
      );
    }

    // Stable sort: within a rank the due-date order from the query is kept.
    const ranked = results
      .map((audit, index) => ({ audit, index }))
      .sort(
        (x, y) =>
          auditRank(x.audit.actions) - auditRank(y.audit.actions) ||
          x.index - y.index,
      )
      .map((x) => x.audit);

    return { today: operationalDate(), items: ranked };
  }
}
