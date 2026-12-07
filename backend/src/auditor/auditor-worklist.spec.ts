import { buildWorklist, WorklistRow } from './auditor-worklist';

const row = (over: Partial<WorklistRow>): WorklistRow => ({
  auditId: 'a',
  auditCode: 'AUD-1',
  auditType: 'CONTRACTOR',
  periodCode: '2026-11',
  status: 'IN_PROGRESS',
  clientId: 'c',
  clientName: 'Client',
  branchName: 'Branch',
  contractorName: 'Vendor',
  dueDate: '2026-12-20',
  daysToDue: 30,
  checklistTotal: 10,
  checklistPending: 4,
  documentsReviewed: 0,
  documentsPending: 0,
  correctionsToRecheck: 0,
  correctionsWithOthers: 0,
  oldestRequestDays: null,
  waitingOnRoles: null,
  ...over,
});

describe('auditor work list', () => {
  it('orders what needs the auditor: re-checks, overdue, due soon, in progress, not started', () => {
    const list = buildWorklist([
      row({ auditId: 'start', status: 'PLANNED' }),
      row({ auditId: 'continue' }),
      row({ auditId: 'soon', daysToDue: 3 }),
      row({ auditId: 'late', daysToDue: -5 }),
      row({ auditId: 'recheck', correctionsToRecheck: 2 }),
    ]);
    expect(list.needsYou.map((i) => i.auditId)).toEqual([
      'recheck',
      'late',
      'soon',
      'continue',
      'start',
    ]);
    expect(list.waiting).toEqual([]);
  });

  it('puts the nearest due date first inside a group, undated last', () => {
    const list = buildWorklist([
      row({ auditId: 'none', daysToDue: null }),
      row({ auditId: 'far', daysToDue: 60 }),
      row({ auditId: 'near', daysToDue: 20 }),
    ]);
    expect(list.needsYou.map((i) => i.auditId)).toEqual([
      'near',
      'far',
      'none',
    ]);
  });

  it('gives each audit one action and says why in plain words', () => {
    const [recheck, late, going, start] = buildWorklist([
      row({ auditId: '1', correctionsToRecheck: 1, daysToDue: 0 }),
      row({ auditId: '2', daysToDue: -1 }),
      row({ auditId: '4', status: 'PLANNED', daysToDue: 40 }),
      row({ auditId: '3', daysToDue: 40 }),
    ]).needsYou;
    expect(recheck).toMatchObject({
      action: 'Re-check corrections',
      tab: 'corrected',
      detail: '1 correction uploaded and waiting for your re-check. Due today.',
    });
    expect(late).toMatchObject({
      action: 'Continue audit',
      detail: 'Overdue by 1 day. 6 of 10 checklist points done.',
    });
    expect(going.detail).toBe('Due in 40 days. 6 of 10 checklist points done.');
    expect(start).toMatchObject({
      action: 'Start audit',
      detail: 'Due in 40 days. Not started.',
      tab: null,
    });
  });

  it('moves an audit to "waiting" only while corrections are with the vendor or branch', () => {
    const list = buildWorklist([
      row({
        auditId: 'old',
        status: 'CORRECTION_PENDING',
        checklistPending: 0,
        correctionsWithOthers: 3,
        oldestRequestDays: 12,
        waitingOnRoles: 'CONTRACTOR',
      }),
      row({
        auditId: 'new',
        status: 'CORRECTION_PENDING',
        checklistPending: 0,
        correctionsWithOthers: 1,
        oldestRequestDays: 0,
        waitingOnRoles: 'CLIENT',
      }),
      // Some came back: the auditor has work again even if others are still out.
      row({
        auditId: 'back',
        status: 'CORRECTION_PENDING',
        checklistPending: 0,
        correctionsWithOthers: 2,
        correctionsToRecheck: 1,
      }),
      // No open correction is recorded: do not hide it in "waiting".
      row({ auditId: 'odd', status: 'CORRECTION_PENDING' }),
    ]);
    expect(list.waiting.map((i) => i.auditId)).toEqual(['old', 'new']);
    expect(list.waiting[0].detail).toBe(
      '3 corrections with the contractor, oldest requested 12 days ago.',
    );
    expect(list.waiting[1].detail).toBe(
      '1 correction with the branch, requested today.',
    );
    expect(list.needsYou.map((i) => i.auditId)).toEqual(['back', 'odd']);
  });

  it('counts overdue across both lists and passes the month total through', () => {
    const list = buildWorklist(
      [
        row({ auditId: '1', daysToDue: -2 }),
        row({
          auditId: '2',
          daysToDue: -9,
          status: 'CORRECTION_PENDING',
          checklistPending: 0,
          correctionsWithOthers: 1,
        }),
        row({ auditId: '3' }),
      ],
      4,
    );
    expect(list.counts).toEqual({
      needsYou: 2,
      waiting: 1,
      overdue: 2,
      submittedThisMonth: 4,
    });
  });

  it.each([
    { checklistPending: 1 },
    { documentsPending: 1 },
    { checklistTotal: 0 },
  ])(
    'keeps unfinished work in Needs you despite outstanding vendor corrections: %p',
    (unfinished) => {
      const list = buildWorklist([
        row({
          status: 'CORRECTION_PENDING',
          correctionsWithOthers: 2,
          checklistPending: 0,
          ...unfinished,
        }),
      ]);
      expect(list.needsYou).toHaveLength(1);
      expect(list.waiting).toHaveLength(0);
      expect(list.needsYou[0].action).toBe('Continue audit');
    },
  );

  it('handles an auditor with nothing assigned', () => {
    expect(buildWorklist([])).toEqual({
      needsYou: [],
      waiting: [],
      counts: { needsYou: 0, waiting: 0, overdue: 0, submittedThisMonth: 0 },
    });
  });
});
