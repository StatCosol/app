import { ForbiddenException } from '@nestjs/common';
import { compile, ist } from './predictive-risk.features';
import {
  BranchFeatures,
  bandFor,
  fitCalibration,
  monthEnd,
  nextMonth,
  plainSummary,
  probabilityFor,
  scoreBranch,
  scoreContractor,
} from './predictive-risk.model';
import {
  PredictiveRiskService,
  taskSourceKey,
} from './predictive-risk.service';
import { asOfForMonth } from './predictive-risk.engine';

const base = (): BranchFeatures => ({
  due3: 10,
  onTime3: 10,
  due6: 20,
  onTime6: 20,
  due12: 40,
  onTime12: 40,
  avgDaysLate: 0,
  corrections6: 0,
  ncRaised6: 0,
  ncRepeat6: 0,
  openCorrections: 0,
  expiring: [],
  dueNextMonth: 10,
  unansweredQueries: 0,
  payrollDelayDays: null,
  latestRiskScore: null,
  riskScoreDelta: null,
});

describe('predictive risk model', () => {
  it('scores a punctual branch near zero and a late one high, with plain reasons', () => {
    expect(scoreBranch(base(), '2026-11-30', '2026-12').score).toBe(0);
    const late = {
      ...base(),
      onTime3: 3,
      onTime6: 8,
      onTime12: 20,
      avgDaysLate: 12,
      openCorrections: 4,
      expiring: [
        {
          kind: 'REGISTRATION' as const,
          name: 'Factory licence',
          reference: 'FL-1',
          expiryDate: '2026-12-21',
          daysLeft: 21,
        },
      ],
    };
    const r = scoreBranch(late, '2026-11-30', '2026-12');
    expect(r.score).toBeGreaterThan(40);
    expect(r.reasons).toHaveLength(3);
    expect(r.reasons[0].key).toBe('LATE_HISTORY');
    expect(r.reasons[0].text).toBe(
      'Only 30% of items were done on time in the last 3 months',
    );
    const expiry = r.actions.find((a) => a.key.startsWith('EXPIRY'));
    expect(expiry?.text).toBe(
      'Factory licence (FL-1) expires in 21 days — start renewal',
    );
    expect(expiry?.dueDate).toBe('2026-12-11');
    expect(expiry?.priority).toBe('HIGH');
  });

  it('does not penalise a branch with no history for lateness', () => {
    const f = {
      ...base(),
      due3: 0,
      onTime3: 0,
      due6: 0,
      onTime6: 0,
      due12: 0,
      onTime12: 0,
    };
    const r = scoreBranch(f, '2026-11-30', '2026-12');
    expect(r.limitedHistory).toBe(true);
    expect(r.score).toBe(0);
  });

  it('scores contractors from expiries, corrections and findings', () => {
    const r = scoreContractor(
      {
        expiring: [
          {
            kind: 'CONTRACTOR_DOCUMENT',
            name: 'Labour licence',
            reference: null,
            expiryDate: '2026-12-10',
            daysLeft: 10,
          },
        ],
        openCorrections: 2,
        corrections6: 2,
        rejectedDocs6: 1,
        docs6: 4,
        openNcs: 0,
      },
      '2026-11-30',
      '2026-12',
    );
    expect(r.score).toBeGreaterThan(40);
    expect(r.actions[0].text).toContain('Labour licence expires in 10 days');
  });

  it('fits a monotone calibration and falls back to the prior with little data', () => {
    const few = fitCalibration('BRANCH', [{ score: 90, missed: true }]);
    expect(few.calibrated).toBe(false);
    expect(probabilityFor(65, few)).toBeCloseTo(probabilityFor(65), 1);

    const ex = [
      ...Array.from({ length: 40 }, (_, i) => ({ score: 5, missed: i < 4 })),
      ...Array.from({ length: 20 }, (_, i) => ({ score: 50, missed: i < 4 })),
      // Deliberately inverted bucket: must not read as safer than score 50.
      ...Array.from({ length: 10 }, () => ({ score: 65, missed: false })),
      ...Array.from({ length: 20 }, (_, i) => ({ score: 85, missed: i < 17 })),
    ];
    const cal = fitCalibration('BRANCH', ex);
    expect(cal.calibrated).toBe(true);
    const ps = cal.buckets.map((b) => b.probability);
    for (let i = 1; i < ps.length; i++)
      expect(ps[i]).toBeGreaterThanOrEqual(ps[i - 1]);
    expect(bandFor(probabilityFor(85, cal))).toBe('HIGH');
    expect(bandFor(probabilityFor(5, cal))).toBe('LOW');
  });

  it('writes a deterministic sentence without AI', () => {
    expect(
      plainSummary(
        'Pune',
        'HIGH',
        '2026-12',
        [{ key: 'X', points: 9, text: 'Only 30% of items were done on time' }],
        [
          {
            key: 'A',
            text: 'Collect documents early',
            dueDate: '2026-12-05',
            priority: 'HIGH',
          },
        ],
      ),
    ).toBe(
      'Pune is likely to miss compliance items in 2026-12 — mainly because only 30% of items were done on time. First step: Collect documents early.',
    );
  });

  it('handles month/IST calendar boundaries', () => {
    expect(nextMonth('2026-12-31')).toBe('2027-01');
    expect(monthEnd('2028-02')).toBe('2028-02-29');
    expect(asOfForMonth('2027-01')).toBe('2026-12-31');
    expect(ist('x.created_at')).toBe(
      "((x.created_at)::timestamptz AT TIME ZONE 'Asia/Kolkata')::date",
    );
  });

  it('compiles named placeholders to typed positional params, leaving casts alone', () => {
    const c = compile(
      'SELECT :asOf, :t1, :asOf::date, x::text WHERE :branchIds IS NULL',
      {
        asOf: '2026-11-30',
        targetStart: '2026-12-01',
        targetEnd: '2026-12-31',
        branchIds: [],
      },
    );
    expect(c.sql).toBe(
      'SELECT $1::date, $2::date, $1::date::date, x::text WHERE $3::uuid[] IS NULL',
    );
    expect(c.params).toEqual(['2026-11-30', '2026-12-31', null]);
  });
});

