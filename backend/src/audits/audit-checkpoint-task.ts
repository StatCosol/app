import { EntityManager } from 'typeorm';
import { isTestAudit } from '../common/actual-records';
import { branchCorrectionRecipient } from './audit-correction-recipient';

export const CHECKPOINT_TASK = 'AUDIT_CHECKPOINTS';

/**
 * Workspace checkpoints marked Non-complied are corrected by uploading evidence
 * on the audit's evidence page. One task per audit tells the branch; it closes
 * once every such point has new evidence or another decision. The auditor's
 * side ("evidence to verify") is read from the audit itself, so it follows a
 * reassignment. Call inside the transaction that changed the points.
 */
export async function syncCheckpointTask(
  em: EntityManager,
  auditId: string,
): Promise<void> {
  const [audit] = await em.query(
    `SELECT id, status::text AS status, notes, audit_code AS "auditCode",
            client_id AS "clientId", branch_id AS "branchId"
       FROM audits WHERE id=$1 FOR UPDATE`,
    [auditId],
  );
  if (!audit) return;
  const [points] = await em.query(
    `SELECT count(*)::int AS open FROM audit_checklist_items
      WHERE audit_id=$1 AND status='NON_COMPLIED'`,
    [auditId],
  );
  const waiting =
    ['CORRECTION_PENDING', 'REVERIFICATION_PENDING'].includes(audit.status) &&
    !isTestAudit(audit) &&
    points?.open > 0;
  if (!waiting) {
    await em.query(
      `UPDATE system_tasks SET status='CLOSED', closed_at=NOW(), updated_at=NOW()
        WHERE reference_type=$1 AND reference_id=$2 AND status NOT IN ('CLOSED','CANCELLED')`,
      [CHECKPOINT_TASK, auditId],
    );
    return;
  }
  const description = `${points.open} audit point${points.open === 1 ? '' : 's'} marked Non-complied. Read the auditor's remarks and upload corrected evidence for each.`;
  const updated = await em.query(
    `WITH changed AS (
       UPDATE system_tasks SET description=$3, updated_at=NOW()
        WHERE reference_type=$1 AND reference_id=$2 AND status NOT IN ('CLOSED','CANCELLED')
       RETURNING id)
     SELECT id FROM changed`,
    [CHECKPOINT_TASK, auditId, description],
  );
  if (updated.length) return;
  const recipient = await branchCorrectionRecipient(
    em,
    audit.clientId,
    audit.branchId,
  );
  // My Work shows a task only in the queue of its own role, and a company user
  // standing in for a branch without users works from the company queue.
  const [queue] = await em.query(
    `SELECT COALESCE(u.user_type, CASE WHEN EXISTS
              (SELECT 1 FROM user_branches ub WHERE ub.user_id = u.id)
              THEN 'BRANCH' ELSE 'MASTER' END) AS type
       FROM users u WHERE u.id = $1`,
    [recipient],
  );
  const role = queue && queue.type !== 'BRANCH' ? 'CLIENT' : 'BRANCH';
  await em.query(
    `INSERT INTO system_tasks(task_type,module,title,description,reference_id,reference_type,priority,
        assigned_role,assigned_user_id,client_id,branch_id,due_date,status,created_at,updated_at)
     VALUES('AUDIT','AUDIT',$3,$4,$2,$1,'HIGH',$8,$5,$6,$7,CURRENT_DATE+3,'OPEN',NOW(),NOW())`,
    [
      CHECKPOINT_TASK,
      auditId,
      `Upload corrected audit evidence ${audit.auditCode || ''}`.trim(),
      description,
      recipient,
      audit.clientId,
      audit.branchId,
      role,
    ],
  );
}
