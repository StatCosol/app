import {
  AssistantScope,
  AssistantScopeService,
  assistantRole,
  scopePredicate,
} from './assistant-scope.service';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const BR1 = '00000000-0000-4000-8000-000000000101';
const BR2 = '00000000-0000-4000-8000-000000000102';
const USER = '00000000-0000-4000-8000-000000000999';
const EMP = '00000000-0000-4000-8000-000000000777';

const user = (over: Record<string, unknown>) =>
  ({
    id: USER,
    userId: USER,
    roleCode: 'CLIENT',
    email: 'x@example.com',
    clientId: A,
    userType: 'MASTER',
    employeeId: null,
    branchIds: [],
    assignedClientIds: [],
    ...over,
  }) as any;

function make(dbRows: unknown[] = [], scope?: unknown) {
  const access = {
    getScope: jest.fn().mockResolvedValue(scope),
    getCcoClientIds: jest.fn().mockResolvedValue([A]),
  };
  const db = { query: jest.fn().mockResolvedValue(dbRows) };
  return {
    service: new AssistantScopeService(access as any, db as any),
    access,
    db,
  };
}

describe('Ask StatCo scope resolution', () => {
  it('maps branch-type client users and BRANCH_DESK to the branch role', () => {
    expect(assistantRole(user({ userType: 'BRANCH' }))).toBe('BRANCH');
    expect(assistantRole(user({ roleCode: 'BRANCH_DESK' }))).toBe('BRANCH');
    expect(assistantRole(user({ roleCode: 'ACCOUNTS' }))).toBe('OTHER');
  });

  it('pins a CLIENT user to their own company only', async () => {
    const { service } = make();
    await expect(service.resolve(user({}))).resolves.toEqual({
      kind: 'CLIENT',
      role: 'CLIENT',
      userId: USER,
      clientId: A,
    });
  });

  it('resolves branch users from their mapping, limited to their own company', async () => {
    const { service, db } = make([{ id: BR1 }, { id: BR2 }]);
    const scope = await service.resolve(
      user({ userType: 'BRANCH', branchIds: [BR1, 'forged'] }),
    );
    expect(scope).toEqual({
      kind: 'BRANCHES',
      role: 'BRANCH',
      userId: USER,
      clientId: A,
      branchIds: [BR1, BR2],
    });
    const [sql, params] = db.query.mock.calls[0];
    expect(sql).toMatch(/b\.clientid = \$2/);
    expect(sql).toMatch(/isdeleted = false/);
    expect(params).toEqual([USER, A]);
  });

  it('fails closed for a branch user with no live branch mapping', async () => {
    const { service } = make([]);
    expect(
      (await service.resolve(user({ roleCode: 'BRANCH_DESK' }))).kind,
    ).toBe('NONE');
  });

  it('pins ESS to the employee and company on the token; missing either means no data', async () => {
    const { service } = make();
    await expect(
      service.resolve(user({ roleCode: 'EMPLOYEE', employeeId: EMP })),
    ).resolves.toMatchObject({
      kind: 'EMPLOYEE',
      employeeId: EMP,
      clientId: A,
    });
    expect(
      (await service.resolve(user({ roleCode: 'EMPLOYEE', employeeId: null })))
        .kind,
    ).toBe('NONE');
    expect(
      (
        await service.resolve(
          user({ roleCode: 'EMPLOYEE', employeeId: EMP, clientId: null }),
        )
      ).kind,
    ).toBe('NONE');
  });

  it('limits CRM/auditor/payroll to assigned companies and CCO to their CRM companies', async () => {
    const crm = make([], { level: 'clients', clientIds: [B] });
    await expect(
      crm.service.resolve(user({ roleCode: 'CRM', clientId: null })),
    ).resolves.toMatchObject({ kind: 'CLIENTS', clientIds: [B] });
    const cco = make();
    await expect(
      cco.service.resolve(user({ roleCode: 'CCO', clientId: null })),
    ).resolves.toMatchObject({ kind: 'CLIENTS', clientIds: [A] });
    expect(cco.access.getCcoClientIds).toHaveBeenCalledWith(USER);
  });

  it('fails closed when scope lookup throws or the role is unknown', async () => {
    const broken = make();
    broken.access.getScope.mockRejectedValue(new Error('boom'));
    expect((await broken.service.resolve(user({ roleCode: 'CRM' }))).kind).toBe(
      'NONE',
    );
    expect(
      (await make().service.resolve(user({ roleCode: 'SALES' }))).kind,
    ).toBe('NONE');
  });
});

describe('scopePredicate', () => {
  const base = { role: 'CLIENT' as const, userId: USER };
  it('binds the single company', () => {
    const params: unknown[] = [];
    const sql = scopePredicate(
      { ...base, kind: 'CLIENT', clientId: A },
      params,
      {
        client: 't.client_id',
      },
    );
    expect(sql).toBe('t.client_id = $1::uuid');
    expect(params).toEqual([A]);
  });
  it('binds company AND branch list for branch users, and is FALSE without a branch column', () => {
    const scope: AssistantScope = {
      ...base,
      role: 'BRANCH',
      kind: 'BRANCHES',
      clientId: A,
      branchIds: [BR1],
    };
    const params: unknown[] = [];
    expect(
      scopePredicate(scope, params, {
        client: 'x.client_id',
        branch: 'x.branch_id',
      }),
    ).toBe('(x.client_id = $1::uuid AND x.branch_id = ANY($2::uuid[]))');
    expect(params).toEqual([A, [BR1]]);
    expect(scopePredicate(scope, [], { client: 'x.client_id' })).toBe('FALSE');
  });
  it('matches nothing for personal or empty scopes', () => {
    for (const scope of [
      { ...base, kind: 'NONE' },
      { ...base, kind: 'EMPLOYEE', clientId: A, employeeId: EMP },
      { ...base, kind: 'CONTRACTOR', clientId: A, contractorUserId: USER },
    ] as AssistantScope[])
      expect(scopePredicate(scope, [], { client: 'c', branch: 'b' })).toBe(
        'FALSE',
      );
  });
});
