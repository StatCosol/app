import { BadRequestException } from '@nestjs/common';

type Db = { query(sql: string, params?: any[]): Promise<any> };

/**
 * Held by every way the CRM schedules an audit, so an individual audit and a
 * client-wide assignment for the same period wait for each other instead of
 * both creating it.
 */
export async function lockClientSchedule(
  db: Db,
  a: {
    clientId: string;
    auditType: string;
    frequency: string;
    periodCode: string;
  },
) {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
    `client-audit:${a.clientId}:${a.auditType}:${a.frequency}:${a.periodCode.trim()}`,
  ]);
}

/**
 * Next AUD-YYYY-NNN number. Call inside the transaction that saves the audit:
 * the lock is held until it commits, so two audits never take the same number.
 * Numbers are compared as numbers, because as text 999 sorts after 1000.
 */
export async function nextAuditCode(db: Db, year: number): Promise<string> {
  const prefix = `AUD-${year}-`;
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
    `audit-code:${prefix}`,
  ]);
  const [row] = await db.query(
    `SELECT COALESCE(MAX(SUBSTRING(audit_code FROM '^AUD-[0-9]+-([0-9]{1,9})$')::int),0)+1 AS next
      FROM audits WHERE audit_code LIKE $1`,
    [`${prefix}%`],
  );
  return `${prefix}${String(row.next).padStart(3, '0')}`;
}

/** The auditor must be able to sign in, and the contractor must work at the branch. */
export async function assertSchedulable(
  db: Db,
  a: {
    clientId: string;
    branchId: string | null;
    contractorUserId: string | null;
    assignedAuditorId: string;
  },
) {
  const active = (id: string) =>
    db.query(
      'SELECT 1 FROM users WHERE id=$1 AND is_active=TRUE AND deleted_at IS NULL',
      [id],
    );
  if (!(await active(a.assignedAuditorId)).length)
    throw new BadRequestException('Select an active auditor');
  if (!a.contractorUserId) return;
  if (!(await active(a.contractorUserId)).length)
    throw new BadRequestException('Select an active contractor');
  if (!a.branchId) return;
  const linked = await db.query(
    'SELECT 1 FROM branch_contractor WHERE client_id=$1 AND branch_id=$2 AND contractor_user_id=$3',
    [a.clientId, a.branchId, a.contractorUserId],
  );
  if (!linked.length)
    throw new BadRequestException(
      'This contractor is not assigned to the selected branch',
    );
}
