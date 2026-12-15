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
  await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    'payroll-leave:' + clientId + ':' + employeeId + ':' + year,
  ]);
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
