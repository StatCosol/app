import { CrmContractorDocumentsController } from './crm-contractor-documents.controller';
import { CrmComplianceTrackerController } from './crm-compliance-tracker.controller';
import { CrmDashboardController } from './crm-dashboard.controller';
import {
  CRM_DASHBOARD_KPI_SQL,
  CRM_DUE_COMPLIANCES_SQL,
  CRM_TOP_RISK_CLIENTS_SQL,
} from './sql/crm-dashboard.sql';

const user = { id: 'crm', roleCode: 'CRM' } as any;

describe('CRM dashboard tiles and the lists they open', () => {
  it('include day 30 in both the tile and the list', () => {
    expect(CRM_DASHBOARD_KPI_SQL).toContain(
      "ct.due_date <= ist.today + interval '30 days'",
    );
    expect(CRM_DUE_COMPLIANCES_SQL).toContain(
      'base.due_date <= (base.ist_today + (COALESCE($7::int, 30)',
    );
  });

  it('report how many items there are, not only how many were returned', async () => {
    const controller = new CrmDashboardController({
      getDueCompliances: async () => [
        { schedule_id: 1, status: 'PENDING', total_count: 52 },
      ],
    } as any);
    expect(await controller.getDueCompliances(user, {} as any)).toEqual({
      items: [{ scheduleId: 1, status: 'PENDING' }],
      total: 52,
    });
    expect(CRM_DUE_COMPLIANCES_SQL).toContain('COUNT(*) OVER()');
  });

  it('use one meaning of an open observation', async () => {
    const many = jest.fn().mockResolvedValue([]);
    const tracker = Object.create(CrmComplianceTrackerController.prototype);
    tracker.db = { many };
    await tracker.auditClosures(user, {});
    expect(many.mock.calls[0][0]).toContain(
      "ao.status NOT IN ('RESOLVED','CLOSED') AND COALESCE(ao.risk,'') = 'HIGH'",
    );
    for (const sql of [CRM_DASHBOARD_KPI_SQL, CRM_TOP_RISK_CLIENTS_SQL]) {
      expect(sql).toContain("o.status NOT IN ('RESOLVED','CLOSED')");
      expect(sql).toContain("a.status <> 'CANCELLED'");
    }
  });

  it('can list uploaded and pending contractor documents together', async () => {
    const many = jest.fn().mockResolvedValue([]);
    const controller = new CrmContractorDocumentsController({ many } as any);
    await controller.list(user, { status: 'AWAITING_REVIEW' });
    expect(many.mock.calls[0][0]).toContain(
      "$5::text = 'AWAITING_REVIEW' AND cd.status IN ('UPLOADED','PENDING_REVIEW')",
    );
  });
});
