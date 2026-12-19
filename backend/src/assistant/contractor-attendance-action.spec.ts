import {
  AssistantActions,
  ActionAdapter,
  ActionProposal,
  ActionStore,
} from './assistant-actions';
import { ContractorAttendanceAction } from './contractor-attendance-action';
import { AssistantWorkflowsService } from './assistant-workflows.service';
import { WORKFLOW_TOOLS } from './workflow-tool-definitions';

const ID = '00000000-0000-4000-8000-0000000000b1';
const actor = { userId: 'reviewer', sessionId: 'session' };

function harness(user: Record<string, unknown> = {}) {
  const tx: any = {
    query: jest.fn(async (sql: string) => {
      if (sql.includes('FROM users u JOIN roles r'))
        return [
          {
            id: 'reviewer',
            client_id: 'client',
            user_type: 'BRANCH',
            employee_id: null,
            role_code: 'CLIENT',
            ...user,
          },
        ];
      if (sql.includes('FROM user_branches')) return [{ branch_id: 'branch' }];
      if (sql.includes('AS vendor'))
        return [{ vendor: 'Sri Sai Services', branch: 'Hayathabad' }];
      return [];
    }),
  };
  const afterCommit = jest.fn(async () => undefined);
  const computation: any = {
    reviewAttendance: jest.fn(
      async (
        _user: unknown,
        id: string,
        decision: string,
        _remarks: string,
        _adjustments: unknown,
        joined: { previewOnly?: boolean },
      ) =>
        joined.previewOnly
          ? {
              id,
              status: 'PENDING',
              batch: {
                contractor_user_id: 'vendor',
                branch_id: 'branch',
                period_month: '2026-11',
                status: 'PENDING',
                source: 'SYSTEM',
              },
              rows: [
                { employee_code: 'A', days_worked: 24, ot_hours: 12 },
                {
                  employee_code: 'B',
                  days_worked: '20.5',
                  ot_hours: 0,
                  sunday_days_worked: 1,
                },
              ],
            }
          : decision === 'approve'
            ? {
                id,
                status: 'APPROVED',
                total: 2,
                version: { id: 'v' },
                afterCommit,
              }
            : { id, status: 'RETURNED' },
    ),
  };
  return {
    tx,
    computation,
    afterCommit,
    action: new ContractorAttendanceAction(computation),
  };
}
const input = (over: Record<string, unknown> = {}) => ({
  id: ID,
  decision: 'APPROVE',
  remarks: 'Checked against register',
  ...over,
});

describe('Ask StatCo contractor attendance decision', () => {
  it('accepts only an id, a decision and real remarks', () => {
    const { action } = harness();
    expect(() => action.validate(input())).not.toThrow();
    expect(() => action.validate(input({ decision: 'REJECT' }))).toThrow();
    expect(() => action.validate(input({ remarks: 'ok' }))).toThrow(/remarks/);
    expect(() => action.validate(input({ remarks: '      ' }))).toThrow(
      /remarks/,
    );
    expect(() => action.validate(input({ id: 'batch-1' }))).toThrow();
    // The assistant never edits the figures: corrections are not an input.
    expect(() =>
      action.validate(
        input({ rows: [{ employee_code: 'A', days_worked: 31 }] }),
      ),
    ).toThrow(/extra fields/);
    expect(() => action.validate(input({ branchId: 'other' }))).toThrow(
      /extra fields/,
    );
  });

  it.each([
    [{ role_code: 'CLIENT', user_type: 'MASTER' }],
    [{ role_code: 'CRM' }],
    [{ role_code: 'CONTRACTOR' }],
    [{ role_code: 'ADMIN' }],
  ])('refuses anyone but a branch reviewer %j', async (user) => {
    const { action, tx, computation } = harness(user);
    await expect(action.authorize(tx, actor)).rejects.toThrow(/branch user/);
    await expect(action.preview(tx, input(), false, actor)).rejects.toThrow(
      /branch user/,
    );
    await expect(action.execute(tx, actor, input())).rejects.toThrow(
      /branch user/,
    );
    expect(computation.reviewAttendance).not.toHaveBeenCalled();
  });

  it('previews names and totals, read through the confirmation transaction', async () => {
    const { action, tx, computation } = harness();
    const preview = await action.preview(tx, input(), false, actor);
    expect(preview.summary).toBe(
      'Approve contractor attendance: Sri Sai Services, 2026-11',
    );
    const after = Object.fromEntries(
      preview.changes.map((c) => [c.label, c.after]),
    );
    expect(after).toMatchObject({
      Status: 'APPROVED',
      Contractor: 'Sri Sai Services',
      Branch: 'Hayathabad',
      Month: '2026-11',
      Source: 'Device',
      Workers: '2',
      'Payable days (total)': '44.5',
      'Overtime hours (total)': '12',
      'Sundays worked (total)': '1',
      Remarks: 'Checked against register',
    });
    expect(after['Contractor payroll']).toMatch(/draft is calculated/);
    const call = computation.reviewAttendance.mock.calls[0];
    expect(call[0]).toMatchObject({
      id: 'reviewer',
      roleCode: 'CLIENT',
      clientId: 'client',
      branchIds: ['branch'],
    });
    expect(call.slice(1, 5)).toEqual([
      ID,
      'approve',
      'Checked against register',
      undefined,
    ]);
    expect(call[5]).toEqual({ manager: tx, previewOnly: true });
  });

  it('says plainly that returning calculates nothing', async () => {
    const { action, tx } = harness();
    const preview = await action.preview(
      tx,
      input({ decision: 'RETURN' }),
      false,
      actor,
    );
    expect(preview.summary).toMatch(/^Return contractor attendance/);
    const after = Object.fromEntries(
      preview.changes.map((c) => [c.label, c.after]),
    );
    expect(after.Status).toBe('RETURNED');
    expect(after['Contractor payroll']).toMatch(/Not calculated/);
  });

  it('executes inside the confirmation transaction and hands back the after-commit work', async () => {
    const { action, tx, computation, afterCommit } = harness();
    const done = await action.execute(tx, actor, input());
    expect(computation.reviewAttendance.mock.calls[0][5]).toEqual({
      manager: tx,
    });
    expect(computation.reviewAttendance.mock.calls[0][4]).toBeUndefined();
    expect(done.status).toBe('COMPLETED');
    expect(done.summary).toMatch(/2 worker\(s\)/);
    expect(done.recordIds).toEqual([ID]);
    expect(done.afterCommit).toBe(afterCommit);
    expect(afterCommit).not.toHaveBeenCalled();
    const back = await action.execute(tx, actor, input({ decision: 'RETURN' }));
    expect(back.summary).toMatch(/No payroll was calculated/);
    expect(back.afterCommit).toBeUndefined();
  });

  it('is offered to branch reviewers only, and only when actions are switched on', () => {
    const make = (enabled: string) =>
      new AssistantWorkflowsService(
        {} as any,
        {} as any,
        {
          get: (key: string) =>
            key === 'ASK_STATCO_ACTIONS_ENABLED' ? enabled : 'false',
        } as any,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        {} as any,
      );
    const offered = (
      svc: AssistantWorkflowsService,
      user: Record<string, unknown>,
    ) => svc.actions(user as any).includes('contractor-attendance.decide');
    const on = make('true');
    expect(offered(on, { roleCode: 'BRANCH_DESK' })).toBe(true);
    expect(offered(on, { roleCode: 'CLIENT', userType: 'BRANCH' })).toBe(true);
    expect(offered(on, { roleCode: 'CLIENT', userType: 'MASTER' })).toBe(false);
    expect(offered(on, { roleCode: 'CONTRACTOR' })).toBe(false);
    expect(offered(on, { roleCode: 'CRM' })).toBe(false);
    expect(offered(make('false'), { roleCode: 'BRANCH_DESK' })).toBe(false);
    expect(
      WORKFLOW_TOOLS.some((t) => t.action === 'contractor-attendance.decide'),
    ).toBe(true);
  });
});

