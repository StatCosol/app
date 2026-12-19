import { AssistantScope } from './assistant-scope.service';
import {
  ASSISTANT_TOOLS,
  AssistantToolsService,
  CitationCollector,
} from './assistant-tools.service';
import {
  ACTION_MODULES,
  LOOKUP_MODULES,
  scopeHasModule,
  withModuleGate,
} from './assistant-modules';
import { WORKFLOW_TOOLS } from './workflow-tool-definitions';

const A = '00000000-0000-4000-8000-00000000000a';
const USER = '00000000-0000-4000-8000-000000000999';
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
  branchIds: ['00000000-0000-4000-8000-000000000101'],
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
const employee: AssistantScope = {
  kind: 'EMPLOYEE',
  role: 'EMPLOYEE',
  userId: USER,
  clientId: A,
  employeeId: USER,
};

describe('Ask StatCo service modules: the rule', () => {
  it('limits company and contractor users, not StatCo staff', async () => {
    const no = jest.fn(async () => false);
    expect(await scopeHasModule(client, 'PAYROLL', no)).toBe(false);
    expect(await scopeHasModule(branch, 'PAYROLL', no)).toBe(false);
    expect(await scopeHasModule(vendor, 'CONTRACTOR_PORTAL', no)).toBe(false);
    expect(no).toHaveBeenCalledTimes(3);
    expect(await scopeHasModule(crm, 'PAYROLL', no)).toBe(true);
    expect(
      await scopeHasModule(
        { kind: 'ALL', role: 'ADMIN', userId: USER },
        'PAYROLL',
        no,
      ),
    ).toBe(true);
    expect(no).toHaveBeenCalledTimes(3);
  });

  it('needs no check when nothing is required, and refuses when the check is missing or fails', async () => {
    expect(await scopeHasModule(client, null)).toBe(true);
    expect(await scopeHasModule(client, undefined)).toBe(true);
    expect(await scopeHasModule(client, 'PAYROLL')).toBe(false);
    expect(
      await scopeHasModule(client, 'PAYROLL', async () => {
        throw new Error('down');
      }),
    ).toBe(false);
    expect(
      await scopeHasModule(
        { ...vendor, clientId: null } as AssistantScope,
        'CONTRACTOR_PORTAL',
        async () => true,
      ),
    ).toBe(false);
    expect(await scopeHasModule(client, 'PAYROLL', async () => true)).toBe(
      true,
    );
  });

  it('names only lookups and actions that exist', () => {
    const lookups = ASSISTANT_TOOLS.map((t) => t.name);
    for (const name of Object.keys(LOOKUP_MODULES))
      expect(lookups).toContain(name);
    const actions = WORKFLOW_TOOLS.map((t) => t.action);
    for (const name of Object.keys(ACTION_MODULES))
      expect(actions).toContain(name);
  });
});

describe('Ask StatCo service modules: lookups', () => {
  function harness(enabled: string[]) {
    const db = { query: jest.fn(async () => []) };
    const hasModule = jest.fn(async (_clientId: string, module: string) =>
      enabled.includes(module),
    );
    const service = new AssistantToolsService(db as any, { hasModule } as any);
    const run = (name: string, scope: AssistantScope) =>
      service.run(name, {}, scope, new CitationCollector());
    return { db, hasModule, run };
  }
  const refused = {
    unavailable: 'This is not part of the services your company uses.',
  };

  it.each([
    'compliance_due',
    'expiring_registrations',
    'compliance_score',
    'find_document',
  ])(
    '%s needs employee compliance for a company user and reads nothing without it',
    async (name) => {
      const off = harness(['CONTRACTOR_AUDIT', 'PAYROLL']);
      expect(await off.run(name, client)).toEqual(refused);
      expect(await off.run(name, branch)).toEqual(refused);
      expect(off.db.query).not.toHaveBeenCalled();
      expect(off.hasModule).toHaveBeenCalledWith(A, 'EMPLOYEE_COMPLIANCE');
      const on = harness(['EMPLOYEE_COMPLIANCE']);
      expect(await on.run(name, client)).not.toHaveProperty('unavailable');
    },
  );

  it.each(['audit_status', 'open_corrections'])(
    '%s needs contractor audit for the company and the contractor portal for a vendor',
    async (name) => {
      const companyOnly = harness(['CONTRACTOR_AUDIT']);
      expect(await companyOnly.run(name, client)).not.toHaveProperty(
        'unavailable',
      );
      expect(await companyOnly.run(name, vendor)).toEqual(refused);
      const vendorOnly = harness(['CONTRACTOR_PORTAL']);
      expect(await vendorOnly.run(name, client)).toEqual(refused);
      expect(await vendorOnly.run(name, vendor)).not.toHaveProperty(
        'unavailable',
      );
    },
  );

  it('leaves the work queue and an employee’s own records ungated, as their screens are', async () => {
    const none = harness([]);
    expect(await none.run('my_work', client)).not.toHaveProperty('unavailable');
    for (const name of ['my_leave', 'my_attendance', 'my_payslips'])
      expect(await none.run(name, employee)).not.toHaveProperty('unavailable');
    expect(none.hasModule).not.toHaveBeenCalled();
  });

  it('does not limit staff, and refuses company users when the entitlement service is absent', async () => {
    const none = harness([]);
    expect(await none.run('compliance_due', crm)).not.toHaveProperty(
      'unavailable',
    );
    expect(none.hasModule).not.toHaveBeenCalled();
    const bare = new AssistantToolsService({
      query: jest.fn(async () => []),
    } as any);
    expect(
      await bare.run('compliance_due', {}, client, new CitationCollector()),
    ).toEqual(refused);
    expect(
      await bare.run('compliance_due', {}, crm, new CitationCollector()),
    ).not.toHaveProperty('unavailable');
  });
});