describe('PredictiveRiskService', () => {
  const make = (
    opts: { scope?: any; aiReady?: boolean; rows?: any[] } = {},
  ) => {
    const queries: { sql: string; params: unknown[] }[] = [];
    const ds: any = {
      query: jest.fn(async (sql: string, params: unknown[] = []) => {
        queries.push({ sql, params });
        if (sql.includes('to_regclass'))
          return [{ r: 'predictive_risk_predictions' }];
        if (
          sql.includes('FROM predictive_risk_predictions p') &&
          sql.includes('WHERE p.id')
        )
          return opts.rows ?? [];
        return [];
      }),
      transaction: jest.fn(async (fn: any) => fn(ds)),
    };
    const scope: any = {
      resolve: jest.fn(async () => opts.scope ?? { level: 'all' }),
      assertRecord: jest.fn(async () => undefined),
    };
    const ai: any = {
      isReady: jest.fn(async () => opts.aiReady ?? false),
      completeWithTracking: jest.fn(),
    };
    return {
      svc: new PredictiveRiskService(ds, scope, ai),
      ds,
      scope,
      ai,
      queries,
    };
  };
  const user: any = { id: 'u', userId: 'u', roleCode: 'CRM', clientId: null };

  it('restricts a CRM to assigned clients', async () => {
    const t = make({ scope: { level: 'clients', clientIds: ['c1', 'c2'] } });
    await t.svc.listAtRisk(user, {});
    const list = t.queries.find((q) => q.sql.includes('DISTINCT ON'))!;
    expect(list.sql).toContain('p.client_id = ANY($2::uuid[])');
    expect(list.params[1]).toEqual(['c1', 'c2']);
  });

  it('restricts a branch user to own branches', async () => {
    const t = make({
      scope: { level: 'branches', clientId: 'c1', branchIds: ['b1'] },
    });
    await t.svc.listAtRisk({ ...user, roleCode: 'CLIENT' }, {});
    const list = t.queries.find((q) => q.sql.includes('DISTINCT ON'))!;
    expect(list.sql).toContain('p.client_id = $2::uuid');
    expect(list.sql).toContain('p.branch_id = ANY($3::uuid[])');
    expect(list.params.slice(1, 3)).toEqual(['c1', ['b1']]);
  });

  it('propagates scope refusal for another company', async () => {
    const t = make();
    t.scope.resolve.mockRejectedValueOnce(new ForbiddenException());
    await expect(
      t.svc.listAtRisk(user, { clientId: 'other' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('works with AI off: no AI calls, deterministic sentence kept', async () => {
    const t = make({ aiReady: false });
    const out = await t.svc.aiSentences([
      { band: 'HIGH', probability: 0.8 } as any,
    ]);
    expect(out.size).toBe(0);
    expect(t.ai.completeWithTracking).not.toHaveBeenCalled();
  });

  it('ignores malformed AI output', async () => {
    const t = make({ aiReady: true });
    t.ai.completeWithTracking.mockResolvedValue({
      content: '{"sentence":"line1\\nline2"}',
    });
    const out = await t.svc.aiSentences([
      { band: 'HIGH', probability: 0.8, reasons: [], actions: [] } as any,
    ]);
    expect(out.size).toBe(0);
  });

  it('creates a task once per action and checks the record scope', async () => {
    const row = {
      id: 'p1',
      subject_type: 'BRANCH',
      subject_key: 'b1',
      client_id: 'c1',
      branch_id: 'b1',
      target_month: '2026-12',
      band: 'HIGH',
      branch_name: 'Pune',
      actions: [
        {
          key: 'EARLY_UPLOADS',
          text: 'Upload early',
          dueDate: '2026-12-05',
          priority: 'HIGH',
        },
      ],
    };
    const t = make({ rows: [row] });
    t.ds.query.mockImplementation(async (sql: string) => {
      if (sql.includes('to_regclass')) return [{ r: 'x' }];
      if (sql.includes('WHERE p.id')) return [row];
      if (sql.includes('SELECT id::text FROM sla_tasks')) return [];
      if (sql.includes('INSERT INTO sla_tasks')) return [{ id: 't1' }];
      return [];
    });
    await expect(
      t.svc.createTask(user, 'p1', 'EARLY_UPLOADS'),
    ).resolves.toEqual({ created: true, taskId: 't1' });
    expect(t.scope.assertRecord).toHaveBeenCalledWith(user, {
      clientId: 'c1',
      branchId: 'b1',
    });
    const insert = t.ds.query.mock.calls.find((c: any[]) =>
      c[0].includes('INSERT INTO sla_tasks'),
    );
    expect(insert[1][4]).toBe(taskSourceKey('b1', '2026-12', 'EARLY_UPLOADS'));

    t.ds.query.mockImplementation(async (sql: string) => {
      if (sql.includes('to_regclass')) return [{ r: 'x' }];
      if (sql.includes('WHERE p.id')) return [row];
      if (sql.includes('SELECT id::text FROM sla_tasks')) return [{ id: 't1' }];
      if (sql.includes('pg_advisory_xact_lock')) return [];
      throw new Error('must not insert twice');
    });
    await expect(
      t.svc.createTask(user, 'p1', 'EARLY_UPLOADS'),
    ).resolves.toEqual({ created: false, taskId: 't1' });
    await expect(t.svc.createTask(user, 'p1', 'NOPE')).rejects.toThrow(
      'not part of this prediction',
    );
  });
});
