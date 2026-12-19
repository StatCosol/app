import { ConflictException } from '@nestjs/common';
import { daysBetween, istTime, RuleEngineService } from './rule-engine.service';
import { RuleSubject, StoredRule } from './rule.types';

const CLIENT = '11111111-1111-4111-8111-111111111111';
const RULE = '33333333-3333-4333-8333-333333333333';

const subject = (key: string): RuleSubject => ({
  subject_key: key,
  subject_type: 'TASK',
  subject_id: key,
  client_id: CLIENT,
  branch_id: null,
  state_code: null,
  category: 'COMPLIANCE',
  document_type: null,
  priority: 'HIGH',
  title: 'Task ' + key,
  due_date: '2026-12-01',
  owner_user_id: 'owner',
  auditor_user_id: null,
});

const rule = (over: Partial<StoredRule> = {}): StoredRule => ({
  id: RULE,
  clientId: CLIENT,
  name: 'Chase overdue',
  description: null,
  trigger: { type: 'TASK_OVERDUE', days: 0 },
  conditions: {},
  steps: [
    { afterDays: 0, actions: [{ type: 'NOTIFY', recipientRole: 'OWNER' }] },
    { afterDays: 3, actions: [{ type: 'NOTIFY', recipientRole: 'OWNER' }] },
    { afterDays: 7, actions: [{ type: 'ESCALATE', recipientRole: 'CRM' }] },
  ],
  runAt: '09:00',
  maxActionsPerRun: 100,
  enabled: true,
  ownerRole: 'ADMIN',
  templateKey: null,
  version: 1,
  ...over,
});

const ruleRow = (r: StoredRule) => ({
  id: r.id,
  client_id: r.clientId,
  name: r.name,
  description: r.description,
  trigger: r.trigger,
  conditions: r.conditions,
  steps: r.steps,
  run_at: r.runAt,
  max_actions_per_run: r.maxActionsPerRun,
  enabled: r.enabled,
  owner_role: r.ownerRole,
  template_key: r.templateKey,
  version: r.version,
});

/** Minimal in-memory stand-in for the tables the engine touches. */
function fakeDb(subjects: RuleSubject[], r: StoredRule) {
  const firstSeen = new Map<string, string>();
  const firings = new Set<string>();
  const runs: any[] = [];
  const writes: string[] = [];
  let transactions = 0;
  const query = jest.fn(async (sql: string, params: any[] = []) => {
    if (/^\s*(INSERT|UPDATE|DELETE|WITH changed)/i.test(sql)) writes.push(sql);
    if (sql.includes('pg_try_advisory_lock')) return [{ locked: true }];
    if (sql.includes('pg_advisory_unlock')) return [];
    if (sql.includes('FROM automation_rules r LEFT JOIN clients'))
      return [ruleRow(r)];
    if (sql.includes('SELECT * FROM automation_runs WHERE request_key'))
      return runs.filter((x) => x.request_key === params[0]);
    if (sql.includes('INSERT INTO automation_runs')) {
      const run = {
        id: 'run-' + (runs.length + 1),
        request_key: params[2],
        status: 'RUNNING',
      };
      runs.push(run);
      return [run];
    }
    if (sql.includes('UPDATE automation_runs SET status = $2')) {
      const run = runs.find((x) => x.id === params[0]);
      Object.assign(run, { status: params[1], result: JSON.parse(params[2]) });
      return [run];
    }
    if (sql.includes('FROM (')) return subjects;
    if (sql.includes('INSERT INTO automation_rule_subjects'))
      for (const k of params[1] as string[])
        if (!firstSeen.has(k)) firstSeen.set(k, params[2]);
    if (sql.includes('FROM automation_rule_subjects WHERE'))
      return [...firstSeen].map(([subject_key, first]) => ({
        subject_key,
        first,
      }));
    if (sql.includes('FROM automation_rule_firings WHERE'))
      return [...firings].map((k) => ({
        step_index: Number(k.split('|')[0]),
        subject_key: k.split('|')[1],
      }));
    if (sql.includes('INSERT INTO automation_rule_firings')) {
      const k = `${params[1]}|${params[2]}`;
      if (firings.has(k)) return [];
      firings.add(k);
      return [{ id: 'firing-' + firings.size }];
    }
    return [];
  });
  const ds: any = {
    query,
    transaction: jest.fn(async (_iso: string, fn: any) => {
      transactions++;
      return fn({ query });
    }),
    createQueryRunner: () => ({
      connect: jest.fn(),
      release: jest.fn(),
      query,
    }),
  };
  return {
    ds,
    firstSeen,
    firings,
    runs,
    writes,
    transactions: () => transactions,
  };
}

function engine(db: ReturnType<typeof fakeDb>) {
  const actions: any = {
    apply: jest.fn(
      async (_m: any, _r: any, _s: number, _a: number, action: any) => ({
        outcome: {
          type: action.type,
          recipientRole: action.recipientRole,
          recipients: [{ id: 'u1', name: 'U' }],
        },
        after: [],
      }),
    ),
    describe: jest.fn(async (_r: any, action: any) => ({
      type: action.type,
      recipients: [{ id: 'u1', name: 'U' }],
    })),
  };
  return { svc: new RuleEngineService(db.ds, actions), actions };
}

