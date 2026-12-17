import { AuditNcEscalationJob } from './audit-nc-escalation.job';
import { NonComplianceEngineService } from '../../automation/services/non-compliance-engine.service';

describe('audit correction notices', () => {
  it('skip audits that are over and branches that were removed', async () => {
    const where: string[] = [];
    const qb: any = { getMany: async () => [] };
    qb.where = qb.andWhere = (sql: string) => {
      where.push(sql);
      return qb;
    };
    const query = jest.fn().mockResolvedValue([]);
    const job = new AuditNcEscalationJob(
      { createQueryBuilder: () => qb } as any,
      {} as any,
      {} as any,
      {} as any,
      { query } as any,
      {} as any,
    );
    await job.scan();
    expect(where.join(' ')).toContain(
      "a.status IN ('COMPLETED','CLOSED','CANCELLED')",
    );
    expect(where.join(' ')).toContain('rb.deletedat IS NOT NULL');

    await job.addMissingTasks();
    expect(query.mock.calls[0][0]).toContain('rb.deletedat IS NOT NULL');
  });

  it('follow the same rule in the automation reminder', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const engine = new NonComplianceEngineService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { query } as any,
    );
    await engine.getOpenNcForDailyReminder();
    const sql = query.mock.calls[0][0];
    expect(sql).toContain("a.status NOT IN ('COMPLETED','CLOSED','CANCELLED')");
    expect(sql).toContain('b.deletedat IS NOT NULL');
  });
});
