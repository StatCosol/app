import { AuditDocumentReviewService } from './audit-document-review.service';
import { AuditDocumentReviewEntity } from './entities/audit-document-review.entity';

describe('Audit approval reversal', () => {
  function setup(over: any = {}) {
    const audit = {
      id: 'audit',
      assigned_auditor_id: 'auditor',
      client_id: 'client',
      branch_id: 'branch',
      contractor_user_id: 'vendor',
      period_code: '2026-11',
      status: 'IN_PROGRESS',
      ...over.audit,
    };
    const doc = {
      id: 'doc',
      client_id: 'client',
      branch_id: 'branch',
      contractor_user_id: 'vendor',
      doc_month: '2026-11',
      period_year: 2026,
      period_month: 11,
      status: 'APPROVED',
      file_name: 'TEST evidence.pdf',
      ...over.doc,
    };
    const previous = {
      id: 'approved-review',
      version: 3,
      complianceMark: 'COMPLIED',
      auditorRemark: 'Original approval',
      ...over.previous,
    };
    const reviews = {
      findOne: jest.fn().mockResolvedValue(previous),
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => ({ ...x, id: 'reversal' })),
    };
    const ncs = {
      findOne: jest.fn().mockResolvedValue(over.open || null),
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => ({ ...x, id: 'nc' })),
    };
    const manager = {
      getRepository: jest.fn((entity) =>
        entity === AuditDocumentReviewEntity ? reviews : ncs,
      ),
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM users WHERE'))
          return over.noContractor || !doc.contractor_user_id
            ? []
            : [{ id: doc.contractor_user_id }];
        if (sql.includes('FROM users u'))
          return over.noRecipient ? [] : [{ id: 'client-user' }];
        if (sql.startsWith('SELECT * FROM audits')) return [audit];
        if (sql.includes('FROM audit_reports'))
          return over.report ? [over.report] : [];
        if (sql.startsWith('SELECT * FROM ')) return [doc];
        return [];
      }),
    };
    const engine = { createTaskForNc: jest.fn().mockResolvedValue(undefined) };
    const transaction = jest.fn((callback) => callback(manager));
    const service = new AuditDocumentReviewService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { transaction } as any,
      engine as any,
      {} as any,
      {} as any,
      {} as any,
    );
    const run = (
      source = 'contractor_documents',
      reason = 'Incorrect period verified',
    ) =>
      service.reverseApproval(
        { userId: 'auditor', roleCode: 'AUDITOR' } as any,
        'audit',
        'doc',
        source,
        'approved-review',
        reason,
      );
    return { run, previous, reviews, ncs, manager, engine, transaction };
  }

  it.each(['branch_documents', 'contractor_documents'])(
    'preserves approval and creates one new correction for %s',
    async (source) => {
      const h = setup();
      await expect(h.run(source)).resolves.toMatchObject({
        status: 'REJECTED',
        reviewId: 'reversal',
        ncId: 'nc',
      });
      expect(h.previous.complianceMark).toBe('COMPLIED');
      expect(h.reviews.save).toHaveBeenCalledWith(
        expect.objectContaining({
          version: 4,
          complianceMark: 'NON_COMPLIED',
          auditorRemark: expect.stringContaining('Incorrect period verified'),
        }),
      );
      expect(h.ncs.save).toHaveBeenCalledTimes(1);
      expect(h.ncs.save).toHaveBeenCalledWith(
        expect.objectContaining({
          requestedToUserId:
            source === 'branch_documents' ? 'client-user' : 'vendor',
        }),
      );
      expect(h.engine.createTaskForNc).toHaveBeenCalledWith('nc', h.manager);
      expect(
        h.manager.query.mock.calls.some(([sql]) =>
          sql.includes('UPDATE audit_resubmissions'),
        ),
      ).toBe(false);
      expect(h.manager.query.mock.calls[0][0]).toContain('FOR UPDATE');
    },
  );

  it('rejects branch reversal without a recipient before saving any decision', async () => {
    const h = setup({ noRecipient: true });
    await expect(h.run('branch_documents')).rejects.toThrow('No client user');
    expect(h.reviews.save).not.toHaveBeenCalled();
    expect(h.ncs.save).not.toHaveBeenCalled();
  });

  it.each([
    { noContractor: true },
    { audit: { contractor_user_id: null }, doc: { contractor_user_id: null } },
  ])('rejects reversal without an available contractor: %j', async (over) => {
    const h = setup(over);
    await expect(h.run()).rejects.toThrow('No active contractor user');
    expect(h.reviews.save).not.toHaveBeenCalled();
    expect(h.ncs.save).not.toHaveBeenCalled();
    expect(h.engine.createTaskForNc).not.toHaveBeenCalled();
  });

  it('only resolves active, nondeleted client recipients within the audit client', async () => {
    const h = setup();
    await h.run('branch_documents');
    expect(h.manager.query).toHaveBeenCalledWith(
      expect.stringMatching(
        /r\.code = 'CLIENT'\s+AND u\.is_active = true AND u\.deleted_at IS NULL/,
      ),
      ['client', 'branch'],
    );
  });

  it.each([
    { audit: { assigned_auditor_id: 'other' } },
    { audit: { status: 'CLOSED' } },
    { audit: { status: 'CANCELLED' } },
    { report: { status: 'PUBLISHED' } },
    { report: { status: 'APPROVED' } },
    { report: { status: 'DRAFT', held_at: 'now' } },
    { doc: { client_id: 'other' } },
    { doc: { branch_id: 'other' } },
    { doc: { contractor_user_id: 'other' } },
    { doc: { doc_month: '2026-10' } },
    { doc: { status: 'SUBMITTED' } },
    { previous: { id: 'newer-review' } },
    { previous: { complianceMark: 'NON_COMPLIED' } },
    { open: { id: 'pending-correction' } },
  ])('rejects unauthorized, stale or locked decisions: %j', async (over) => {
    const h = setup(over);
    await expect(h.run()).rejects.toThrow();
    expect(h.reviews.save).not.toHaveBeenCalled();
    expect(h.ncs.save).not.toHaveBeenCalled();
    expect(h.engine.createTaskForNc).not.toHaveBeenCalled();
  });

  it('rejects an empty reason before opening a transaction', async () => {
    const h = setup();
    await expect(h.run('contractor_documents', '')).rejects.toThrow('reason');
    expect(h.transaction).not.toHaveBeenCalled();
  });
  it('propagates task failures to roll back the transaction', async () => {
    const h = setup();
    h.engine.createTaskForNc.mockRejectedValue(new Error('task unavailable'));
    await expect(h.run()).rejects.toThrow('task unavailable');
  });
});
