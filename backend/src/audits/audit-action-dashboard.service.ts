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

export interface AuditDashboardAction {
  kind: string;
  text: string;
  tab: string;
  button: string;
}

export function auditActions(
  items: any[],
  docs: CopilotDocument[],
  facts: any,
): AuditDashboardAction[] {
  const out: AuditDashboardAction[] = [];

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

  if (facts.held) {
    add(
      'REPORT',
      'CRM has held this report. Check the remarks before continuing.',
      'submit',
      'View CRM remarks',
    );
    return out;
  }

  if (facts.reportStatus && facts.reportStatus !== 'DRAFT') {
    add(
      'REPORT',
      facts.reportStatus === 'SUBMITTED'
        ? 'Report submitted - awaiting CRM review.'
        : facts.reportStatus === 'PUBLISHED'
          ? 'Report published.'
          : 'CRM approved the report - publication pending.',
      'submit',
      'View report status',
    );

    return out;
  }

  if (facts.returned && facts.reportStatus === 'DRAFT')
    add(
      'RETURNED',
      'CRM returned this report for correction. Review the saved remarks and resubmit.',
      'submit',
      'Correct report',
    );

  const mapped = new Set(
    items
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

  const missing = items.filter(
    (i) =>
      i.isRequired &&
      i.status !== 'NOT_APPLICABLE' &&
      !+i.files &&
      !documentsForItem(i, docs).length,
  ).length;

  if (missing)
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

  if (!items.length)
    add(
      'CHECKLIST',
      'Checklist has not been prepared. Open the scheduled audit to begin.',
      'checklist',
      'Open checklist',
    );
  else if (
    items.every((i) => !['PENDING', 'UPLOADED'].includes(i.status)) &&
    !uploaded &&
    !+facts.resubmitted &&
    !+facts.waiting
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

  return out;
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
      `SELECT a.id AS "auditId", a.audit_code AS "auditCode", a.client_id AS "clientId", c.client_name AS "clientName", a.branch_id AS "branchId", b.branchname AS "branchName", a.audit_type AS "auditType", a.period_code AS "periodCode", a.status, a.due_date::text AS "dueDate", u.name AS "contractorName", p.id AS "scheduleId", p.title AS "scheduleTitle"

      FROM audits a JOIN clients c ON c.id=a.client_id LEFT JOIN client_branches b ON b.id=a.branch_id LEFT JOIN users u ON u.id=a.contractor_user_id

      LEFT JOIN audit_programme_members m ON m.audit_id=a.id LEFT JOIN audit_programmes p ON p.id=m.programme_id AND p.client_id=a.client_id

      WHERE a.assigned_auditor_id=$1 AND ${actualAuditSql('a')} AND COALESCE(p.is_test,false)=false AND COALESCE(c.is_deleted,false)=false AND a.status NOT IN ('CANCELLED','CLOSED')

      ORDER BY a.due_date NULLS LAST,c.client_name,a.id`,
      [user.userId || user.id],
    );

    const results: any[] = [];

    // Bound database concurrency; use only read queries, never workspace initialization.

    for (let offset = 0; offset < rows.length; offset += 4) {
      results.push(
        ...(await Promise.all(
          rows.slice(offset, offset + 4).map(async (a: any) => {
            const [listed, items, factsRows] = await Promise.all([
              this.documents.listDocumentsForAudit(user, a.auditId),

              this.db.query(
                `SELECT i.id,i.item_label AS "itemLabel",i.doc_type AS "docType",i.status,i.is_required AS "isRequired",i.linked_doc_id AS "linkedDocId",i.linked_doc_table AS "linkedDocTable",(SELECT count(*) FROM audit_item_evidence e WHERE e.item_id=i.id AND e.audit_id=i.audit_id) AS files FROM audit_checklist_items i WHERE i.audit_id=$1`,
                [a.auditId],
              ),

              this.db.query(
                `SELECT

            (SELECT EXISTS(SELECT 1 FROM audit_logs l WHERE l.entity_type='AUDIT' AND l.entity_id=$1 AND l.action='RETURNED_FOR_CORRECTION' AND l.snapshot->>'reportId'=(SELECT id::text FROM audit_reports WHERE audit_id=$1 ORDER BY updated_at DESC,created_at DESC LIMIT 1))) AS returned,
            (SELECT status FROM audit_reports WHERE audit_id=$1 ORDER BY updated_at DESC,created_at DESC LIMIT 1) AS "reportStatus",

            (SELECT held_at IS NOT NULL FROM audit_reports WHERE audit_id=$1 ORDER BY updated_at DESC,created_at DESC LIMIT 1) AS held,

            (SELECT count(*) FROM audit_non_compliances nc WHERE audit_id=$1 AND ${actualAuditNcDocumentSql('nc')} AND status IN ('REUPLOADED','REVERIFICATION_PENDING')) AS resubmitted,

            (SELECT count(*) FROM audit_non_compliances nc WHERE audit_id=$1 AND ${actualAuditNcDocumentSql('nc')} AND status IN ('NC_RAISED','AWAITING_REUPLOAD')) AS waiting,

            (SELECT count(*) FROM audit_copilot_suggestions s JOIN audit_checklist_items ci ON ci.id=s.item_id AND ci.audit_id=s.audit_id AND ci.evidence_revision=s.evidence_revision WHERE s.audit_id=$1 AND kind='CHECKLIST' AND outcome='PENDING' AND source='AI') AS "aiReady",

            (SELECT count(*) FROM audit_copilot_suggestions s JOIN audit_checklist_items ci ON ci.id=s.item_id AND ci.audit_id=s.audit_id AND ci.evidence_revision=s.evidence_revision WHERE s.audit_id=$1 AND kind='CHECKLIST' AND outcome='PENDING' AND suggestion->>'aiFailed'='true') AS "aiFailed"`,
                [a.auditId],
              ),
            ]);

            const docs = [
              ...listed.branchDocuments,
              ...listed.contractorDocuments,
            ].filter(
              (d: any) => !isTestContractorDocument(d.fileName, d.title),
            ) as unknown as CopilotDocument[];

            return {
              ...a,
              deadlineActionable:
                !factsRows[0]?.held &&
                (!factsRows[0]?.reportStatus ||
                  factsRows[0].reportStatus === 'DRAFT'),
              actions: auditActions(items, docs, factsRows[0] || {}),
            };
          }),
        )),
      );
    }

    return { today: operationalDate(), items: results };
  }
}
