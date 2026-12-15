import { verifyBill } from './invoice-verification.service';

const base = {
  id: 'v',
  attendance: 'APPROVED',
  source: 'EXCEL',
  source_document_id: 'm',
  files: [
    { id: 'm', kind: 'ATTENDANCE', status: 'APPROVED', path: 'm.xlsx' },
    { id: 'b', kind: 'INVOICE', status: 'PENDING_REVIEW', path: 'bill.pdf' },
  ],
  roster: [{ employee_code: 'W', days_worked: 24 }],
  workers: [
    {
      employeeCode: 'W',
      daysWorked: 24,
      grossWage: 100.01,
      matchStatus: 'MATCHED',
      calculationSnapshot: {
        monthDivisor: 25,
        quotationId: 'q',
        result: { billingTotal: 120.02 },
      },
    },
  ],
};
function submitted(row: any = base, subtotal = 120.02, wages = 100.01) {
  const fingerprint = verifyBill(row, '2026-11', 'CONTRACTOR').fingerprint;
  return {
    ...row,
    history: [
      { action: 'BILL_SUBMITTED', details: { fingerprint, subtotal, wages } },
    ],
  };
}
describe('Monthly invoice checks', () => {
  it('allows only CRM to approve an exact submission', () => {
    for (const role of ['CONTRACTOR', 'CLIENT', 'BRANCH_DESK', 'CRM']) {
      const r = verifyBill(submitted(), '2026-11', role);
      expect(r.issues).toEqual([]);
      expect(r.canApprove).toBe(role === 'CRM');
      expect(r.canReturn).toBe(role === 'CRM');
      expect(r.canSubmit).toBe(false);
    }
  });
  it.each([
    [' ', 0, 0, 0, 0],
    [0, '', 0, 0, 0],
    [0, 0, ' ', 0, 0],
    [false, 0, 0, 0, 0],
    [0, 0, 0, '', 0],
    [0, 0, 0, 0, ' '],
    [0, 0, 0, -1, -1],
    ['0x10', 16, 0, 0, 0],
  ])(
    'blocks invalid source inputs %j / %j / %j / %j / %j',
    (attendance, days, wage, ot, hours) => {
      const row = {
        ...base,
        roster: [{ employee_code: 'W', days_worked: attendance, ot_hours: ot }],
        workers: [
          {
            ...base.workers[0],
            daysWorked: days,
            grossWage: wage,
            calculationSnapshot: {
              ...base.workers[0].calculationSnapshot,
              overtimeHours: hours,
            },
          },
        ],
      };
      const result = verifyBill(submitted(row, 120.02, 0), '2026-11', 'CRM');
      expect(result.canApprove).toBe(false);
      expect(result.canReturn).toBe(true);
      expect(result.workers[0].flags.length).toBeGreaterThan(0);
    },
  );
  it('accepts numeric strings, half days and explicit zero overtime', () => {
    const row = {
      ...base,
      roster: [{ employee_code: 'W', days_worked: '23.50', ot_hours: '0.00' }],
      workers: [{ ...base.workers[0], daysWorked: 23.5, grossWage: '100.01' }],
    };
    expect(verifyBill(submitted(row), '2026-11', 'CRM').canApprove).toBe(true);
  });
  it('blocks a one-paisa variance in either amount', () => {
    const r = verifyBill(submitted(base, 120.03, 100), '2026-11', 'CRM');
    expect(r.variance).toBe(0.01);
    expect(r.wageVariance).toBe(-0.01);
    expect(r.canApprove).toBe(false);
    expect(r.canReturn).toBe(true);
  });
  it.each([
    { files: [] },
    { payroll: 'RETURNED' },
    { files: [base.files[0], { ...base.files[1], comparison: 'NC' }] },
    { workers: [] },
    { attendance: 'PENDING' },
    { source_document_id: 'old' },
    { workers: [...base.workers, ...base.workers] },
    { roster: [{ employee_code: 'W', days_worked: 25 }] },
    { workers: [{ ...base.workers[0], calculationSnapshot: null }] },
  ])('blocks incomplete evidence %j', (patch) => {
    expect(
      verifyBill(submitted({ ...base, ...patch }), '2026-11', 'CRM').canApprove,
    ).toBe(false);
  });
  it('invalidates approval when a document is replaced', () => {
    const row = submitted();
    row.history[0].action = 'BILL_APPROVED';
    const r = verifyBill(
      { ...row, files: [base.files[0], { ...base.files[1], path: 'changed' }] },
      '2026-11',
      'CONTRACTOR',
    );
    expect(r.status).toBe('Changed');
    expect(r.canSubmit).toBe(true);
  });
  it('uses the correct monthly divisor', () => {
    expect(verifyBill(base, '2026-10', 'CRM').divisor).toBe(27);
    expect(verifyBill(base, '2026-11', 'CRM').divisor).toBe(25);
  });
});
