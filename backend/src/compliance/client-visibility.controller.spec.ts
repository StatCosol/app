import { ForbiddenException } from '@nestjs/common';
import { BranchAccessService } from '../auth/branch-access.service';
import { ClientVisibilityController } from './client-visibility.controller';
import { ClientVisibilityService } from './client-visibility.service';

describe('Client visibility branch scope', () => {
  function setup(mapped: string[]) {
    const read = jest.fn(async (_sql: string, _params: any[]) => []);
    const controller = new ClientVisibilityController(
      new ClientVisibilityService({ query: read } as any),
      new BranchAccessService({
        query: async () => mapped.map((branchId) => ({ branchId })),
      } as any),
    );
    const user = (userType: string): any => ({
      id: 'user',
      userId: 'user',
      clientId: 'client',
      roleCode: 'CLIENT',
      userType,
    });
    return { read, controller, user };
  }
  const lists = [
    ['returns', (c: any, u: any) => c.returnsSummary(u)],
    ['renewals', (c: any, u: any) => c.renewals(u)],
    ['calendar', (c: any, u: any) => c.calendar(u, '5', '2026')],
    ['reminders', (c: any, u: any) => c.reminders(u, '30')],
  ] as const;

  it.each(lists)(
    '%s: a branch login reads its own branches, a master the whole client',
    async (_name, call) => {
      const branch = setup(['b1', 'b2']);
      await call(branch.controller, branch.user('BRANCH'));
      expect(branch.read).toHaveBeenCalled();
      for (const [sql, params] of branch.read.mock.calls) {
        expect(params.at(-1)).toEqual(['b1', 'b2']);
        expect(sql).toMatch(/branch_id = ANY|b\.id = ANY/);
      }
      const master = setup([]);
      await call(master.controller, master.user('MASTER'));
      for (const [, params] of master.read.mock.calls)
        expect(params.at(-1)).toBeNull();
    },
  );
  it('shows nothing to a branch login whose branches were removed', async () => {
    const t = setup([]);
    await t.controller.renewals(t.user('BRANCH'));
    expect(t.read.mock.calls[0][1].at(-1)).toEqual([]);
  });
  it('refuses reminders of a branch outside the login, and lets a master choose', async () => {
    const branch = setup(['b1']);
    await expect(
      branch.controller.reminders(branch.user('BRANCH'), '30', 'b9'),
    ).rejects.toThrow(ForbiddenException);
    expect(branch.read).not.toHaveBeenCalled();
    const master = setup([]);
    await master.controller.reminders(master.user('MASTER'), '30', 'b9');
    expect(master.read.mock.calls[0][1].at(-1)).toEqual(['b9']);
  });
});
