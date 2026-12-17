import { Test, TestingModule } from '@nestjs/testing';
import { LegitxDashboardService } from './legitx-dashboard.service';
import { DbService } from '../common/db/db.service';

describe('LegitxDashboardService', () => {
  let service: LegitxDashboardService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LegitxDashboardService,
        {
          provide: DbService,
          useValue: { query: jest.fn().mockResolvedValue([]) },
        },
      ],
    }).compile();

    service = module.get<LegitxDashboardService>(LegitxDashboardService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('zeros payroll KPIs without querying payroll_runs when payrollAccessAllowed is false', async () => {
    const one = jest.fn();
    const many = jest.fn();
    const svc = new LegitxDashboardService({ one, many } as any);
    const payroll = await (svc as any).getPayroll({
      month: 9,
      year: 2026,
      clientId: 'c1',
      allowedBranchIds: ['b1'],
      payrollAccessAllowed: false,
    });
    expect(payroll).toEqual({
      pendingQueries: 0,
      pendingEmployees: 0,
      pfPendingEmployees: 0,
      esiPendingEmployees: 0,
      completedFF: 0,
      pendingFF: 0,
    });
    expect(one).not.toHaveBeenCalled();
  });

  it('computes distinct overall, branch average, and contractor compliance percentages', async () => {
    const one = jest
      .fn()
      .mockResolvedValueOnce({ total: 10, compliant: 8, branch_avg: 75 })
      .mockResolvedValueOnce({ total: 4, compliant: 3 });
    const svc = new LegitxDashboardService({ one, many: jest.fn() } as any);
    const res = await (svc as any).getComplianceKpis({
      month: 9,
      year: 2026,
      clientId: 'c1',
      allowedBranchIds: 'ALL',
    });
    expect(res).toEqual({
      overallPercent: 80,
      branchAvgPercent: 75,
      contractorAvgPercent: 75,
    });
    expect(one.mock.calls[0][0]).toContain("ct.status <> 'NOT_APPLICABLE'");
  });

  it('raises low compliance only for branches that have tasks and a low share done', async () => {
    const many = jest
      .fn()
      .mockResolvedValue([{ id: 'b1', name: 'One', percent: '25' }]);
    const svc = new LegitxDashboardService({ one: jest.fn(), many } as any);
    const scope = { month: 9, year: 2026, clientId: 'c1' };
    const rank = await (svc as any).getBranchComplianceRanking(scope);
    expect(rank).toEqual({ labels: ['One'], values: [25], branchIds: ['b1'] });
    const [sql, params] = many.mock.calls[0];
    expect(params).toEqual([2026, 9, 'c1']);
    expect(sql).toMatch(/\sJOIN compliance_tasks ct/);
    expect(sql).not.toContain('LEFT JOIN');
  });
  it('excludes NOT_APPLICABLE tasks in compliance trend SQL', async () => {
    const many = jest.fn().mockResolvedValue([]);
    const svc = new LegitxDashboardService({ one: jest.fn(), many } as any);
    await (svc as any).getComplianceTrend({
      month: 9,
      year: 2026,
      clientId: 'c1',
      allowedBranchIds: 'ALL',
    });
    expect(many.mock.calls[0][0]).toContain("ct.status <> 'NOT_APPLICABLE'");
  });
});
