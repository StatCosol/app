import { EscalationCronService } from './escalation-cron.service';

describe('automatic risk escalation', () => {
  const run = async (current: string | null) => {
    const save = jest.fn();
    const job = new EscalationCronService(
      {
        query: async (sql: string) =>
          /FROM client_branches/.test(sql)
            ? [{ id: 'branch', clientid: 'client', branchname: 'Unit 1' }]
            : [{ cnt: 1 }],
      } as any,
      { calculateBranchRisk: async () => 90 } as any,
      {
        save,
        findOne: async ({ where }: any) =>
          [where.status.value ?? where.status].flat().includes(current)
            ? { id: 'escalation' }
            : null,
      } as any,
    );
    await job.run();
    return save.mock.calls.length;
  };

  it('is not raised again while one is open or acknowledged', async () => {
    expect(await run('OPEN')).toBe(0);
    expect(await run('ACK')).toBe(0);
  });

  it('is raised when there is none, or the last one was closed', async () => {
    expect(await run(null)).toBe(1);
    expect(await run('CLOSED')).toBe(1);
  });
});
