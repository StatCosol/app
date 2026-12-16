import { BadRequestException } from '@nestjs/common';
import { Between, EntityManager, In } from 'typeorm';
import { LeaveLedgerEntity } from '../ess/entities/leave-ledger.entity';

// Call inside the same transaction as the replacement entries and balance update.
export async function clearRunLeave(
  manager: EntityManager,
  run: {
    id: string;
    clientId: string;
    periodYear: number;
    periodMonth: number;
  },
  employeeId: string,
  leaveType: 'EL' | 'SL',
  paidOnly = false,
) {
  const { id, clientId, periodYear: year, periodMonth: month } = run;
  if (
    !id ||
    !clientId ||
    !employeeId ||
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12
  )
    throw new BadRequestException('Missing payroll leave scope.');
  const period = year + '-' + String(month).padStart(2, '0');
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const paid = leaveType + '_PAID_LEAVE';
  const scope = {
    clientId,
    employeeId,
    leaveType,
    entryDate: Between(period + '-01', period + '-' + last),
    refType: In([leaveType + '_ACCRUAL', paid]),
  };
  // Serialize even the first write, when there is no ledger row to lock.
  await lockLeaveYear(manager, clientId, employeeId, year);
  const existing = await manager.find(LeaveLedgerEntity, { where: scope });
  if (existing.some((row) => row.refId !== id)) {
    throw new BadRequestException(
      'Check ' +
        leaveType +
        ' leave for ' +
        period +
        '. Another payroll run or an unlinked payroll entry already exists.',
    );
  }
  await manager.delete(LeaveLedgerEntity, {
    ...scope,
    refId: id,
    refType: paidOnly ? In([paid]) : scope.refType,
  });
  return existing;
}

async function lockLeaveYear(
  manager: EntityManager,
  clientId: string,
  employeeId: string,
  year: number,
) {
  await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    'payroll-leave:' + clientId + ':' + employeeId + ':' + year,
  ]);
}

// Called only inside the deletion transaction with the run locked.
// Reverse only the amounts removed, retaining independent ESS adjustments.
export async function removeDeletedRunLeave(
  manager: EntityManager,
  run: {
    id: string;
    clientId: string;
    periodYear: number;
    periodMonth: number;
  },
) {
  const { id, clientId, periodYear: year, periodMonth: month } = run;
  const scope = `client_id=$1 AND ref_id=$2
    AND entry_date >= make_date($3::int,$4::int,1)
    AND entry_date < make_date($3::int,$4::int,1) + interval '1 month'
    AND ((leave_type='EL' AND ref_type IN ('EL_ACCRUAL','EL_PAID_LEAVE'))
      OR (leave_type='SL' AND ref_type IN ('SL_ACCRUAL','SL_PAID_LEAVE')))`;
  const params = [clientId, id, year, month];
  const employees: Array<{ employee_id: string }> = await manager.query(
    `SELECT DISTINCT employee_id FROM leave_ledger WHERE ${scope} ORDER BY employee_id`,
    params,
  );
  if (!employees.length) return;
  for (const row of employees)
    await lockLeaveYear(manager, clientId, row.employee_id, year);
  await manager.query(
    `WITH removed AS (
   DELETE FROM leave_ledger WHERE ${scope} RETURNING employee_id,leave_type,ref_type,qty
 ), totals AS (
   SELECT employee_id,leave_type,
     SUM(CASE WHEN ref_type IN ('EL_ACCRUAL','SL_ACCRUAL') THEN abs(qty) ELSE 0 END) AS credit,
     SUM(CASE WHEN ref_type IN ('EL_PAID_LEAVE','SL_PAID_LEAVE') THEN abs(qty) ELSE 0 END) AS debit
   FROM removed GROUP BY employee_id,leave_type
 )
 UPDATE leave_balances b SET
   accrued=GREATEST(0,b.accrued-t.credit),
   used=GREATEST(0,b.used-t.debit),
   available=GREATEST(0,b.opening+GREATEST(0,b.accrued-t.credit)-GREATEST(0,b.used-t.debit)-b.lapsed),
   last_updated_at=now()
 FROM totals t WHERE b.client_id=$1 AND b.year=$3 AND b.employee_id=t.employee_id AND b.leave_type=t.leave_type`,
    params,
  );
}
