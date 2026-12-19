import type { ComplianceReturnMasterEntity } from '../branch-compliance/entities/compliance-return-master.entity';

export function resolveAnnualMasterDueDate(
  master: Pick<ComplianceReturnMasterEntity, 'dueDay' | 'dueDateRule'>,
  periodYear: number,
): string {
  const dueDay = master.dueDay ?? 31;
  switch (master.dueDateRule) {
    case 'BEFORE_31_JAN':
      return `${periodYear + 1}-01-${String(Math.min(dueDay, 31)).padStart(2, '0')}`;
    case 'BEFORE_15_FEB':
      return `${periodYear + 1}-02-${String(Math.min(dueDay, 28)).padStart(2, '0')}`;
    case 'BEFORE_30_APR':
      return `${periodYear + 1}-04-${String(Math.min(dueDay, 30)).padStart(2, '0')}`;
    case 'END_OF_YEAR':
      return `${periodYear}-12-${String(Math.min(dueDay, 31)).padStart(2, '0')}`;
    default:
      return `${periodYear + 1}-03-${String(Math.min(dueDay, 31)).padStart(2, '0')}`;
  }
}
