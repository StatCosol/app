import { AssistantService } from './assistant.service';

const user = { id: 'u1', userId: 'u1', roleCode: 'CLIENT' } as any;

function make(opts: { disabled?: boolean; scopeKind?: string } = {}) {
  const ai = { isReady: jest.fn(), chatWithTools: jest.fn() };
  const scopes = {
    resolve: jest.fn().mockResolvedValue({
      kind: opts.scopeKind || 'CLIENT',
      role: 'CLIENT',
      userId: 'u1',
      clientId: 'c1',
    }),
  };
  const tools = {
    run: jest.fn(async (name: string, args: Record<string, unknown>) => {
      if (name === 'my_work')
        return args.overdue_only
          ? { total: 2, today: '2026-12-03', items: [] }
          : { total: 5, today: '2026-12-03', items: [] };
      if (name === 'waiting_items')
        return {
          today: '2026-12-03',
          areas: [
            {
              area: 'LEAVE',
              label: 'Leave requests awaiting approval',
              total: 3,
              overdue: 0,
              items: [{ title: 'Asha · CL · 2 day(s)' }],
            },
          ],
        };
      return {};
    }),
  };
  const config = {
    get: jest.fn((key: string) =>
      key === 'ASK_STATCO_DISABLED' && opts.disabled ? 'true' : '',
    ),
  };
  const service = new AssistantService(
    ai as any,
    {} as any,
    scopes as any,
    tools as any,
    config as any,
  );
  return { service, ai, tools, scopes };
}

describe('Ask StatCo opening brief', () => {
  it('counts the work queue and every waiting area without calling the AI', async () => {
    const { service, ai, tools } = make();
    const brief = await service.brief(user);
    expect(brief).toEqual({
      today: '2026-12-03',
      lines: [
        {
          area: 'MY_WORK',
          label: 'Tasks in your work queue',
          total: 5,
          overdue: 2,
        },
        {
          area: 'LEAVE',
          label: 'Leave requests awaiting approval',
          total: 3,
          overdue: 0,
        },
      ],
    });
    expect(ai.isReady).not.toHaveBeenCalled();
    expect(ai.chatWithTools).not.toHaveBeenCalled();
    // Counts only: no record titles leave the lookup.
    expect(JSON.stringify(brief)).not.toContain('Asha');
    expect(tools.run).toHaveBeenCalledTimes(3);
  });

  it('is empty when the assistant is switched off or the scope is unresolved', async () => {
    const off = make({ disabled: true });
    expect(await off.service.brief(user)).toEqual({ today: null, lines: [] });
    expect(off.scopes.resolve).not.toHaveBeenCalled();
    const none = make({ scopeKind: 'NONE' });
    expect(await none.service.brief(user)).toEqual({ today: null, lines: [] });
    expect(none.tools.run).not.toHaveBeenCalled();
  });

  it('still answers when one lookup fails', async () => {
    const { service, tools } = make();
    tools.run.mockImplementationOnce(async () => {
      throw new Error('boom');
    });
    const brief = await service.brief(user);
    expect(brief.lines.map((l) => l.area)).toEqual(['LEAVE']);
  });
});
