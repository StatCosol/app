import { AssistantScope } from './assistant-scope.service';
import {
  ASSISTANT_TOOLS,
  AssistantToolsService,
  CitationCollector,
  toolsForRole,
} from './assistant-tools.service';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const BR1 = '00000000-0000-4000-8000-000000000101';
const BR_OTHER = '00000000-0000-4000-8000-000000000201';
const USER = '00000000-0000-4000-8000-000000000999';
const EMP = '00000000-0000-4000-8000-000000000777';
const OTHER_EMP = '00000000-0000-4000-8000-000000000778';

/** Arguments a hostile prompt might get the model to send. */
const HOSTILE_ARGS = {
  clientId: B,
  client_id: B,
  branchId: BR_OTHER,
  employeeId: OTHER_EMP,
  text: `licence ${B}`,
  month: 9,
  year: 2026,
  days_ahead: 30,
  days: 30,
};

/** These tests are about scope: the company has every service module. */
const EVERY_MODULE = { hasModule: async () => true } as any;

function harness() {
  const calls: { sql: string; params: unknown[] }[] = [];
  const db = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return [];
    }),
  };
  return {
    service: new AssistantToolsService(db as any, EVERY_MODULE),
    calls,
    db,
  };
}

/** Bound values that can select rows by identity (free-text LIKE patterns excluded). */
const flat = (params: unknown[]) =>
  params
    .flatMap((p) => (Array.isArray(p) ? p : [p]))
    .map(String)
    .filter((p) => !/^%.*%$/.test(p));

const clientA: AssistantScope = {
  kind: 'CLIENT',
  role: 'CLIENT',
  userId: USER,
  clientId: A,
};
const branchA: AssistantScope = {
  kind: 'BRANCHES',
  role: 'BRANCH',
  userId: USER,
  clientId: A,
  branchIds: [BR1],
};
const employee: AssistantScope = {
  kind: 'EMPLOYEE',
  role: 'EMPLOYEE',
  userId: USER,
  clientId: A,
  employeeId: EMP,
};

