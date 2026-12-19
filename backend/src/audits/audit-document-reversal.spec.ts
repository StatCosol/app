import { Logger } from '@nestjs/common';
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
    const observations = {
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => {
        if (over.observationRefused) throw new Error('read-only');
        return x;
      }),
    };
    // Outside the transaction: the reads behind the generated observation.
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('FROM contractor_documents WHERE id'))
        return [{ docType: 'PF_CHALLAN', fileName: 'pf.pdf' }];
      if (sql.includes('FROM branch_documents WHERE id'))
        return [{ docType: 'PF_CHALLAN', fileName: 'pf.pdf' }];
      if (sql.startsWith('SELECT id FROM audit_observations'))
        return over.observed ? [{ id: 'earlier' }] : [];
      return [];
    });
    const engine = { createTaskForNc: jest.fn().mockResolvedValue(undefined) };
    const transaction = jest.fn((callback) => callback(manager));
    const service = new AuditDocumentReviewService(
      {} as any,
      observations as any,
      {} as any,
      {} as any,
      {} as any,
      { transaction, query } as any,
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
    const statuses = () =>
      manager.query.mock.calls
        .map(([sql]) => sql)
        .filter((sql) => sql.startsWith('UPDATE audits SET status'));
    return {
      run,
      previous,
      reviews,
      ncs,
      manager,
      engine,
      transaction,
      observations,
      statuses,
    };
  }

  it.each(['PLANNED', 'IN_PROGRESS'])(
    'keeps a %s audit in fieldwork and shows the correction at once',
    async (status) => {
      const h = setup({ audit: { status } });
      await h.run();
      expect(h.statuses()).toEqual([]);
      expect(h.ncs.save).toHaveBeenCalledWith(
        expect.objectContaining({ publishedAt: expect.any(Date) }),
      );
    },
  );

  it.each([
    { status: 'CORRECTION_PENDING' },
    { status: 'REVERIFICATION_PENDING' },
    { status: 'IN_PROGRESS', submitted_at: new Date() },
  ])('asks for correction on an audit already submitted: %j', async (audit) => {
    const h = setup({ audit });
    await h.run();
    expect(h.statuses()).toHaveLength(1);
    expect(h.statuses()[0]).toContain("'CORRECTION_PENDING'");
    expect(h.ncs.save).toHaveBeenCalledWith(
      expect.objectContaining({ publishedAt: expect.any(Date) }),
    );
  });

  it('publishes only its own correction, and none that raises no task', async () => {
    const h = setup();
    await h.run();
    expect(
      h.manager.query.mock.calls.some(([sql]) =>
        sql.includes('audit_non_compliances'),
      ),
    ).toBe(false);
    const test = setup({ audit: { notes: 'TEST ONLY isolated audit' } });
    await test.run();
    expect(test.ncs.save).toHaveBeenCalledWith(
      expect.objectContaining({ publishedAt: null }),
    );
  });

  it('leaves the same observation as a plain rejection, once', async () => {
    const h = setup({ audit: { audit_type: 'CONTRACTOR' } });
    await h.run();
    expect(h.observations.save).toHaveBeenCalledTimes(1);
    expect(h.observations.save).toHaveBeenCalledWith(
      expect.objectContaining({
        auditId: 'audit',
        observation:
          'PF_CHALLAN found Non-Compliant. Incorrect period verified',
        complianceRequirements: 'CLRA Act, 1970',
        recordedByUserId: 'auditor',
      }),
    );
    const again = setup({ observed: true });
    await again.run();
    expect(again.observations.save).not.toHaveBeenCalled();
  });

  it('stands even when the database refuses the observation', async () => {
    const warning = jest.spyOn(Logger, 'warn').mockImplementation(() => {});
    try {
      const h = setup({ observationRefused: true });
      await expect(h.run()).resolves.toMatchObject({ status: 'REJECTED' });
      expect(warning).toHaveBeenCalledTimes(1);
    } finally {
      warning.mockRestore();
    }
  });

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
