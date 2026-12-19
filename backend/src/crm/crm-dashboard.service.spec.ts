import { Test, TestingModule } from '@nestjs/testing';
import { CrmDashboardService } from './crm-dashboard.service';
import { DbService } from '../common/db/db.service';
import {
  CRM_DASHBOARD_KPI_SQL,
  CRM_DUE_COMPLIANCES_SQL,
  CRM_PRIORITY_TODAY_SQL,
  CRM_QUERIES_SQL,
  CRM_SUMMARY_SQL,
  CRM_TOP_RISK_CLIENTS_SQL,
  CRM_UPCOMING_AUDITS_SQL,
} from './sql/crm-dashboard.sql';

describe('CrmDashboardService', () => {
  let service: CrmDashboardService;

  const mockDb = {
    query: jest.fn().mockResolvedValue([]),
    one: jest.fn().mockResolvedValue({}),
    many: jest.fn().mockResolvedValue([]),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CrmDashboardService,
        { provide: DbService, useValue: mockDb },
      ],
    }).compile();

    service = module.get<CrmDashboardService>(CrmDashboardService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('passes branchId filter and propagates errors from getPendingDocuments', async () => {
    mockDb.many.mockResolvedValueOnce([]);
    const clientId = '00000000-0000-4000-8000-000000000001';
    const branchId = '00000000-0000-4000-8000-000000000002';
    await service.getPendingDocuments('crm-1', { clientId, branchId });
    expect(mockDb.many).toHaveBeenCalledWith(
      expect.stringContaining('cd.branch_id = $3'),
      ['crm-1', clientId, branchId, 200, 0],
    );

    mockDb.many.mockRejectedValueOnce(new Error('db down'));
    await expect(service.getPendingDocuments('crm-1', {})).rejects.toThrow(
      'db down',
    );
  });

  it('uses IST dates, required-only MCD numerator, branch_name aliases, and real queries in SQL', () => {
    expect(CRM_DASHBOARD_KPI_SQL).toContain("AT TIME ZONE 'Asia/Kolkata'");
    expect(CRM_DASHBOARD_KPI_SQL).toContain(
      "mci.required = TRUE AND mci.status = 'VERIFIED'",
    );
    expect(CRM_DASHBOARD_KPI_SQL).toContain(
      "ct.status NOT IN ('APPROVED', 'NOT_APPLICABLE')",
    );
    expect(CRM_DASHBOARD_KPI_SQL).toContain('FROM audit_observations o');
    expect(CRM_UPCOMING_AUDITS_SQL).toContain(
      'b.branchname      AS branch_name',
    );
    expect(CRM_PRIORITY_TODAY_SQL).toContain('b.branchname AS branch_name');
    expect(CRM_TOP_RISK_CLIENTS_SQL).toContain('FROM audit_observations o');
    expect(CRM_DUE_COMPLIANCES_SQL).toContain(
      "base.status NOT IN ('APPROVED', 'NOT_APPLICABLE')",
    );
    expect(CRM_QUERIES_SQL).toContain('FROM notifications n');
    expect(CRM_QUERIES_SQL).toContain('LEFT JOIN notification_reads nr');
    expect(CRM_QUERIES_SQL).toContain(
      '(n.assigned_to_user_id = $1::uuid OR n.created_by_user_id = $1::uuid)',
    );
    expect(CRM_QUERIES_SQL).not.toContain('AND 1=0');
    expect(CRM_QUERIES_SQL).not.toContain(
      'IN (SELECT client_id FROM crm_clients)',
    );
    expect(CRM_SUMMARY_SQL).toContain('LEFT JOIN notification_reads nr');
    expect(CRM_SUMMARY_SQL).toContain(
      '(n.assigned_to_user_id = $1::uuid OR n.created_by_user_id = $1::uuid)',
    );
  });
});
