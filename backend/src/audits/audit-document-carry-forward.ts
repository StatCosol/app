import { copyFile, mkdir } from 'fs/promises';
import * as path from 'path';
import {
  actualAuditSql,
  actualContractorDocumentSql,
  isTestAudit,
} from '../common/actual-records';

type AuditScope = {
  id: string;
  clientId: string;
  branchId?: string | null;
  contractorUserId?: string | null;
  auditType?: string;
  notes?: string | null;
  auditCode?: string | null;
};
type QueryConnection = { query(sql: string, parameters?: any[]): Promise<any> };

type CorrectedFile = {
  resubmission_id: string;
  document_id: string;
  file_path: string;
  file_name: string | null;
  mime_type: string | null;
  file_size: string | number | null;
  resubmitted_by: string | null;
};

/**
 * A corrected file belongs to the audit it was asked for, and only that audit's
 * auditor may open it. The next audit gets its own copy among the contractor's
 * documents, so whoever is assigned to it can read what was accepted.
 */
async function copyCorrectedFile(
  auditId: string,
  corrected: CorrectedFile,
): Promise<string> {
  const stored = corrected.file_path.replace(/\\/g, '/');
  const file = /(?:^|\/)audit-nc\/([^/]+)$/.exec(stored)?.[1];
  if (!file) return corrected.file_path;
  const uploads = path.resolve(process.cwd(), 'uploads');
  const target = `contractor-documents/${auditId}-${corrected.resubmission_id}${path.extname(file)}`;
  try {
    await mkdir(path.join(uploads, 'contractor-documents'), {
      recursive: true,
    });
    await copyFile(
      path.join(uploads, 'audit-nc', file),
      path.join(uploads, target),
    );
    return target;
  } catch {
    // Never fall back to the file that was rejected: keep naming the right one.
    return corrected.file_path;
  }
}

/** Reused by individual and batch scheduling; caller owns the transaction. */
export async function carryForwardAuditDocuments(
  db: QueryConnection,
  audit: AuditScope,
): Promise<void> {
  if (!audit?.id || !audit.clientId) return;
  const test = isTestAudit(audit);
  const previous = await db.query(
    `SELECT a.id FROM audits a
    WHERE a.client_id=$1 AND a.id<>$2
      AND a.branch_id IS NOT DISTINCT FROM $3::uuid
      AND a.contractor_user_id IS NOT DISTINCT FROM $4::uuid
      AND ($5::text IS NULL OR a.audit_type::text=$5)
      AND ${test ? `NOT ${actualAuditSql('a')}` : actualAuditSql('a')}
    ORDER BY a.created_at DESC,a.id DESC LIMIT 1`,
    [
      audit.clientId,
      audit.id,
      audit.branchId || null,
      audit.contractorUserId || null,
      audit.auditType || null,
    ],
  );
  if (!previous.length) return;
  // A corrected file is kept apart from the original upload. The auditor's
  // latest decision is about the corrected one, so that is the file to carry,
  // unless the contractor has replaced the document itself since.
  const corrections: CorrectedFile[] =
    (await db.query(
      `SELECT DISTINCT ON (r.document_id) r.id AS resubmission_id,r.document_id,
        r.file_path,r.file_name,r.mime_type,r.file_size,r.resubmitted_by
      FROM audit_resubmissions r JOIN contractor_documents d ON d.id=r.document_id
      WHERE r.audit_id=$1 AND d.audit_id=$1 AND r.source_table='contractor_documents'
        AND r.reviewed_at IS NOT NULL AND r.file_path IS NOT NULL
        AND d.status IN ('APPROVED','REJECTED')
        AND ($2::uuid IS NULL OR d.contractor_user_id=$2)
        AND NOT EXISTS (SELECT 1 FROM audit_logs l
          WHERE l.entity_type='CONTRACTOR_DOCUMENT' AND l.entity_id=d.id
            AND l.action='EVIDENCE_RESUBMITTED' AND l.created_at>r.resubmitted_at)
      ORDER BY r.document_id,r.resubmitted_at DESC,r.created_at DESC,r.id DESC`,
      [previous[0].id, audit.contractorUserId || null],
    )) || [];
  for (const corrected of corrections)
    corrected.file_path = await copyCorrectedFile(audit.id, corrected);
  await db.query(
    `INSERT INTO contractor_documents (
    contractor_user_id,client_id,branch_id,doc_type,title,audit_id,observation_id,
    file_name,file_path,file_type,file_size,uploaded_by_user_id,status,doc_month,expiry_date,
    reviewed_by_user_id,reviewed_at,review_notes,uploaded_by_role,acting_on_behalf,original_owner_role)
    SELECT d.contractor_user_id,d.client_id,d.branch_id,d.doc_type,
      CASE WHEN $3::boolean THEN 'TEST ONLY — ' || COALESCE(d.title,'Carried-forward evidence') ELSE d.title END,
      $1::uuid,NULL::uuid,COALESCE(LEFT(c.file_name,255),d.file_name),COALESCE(c.file_path,d.file_path),
      CASE WHEN c.document_id IS NULL THEN d.file_type ELSE LEFT(c.mime_type,100) END,
      COALESCE(c.file_size,d.file_size),COALESCE(c.resubmitted_by,d.uploaded_by_user_id),
      CASE WHEN d.status='APPROVED' THEN 'APPROVED' ELSE 'PENDING_REVIEW' END,
      d.doc_month,d.expiry_date,
      CASE WHEN d.status='APPROVED' THEN d.reviewed_by_user_id ELSE NULL END,
      CASE WHEN d.status='APPROVED' THEN d.reviewed_at ELSE NULL END,
      CASE WHEN d.status='APPROVED' THEN 'Carried forward (previously approved)'
        WHEN d.status='REJECTED' THEN 'Carried forward as pending — was REJECTED in prior audit'
        ELSE 'Carried forward — corrected re-upload pending review' END,
      d.uploaded_by_role,d.acting_on_behalf,d.original_owner_role
    FROM contractor_documents d
    LEFT JOIN jsonb_to_recordset($7::jsonb) AS c(document_id uuid,file_path text,
      file_name text,mime_type text,file_size bigint,resubmitted_by uuid) ON c.document_id=d.id
    WHERE d.audit_id=$2
      AND d.client_id=$4 AND d.branch_id IS NOT DISTINCT FROM $5::uuid
      AND ($6::uuid IS NULL OR d.contractor_user_id=$6)
      AND d.status IN ('APPROVED','REJECTED','PENDING_REVIEW')
      AND ($3::boolean OR ${actualContractorDocumentSql('d')})
      AND NOT EXISTS (SELECT 1 FROM contractor_documents existing
        WHERE existing.audit_id=$1 AND existing.contractor_user_id=d.contractor_user_id
          AND existing.doc_type=d.doc_type AND existing.file_path IS NOT DISTINCT FROM COALESCE(c.file_path,d.file_path))`,
    [
      audit.id,
      previous[0].id,
      test,
      audit.clientId,
      audit.branchId || null,
      audit.contractorUserId || null,
      JSON.stringify(corrections),
    ],
  );
}
