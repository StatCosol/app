import { BadRequestException } from '@nestjs/common';
import { ReqUser } from '../access/access-scope.service';
import { createGlobalValidationPipe } from '../common/validators/global-validation-pipe';
import { GlobalSearchQueryDto } from './dto/global-search-query.dto';
import { GlobalSearchService, SearchType } from './global-search.service';

const CLIENT_A = '11111111-1111-4111-8111-111111111111';
const USER = '99999999-9999-4999-8999-999999999999';

function user(partial: Partial<ReqUser>): ReqUser {
  return {
    id: USER,
    userId: USER,
    roleCode: 'CLIENT',
    email: 'x@example.test',
    clientId: CLIENT_A,
    userType: 'MASTER',
    employeeId: null,
    branchIds: [],
    assignedClientIds: [],
    ...partial,
  };
}

interface Captured {
  sql: string;
  params: unknown[];
}

function harness(rows: Record<string, unknown>[] = []) {
  const calls: Captured[] = [];
  const ds = {
    query: jest.fn(async (sql: string, params: unknown[]) => {
      calls.push({ sql, params });
      return rows;
    }),
  };
  const service = new GlobalSearchService(ds as never);
  return { service, calls, ds };
}

/** Which tables were searched — one query per result type. */
const tableOf = (sql: string): string =>
  /FROM\s+([a-z_]+)/i.exec(sql)?.[1] ?? '?';

async function run(u: ReqUser, q = 'acme') {
  const h = harness();
  await h.service.search(u, q);
  return h.calls;
}

describe('GlobalSearchService scope isolation', () => {
  it('returns nothing and runs no SQL without a usable user or query', async () => {
    const h = harness();
    expect(await h.service.search(undefined as never, 'acme')).toEqual({
      query: 'acme',
      results: [],
    });
    expect(
      (await h.service.search(user({ roleCode: 'CLIENT' }), ' a ')).results,
    ).toEqual([]);
    expect(
      (await h.service.search(user({ clientId: null }), 'acme')).results,
    ).toEqual([]);
    expect(h.ds.query).not.toHaveBeenCalled();
  });

  it.each(['CCO', 'SALES', 'PAYDEK', 'SOMETHING_NEW'])(
    'gives %s page shortcuts only (no record SQL)',
    async (roleCode) => {
      expect(await run(user({ roleCode, clientId: null }))).toHaveLength(0);
    },
  );

  it('binds a CLIENT master to its own client in every query', async () => {
    const calls = await run(user({}));
    expect(calls.map((c) => tableOf(c.sql)).sort()).toEqual(
      [
        'audits',
        'client_branches',
        'compliance_documents',
        'employees',
        'helpdesk_tickets',
        'users',
      ].sort(),
    );
    for (const c of calls) {
      expect(c.params).toContain(CLIENT_A);
      expect(c.sql).not.toMatch(/AND TRUE\b/);
      expect(c.sql).not.toMatch(/invoices|billing_clients/);
    }
  });

  it('opens the audit that was found, not the list', () => {
    const svc = new GlobalSearchService({} as any);
    const open = (over: any) =>
      svc.planFor(user(over))!.routes.audit!({ id: 'audit-1' } as any);
    expect(open({ roleCode: 'CONTRACTOR' })).toBe(
      '/contractor/tasks/audit-1?type=AUDIT',
    );
    expect(open({ roleCode: 'AUDITOR' })).toBe(
      '/auditor/audits/audit-1/workspace',
    );
    expect(open({})).toBe('/client/audits?auditId=audit-1');
    expect(open({ userType: 'BRANCH' })).toBe('/branch/audits?auditId=audit-1');
    expect(open({ roleCode: 'CRM' })).toBe('/crm/audits?auditId=audit-1');
  });
  it('limits a CLIENT branch user to their own mapped branches', async () => {
    const calls = await run(
      user({ userType: 'BRANCH', branchIds: ['ignored-token-claim'] }),
    );
    const tables = calls.map((c) => tableOf(c.sql));
    expect(tables).not.toContain('clients');
    expect(tables).not.toContain('client_branches');
    for (const c of calls) {
      expect(c.sql).toContain('FROM user_branches ub');
      expect(c.params).toEqual(expect.arrayContaining([USER, CLIENT_A]));
      // Token branch claims are never trusted.
      expect(c.params).not.toContain('ignored-token-claim');
    }
  });

  it('resolves CRM scope from client_assignments_current', async () => {
    const calls = await run(user({ roleCode: 'CRM', clientId: null }));
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      expect(c.sql).toContain('client_assignments_current');
      expect(c.params).toContain(USER);
    }
  });

  it('resolves PAYROLL scope from active payroll assignments only', async () => {
    const calls = await run(user({ roleCode: 'PAYROLL', clientId: null }));
    expect(calls.map((c) => tableOf(c.sql)).sort()).toEqual([
      'clients',
      'employees',
    ]);
    for (const c of calls) {
      expect(c.sql).toMatch(
        /payroll_client_assignments pca WHERE pca.payroll_user_id = \$\d+::uuid AND pca.status = 'ACTIVE' AND pca.end_date IS NULL/,
      );
    }
  });

  it('shows an AUDITOR only audits assigned to them', async () => {
    const calls = await run(user({ roleCode: 'AUDITOR', clientId: null }));
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toMatch(/a\.assigned_auditor_id = \$\d+::uuid/);
    expect(calls[0].sql).toContain('client_assignments_current');
  });

  it('shows a CONTRACTOR only its own workers and audits', async () => {
    const calls = await run(user({ roleCode: 'CONTRACTOR' }));
    expect(calls.map((c) => tableOf(c.sql)).sort()).toEqual([
      'audits',
      'contractor_employees',
    ]);
    expect(calls[0].sql + calls[1].sql).not.toContain('FROM employees');
    for (const c of calls) {
      expect(c.sql).toMatch(/contractor_user_id = \$\d+::uuid/);
      expect(c.params).toEqual(expect.arrayContaining([USER, CLIENT_A]));
    }
  });

  it('shows an ESS employee only tickets they raised', async () => {
    const calls = await run(user({ roleCode: 'EMPLOYEE' }));
    expect(calls).toHaveLength(1);
    expect(tableOf(calls[0].sql)).toBe('helpdesk_tickets');
    expect(calls[0].sql).toMatch(/t\.created_by_user_id = \$\d+::uuid/);
  });

  it('keeps invoices to the billing role and out of admin search', async () => {
    const accounts = await run(user({ roleCode: 'ACCOUNTS', clientId: null }));
    expect(accounts.map((c) => tableOf(c.sql)).sort()).toEqual([
      'billing_clients',
      'invoices',
    ]);
    const admin = await run(user({ roleCode: 'ADMIN', clientId: null }));
    expect(admin.some((c) => /invoices|billing_clients/.test(c.sql))).toBe(
      false,
    );
  });

  it('never routes ACCOUNTS results into the admin module (or vice versa)', async () => {
    const rows = [{ id: 'r1', title: 'T', subtitle: null, rank: 0 }];
    const h = harness(rows);
    const acc = await h.service.search(
      user({ roleCode: 'ACCOUNTS', clientId: null }),
      'acme',
    );
    expect(acc.results.every((r) => r.route.startsWith('/accounts/'))).toBe(
      true,
    );
    const adm = await h.service.search(
      user({ roleCode: 'ADMIN', clientId: null }),
      'acme',
    );
    expect(adm.results.every((r) => r.route.startsWith('/admin/'))).toBe(true);
  });

  it('keeps PF team tickets to PF/ESI/payslip queues they may work', async () => {
    const calls = await run(user({ roleCode: 'PF_TEAM', clientId: null }));
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toContain("t.category IN ('PF', 'ESI', 'PAYSLIP')");
  });
});