describe('Ask StatCo service modules: confirmed actions', () => {
  const actor = { userId: USER, sessionId: 's' };
  const txFor = (roleCode: string, clientId: string | null = A) =>
    ({
      query: jest.fn(async (sql: string) =>
        sql.includes('FROM users u JOIN roles r')
          ? [
              {
                id: USER,
                client_id: clientId,
                user_type: 'MASTER',
                employee_id: null,
                role_code: roleCode,
              },
            ]
          : [],
      ),
    }) as any;
  const adapter = (name: string) => ({
    name,
    validate: jest.fn((raw: unknown) => raw),
    authorize: jest.fn(async () => undefined),
    preview: jest.fn(async () => ({
      summary: 's',
      revision: 'r',
      changes: [],
    })),
    execute: jest.fn(async () => ({
      status: 'COMPLETED' as const,
      summary: 'ok',
      recordIds: [],
    })),
  });

  it.each([
    ['compliance.review-task', 'CLIENT', 'EMPLOYEE_COMPLIANCE'],
    ['compliance.review-task', 'CONTRACTOR', 'CONTRACTOR_PORTAL'],
    ['attendance.record-manual', 'CLIENT', 'EMPLOYEE_ATTENDANCE'],
    ['attendance.approve-manual', 'CLIENT', 'EMPLOYEE_ATTENDANCE'],
    ['payroll.review-run', 'CLIENT', 'PAYROLL'],
  ])('%s by %s needs %s', async (name, role, module) => {
    const inner = adapter(name);
    const asked: string[] = [];
    const gated = withModuleGate(inner, async (clientId, m) => {
      expect(clientId).toBe(A);
      asked.push(m);
      return false;
    });
    await expect(gated.authorize(txFor(role), actor, {})).rejects.toThrow(
      /not approved for/,
    );
    expect(asked).toEqual([module]);
    // The action's own permission is still checked first.
    expect(inner.authorize).toHaveBeenCalledTimes(1);
    const allowed = withModuleGate(inner, async () => true);
    await expect(
      allowed.authorize(txFor(role), actor, {}),
    ).resolves.toBeUndefined();
  });

  it('does not limit staff using the same action', async () => {
    const entitled = jest.fn(async () => false);
    for (const [name, role] of [
      ['compliance.review-task', 'CRM'],
      ['payroll.review-run', 'CCO'],
      ['payroll.review-run', 'PAYROLL'],
      ['payroll.review-run', 'ADMIN'],
    ])
      await expect(
        withModuleGate(adapter(name), entitled).authorize(
          txFor(role, null),
          actor,
          {},
        ),
      ).resolves.toBeUndefined();
    expect(entitled).not.toHaveBeenCalled();
  });

  it('refuses when the check is missing or fails, and passes everything else through', async () => {
    const inner = adapter('payroll.review-run');
    await expect(
      withModuleGate(inner).authorize(txFor('CLIENT'), actor, {}),
    ).rejects.toThrow(/not approved for payroll/);
    await expect(
      withModuleGate(inner, async () => {
        throw new Error('down');
      }).authorize(txFor('CLIENT'), actor, {}),
    ).rejects.toThrow(/not approved for payroll/);
    const gated = withModuleGate(inner, async () => true);
    expect(gated.name).toBe('payroll.review-run');
    gated.validate({ a: 1 });
    await gated.preview({} as any, {}, true, actor);
    await gated.execute({} as any, actor, {});
    expect(inner.validate).toHaveBeenCalledWith({ a: 1 });
    expect(inner.preview).toHaveBeenCalledWith({}, {}, true, actor);
    expect(inner.execute).toHaveBeenCalledWith({}, actor, {});
  });

  it('leaves actions with no module on their own screens untouched', () => {
    for (const name of [
      'support.change-status',
      'requests.create',
      'registrations.review-request',
      'preferences.set',
      'billing.record-payment',
    ]) {
      const inner = adapter(name);
      expect(withModuleGate(inner, async () => false)).toBe(inner);
    }
  });
});
