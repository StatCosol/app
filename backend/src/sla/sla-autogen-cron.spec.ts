import { SlaAutogenCronService } from './sla-autogen-cron.service';

describe('SLA task for an expired registration', () => {
  afterEach(() => jest.useRealTimers());

  it('is created once, not again every day', async () => {
    const tasks: Array<{ sourceKey: string; dueDate: string; title: string }> =
      [];
    const ds = {
      query: jest.fn(async (sql: string, p: string[]) => {
        if (/FROM client_branches/.test(sql))
          return [{ id: 'branch', clientid: 'client' }];
        if (/FROM branch_registrations/.test(sql))
          return [
            { id: 'reg', type: 'Factory licence', expiry_date: '2026-12-01' },
          ];
        if (/SELECT id, status FROM sla_tasks/.test(sql))
          return tasks
            .filter((t) => t.sourceKey === p[3] && t.dueDate === p[4])
            .map(() => ({ id: 'task', status: 'OPEN' }));
        if (/INSERT INTO sla_tasks/.test(sql))
          tasks.push({ sourceKey: p[4], title: p[5], dueDate: p[7] });
        return [];
      }),
    };
    const job = new SlaAutogenCronService(
      ds as any,
      { getApplicableRules: async () => ({ applicable: [] }) } as any,
      { buildMonthSchedule: () => [] } as any,
    );
    for (const day of ['2026-12-10', '2026-12-11', '2026-12-12']) {
      jest.useFakeTimers({ now: new Date(`${day}T02:30:00Z`) });
      await job.runDaily();
    }
    expect(tasks).toEqual([
      {
        sourceKey: 'REG:reg',
        title: 'Renew expired registration: Factory licence',
        dueDate: '2026-12-01',
      },
    ]);
  });
});
