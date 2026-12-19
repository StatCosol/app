import {
  buildTriggerQuery,
  previousPeriod,
  TRIGGER_SQL,
} from './rule-triggers';
import { TRIGGER_TYPES } from './rule.types';

const CLIENT = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';

describe('rule triggers', () => {
  it('has SQL for every trigger type', () => {
    expect(Object.keys(TRIGGER_SQL).sort()).toEqual([...TRIGGER_TYPES].sort());
  });

  it.each([
    [
      'DOCUMENT_EXPIRING',
      [
        'branch_registrations',
        'branch_documents',
        'contractor_documents',
        "status NOT IN ('EXPIRED','CANCELLED')",
      ],
    ],
    [
      'COMPLIANCE_DUE',
      [
        'compliance_returns',
        'compliance_tasks',
        'BETWEEN $1::date AND $1::date + $2::int',
      ],
    ],
    [
      'COMPLIANCE_OVERDUE',
      [
        'compliance_returns',
        'compliance_tasks',
        'due_date <= $1::date - $2::int',
      ],
    ],
    [
      'UPLOAD_MISSING',
      [
        'compliance_mcd_items',
        'i.required = true',
        'ct.period_month = $4::int',
      ],
    ],
    [
      'AUDIT_NC_OPEN',
      [
        'audit_non_compliances',
        'nc.closed_at IS NULL',
        "AT TIME ZONE 'Asia/Kolkata'",
      ],
    ],
    ['TASK_OVERDUE', ['system_tasks', "IS DISTINCT FROM 'AUTOMATION_RULE'"]],
    [
      'PAYROLL_NOT_RELEASED',
      [
        'payroll_runs',
        "r.status IN ('APPROVED','COMPLETED')",
        "interval '6 months'",
      ],
    ],
  ] as const)('%s selects the right records', (type, fragments) => {
    const q = buildTriggerQuery(
      { type, days: 5, dayOfMonth: 1 },
      {},
      null,
      '2026-12-15',
    )!;
    for (const f of fragments) expect(q.sql).toContain(f);
    expect(q.params.slice(0, 4)).toEqual([
      '2026-12-15',
      type === 'PAYROLL_NOT_RELEASED' || type === 'UPLOAD_MISSING' ? 1 : 5,
      2026,
      11,
    ]);
  });

  it('excludes synthetic audits, documents and registrations', () => {
    expect(TRIGGER_SQL.AUDIT_NC_OPEN).toMatch(/notes.*TEST ONLY/s);
    expect(TRIGGER_SQL.DOCUMENT_EXPIRING).toMatch(/registration_number/);
    expect(TRIGGER_SQL.DOCUMENT_EXPIRING).toMatch(/file_name/);
    const q = buildTriggerQuery(
      { type: 'TASK_OVERDUE', days: 0 },
      {},
      null,
      '2026-12-15',
    )!;
    expect(q.sql).toContain('s.title !~*');
  });

  it('excludes deleted clients and inactive or deleted branches', () => {
    const q = buildTriggerQuery(
      { type: 'TASK_OVERDUE' },
      {},
      null,
      '2026-12-15',
    )!;
    expect(q.sql).toContain('c.is_deleted = false');
    expect(q.sql).toContain('b.isactive = true AND b.deletedat IS NULL');
  });

  it('binds client scope and every condition as parameters, never inline', () => {
    const q = buildTriggerQuery(
      { type: 'DOCUMENT_EXPIRING', days: 30 },
      {
        branchIds: [BRANCH],
        stateCodes: ['ka'],
        categories: ['Registration'],
        documentTypes: ["x'; DROP TABLE users;--"],
        priorities: ['HIGH'],
      },
      CLIENT,
      '2026-12-15',
    )!;
    expect(q.sql).not.toContain('DROP TABLE');
    expect(q.params).toEqual(
      expect.arrayContaining([
        CLIENT,
        [BRANCH],
        ['KA'],
        ['REGISTRATION'],
        ["X'; DROP TABLE USERS;--"],
        ['HIGH'],
      ]),
    );
    expect(q.sql).toMatch(/s\.client_id = \$5::uuid/);
  });

  it('uses the default threshold when none is given', () => {
    expect(
      buildTriggerQuery({ type: 'DOCUMENT_EXPIRING' }, {}, null, '2026-12-15')!
        .params[1],
    ).toBe(30);
  });

  it('monthly triggers stay silent before their day of the month', () => {
    expect(
      buildTriggerQuery(
        { type: 'PAYROLL_NOT_RELEASED', dayOfMonth: 7 },
        {},
        null,
        '2026-12-06',
      ),
    ).toBeNull();
    expect(
      buildTriggerQuery(
        { type: 'UPLOAD_MISSING', dayOfMonth: 10 },
        {},
        null,
        '2026-12-09',
      ),
    ).toBeNull();
    expect(
      buildTriggerQuery(
        { type: 'PAYROLL_NOT_RELEASED', dayOfMonth: 7 },
        {},
        null,
        '2026-12-07',
      ),
    ).not.toBeNull();
  });

  it('works out last month across a year boundary', () => {
    expect(previousPeriod('2027-01-05')).toEqual([2026, 12]);
    expect(previousPeriod('2026-12-05')).toEqual([2026, 11]);
  });
});
