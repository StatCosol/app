import { AssistantScope } from './assistant-scope.service';
import {
  AssistantToolsService,
  CitationCollector,
  toolsForRole,
} from './assistant-tools.service';
import { waitingItems } from './assistant-waiting';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const BR1 = '00000000-0000-4000-8000-000000000101';
const USER = '00000000-0000-4000-8000-000000000999';

const tableOf = (sql: string) =>
  /FROM (leave_applications|employee_nominations|contractor_attendance_batches|notices|compliance_returns|helpdesk_tickets)/.exec(
    sql,
  )?.[1];

function harness(rowsFor: Record<string, unknown[] | Error> = {}) {
  const calls: { sql: string; params: unknown[]; table?: string }[] = [];
  const db = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      const table = tableOf(sql);
      calls.push({ sql, params, table });
      const rows = table ? rowsFor[table] : undefined;
      if (rows instanceof Error) throw rows;
      return rows || [];
    }),
  };
  return { db: db as any, calls };
}

const client: AssistantScope = {
  kind: 'CLIENT',
  role: 'CLIENT',
  userId: USER,
  clientId: A,
};
const branch: AssistantScope = {
  kind: 'BRANCHES',
  role: 'BRANCH',
  userId: USER,
  clientId: A,
  branchIds: [BR1],
};
const vendor: AssistantScope = {
  kind: 'CONTRACTOR',
  role: 'CONTRACTOR',
  userId: USER,
  clientId: A,
  contractorUserId: USER,
};
const crm: AssistantScope = {
  kind: 'CLIENTS',
  role: 'CRM',
  userId: USER,
  clientIds: [A],
};

const everyModule = async () => true;
const waiting = (
  db: any,
  scope: AssistantScope,
  args: Record<string, unknown>,
  refs: CitationCollector | null,
) => waitingItems(db, scope, args, refs, everyModule);

describe('Ask StatCo waiting items and service modules', () => {
  const tablesFor = async (
    scope: AssistantScope,
    entitled?: (clientId: string, module: any) => Promise<boolean>,
  ) => {
    const { db, calls } = harness();
    await waitingItems(db, scope, {}, new CitationCollector(), entitled);
    return calls.map((c) => c.table).sort();
  };

  it('hides leave, nominations, notices and returns from a company without that module', async () => {
    const asked: [string, string][] = [];
    const tables = await tablesFor(client, async (clientId, module) => {
      asked.push([clientId, module]);
      return module !== 'EMPLOYEE_COMPLIANCE';
    });
    // Support and the branch's contractor attendance queue have no module gate on their own screens.
    expect(tables).toEqual([
      'contractor_attendance_batches',
      'helpdesk_tickets',
    ]);
    expect(asked.every(([clientId]) => clientId === A)).toBe(true);
    expect(new Set(asked.map(([, module]) => module))).toEqual(
      new Set(['EMPLOYEE_COMPLIANCE']),
    );
    expect(await tablesFor(branch, async () => false)).toEqual([
      'contractor_attendance_batches',
      'helpdesk_tickets',
    ]);
  });

  it('hides returned attendance from a vendor whose company has no contractor portal', async () => {
    expect(
      await tablesFor(
        vendor,
        async (_c, module) => module !== 'CONTRACTOR_PORTAL',
      ),
    ).toEqual([]);
    expect(await tablesFor(vendor, async () => true)).toEqual([
      'contractor_attendance_batches',
    ]);
    expect(
      await tablesFor(
        { ...vendor, clientId: null } as AssistantScope,
        async () => true,
      ),
    ).toEqual([]);
  });

  it('fails closed when the module check is missing or throws', async () => {
    expect(await tablesFor(client)).toEqual([
      'contractor_attendance_batches',
      'helpdesk_tickets',
    ]);
    expect(
      await tablesFor(client, async () => {
        throw new Error('entitlements down');
      }),
    ).toEqual(['contractor_attendance_batches', 'helpdesk_tickets']);
  });

  it('does not limit StatCo staff by a client package', async () => {
    const entitled = jest.fn(async () => false);
    expect(await tablesFor(crm, entitled)).toEqual([
      'compliance_returns',
      'helpdesk_tickets',
      'notices',
    ]);
    expect(entitled).not.toHaveBeenCalled();
  });

  it('asks the entitlement service through the tool runner', async () => {
    const { db, calls } = harness();
    const hasModule = jest.fn(async () => false);
    const service = new AssistantToolsService(db, { hasModule } as any);
    await service.run('waiting_items', {}, client, new CitationCollector());
    expect(hasModule).toHaveBeenCalledWith(A, 'EMPLOYEE_COMPLIANCE');
    expect(calls.map((c) => c.table).sort()).toEqual([
      'contractor_attendance_batches',
      'helpdesk_tickets',
    ]);
  });

  it('leaves synthetic audit closure requests out of support, as the helpdesk lists do', async () => {
    const { db, calls } = harness();
    await waitingItems(db, crm, { area: 'SUPPORT' }, new CitationCollector());
    expect(calls[0].sql).toContain(
      "t.sub_category = 'AUDIT_OBSERVATION_CLOSURE'",
    );
    expect(calls[0].sql).toContain('t.is_test = false');
    expect(calls[0].sql).toContain('t.client_id = ANY(');
  });
});

