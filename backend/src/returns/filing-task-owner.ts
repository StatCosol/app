import type { DataSource, EntityManager } from 'typeorm';
import { AutomationScope, scopedRows } from '../automation/automation-scope';
import { isFilingSql } from './filing-scope';

/**
 * The CRM files most returns, so a filing task starts in the CRM queue. It moves
 * to the branch only while the branch has something to correct. Registers are not
 * filings, and a company without an active CRM has nobody else to act, so both
 * stay with the branch.
 */
const hasCrmSql = (clientId: string): string =>
  `EXISTS (SELECT 1 FROM client_assignments_current a
     JOIN users u ON u.id = a.assigned_to_user_id
      AND u.is_active = true AND u.deleted_at IS NULL
     WHERE a.client_id = ${clientId} AND a.assignment_type = 'CRM')`;

const isRegisterSql = (returnType: string): string =>
  `EXISTS (SELECT 1 FROM compliance_return_master m
     WHERE m.return_code = ${returnType}
       AND NOT ${isFilingSql('m.category', 'm.return_name')})`;

type Runner = Pick<DataSource | EntityManager, 'query'>;

export async function newFilingTaskOwner(
  db: Runner,
  clientId: string,
  returnType: string,
  filing: {
    status: string;
    uploaded_by_role: string | null;
    created_by_role: string | null;
  },
): Promise<'CRM' | 'BRANCH'> {
  // A manual filing can have proof before its first task. The actual uploader
  // takes precedence over the creator when CRM files on the branch's behalf.
  const actor = filing.uploaded_by_role ?? filing.created_by_role;
  if (
    filing.status === 'IN_PROGRESS' &&
    (actor === 'BRANCH' || actor === 'CLIENT')
  )
    return 'BRANCH';

  const [row] = await db.query(
    `SELECT ${hasCrmSql('$1::uuid')} AND NOT ${isRegisterSql('$2::varchar')} AS crm`,
    [clientId, returnType],
  );
  return row?.crm ? 'CRM' : 'BRANCH';
}

/** Hand one filing's open task to whoever has to act next. */
export async function moveFilingTask(
  db: Runner,
  filingId: string,
  to: 'CRM' | 'BRANCH',
): Promise<void> {
  await db.query(
    `UPDATE system_tasks t SET assigned_role = $2, updated_at = NOW()
     FROM compliance_returns r
     WHERE r.id = $1 AND t.reference_id = r.id
       AND t.reference_type = 'COMPLIANCE_RETURN'
       AND t.assigned_role IN ('CRM', 'BRANCH') AND t.assigned_role <> $2
       AND t.assigned_user_id IS NULL AND t.branch_id IS NOT NULL
       AND t.status NOT IN ('CLOSED', 'CANCELLED')
       AND ($2 = 'BRANCH' OR (${hasCrmSql('r.client_id')}
         AND NOT ${isRegisterSql('r.return_type')}))`,
    [filingId, to],
  );
}

/**
 * Bring open tasks in line with the rule above: tasks raised before it, and tasks
 * of companies that gained or lost their CRM. Work a branch has started
 * (IN_PROGRESS) or must correct (REJECTED) is left with the branch.
 */
export async function realignFilingTasks(
  db: DataSource,
  scope: AutomationScope = {},
): Promise<number> {
  const rows = await scopedRows(
    db,
    `SELECT o.id, o.client_id, o.branch_id, o.owner FROM (
       SELECT t.id, t.client_id, t.branch_id, t.assigned_role, r.status,
         CASE WHEN ${hasCrmSql('r.client_id')}
           AND NOT ${isRegisterSql('r.return_type')}
           THEN 'CRM' ELSE 'BRANCH' END AS owner
       FROM system_tasks t
       JOIN compliance_returns r ON r.id = t.reference_id AND r.is_deleted = false
       WHERE t.reference_type = 'COMPLIANCE_RETURN'
         AND t.assigned_role IN ('CRM', 'BRANCH')
         AND t.assigned_user_id IS NULL AND t.branch_id IS NOT NULL
         AND t.status NOT IN ('CLOSED', 'CANCELLED')
     ) o
     WHERE o.assigned_role <> o.owner
       AND (o.owner = 'BRANCH' OR o.status IN ('PENDING', 'SUBMITTED'))`,
    [],
    scope,
  );
  for (const owner of ['CRM', 'BRANCH']) {
    const ids = rows
      .filter((r: { owner: string }) => r.owner === owner)
      .map((r: { id: string }) => r.id);
    if (ids.length)
      await db.query(
        `UPDATE system_tasks SET assigned_role = $2, updated_at = NOW()
         WHERE id = ANY($1::uuid[])`,
        [ids, owner],
      );
  }
  return rows.length;
}