describe('GlobalSearchService query safety', () => {
  it('binds user text as escaped literal patterns, never as SQL', async () => {
    const q = `50%_x'; DROP TABLE clients; --`;
    const calls = await run(user({}), q);
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      expect(c.sql).not.toContain('DROP TABLE');
      expect(c.sql).not.toContain('50%');
      expect(c.params).toContain(`%50\\%\\_x'; DROP TABLE clients; --%`);
      expect(c.params).toContain(`50\\%\\_x'; DROP TABLE clients; --%`);
      // Every $n placeholder has a bound value.
      const max = Math.max(
        ...[...c.sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])),
      );
      expect(max).toBe(c.params.length);
    }
  });

  it('caps each type and shapes typed, routable results', async () => {
    const h = harness([
      { id: 'e1', title: ' Asha ', subtitle: 'EMP001', rank: 0 },
    ]);
    const res = await h.service.search(user({}), '  emp  ', 3);
    expect(res.query).toBe('emp');
    for (const c of h.calls) expect(c.params[c.params.length - 1]).toBe(3);
    const employee = res.results.find((r) => r.type === 'employee');
    expect(employee).toEqual({
      type: 'employee' as SearchType,
      id: 'e1',
      title: 'Asha',
      subtitle: 'EMP001',
      route: '/client/employees/e1',
    });
  });

  it('drops a failing type instead of failing the whole search', async () => {
    const ds = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM audits')) throw new Error('relation missing');
        return [{ id: 'x', title: 'X', subtitle: null, rank: 1 }];
      }),
    };
    const res = await new GlobalSearchService(ds as never).search(
      user({}),
      'xx',
    );
    expect(res.results.some((r) => r.type === 'audit')).toBe(false);
    expect(res.results.length).toBeGreaterThan(0);
  });
});

describe('GlobalSearchQueryDto validation (real global pipe)', () => {
  const pipe = createGlobalValidationPipe();
  const validate = (value: Record<string, unknown>) =>
    pipe.transform(value, {
      type: 'query',
      metatype: GlobalSearchQueryDto,
    }) as Promise<GlobalSearchQueryDto>;

  it('trims and accepts a two-character query with an optional limit', async () => {
    await expect(validate({ q: '  ab  ', limit: '7' })).resolves.toEqual(
      Object.assign(new GlobalSearchQueryDto(), { q: 'ab', limit: 7 }),
    );
  });

  it.each([
    [{}],
    [{ q: 'a' }],
    [{ q: '   a   ' }],
    [{ q: 'x'.repeat(81) }],
    [{ q: 'ab', limit: '0' }],
    [{ q: 'ab', limit: '11' }],
    [{ q: 'ab', clientId: CLIENT_A }],
  ])('rejects %j', async (value) => {
    await expect(validate(value)).rejects.toBeInstanceOf(BadRequestException);
  });
});