describe('Ask StatCo waiting items', () => {
  it('offers the lookup only to roles that have something to act on', () => {
    const has = (role: any) =>
      toolsForRole(role).some((t) => t.name === 'waiting_items');
    for (const role of [
      'ADMIN',
      'CEO',
      'CCO',
      'CRM',
      'CLIENT',
      'BRANCH',
      'CONTRACTOR',
    ])
      expect(has(role)).toBe(true);
    for (const role of ['EMPLOYEE', 'AUDITOR', 'PAYROLL', 'PAYDEK', 'OTHER'])
      expect(has(role)).toBe(false);
  });

  it('asks each role only for the areas it acts on', async () => {
    const tables = async (scope: AssistantScope) => {
      const { db, calls } = harness();
      await waiting(db, scope, {}, new CitationCollector());
      return calls.map((c) => c.table).sort();
    };
    expect(await tables(client)).toEqual([
      'compliance_returns',
      'contractor_attendance_batches',
      'employee_nominations',
      'helpdesk_tickets',
      'leave_applications',
      'notices',
    ]);
    expect(await tables(crm)).toEqual([
      'compliance_returns',
      'helpdesk_tickets',
      'notices',
    ]);
    expect(await tables(vendor)).toEqual(['contractor_attendance_batches']);
  });

  it('filters every query by the resolved scope, never by what the model sends', async () => {
    const { db, calls } = harness();
    await waiting(
      db,
      branch,
      { clientId: B, client_id: B, branchId: 'x', area: 'EVERYTHING' },
      new CitationCollector(),
    );
    expect(calls.length).toBe(6);
    for (const call of calls) {
      const flat = call.params.flatMap((p) => (Array.isArray(p) ? p : [p]));
      expect(flat).toContain(A);
      expect(flat).toContain(BR1);
      expect(flat).not.toContain(B);
      expect(call.sql).toMatch(/\b[xt]\.branch_id = ANY\(/);
    }
  });

  it('shows a vendor only their own returned attendance', async () => {
    const { db, calls } = harness();
    await waiting(db, vendor, {}, new CitationCollector());
    expect(calls[0].sql).toContain("x.status = 'RETURNED'");
    expect(calls[0].sql).toContain('x.contractor_user_id = $1::uuid');
    expect(calls[0].sql).not.toContain("x.status = 'PENDING'");
    expect(calls[0].params[0]).toBe(USER);
  });

  it('returns nothing when the scope could not be resolved', async () => {
    const { db, calls } = harness();
    const result = await waiting(
      db,
      { kind: 'NONE', role: 'CLIENT', userId: USER },
      {},
      new CitationCollector(),
    );
    expect(result.areas).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('narrows to one area, and skips leave when only overdue items are wanted', async () => {
    const one = harness();
    await waiting(one.db, client, { area: 'NOTICES' }, new CitationCollector());
    expect(one.calls.map((c) => c.table)).toEqual(['notices']);
    const late = harness();
    await waiting(
      late.db,
      client,
      { overdue_only: true },
      new CitationCollector(),
    );
    expect(late.calls.map((c) => c.table)).not.toContain('leave_applications');
    expect(
      late.calls.every((c) => /WHERE \(q\.due_date IS NOT NULL/.test(c.sql)),
    ).toBe(true);
  });

  it('reports counts and cites each row; a leave start date is never called overdue', async () => {
    const { db } = harness({
      leave_applications: [
        {
          id: 'l1',
          title: 'Asha · CL · 2 day(s)',
          status: 'SUBMITTED',
          due_date: '2020-01-05',
          total: '1',
          overdue: '0',
          client_name: 'Acme',
          branchname: 'Pune',
        },
      ],
      notices: [
        {
          id: 'n1',
          title: 'NT-1 · Show cause',
          status: 'ACTION_REQUIRED',
          due_date: '2020-01-05',
          total: '4',
          overdue: '1',
          client_name: 'Acme',
          branchname: null,
        },
      ],
    });
    const refs = new CitationCollector();
    const result = await waiting(db, client, {}, refs);
    expect(result.areas.map((a) => [a.area, a.total, a.overdue])).toEqual([
      ['LEAVE', 1, 0],
      ['NOTICES', 4, 1],
    ]);
    expect(result.areas[0].items[0]).toMatchObject({
      fromDate: '2020-01-05',
      overdue: false,
      company: 'Acme',
      branch: 'Pune',
    });
    expect(result.areas[1].items[0]).toMatchObject({
      dueDate: '2020-01-05',
      overdue: true,
    });
    expect(refs.all().map((c) => [c.kind, c.id, c.detail])).toEqual([
      ['LEAVE_REQUEST', 'l1', 'From 2020-01-05 · SUBMITTED'],
      ['NOTICE', 'n1', 'Due 2020-01-05 · ACTION_REQUIRED'],
    ]);
  });

  it('keeps the other areas when one query fails', async () => {
    const { db } = harness({
      notices: new Error('relation "notices" does not exist'),
      helpdesk_tickets: [
        {
          id: 't1',
          title: 'PF · UAN mismatch',
          status: 'OPEN',
          due_date: null,
          total: '1',
          overdue: '0',
        },
      ],
    });
    const result = await waiting(db, crm, {}, new CitationCollector());
    expect(result.areas.map((a) => a.area)).toEqual(['SUPPORT']);
  });

  it('is reachable through the tool runner and refused for other roles', async () => {
    const { db, calls } = harness();
    const service = new AssistantToolsService(db);
    const ok = await service.run(
      'waiting_items',
      {},
      crm,
      new CitationCollector(),
    );
    expect(ok).toHaveProperty('areas');
    const before = calls.length;
    const refused = await service.run(
      'waiting_items',
      {},
      {
        kind: 'EMPLOYEE',
        role: 'EMPLOYEE',
        userId: USER,
        clientId: A,
        employeeId: USER,
      },
      new CitationCollector(),
    );
    expect(refused).toHaveProperty('unavailable');
    expect(calls.length).toBe(before);
  });
});
