import type { DataSource, EntityManager } from 'typeorm';
import { AutomationScope, scopedRows } from '../automation/automation-scope';
import { hasCrmSql } from '../returns/filing-task-owner';
import { RegistersRecordEntity } from './entities/registers-record.entity';

/**
 * Payroll prepares a statutory register and the company's CRM checks it; only
 * that approval publishes it. Admin stands in when a company has no active CRM.
 * Other saved files (PF ECR, ESI exports, uploaded records) keep Payroll approval.
 */
type Runner = Pick<DataSource | EntityManager, 'query'>;
type Register = Pick<
  RegistersRecordEntity,
  | 'id'
  | 'clientId'
  | 'branchId'
  | 'title'
  | 'periodYear'
  | 'periodMonth'
  | 'category'
>;

const REVIEW = 'REGISTER_REVIEW';

export const needsCrmCheck = (row: { category: string }): boolean =>
  row.category === 'REGISTER';

/** Rows a company may see: published, not a register, or its own upload. */
export const PUBLISHED_REGISTER_SQL =
  "(r.category <> 'REGISTER' OR r.approval_status = 'APPROVED' OR r.prepared_by_user_id = :viewerId)";

export const isPublishedFor = (
  row: Pick<
    RegistersRecordEntity,
    'category' | 'approvalStatus' | 'preparedByUserId'
  >,
  userId: string,
): boolean =>
  !needsCrmCheck(row) ||
  row.approvalStatus === 'APPROVED' ||
  row.preparedByUserId === userId;

export async function clientsWithCrm(
  db: Runner,
  clientIds: string[],
): Promise<Set<string>> {
  if (!clientIds.length) return new Set();
  const rows: { id: string }[] = await db.query(
    `SELECT c.id FROM unnest($1::uuid[]) AS c(id) WHERE ${hasCrmSql('c.id')}`,
    [[...new Set(clientIds)]],
  );
  return new Set(rows.map((r) => r.id));
}

/** The register's single task follows it: check, correct, then done. */
export async function syncRegisterTask(
  db: Runner,
  row: Register,
  status: 'PENDING' | 'APPROVED' | 'REJECTED',
  reason?: string,
): Promise<void> {
  if (!needsCrmCheck(row)) return;
  if (status === 'APPROVED') {
    await db.query(
      `UPDATE system_tasks SET status = 'CLOSED', closed_at = NOW(), updated_at = NOW()
       WHERE reference_type = '${REVIEW}' AND reference_id = $1
         AND status NOT IN ('CLOSED', 'CANCELLED')`,
      [row.id],
    );
    return;
  }
  const returned = status === 'REJECTED';
  const role = returned
    ? 'PAYROLL'
    : (await clientsWithCrm(db, [row.clientId])).size
      ? 'CRM'
      : 'ADMIN';
  const period = row.periodYear
    ? ` (${row.periodMonth ? String(row.periodMonth).padStart(2, '0') + '/' : ''}${row.periodYear})`
    : '';
  const values = [
    row.id,
    // Payroll users see only PAYROLL tasks, and would also see Admin's.
    returned ? 'PAYROLL' : 'COMPLIANCE',
    `${returned ? 'Correct register' : 'Check register'}: ${row.title}${period}`.slice(
      0,
      255,
    ),
    returned
      ? reason || 'Returned for correction'
      : 'Prepared by Payroll. The company cannot see this register until it is approved.',
    role,
  ];
  const updated = await db.query(
    `WITH changed AS (
       UPDATE system_tasks SET module = $2, task_type = $2, title = $3,
         description = $4, assigned_role = $5, status = 'OPEN',
         closed_at = NULL, updated_at = NOW()
       WHERE reference_type = '${REVIEW}' AND reference_id = $1 RETURNING id
     ) SELECT id FROM changed`,
    values,
  );
  if (updated.length) return;
  await db.query(
    `INSERT INTO system_tasks
       (task_type, module, title, description, reference_id, reference_type,
        priority, assigned_role, client_id, branch_id, status, created_at, updated_at)
     VALUES ($2, $2, $3, $4, $1, '${REVIEW}', 'MEDIUM', $5, $6, $7, 'OPEN', NOW(), NOW())`,
    [...values, row.clientId, row.branchId],
  );
}

