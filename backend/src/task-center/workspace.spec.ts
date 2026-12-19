import 'reflect-metadata';
import { validate } from 'class-validator';
import { WorkQueryDto } from './work-query.dto';
import { TaskCenterController } from './task-center.controller';
import { TaskCenterService } from './task-center.service';

describe('My Work request boundaries', () => {
  it('validates the requested filters then queries only the identity-derived scope', async () => {
    const resolve = jest.fn().mockResolvedValue({
      level: 'branches',
      clientId: 'c',
      branchIds: ['a', 'b'],
    });
    const getWorkspace = jest.fn();
    const controller = new TaskCenterController(
      { getWorkspace } as any,
      { resolve } as any,
      { listAllowedClients: jest.fn().mockResolvedValue([]) } as any,
    );
    const user = { id: 'u', roleCode: 'BRANCH_DESK' } as any;
    await controller.workspace(user, { branchId: 'b' });
    expect(resolve).toHaveBeenNthCalledWith(1, user, undefined, 'b');
    expect(getWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({
        role: 'BRANCH',
        branchIds: ['a', 'b'],
        clientId: 'c',
      }),
      { branchId: 'b' },
    );
  });
  it('stops before data access when the selected scope is forbidden', async () => {
    const getWorkspace = jest.fn();
    const controller = new TaskCenterController(
      { getWorkspace } as any,
      { resolve: jest.fn().mockRejectedValue(new Error('Forbidden')) } as any,
      {} as any,
    );
    await expect(
      controller.workspace({ id: 'u', roleCode: 'CRM' } as any, {
        clientId: 'foreign',
      }),
    ).rejects.toThrow('Forbidden');
    expect(getWorkspace).not.toHaveBeenCalled();
  });
  it.each([
    { month: '2026-13' },
    { clientId: 'invalid' },
    { branchId: 'invalid' },
    { view: 'APPROVE' },
    { page: 0 },
    { limit: 201 },
    { unassigned: 'all' },
  ])('rejects malformed filters %j', async (input) => {
    expect(
      (await validate(Object.assign(new WorkQueryDto(), input))).length,
    ).toBeGreaterThan(0);
  });
  it("adds an auditor's own audits, late corrections and unanswered queries, bound to that auditor", async () => {
    const query = jest.fn().mockResolvedValue([{}]);
    const service = new TaskCenterService({ query } as any);
    await service.getWorkspace({ role: 'AUDITOR', userId: 'me' }, {});
    const [sql, values] = query.mock.calls[0];
    expect(sql).toContain("'AUDIT_OVERDUE_NC'");
    expect(sql).toContain("'NOTIFICATION_THREAD'");
    expect(sql).toContain("a.status::text IN ('PLANNED', 'IN_PROGRESS')");
    // The auditor's id is a bound value on every derived source, never text.
    const me = '$' + (values.lastIndexOf('me') + 1);
    expect(sql).toContain(`a.assigned_auditor_id = ${me}::uuid`);
    expect(sql).toContain(`n.assigned_to_user_id = ${me}::uuid`);
    expect(sql).not.toContain("'me'");
  });
  it("holds the auditor's derived work to the companies currently assigned", async () => {
    const query = jest.fn().mockResolvedValue([{}]);
    const service = new TaskCenterService({ query } as any);
    // No current company: an old audit still naming this auditor must not show.
    await service.getWorkspace(
      { role: 'AUDITOR', userId: 'me', clientIds: [] },
      {},
    );
    const [sql, values] = query.mock.calls[0];
    const derived = sql.slice(sql.indexOf(') derived'));
    const scopeParam = /derived\.client_id = ANY\(\$(\d+)::uuid\[\]\)/.exec(
      derived,
    );
    expect(scopeParam).not.toBeNull();
    expect(values[Number(scopeParam![1]) - 1]).toEqual([]);
  });
  it.each([
    { role: 'CRM', userId: 'u', clientIds: ['c'] },
    { role: 'BRANCH', clientId: 'c', branchIds: ['a', 'b'] },
    { role: 'CONTRACTOR', userId: 'u', clientId: 'c', branchId: 'b' },
    { role: 'AUDITOR', userId: 'u', clientIds: ['c'], branchIds: ['b'] },
    { role: 'AUDITOR', userId: 'u', clientId: 'c', branchId: 'b' },
  ])('uses every value it binds, for %j', async (scope) => {
    // PostgreSQL rejects a statement given more values than it references.
    const query = jest.fn().mockResolvedValue([{}]);
    const service = new TaskCenterService({ query } as any);
    await service.getWorkspace(scope as any, { q: 'x', month: '2026-12' });
    const [sql, values] = query.mock.calls[0];
    const used = new Set(
      [...String(sql).matchAll(/\$(\d+)/g)].map((m) => Number(m[1])),
    );
    expect([...used].sort((a, b) => a - b)).toEqual(
      values.map((_: unknown, i: number) => i + 1),
    );
  });
  it('leaves every other role on stored tasks only', async () => {
    const query = jest.fn().mockResolvedValue([{}]);
    const service = new TaskCenterService({ query } as any);
    await service.getWorkspace({ role: 'CRM', userId: 'me' }, {});
    expect(query.mock.calls[0][0]).not.toContain('AUDIT_OVERDUE_NC');
  });
  it('binds search, company and branch values instead of putting them into SQL', async () => {
    const query = jest.fn().mockResolvedValue([{}]);
    const service = new TaskCenterService({ query } as any);
    await service.getWorkspace(
      { role: 'BRANCH', clientId: 'c', branchIds: [] },
      { q: "' OR TRUE --", branchId: 'b', limit: 25 },
    );
    const [sql, values] = query.mock.calls[0];
    expect(sql).not.toContain("' OR TRUE --");
    expect(values).toContain("' OR TRUE --");
    expect(values).toContainEqual([]);
    expect(sql).toContain('WITH scoped AS');
    expect(sql).toContain('FROM filtered');
  });
});
