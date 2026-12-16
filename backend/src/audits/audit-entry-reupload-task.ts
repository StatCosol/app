import { EntityManager } from 'typeorm';
import { isTestAudit } from '../common/actual-records';
import { branchCorrectionRecipient } from './audit-correction-recipient';

export const REUPLOAD_TASK = 'AUDIT_ENTRY_REUPLOAD';

/**
 * During an online audit the auditor can return a document uploaded against a
 * checklist point. One task per audit tells the contractor or branch; it closes
 * when every returned document is replaced, or when the audit leaves fieldwork
 * (a point is then corrected through its finding). It opens again when the audit
 * returns to fieldwork with a document still returned. Call inside the transaction
 * that changed the documents or the audit's status.
 */
export async function syncReuploadTask(
  em: EntityManager,
  auditId: string,
): Promise<void> {
  const [audit] = await em.query(
    `SELECT id, status::text AS status, notes, audit_code AS "auditCode",
            client_id AS "clientId", branch_id AS "branchId",
            contractor_user_id AS "contractorId",
            EXISTS(SELECT 1 FROM audit_entry_sessions s
                    WHERE s.audit_id=audits.id AND s.audit_mode='ONLINE'
                      AND (s.submitted_at IS NULL OR audits.submitted_at IS NULL)) AS "uploadsOpen"
       FROM audits WHERE id=$1 FOR UPDATE`,
    [auditId],
  );
  if (!audit) return;
  const [returned] = await em.query(
    `SELECT count(*)::int AS open FROM (
       SELECT DISTINCT ON (item_id) review_status FROM audit_entry_documents
        WHERE audit_id=$1 ORDER BY item_id, revision DESC) latest
      WHERE review_status='REJECTED'`,
    [auditId],
  );
  const waiting =
    ['PLANNED', 'IN_PROGRESS'].includes(audit.status) &&
    audit.uploadsOpen &&
    !isTestAudit(audit) &&
    returned?.open > 0;
  if (!waiting) {
    await em.query(
      `UPDATE system_tasks SET status='CLOSED', closed_at=NOW(), updated_at=NOW()
        WHERE reference_type=$1 AND reference_id=$2 AND status NOT IN ('CLOSED','CANCELLED')`,
      [REUPLOAD_TASK, auditId],
    );
    return;
  }
  const description = `${returned.open} checklist document${returned.open === 1 ? '' : 's'} returned by the auditor. Read the feedback on each point and upload a new version.`;
  const updated = await em.query(
    `WITH changed AS (
       UPDATE system_tasks SET description=$3, updated_at=NOW()
        WHERE reference_type=$1 AND reference_id=$2 AND status NOT IN ('CLOSED','CANCELLED')
       RETURNING id)
     SELECT id FROM changed`,
    [REUPLOAD_TASK, auditId, description],
  );
  if (updated.length) return;
  const recipient =
    audit.contractorId ||
    (await branchCorrectionRecipient(em, audit.clientId, audit.branchId));
  let role = 'CONTRACTOR';
  if (!audit.contractorId) {
    // My Work shows a task only in the queue of its own role, and a company
    // user standing in for a branch without users works from the company queue.
    const [queue] = await em.query(
      `SELECT COALESCE(u.user_type, CASE WHEN EXISTS
                (SELECT 1 FROM user_branches ub WHERE ub.user_id = u.id)
                THEN 'BRANCH' ELSE 'MASTER' END) AS type
         FROM users u WHERE u.id = $1`,
      [recipient],
    );
    role = queue && queue.type !== 'BRANCH' ? 'CLIENT' : 'BRANCH';
  }
  await em.query(
    `INSERT INTO system_tasks(task_type,module,title,description,reference_id,reference_type,priority,
        assigned_role,assigned_user_id,client_id,branch_id,contractor_id,due_date,status,created_at,updated_at)
     VALUES('AUDIT','AUDIT',$3,$4,$2,$1,'HIGH',$8,$5,$6,$7,$9,CURRENT_DATE+3,'OPEN',NOW(),NOW())`,
    [
      REUPLOAD_TASK,
      auditId,
      `Upload returned checklist documents ${audit.auditCode || ''}`.trim(),
      description,
      recipient,
      audit.clientId,
      audit.branchId,
      role,
      // A contractor sees only tasks that carry their own id.
      audit.contractorId || null,
    ],
  );
}
