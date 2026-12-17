import { AuditListingService } from './audit-listing.service';
import { actualAuditSql } from '../common/actual-records';
import { StatutoryAuditEntryService } from './statutory-audit-entry.service';

describe('Contractor audit record isolation', () => {
  function setup() {
    const qb: any = {};
    for (const name of [
      'leftJoinAndSelect',
      'leftJoin',
      'where',
      'andWhere',
      'addSelect',
      'orderBy',
      'addOrderBy',
      'skip',
      'take',
    ])
      qb[name] = jest.fn().mockReturnValue(qb);
    qb.getManyAndCount = jest.fn().mockResolvedValue([[], 0]);
    const repo = { createQueryBuilder: jest.fn(() => qb) };
    const dataSource = { query: jest.fn() };
    const service = new AuditListingService(
      repo as any,
      {} as any,
      {} as any,
      {} as any,
      dataSource as any,
    );
    const user: any = {
      userId: 'vendor',
      clientId: 'client',
      roleCode: 'CONTRACTOR',
    };
    return { qb, repo, service, user, dataSource };
  }
  it.each([undefined, 'ACTUAL', 'TEST'] as const)(
    'filters %s before pagination and counts without weakening vendor ownership',
    async (recordScope) => {
      const t = setup();
      await t.service.listForContractor(t.user, {
        recordScope,
        page: 2,
        pageSize: 10,
        year: 2099,
        branchId: 'branch',
      });
      expect(t.qb.addSelect).toHaveBeenCalledWith([
        'contractor.id',
        'contractor.name',
      ]);
      expect(t.qb.where).toHaveBeenCalledWith(
        expect.stringContaining('a.contractorUserId = :uid'),
        {
          uid: 'vendor',
          clientId: 'client',
          contractorAuditType: 'CONTRACTOR',
        },
      );
      expect(t.qb.where.mock.calls[0][0]).toContain(
        'bc.contractor_user_id = :uid',
      );
      expect(t.qb.andWhere).toHaveBeenCalledWith(
        recordScope === 'TEST'
          ? `NOT ${actualAuditSql('a')}`
          : actualAuditSql('a'),
      );
      expect(t.qb.andWhere).toHaveBeenCalledWith('a.branchId = :bid', {
        bid: 'branch',
      });
      expect(t.qb.andWhere).toHaveBeenCalledWith('a.periodYear = :yy', {
        yy: 2099,
      });
      expect(t.qb.skip).toHaveBeenCalledWith(10);
      expect(t.qb.andWhere.mock.invocationCallOrder.at(-1)).toBeLessThan(
        t.qb.getManyAndCount.mock.invocationCallOrder[0],
      );
    },
  );
  it('lists finished audits too, and leaves out only cancelled ones', async () => {
    const t = setup();
    await t.service.listForContractor(t.user, {});
    expect(t.qb.andWhere).toHaveBeenCalledWith("a.status <> 'CANCELLED'");
    expect(t.qb.orderBy).toHaveBeenCalledWith('status_rank', 'ASC');
  });
  it('shows the score and final remark only as issued with the report', async () => {
    const t = setup();
    const row = (id: string) => ({
      id,
      score: '41.00',
      finalRemark: 'Draft',
      notes: 'INTERNAL auditor remark',
    });
    t.qb.getManyAndCount.mockResolvedValue([
      ['waiting', 'issued', 'revising', 'empty', 'unknown'].map(row),
      5,
    ]);
    t.dataSource.query.mockResolvedValue([
      { id: 'waiting', score: null, published: false, issued: false },
      { id: 'issued', score: '80.00', published: true, issued: true },
      { id: 'revising', score: '70.00', published: false, issued: true },
      { id: 'empty', score: null, published: true, issued: true },
    ]);
    const { data, total } = await t.service.listForContractor(t.user, {});
    expect(total).toBe(5);
    // The auditor's status notes never reach the contractor.
    const shown = (
      id: string,
      score: string | null,
      remark: string | null,
      reportIssued: boolean,
    ) => ({ id, score, finalRemark: remark, reportIssued });
    expect(data).toEqual([
      shown('waiting', null, null, false),
      shown('issued', '80.00', 'Draft', true),
      shown('revising', '70.00', null, true),
      shown('empty', null, 'Draft', true),
      shown('unknown', null, null, false),
    ]);
  });
  it('rejects invalid scopes before reading audits', async () => {
    const t = setup();
    await expect(
      t.service.listForContractor(t.user, { recordScope: 'ALL' } as any),
    ).rejects.toThrow('Invalid audit record scope');
    expect(t.repo.createQueryBuilder).not.toHaveBeenCalled();
  });
  it('rejects other roles even with Test scope', async () => {
    const t = setup();
    await expect(
      t.service.listForContractor(
        { ...t.user, roleCode: 'CLIENT' },
        { recordScope: 'TEST' },
      ),
    ).rejects.toThrow();
    expect(t.repo.createQueryBuilder).not.toHaveBeenCalled();
  });
  it('also excludes synthetic assignments from the vendor Audit Documents selector', async () => {
    const qb: any = {};
    for (const name of [
      'innerJoin',
      'leftJoinAndSelect',
      'where',
      'andWhere',
      'orderBy',
    ])
      qb[name] = jest.fn().mockReturnValue(qb);
    qb.getMany = jest.fn().mockResolvedValue([]);
    const service = new StatutoryAuditEntryService(
      { getRepository: () => ({ createQueryBuilder: () => qb }) } as any,
      {} as any,
    );
    await service.auditeeAssignments({
      userId: 'vendor',
      roleCode: 'CONTRACTOR',
    } as any);
    expect(qb.where).toHaveBeenCalledWith('a.contractorUserId=:uid', {
      uid: 'vendor',
    });
    expect(qb.andWhere).toHaveBeenCalledWith(actualAuditSql('a'));
    expect(qb.innerJoin).toHaveBeenCalledWith(
      'audit_entry_sessions',
      's',
      's.audit_id=a.id',
    );
  });
});
