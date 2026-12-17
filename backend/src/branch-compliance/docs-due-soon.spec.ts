import { BranchComplianceService } from './branch-compliance.service';

describe('documents in the T-5 and T-2 reminders', () => {
  it('are the ones still to be uploaded, for branches that still exist', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const service = Object.create(BranchComplianceService.prototype);
    service.dataSource = { query };
    await service.getDocsDueSoon(5);
    const sql = query.mock.calls[0][0];
    expect(sql).toContain("status IN ('NOT_UPLOADED', 'REUPLOAD_REQUIRED')");
    expect(sql).toContain('b.isactive = true AND b.deletedat IS NULL');
  });
});