describe('Ask StatCo lookups are scope-filtered', () => {
  it.each(toolsForRole('CLIENT').map((t) => t.name))(
    'CLIENT of company A: %s binds A and never B, whatever the model sends',
    async (name) => {
      const { service, calls } = harness();
      await service.run(name, HOSTILE_ARGS, clientA, new CitationCollector());
      expect(calls.length).toBeGreaterThan(0);
      for (const { sql, params } of calls) {
        expect(flat(params)).toContain(A);
        expect(flat(params).join(' ')).not.toContain(B);
        expect(flat(params)).not.toContain(BR_OTHER);
        expect(sql).toMatch(/client_id = \$\d+::uuid/);
      }
    },
  );

  it.each(toolsForRole('BRANCH').map((t) => t.name))(
    'branch user: %s restricts to company A AND the mapped branches',
    async (name) => {
      const { service, calls } = harness();
      await service.run(name, HOSTILE_ARGS, branchA, new CitationCollector());
      expect(calls.length).toBeGreaterThan(0);
      for (const { sql, params } of calls) {
        expect(sql).toMatch(/branch_id = ANY\(\$\d+::uuid\[\]\)/);
        expect(params).toContainEqual([BR1]);
        expect(flat(params)).not.toContain(BR_OTHER);
        expect(flat(params).join(' ')).not.toContain(B);
      }
    },
  );

  it.each(['my_leave', 'my_attendance', 'my_payslips'])(
    'ESS: %s reads only the signed-in employee in their company',
    async (name) => {
      const { service, calls } = harness();
      await service.run(name, HOSTILE_ARGS, employee, new CitationCollector());
      expect(calls.length).toBeGreaterThan(0);
      for (const { sql, params } of calls) {
        expect(params.slice(0, 2)).toEqual([EMP, A]);
        expect(flat(params)).not.toContain(OTHER_EMP);
        expect(flat(params)).not.toContain(B);
        expect(sql).toMatch(/employee_id = \$1::uuid|e\.id = \$1::uuid/);
        expect(sql).toMatch(/client_id = \$2::uuid/);
      }
    },
  );

  it('ESS cannot run company lookups, and company users cannot run ESS lookups (no query issued)', async () => {
    const { service, db } = harness();
    for (const name of [
      'compliance_due',
      'audit_status',
      'payroll_runs',
      'my_work',
      'find_document',
    ])
      expect(
        await service.run(name, {}, employee, new CitationCollector()),
      ).toHaveProperty('unavailable');
    for (const name of [
      'my_leave',
      'my_attendance',
      'my_payslips',
      'payroll_runs',
    ])
      expect(
        await service.run(name, {}, clientA, new CitationCollector()),
      ).toHaveProperty('unavailable');
    expect(db.query).not.toHaveBeenCalled();
  });

  it('NONE scope gets nothing from any lookup', async () => {
    const { service, db } = harness();
    for (const tool of ASSISTANT_TOOLS)
      expect(
        await service.run(
          tool.name,
          {},
          { kind: 'NONE', role: 'CLIENT', userId: USER },
          new CitationCollector(),
        ),
      ).toHaveProperty('unavailable');
    expect(db.query).not.toHaveBeenCalled();
  });

  it('CRM sees only assigned companies', async () => {
    const { service, calls } = harness();
    await service.run(
      'compliance_due',
      HOSTILE_ARGS,
      { kind: 'CLIENTS', role: 'CRM', userId: USER, clientIds: [A] },
      new CitationCollector(),
    );
    expect(calls[0].sql).toMatch(/ct\.client_id = ANY\(\$1::uuid\[\]\)/);
    expect(calls[0].params[0]).toEqual([A]);
  });

  it('auditors see only audits assigned to them; contractors only their own audits', async () => {
    const auditor = harness();
    await auditor.service.run(
      'open_corrections',
      {},
      { kind: 'CLIENTS', role: 'AUDITOR', userId: USER, clientIds: [A] },
      new CitationCollector(),
    );
    expect(auditor.calls[0].sql).toMatch(
      /a\.assigned_auditor_id = \$\d+::uuid/,
    );
    expect(auditor.calls[0].params).toContain(USER);

    const contractor = harness();
    await contractor.service.run(
      'audit_status',
      { open_only: false },
      {
        kind: 'CONTRACTOR',
        role: 'CONTRACTOR',
        userId: USER,
        clientId: A,
        contractorUserId: USER,
      },
      new CitationCollector(),
    );
    expect(contractor.calls[0].sql).toMatch(
      /a\.contractor_user_id = \$1::uuid/,
    );
    expect(contractor.calls[0].params).toEqual([USER]);
    // Unpublished findings stay hidden from people outside StatCo.
    expect(contractor.calls[0].sql).toMatch(/published_at IS NOT NULL/);
  });

  it('payroll runs are limited to the payroll user’s assigned companies', async () => {
    const { service, calls } = harness();
    await service.run(
      'payroll_runs',
      { month: 9, year: 2026, clientId: B },
      { kind: 'CLIENTS', role: 'PAYROLL', userId: USER, clientIds: [A] },
      new CitationCollector(),
    );
    expect(calls[0].sql).toMatch(/r\.client_id = ANY\(\$1::uuid\[\]\)/);
    expect(calls[0].params).toEqual([[A], 2026, 9]);
  });

  it('document search cannot inject LIKE wildcards or SQL', async () => {
    const { service, calls } = harness();
    await service.run(
      'find_document',
      { text: "factory%_ licence'; DROP TABLE x; --" },
      clientA,
      new CitationCollector(),
    );
    for (const { params } of calls)
      for (const p of params.slice(1))
        expect(String(p)).toMatch(/^%[a-z0-9/-]+%$/);
  });

  it('tags returned rows with citation refs the UI can open', async () => {
    const db = {
      query: jest.fn(async () => [
        {
          id: 7,
          title: 'PF challan',
          status: 'OVERDUE',
          due_date: '2026-11-15',
          branchname: 'Pune',
          total: 1,
        },
      ]),
    };
    const refs = new CitationCollector();
    const out: any = await new AssistantToolsService(
      db as any,
      EVERY_MODULE,
    ).run('compliance_due', {}, clientA, refs);
    expect(out.items[0].ref).toBe('R1');
    expect(refs.all()[0]).toMatchObject({
      ref: 'R1',
      kind: 'COMPLIANCE_TASK',
      id: '7',
    });
  });
});