describe('Assistant action after-commit work', () => {
  function engineWith(execute: ActionAdapter<object>['execute']) {
    const rows = new Map<string, ActionProposal>();
    const order: string[] = [];
    const store: ActionStore<object> = {
      transaction: async (work) => {
        const result = await work({});
        order.push('commit');
        return result;
      },
      insert: async (_tx, p) => void rows.set(p.id, structuredClone(p)),
      lock: async (_tx, id) => structuredClone(rows.get(id) || null),
      save: async (_tx, p) => void rows.set(p.id, structuredClone(p)),
      audit: async () => undefined,
    };
    const adapter: ActionAdapter<object> = {
      name: 'test.action',
      validate: (raw) => raw,
      authorize: async () => undefined,
      preview: async () => ({
        summary: 's',
        revision: 'r',
        changes: [{ label: 'l', before: 'a', after: 'b' }],
      }),
      execute,
    };
    return { engine: new AssistantActions(store, [adapter]), rows, order };
  }
  const who = { userId: 'u', sessionId: 's' };
  const result = {
    status: 'COMPLETED' as const,
    summary: 'done',
    recordIds: ['r1'],
  };

  it('runs it once, after the commit, and never stores it', async () => {
    const after = jest.fn(async () => undefined);
    const { engine, rows, order } = engineWith(async () => ({
      ...result,
      afterCommit: async () => {
        order.push('after');
        await after();
      },
    }));
    const p = await engine.prepare(who, 'test.action', {});
    expect(await engine.confirm(who, p.id)).toEqual(result);
    expect(order).toEqual(['commit', 'commit', 'after']);
    expect(rows.get(p.id)!.result).toEqual(result);
    // A repeat of the same confirmation returns the stored result and sends nothing again.
    expect(await engine.confirm(who, p.id)).toEqual(result);
    expect(after).toHaveBeenCalledTimes(1);
  });

  it('does not undo or fail a committed action when it throws', async () => {
    const { engine, rows } = engineWith(async () => ({
      ...result,
      afterCommit: async () => {
        throw new Error('mail down');
      },
    }));
    const p = await engine.prepare(who, 'test.action', {});
    await expect(engine.confirm(who, p.id)).resolves.toEqual(result);
    expect(rows.get(p.id)!.state).toBe('COMPLETED');
  });

  it('does not run when the action failed', async () => {
    const after = jest.fn();
    const { engine } = engineWith(async () => {
      after();
      throw new Error('refused');
    });
    const p = await engine.prepare(who, 'test.action', {});
    await expect(engine.confirm(who, p.id)).rejects.toThrow('refused');
    expect(after).toHaveBeenCalledTimes(1);
  });
});
