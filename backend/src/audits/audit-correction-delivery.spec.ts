import {
  actualAuditSql,
  actualAuditNcDocumentSql,
} from '../common/actual-records';
import { branchCorrectionRecipient } from './audit-correction-recipient';
import { AuditNcService } from './audit-nc.service';
import { AuditNcEscalationJob } from './jobs/audit-nc-escalation.job';
import { StatutoryAuditEntryService } from './statutory-audit-entry.service';

describe('Corrections reach the branch that has to make them', () => {
  const branchUser = {
    userId: 'branch-user',
    roleCode: 'CLIENT',
    clientId: 'client',
  } as any;

  it('asks only for client users, the mapped branch first, and never a contractor', async () => {
    const query = jest.fn(async (_sql: string, _params?: any[]) => [
      { id: 'branch-user' },
    ]);
    await expect(
      branchCorrectionRecipient({ query }, 'client', 'branch'),
    ).resolves.toBe('branch-user');
    const [sql, params] = query.mock.calls[0];
    expect(params).toEqual(['client', 'branch']);
    expect(sql).toContain("r.code = 'CLIENT'");
    expect(sql).toContain('ub.branch_id = $2');
    expect(sql).toContain('NOT EXISTS (SELECT 1 FROM user_branches');
  });

  describe('branch correction page', () => {
    const sent = new Date('2026-12-01T10:00:00Z');
    const list = (audit: any, ncs: any[]) =>
      Object.assign(Object.create(AuditNcService.prototype), {
        repo: {
          findOne: async () => ({ id: 'audit', clientId: 'client', ...audit }),
        },
        ncRepo: { find: async () => ncs },
        dataSource: { query: async () => [{}] },
      }).listNcsForVendor(branchUser, 'audit');

    it('lists a finding sent by the statutory checklist without a preliminary publication', async () => {
      const page = await list({ preliminaryPublishedAt: null }, [
        { id: 'nc', status: 'NC_RAISED', publishedAt: sent },
        { id: 'draft', status: 'NC_RAISED', publishedAt: null },
      ]);
      expect(page.publishedAt).toEqual(sent);
      expect(page.items.map((n: any) => n.id)).toEqual(['nc']);
    });

    it('still hides findings nobody has sent', async () => {
      const page = await list({ preliminaryPublishedAt: null }, [
        { id: 'draft', status: 'NC_RAISED', publishedAt: null },
      ]);
      expect(page).toMatchObject({ publishedAt: null, items: [] });
    });
  });

  describe('who may upload the correction', () => {
    const upload = (nc: any, mapped: string[], user = branchUser) =>
      Object.assign(Object.create(AuditNcService.prototype), {
        dataSource: {
          transaction: async (fn: any) =>
            fn({
              query: async () => mapped.map((branchId) => ({ branchId })),
            }),
        },
        lockNcForUpdate: async () => ({
          nc: { status: 'NC_RAISED', ...nc },
          audit: {
            clientId: 'client',
            branchId: 'branch',
            status: 'CORRECTION_PENDING',
          },
        }),
      }).uploadCorrectedFile(user, 'nc', {});
    const addressed = {
      requestedToUserId: 'someone-else',
      requestedToRole: 'CLIENT',
    };

    it('lets another user of the same branch answer', async () => {
      // Past the ownership check, the missing file is what is refused.
      await expect(upload(addressed, ['branch'])).rejects.toThrow(
        'A corrected file is required',
      );
    });

    it.each([
      ['a user of another branch', addressed, ['other'], branchUser],
      [
        'a user of another company',
        addressed,
        ['branch'],
        { ...branchUser, clientId: 'other' },
      ],
      [
        'a branch user on a contractor correction',
        { ...addressed, requestedToRole: 'CONTRACTOR' },
        ['branch'],
        branchUser,
      ],
    ])('refuses %s', async (_who, nc, mapped, user) => {
      await expect(upload(nc, mapped, user)).rejects.toThrow('Not your NC');
    });
  });

  describe('artifact brief', () => {
    const save = (rows: any[]) => {
      const em = { query: jest.fn(async (_sql: string) => rows) };
      const service = Object.assign(
        Object.create(StatutoryAuditEntryService.prototype),
        {
          ds: { transaction: (fn: any) => fn(em) },
          editable: async () => ({}),
        },
      );
      return {
        em,
        run: () => service.saveArtifactBrief({}, 'a', 'i', ' tag '),
      };
    };
    it("returns the saved row from a SELECT, not TypeORM's [rows, count]", async () => {
      const h = save([{ item_id: 'i', artifact_brief: 'tag' }]);
      await expect(h.run()).resolves.toEqual({
        item_id: 'i',
        artifact_brief: 'tag',
      });
      expect(h.em.query.mock.calls[0][0]).toMatch(/^WITH changed AS \(UPDATE/);
    });
    it('is refused when the point has no artifact', async () => {
      await expect(save([]).run()).rejects.toThrow('Upload an onsite artifact');
    });
  });

  function backfill() {
    const manager = { query: jest.fn().mockResolvedValue([{ id: 'found' }]) };
    const createTaskForNc = jest.fn();
    const query = jest
      .fn()
      .mockResolvedValue([{ id: 'nc-1', audit_id: 'audit' }]);
    const job = Object.assign(Object.create(AuditNcEscalationJob.prototype), {
      logger: { warn: jest.fn() },
      ncEngine: { createTaskForNc },
      dataSource: { query, transaction: (fn: any) => fn(manager) },
    });
    return { job, query, manager, createTaskForNc };
  }

  it('filters synthetic audits and documents before the batch limit and on recheck', async () => {
    const { job, query, manager, createTaskForNc } = backfill();
    await expect(job.addMissingTasks()).resolves.toBe(1);
    const batch = query.mock.calls[0][0];
    expect(batch).toContain('LIMIT 500');
    for (const sql of [
      batch.split('LIMIT 500')[0],
      manager.query.mock.calls[2][0],
    ]) {
      expect(sql).toContain(actualAuditSql('a'));
      expect(sql).toContain(actualAuditNcDocumentSql('nc'));
      expect(sql).toContain("nc.status IN ('NC_RAISED','AWAITING_REUPLOAD')");
      expect(sql).toContain('NOT EXISTS');
      expect(sql).toContain('nc.published_at IS NOT NULL');
    }
    expect(createTaskForNc).toHaveBeenCalledWith('nc-1', manager);
  });

  it('locks audit then finding and skips a correction that is no longer eligible', async () => {
    const { job, manager, createTaskForNc } = backfill();
    manager.query
      .mockResolvedValueOnce([{ id: 'audit' }])
      .mockResolvedValueOnce([{ id: 'nc-1' }])
      .mockResolvedValueOnce([]);
    await expect(job.addMissingTasks()).resolves.toBe(0);
    expect(manager.query.mock.calls).toEqual([
      [expect.stringMatching(/FROM audits .*FOR UPDATE/), ['audit']],
      [
        expect.stringMatching(/FROM audit_non_compliances .*FOR UPDATE/),
        ['nc-1', 'audit'],
      ],
      [
        expect.stringContaining('nc.id = $1 AND nc.audit_id = $2'),
        ['nc-1', 'audit'],
      ],
    ]);
    expect(createTaskForNc).not.toHaveBeenCalled();
  });

  it('continues after one transaction fails and counts only successful additions', async () => {
    const { job, query, manager, createTaskForNc } = backfill();
    query.mockResolvedValue([
      { id: 'nc-1', audit_id: 'audit' },
      { id: 'nc-2', audit_id: 'audit' },
    ]);
    createTaskForNc.mockRejectedValueOnce(new Error('one bad row'));
    await expect(job.addMissingTasks()).resolves.toBe(1);
    expect(createTaskForNc).toHaveBeenLastCalledWith('nc-2', manager);
  });
});
