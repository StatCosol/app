import { syncCheckpointTask } from './audit-checkpoint-task';

describe('syncCheckpointTask', () => {
  const run = async (
    audit: Record<string, unknown>,
    open: number,
    existing: unknown[] = [],
    userType = 'BRANCH',
  ) => {
    const query = jest.fn(async (sql: string, _params?: unknown[]) => {
      if (sql.includes('FROM audits'))
        return [{ clientId: 'c', branchId: 'b', auditCode: 'AUD-1', ...audit }];
      if (sql.includes('audit_checklist_items')) return [{ open }];
      if (sql.includes('WITH changed')) return existing;
      if (sql.includes('u.user_type')) return [{ type: userType }];
      if (sql.includes('FROM users')) return [{ id: 'branch-user' }];
      return [];
    });
    await syncCheckpointTask({ query } as any, 'audit');
    const ran = (text: string) =>
      query.mock.calls.filter(([sql]) => sql.includes(text));
    return {
      added: ran('INSERT INTO system_tasks'),
      closed: ran("SET status='CLOSED'"),
    };
  };

  it('asks the branch once when a submitted audit has non-complied points', async () => {
    const first = await run({ status: 'CORRECTION_PENDING' }, 2);
    expect(first.added).toHaveLength(1);
    expect(first.added[0][1]).toEqual(
      expect.arrayContaining(['audit', 'branch-user', 'c', 'b']),
    );
    const again = await run({ status: 'CORRECTION_PENDING' }, 1, [{ id: 't' }]);
    expect(again.added).toHaveLength(0);
    expect(again.closed).toHaveLength(0);
  });

  it.each([
    ['BRANCH', 'BRANCH'],
    ['MASTER', 'CLIENT'],
  ])('puts the task of a %s user in the %s queue', async (type, role) => {
    const result = await run({ status: 'CORRECTION_PENDING' }, 1, [], type);
    expect(result.added[0][1]?.at(-1)).toBe(role);
  });

  it.each([
    ['every point has evidence or a decision', 'CORRECTION_PENDING', 0, null],
    ['the auditor is still working', 'IN_PROGRESS', 3, null],
    ['it is a test audit', 'CORRECTION_PENDING', 3, 'TEST ONLY - x'],
  ])('leaves no open task when %s', async (_why, status, open, notes) => {
    const result = await run({ status, notes }, open);
    expect(result.added).toHaveLength(0);
    expect(result.closed).toHaveLength(1);
  });
});
