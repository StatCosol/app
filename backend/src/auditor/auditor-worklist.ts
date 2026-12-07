/**
 * The auditor's work list: every open audit placed in exactly one of two
 * lists, "needs you" or "waiting on others", with the single next action.
 * Pure, so the ordering rules can be tested without a database.
 */

/** One open audit as the work-list query returns it. */
export interface WorklistRow {
  auditId: string;
  auditCode: string | null;
  auditType: string | null;
  periodCode: string | null;
  status: string;
  clientId: string;
  clientName: string | null;
  branchName: string | null;
  contractorName: string | null;
  dueDate: string | null;
  /** Negative when overdue; null when the audit has no due date. */
  daysToDue: number | null;
  checklistTotal: number;
  checklistPending: number;
  documentsReviewed: number;
  documentsPending: number;
  /** Corrections uploaded and waiting for this auditor to re-check. */
  correctionsToRecheck: number;
  /** Corrections requested and not yet uploaded by the vendor or branch. */
  correctionsWithOthers: number;
  /** Days since the oldest correction still with the vendor or branch. */
  oldestRequestDays: number | null;
  /** Who owes those corrections, e.g. "CONTRACTOR" or "CLIENT,CONTRACTOR". */
  waitingOnRoles: string | null;
}

export type WorklistReason =
  | 'RECHECK'
  | 'OVERDUE'
  | 'DUE_SOON'
  | 'CONTINUE'
  | 'START';

export interface WorklistItem extends WorklistRow {
  reason: WorklistReason | 'WAITING';
  /** Button text for the one next action. */
  action: string;
  /** Plain sentence saying why the audit is in this position. */
  detail: string;
  /** Workspace tab the action opens; null opens the workspace's default. */
  tab: 'corrected' | 'documents' | null;
}

export interface Worklist {
  needsYou: WorklistItem[];
  waiting: WorklistItem[];
  counts: {
    needsYou: number;
    waiting: number;
    overdue: number;
    submittedThisMonth: number;
  };
}

/** Audits due within this many days are called out as due soon. */
export const DUE_SOON_DAYS = 7;

const ORDER: Record<WorklistReason, number> = {
  RECHECK: 0,
  OVERDUE: 1,
  DUE_SOON: 2,
  CONTINUE: 3,
  START: 4,
};

const NOT_STARTED = new Set(['PLANNED', 'ASSIGNED', 'NOT_STARTED']);

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function dueText(days: number | null): string {
  if (days === null) return 'No due date';
  if (days < 0) return `Overdue by ${plural(-days, 'day')}`;
  if (days === 0) return 'Due today';
  if (days === 1) return 'Due tomorrow';
  return `Due in ${days} days`;
}

function progressText(row: WorklistRow): string {
  if (!row.checklistTotal) return 'No checklist points yet';
  const done = row.checklistTotal - row.checklistPending;
  return `${done} of ${row.checklistTotal} checklist points done`;
}

function owedBy(roles: string | null): string {
  const set = new Set(
    String(roles || '')
      .split(',')
      .map((r) => r.trim().toUpperCase())
      .filter(Boolean),
  );
  const vendor = set.has('CONTRACTOR');
  const branch = set.has('CLIENT') || set.has('BRANCH');
  if (vendor && branch) return 'the contractor and the branch';
  if (vendor) return 'the contractor';
  return 'the branch';
}

function classify(row: WorklistRow): WorklistItem {
  const status = String(row.status || '').toUpperCase();
  const due = dueText(row.daysToDue);

  // A correction that has come back is the auditor's move, whatever the date.
  if (row.correctionsToRecheck > 0)
    return {
      ...row,
      reason: 'RECHECK',
      action: 'Re-check corrections',
      detail: `${plural(row.correctionsToRecheck, 'correction')} uploaded and waiting for your re-check. ${due}.`,
      tab: 'corrected',
    };

  // Nothing for the auditor to do until the vendor or branch uploads.
  if (
    status === 'CORRECTION_PENDING' &&
    row.correctionsWithOthers > 0 &&
    row.checklistTotal > 0 &&
    row.checklistPending === 0 &&
    row.documentsPending === 0
  ) {
    const days = row.oldestRequestDays;
    return {
      ...row,
      reason: 'WAITING',
      action: 'View audit',
      detail: `${plural(row.correctionsWithOthers, 'correction')} with ${owedBy(row.waitingOnRoles)}${
        days === null
          ? ''
          : days === 0
            ? ', requested today'
            : `, oldest requested ${plural(days, 'day')} ago`
      }.`,
      tab: 'corrected',
    };
  }

  const started = !NOT_STARTED.has(status);
  const action = started ? 'Continue audit' : 'Start audit';
  const progress = started
    ? ` ${progressText(row)}.${row.documentsPending > 0 ? ` ${plural(row.documentsPending, 'document')} awaiting review.` : ''}`
    : '';
  const timing =
    row.daysToDue !== null && row.daysToDue < 0
      ? 'OVERDUE'
      : row.daysToDue !== null && row.daysToDue <= DUE_SOON_DAYS
        ? 'DUE_SOON'
        : started
          ? 'CONTINUE'
          : 'START';
  return {
    ...row,
    reason: timing,
    action,
    detail: `${due}.${progress}${started ? '' : ' Not started.'}`,
    tab: row.documentsPending > 0 ? 'documents' : null,
  };
}

const byDue = (a: WorklistRow, b: WorklistRow) =>
  (a.daysToDue ?? Number.MAX_SAFE_INTEGER) -
    (b.daysToDue ?? Number.MAX_SAFE_INTEGER) ||
  String(a.clientName || '').localeCompare(String(b.clientName || '')) ||
  a.auditId.localeCompare(b.auditId);

export function buildWorklist(
  rows: WorklistRow[],
  submittedThisMonth = 0,
): Worklist {
  const items = rows.map(classify);
  const needsYou = items
    .filter((i) => i.reason !== 'WAITING')
    .sort(
      (a, b) =>
        ORDER[a.reason as WorklistReason] - ORDER[b.reason as WorklistReason] ||
        byDue(a, b),
    );
  const waiting = items
    .filter((i) => i.reason === 'WAITING')
    // Longest-outstanding request first: that is the one to chase.
    .sort(
      (a, b) =>
        (b.oldestRequestDays ?? -1) - (a.oldestRequestDays ?? -1) ||
        byDue(a, b),
    );
  return {
    needsYou,
    waiting,
    counts: {
      needsYou: needsYou.length,
      waiting: waiting.length,
      overdue: items.filter((i) => i.daysToDue !== null && i.daysToDue < 0)
        .length,
      submittedThisMonth,
    },
  };
}
