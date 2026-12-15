import { runPrecheckRules } from './precheck-rules';
import {
  DEFAULT_PRECHECK_SETTINGS,
  PrecheckContext,
  PrecheckRow,
} from './precheck.types';

// Nov 2026 (30 days). Delhi unskilled minimum wage ₹18,066/month.
const ctx = (over: Partial<PrecheckContext> = {}): PrecheckContext => ({
  kind: 'EMPLOYEE_RUN',
  periodYear: 2026,
  periodMonth: 11,
  settings: { ...DEFAULT_PRECHECK_SETTINGS },
  previousTotals: null,
  ...over,
});

const row = (over: Partial<PrecheckRow> = {}): PrecheckRow => ({
  key: 'k1',
  employeeCode: 'E001',
  employeeName: 'Ravi Kumar',
  paidDays: 30,
  attendancePayableDays: 30,
  dateOfJoining: '2024-04-01',
  dateOfExit: null,
  gross: 20000,
  net: 18465,
  minWage: { required: 18066, paid: 20000, rateLabel: 'DL UNSKILLED' },
  otHoursPaid: 0,
  otHoursAttendance: 0,
  otAmount: 0,
  pf: {
    wage: 15000,
    employee: 1800,
    registered: true,
    applicable: true,
    uan: '100200300400',
  },
  esi: {
    wage: 20000,
    employee: 150,
    registered: true,
    applicable: true,
    number: '3100123456',
  },
  bankAccount: '30123456789',
  ifsc: 'SBIN0001234',
  ifscTracked: true,
  previousGross: 20000,
  ...over,
});

const codes = (r: PrecheckRow, c = ctx()) =>
  runPrecheckRules([r], c).map((f) => `${f.ruleCode}:${f.severity}`);