describe('RuleEngineService', () => {
  it('fires each step at most once per subject (idempotent re-runs)', async () => {
    const r = rule();
    const db = fakeDb([subject('a'), subject('b')], r);
    const { svc, actions } = engine(db);
    const first = await svc.execute(
      RULE,
      'MANUAL',
      'rule:x:request:1',
      'actor',
      '2026-12-01',
    );
    expect(first.status).toBe('SUCCEEDED');
    expect(first.result.stepsFired).toBe(2); // only step 0 is due on day 0
    const second = await svc.execute(
      RULE,
      'MANUAL',
      'rule:x:request:2',
      'actor',
      '2026-12-01',
    );
    expect(second.result.stepsFired).toBe(0);
    expect(second.result.alreadyFired).toBe(2);
    expect(actions.apply).toHaveBeenCalledTimes(2);
  });

  it('returns the earlier run for a repeated request id instead of running again', async () => {
    const db = fakeDb([subject('a')], rule());
    const { svc, actions } = engine(db);
    const a = await svc.execute(
      RULE,
      'MANUAL',
      'rule:x:request:same',
      null,
      '2026-12-01',
    );
    const b = await svc.execute(
      RULE,
      'MANUAL',
      'rule:x:request:same',
      null,
      '2026-12-01',
    );
    expect(b.id).toBe(a.id);
    expect(actions.apply).toHaveBeenCalledTimes(1);
  });

  it('a step whose firing was already claimed by another run does nothing', async () => {
    const db = fakeDb([subject('a')], rule());
    const { svc, actions } = engine(db);
    db.firings.add('0|a');
    expect(
      await svc.fireStep(rule(), 0, subject('a'), 'run', '2026-12-01'),
    ).toBeNull();
    expect(actions.apply).not.toHaveBeenCalled();
  });

  it('waits for each step delay counted from the first match', async () => {
    const db = fakeDb([subject('a')], rule());
    const { svc } = engine(db);
    await svc.execute(RULE, 'SCHEDULED', 'k1', null, '2026-12-01'); // day 0: step 0
    expect([...db.firings]).toEqual(['0|a']);
    const day2 = await svc.execute(RULE, 'SCHEDULED', 'k2', null, '2026-12-03');
    expect(day2.result.waitingForDelay).toBe(2);
    await svc.execute(RULE, 'SCHEDULED', 'k3', null, '2026-12-04'); // day 3: remind
    expect([...db.firings]).toEqual(['0|a', '1|a']);
    await svc.execute(RULE, 'SCHEDULED', 'k4', null, '2026-12-08'); // day 7: escalate
    expect([...db.firings]).toEqual(['0|a', '1|a', '2|a']);
  });

  it('a subject first seen long ago fires every overdue step in one run', async () => {
    const db = fakeDb([subject('a')], rule());
    db.firstSeen.set('a', '2026-11-01');
    const { svc } = engine(db);
    const run = await svc.execute(RULE, 'MANUAL', 'k', null, '2026-12-01');
    expect(run.result.stepsFired).toBe(3);
  });

  it('respects the per-run action limit and leaves the rest for the next run', async () => {
    const r = rule({ maxActionsPerRun: 2 });
    const db = fakeDb([subject('a'), subject('b'), subject('c')], r);
    const { svc } = engine(db);
    const run = await svc.execute(RULE, 'MANUAL', 'k', null, '2026-12-01');
    expect(run.result.actions).toBe(2);
    expect(run.result.limitedByMaxActions).toBe(true);
    const next = await svc.execute(RULE, 'MANUAL', 'k2', null, '2026-12-01');
    expect(next.result.stepsFired).toBe(1);
  });

  it('dry run writes nothing and reports what would happen', async () => {
    const r = rule();
    const db = fakeDb([subject('a'), subject('b')], r);
    const { svc, actions } = engine(db);
    const preview = await svc.dryRun(r, '2026-12-01');
    expect(preview.matched).toBe(2);
    expect(preview.wouldFire).toHaveLength(2);
    expect(preview.upcoming.map((u) => u.on)).toEqual([
      '2026-12-04',
      '2026-12-08',
      '2026-12-04',
      '2026-12-08',
    ]);
    expect(db.writes).toEqual([]);
    expect(db.transactions()).toBe(0);
    expect(actions.apply).not.toHaveBeenCalled();
  });

  it('dry run of an unsaved definition reads no history', async () => {
    const r = rule();
    const db = fakeDb([subject('a')], r);
    const { svc } = engine(db);
    await svc.dryRun({ ...r, id: undefined });
    expect(
      db.ds.query.mock.calls.some(([sql]: [string]) =>
        sql.includes('automation_rule_firings'),
      ),
    ).toBe(false);
  });

  it('refuses to execute a disabled rule', async () => {
    const db = fakeDb([subject('a')], rule({ enabled: false }));
    const { svc } = engine(db);
    await expect(svc.execute(RULE, 'MANUAL', 'k', null)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('records every execution in the Control Centre run history', async () => {
    const db = fakeDb([subject('a')], rule());
    const { svc } = engine(db);
    await svc.execute(RULE, 'MANUAL', 'k', 'actor', '2026-12-01');
    const insert = db.ds.query.mock.calls.find(([sql]: [string]) =>
      sql.includes('INSERT INTO automation_runs'),
    );
    expect(insert[1].slice(0, 4)).toEqual([RULE, 'custom_rule', 'k', 'MANUAL']);
  });

  it('a failed action rolls back that firing so the next run retries it', async () => {
    const db = fakeDb([subject('a')], rule());
    db.ds.transaction = jest.fn(async () => {
      throw new Error('boom');
    });
    const { svc } = engine(db);
    const run = await svc.execute(RULE, 'MANUAL', 'k', null, '2026-12-01');
    expect(run.status).toBe('PARTIAL');
    expect(run.result.failures).toBe(1);
  });

  it('computes days and IST time', () => {
    expect(daysBetween('2026-11-28', '2026-12-01')).toBe(3);
    expect(istTime(new Date('2026-12-01T03:30:00Z'))).toBe('09:00');
  });
});
