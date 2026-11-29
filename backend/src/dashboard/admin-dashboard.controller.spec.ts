import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AdminDashboardController } from './admin-dashboard.controller';

describe('AdminDashboardController', () => {
  let controller: AdminDashboardController;
  let db: { query: jest.Mock };

  beforeEach(async () => {
    db = { query: jest.fn().mockResolvedValue([]) };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [AdminDashboardController],
      providers: [
        {
          provide: DataSource,
          useValue: db,
        },
      ],
    }).compile();

    controller = module.get<AdminDashboardController>(AdminDashboardController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('counts background, failed/partial automation and failed audit follow-up runs', async () => {
    db.query.mockImplementation((sql: string) => {
      if (sql.includes('to_regclass'))
        return [
          {
            background: 'background_jobs',
            automation: 'automation_runs',
            audit_followups: 'audit_follow_up_jobs',
          },
        ];
      if (sql.includes('FROM background_jobs')) return [{ n: 2 }];
      if (sql.includes('FROM automation_runs')) return [{ n: 3 }];
      if (sql.includes('FROM audit_follow_up_jobs')) return [{ n: 1 }];
      return [{ n: 0 }];
    });
    const health = await controller['getSystemHealth']();
    expect(health).toMatchObject({ available: true, failedJobs24h: 6 });
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining("status IN ('FAILED', 'PARTIAL')"),
      [expect.any(Date)],
    );
  });

  it('allows optional legacy job stores to be absent', async () => {
    const health = await controller['getSystemHealth']();
    expect(health).toMatchObject({ available: true, failedJobs24h: 0 });
    expect(
      db.query.mock.calls.some(([sql]) => sql.includes('FROM background_jobs')),
    ).toBe(false);
  });

  it('shows unknown health rather than zero after a database failure', async () => {
    db.query.mockRejectedValue(new Error('database unavailable'));
    expect(await controller['getSystemHealth']()).toEqual({
      available: false,
      inactiveUsers15d: null,
      unassignedClients: null,
      failedNotifications7d: null,
      failedJobs24h: null,
    });
    expect((await controller.summary()).systemHealth.available).toBe(false);
  });
});