describe('payroll pre-release rules', () => {
  it('blocks zero earnings with payable days but keeps a no-days review warning', () => {
    expect(codes(row({ gross: 0, net: 0, paidDays: 30 }))).toContain(
      'NET_PAY_ZERO:HIGH',
    );
    expect(
      codes(row({ gross: 0, net: 0, paidDays: 0, attendancePayableDays: 0 })),
    ).toContain('NET_PAY_ZERO:MEDIUM');
  });
  it('blocks zero paid days with payable attendance and invalidates previous acknowledgements', () => {
    const zero = (attendancePayableDays: number | null) =>
      runPrecheckRules(
        [row({ gross: 0, net: 0, paidDays: 0, attendancePayableDays })],
        ctx(),
      ).find((f) => f.ruleCode === 'NET_PAY_ZERO')!;
    expect(zero(null).severity).toBe('MEDIUM');
    expect(zero(0.5).severity).toBe('HIGH');
    expect(zero(0.5).message).toContain('0.5 day');
    expect(zero(30).message).toContain('Total days minus loss of pay gives 30');
    expect(zero(30).message).not.toContain('Attendance supports');
    expect(zero(0.5).signature).not.toBe(zero(0).signature);
    expect(zero(2).signature).not.toBe(zero(0.5).signature);
  });
  it.each([
    [1, 1],
    [30, 3],
  ])(
    'blocks every zero-earning row with %i payable days in a batch of %i',
    (days, count) => {
      const rows = Array.from({ length: count }, (_, i) =>
        row({
          employeeCode: `E${i}`,
          gross: 0,
          net: 0,
          paidDays: days,
          attendancePayableDays: days,
        }),
      );
      const findings = runPrecheckRules(rows, ctx()).filter(
        (f) => f.ruleCode === 'NET_PAY_ZERO',
      );
      expect(findings.map((f) => f.employeeCode)).toEqual(
        rows.map((r) => r.employeeCode),
      );
      expect(findings.every((f) => f.severity === 'HIGH')).toBe(true);
      expect(new Set(findings.map((f) => f.fingerprint)).size).toBe(count);
    },
  );
  it('a clean Delhi employee raises nothing', () => {
    expect(codes(row())).toEqual([]);
  });

  it('flags pay below the applicable minimum wage', () => {
    expect(
      codes(
        row({ minWage: { required: 18066, paid: 16500, rateLabel: 'DL' } }),
      ),
    ).toContain('MIN_WAGE_SHORTFALL:HIGH');
  });

  it('flags paid days beyond the month and beyond attendance', () => {
    expect(codes(row({ paidDays: 31, attendancePayableDays: 26 }))).toEqual(
      expect.arrayContaining([
        'DAYS_EXCEED_MONTH:HIGH',
        'DAYS_EXCEED_ATTENDANCE:HIGH',
      ]),
    );
  });

  it('flags negative and zero net pay', () => {
    expect(codes(row({ net: -250 }))).toContain('NET_PAY_NEGATIVE:HIGH');
    expect(codes(row({ net: 0 }))).toContain('NET_PAY_ZERO:HIGH');
  });

  it('flags OT paid vs attendance mismatch', () => {
    expect(
      codes(row({ otHoursPaid: 12, otHoursAttendance: 8, otAmount: 1600 })),
    ).toContain('OT_HOURS_MISMATCH:HIGH');
    expect(codes(row({ otHoursPaid: 0, otAmount: 900 }))).toContain(
      'OT_PAID_WITHOUT_HOURS:HIGH',
    );
  });

  it('flags a joiner paid for the full month', () => {
    expect(
      codes(row({ dateOfJoining: '2026-11-16', previousGross: null })),
    ).toContain('JOINER_NOT_PRORATED:HIGH');
    // 15 days (16th–30th) is correct pro-rata
    expect(
      codes(
        row({
          dateOfJoining: '2026-11-16',
          paidDays: 15,
          attendancePayableDays: 15,
          previousGross: null,
          minWage: { required: 9033, paid: 10000, rateLabel: 'DL' },
          gross: 10000,
          net: 9200,
          pf: {
            wage: 7500,
            employee: 900,
            registered: true,
            applicable: true,
            uan: '1',
          },
          esi: {
            wage: 10000,
            employee: 75,
            registered: true,
            applicable: true,
            number: '1',
          },
        }),
      ),
    ).toEqual([]);
  });

  it('flags a leaver paid after exit', () => {
    expect(codes(row({ dateOfExit: '2026-10-31' }))).toContain(
      'LEAVER_PAID_AFTER_EXIT:HIGH',
    );
  });

  it('flags month-on-month change per employee and on totals', () => {
    expect(codes(row({ previousGross: 14000 }))).toContain(
      'MOM_EMPLOYEE_CHANGE:MEDIUM',
    );
    expect(
      codes(
        row(),
        ctx({ previousTotals: { gross: 15000, net: 13900, headcount: 1 } }),
      ),
    ).toEqual(
      expect.arrayContaining([
        'MOM_TOTAL_GROSS:MEDIUM',
        'MOM_TOTAL_NET:MEDIUM',
      ]),
    );
  });

  it.each([
    [false, false, []],
    [true, false, ['PF_NOT_DEDUCTED:HIGH']],
    [false, true, ['ESI_NOT_DEDUCTED:HIGH']],
    [null, null, ['PF_NOT_DEDUCTED:MEDIUM', 'ESI_NOT_DEDUCTED:MEDIUM']],
  ] as const)('checks PF %s and ESI %s independently', (pf, esi, expected) => {
    const result = codes(
      row({
        pf: { ...row().pf, applicable: pf, registered: false, employee: 0 },
        esi: { ...row().esi, applicable: esi, registered: false, employee: 0 },
      }),
    );
    expect(result.sort()).toEqual([...expected].sort());
  });

  it('keeps deduction and bank checks when both schemes are disabled', () => {
    expect(
      codes(
        row({
          bankAccount: null,
          pf: { ...row().pf, applicable: false, registered: false, uan: null },
          esi: {
            ...row().esi,
            applicable: false,
            registered: false,
            number: null,
          },
        }),
      ),
    ).toEqual(
      expect.arrayContaining([
        'PF_WITHOUT_UAN:MEDIUM',
        'ESI_WITHOUT_NUMBER:MEDIUM',
        expect.stringMatching(/BANK.*:HIGH/),
      ]),
    );
  });

  it('flags PF over-deduction and a member with no PF deducted', () => {
    expect(
      codes(
        row({
          pf: {
            wage: 15000,
            employee: 2400,
            registered: true,
            applicable: true,
            uan: '1',
          },
        }),
      ),
    ).toContain('PF_OVER_DEDUCTED:HIGH');
    // registered OR applicable — not ANDed
    expect(
      codes(
        row({
          pf: {
            wage: 15000,
            employee: 0,
            registered: true,
            applicable: false,
            uan: '1',
          },
        }),
      ),
    ).toContain('PF_NOT_DEDUCTED:HIGH');
  });

  it.each([
    [2026, 11, 9746, '2026-10-01', false, false],
    [2026, 11, 19350, '2026-10-01', false, false],
    [2027, 3, 19350, '2026-10-01', false, false],
    [2027, 4, 19350, '2026-10-01', false, true],
    [2026, 9, 9746, '2026-04-01', false, false],
    [2026, 10, 9746, '2026-04-01', false, true],
    [2026, 11, 9746, '2026-10-02', false, true],
    [2026, 11, 9746, '2027-04-01', false, true],
    [2026, 11, 9746, null, false, true],
    [2026, 11, 9746, '2026-10-01', true, true],
  ] as const)(
    'checks ESI for %i/%i, wage %i, exclusion %s, applicability %s',
    (periodYear, periodMonth, wage, ceilingExcludedOn, applicable, blocked) => {
      const employee = row({
        esi: { ...row().esi, employee: 0, wage, applicable, ceilingExcludedOn },
      });
      expect(
        codes(employee, ctx({ periodYear, periodMonth })).includes(
          'ESI_NOT_DEDUCTED:HIGH',
        ),
      ).toBe(blocked);
    },
  );

  it('still checks amounts deducted while excluded', () => {
    expect(
      codes(
        row({
          esi: {
            ...row().esi,
            employee: 10,
            applicable: false,
            ceilingExcludedOn: '2026-10-01',
          },
        }),
      ),
    ).toContain('ESI_AMOUNT_MISMATCH:HIGH');
  });

  it('ESI: wrong amount blocks; registered above ceiling only warns', () => {
    expect(
      codes(
        row({
          esi: {
            wage: 20000,
            employee: 120,
            registered: true,
            applicable: true,
            number: '1',
          },
        }),
      ),
    ).toContain('ESI_AMOUNT_MISMATCH:HIGH');
    expect(
      codes(
        row({
          gross: 24000,
          esi: {
            wage: 24000,
            employee: 180,
            registered: true,
            applicable: false,
            number: '1',
          },
        }),
      ),
    ).toContain('ESI_ABOVE_CEILING:MEDIUM');
  });

  it('flags duplicate bank accounts / UANs and missing bank details', () => {
    const a = row();
    const b = row({
      key: 'k2',
      employeeCode: 'E002',
      employeeName: 'Sita Devi',
    });
    const found = runPrecheckRules([a, b], ctx()).map((f) => f.ruleCode);
    expect(found.filter((c) => c === 'DUPLICATE_BANK_ACCOUNT')).toHaveLength(2);
    expect(found.filter((c) => c === 'DUPLICATE_UAN')).toHaveLength(2);
    expect(codes(row({ bankAccount: '' }))).toContain(
      'BANK_ACCOUNT_MISSING:HIGH',
    );
  });
});