/** Preparing an unchanged register sends it for checking, unless it is published. */
export async function resubmitUnchanged(
  db: Runner,
  row: Register,
): Promise<void> {
  // The lock keeps this apart from a decision being saved at the same moment.
  const [current]: { status: string }[] = await db.query(
    'SELECT approval_status AS status FROM registers_records WHERE id = $1 FOR UPDATE',
    [row.id],
  );
  if (!current || current.status === 'APPROVED') return;
  if (current.status === 'REJECTED')
    await db.query(
      `UPDATE registers_records SET approval_status = 'PENDING',
         approved_at = NULL, approved_by_user_id = NULL WHERE id = $1`,
      [row.id],
    );
  await syncRegisterTask(db, row, 'PENDING');
}

/** A corrected register replaces the returned one, so its correction is done. */
export async function closeReplacedCorrections(
  db: Runner,
  registerId: string,
): Promise<void> {
  await db.query(
    `UPDATE system_tasks t SET status = 'CLOSED', closed_at = NOW(), updated_at = NOW()
     FROM registers_records n
     JOIN register_preparation_scopes ns ON ns.register_id = n.id
     JOIN registers_records o ON o.client_id = n.client_id
      AND o.branch_id = n.branch_id AND o.register_type = n.register_type
      AND o.period_year = n.period_year AND o.period_month = n.period_month
      AND o.approval_status = 'REJECTED' AND o.id <> n.id
     JOIN register_preparation_scopes os ON os.register_id = o.id
      AND os.contractor_user_id IS NOT DISTINCT FROM ns.contractor_user_id
     WHERE n.id = $1 AND t.reference_type = '${REVIEW}' AND t.reference_id = o.id
       AND t.status NOT IN ('CLOSED', 'CANCELLED')`,
    [registerId],
  );
}

/** Names and the last return reason, for the people who check or correct. */
export async function registerDetails(
  db: Runner,
  ids: string[],
): Promise<
  Map<
    string,
    {
      clientName: string | null;
      branchName: string | null;
      returnReason: string | null;
    }
  >
> {
  if (!ids.length) return new Map();
  const rows = await db.query(
    `SELECT r.id, c.client_name AS "clientName", b.branchname AS "branchName",
       (SELECT t.description FROM system_tasks t
        WHERE t.reference_type = '${REVIEW}' AND t.reference_id = r.id
          AND r.approval_status = 'REJECTED' LIMIT 1) AS "returnReason"
     FROM registers_records r
     LEFT JOIN clients c ON c.id = r.client_id
     LEFT JOIN client_branches b ON b.id = r.branch_id
     WHERE r.id = ANY($1::uuid[])`,
    [ids],
  );
  return new Map(rows.map((r: { id: string }) => [r.id, r]));
}

/** Keep open checks with the CRM, or with Admin when the company has none. */
export async function realignRegisterTasks(
  db: DataSource,
  scope: AutomationScope = {},
): Promise<void> {
  const rows = await scopedRows(
    db,
    `SELECT t.id, t.client_id, t.branch_id, t.assigned_role,
       CASE WHEN ${hasCrmSql('t.client_id')} THEN 'CRM' ELSE 'ADMIN' END AS owner
     FROM system_tasks t
     WHERE t.reference_type = '${REVIEW}' AND t.assigned_role IN ('CRM', 'ADMIN')
       AND t.status NOT IN ('CLOSED', 'CANCELLED')`,
    [],
    scope,
  );
  for (const owner of ['CRM', 'ADMIN']) {
    const ids = rows
      .filter(
        (r: { owner: string; assigned_role: string }) =>
          r.owner === owner && r.assigned_role !== owner,
      )
      .map((r: { id: string }) => r.id);
    if (ids.length)
      await db.query(
        'UPDATE system_tasks SET assigned_role = $2, updated_at = NOW() WHERE id = ANY($1::uuid[])',
        [ids, owner],
      );
  }
}
