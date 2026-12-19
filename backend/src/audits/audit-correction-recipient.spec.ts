import { AuditDocumentReviewService } from './audit-document-review.service';

describe('Audit correction recipient routing', () => {
  function setup(
    source = 'contractor_documents',
    owner: string | null = 'document-owner',
    recipient = true,
  ) {
    const audit = {
      id: 'audit',
      clientId: 'client',
      branchId: 'branch',
      contractorUserId: null,
      assignedAuditorId: 'auditor',
      status: 'IN_PROGRESS',
    };
    const doc = {
      id: 'doc',
      client_id: 'client',
      branch_id: 'branch',
      contractor_user_id: owner,
    };
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('FROM audit_reports'))
        return [{ status: 'DRAFT', held_at: null }];
      if (sql.includes('FROM users'))
        return recipient ? [{ id: 'client-user' }] : [];
      if (/SELECT (audit_id, )?client_id/.test(sql)) return [doc];
      if (sql.includes(' AS name')) return [{ name: 'Evidence.pdf' }];
      return [];
    });
    const ncRepo = {
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => ({ ...x, id: 'nc' })),
    };
    const reviews = {
      findOne: jest.fn(async () => null),
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => ({ ...x, id: 'review' })),
    };
    const service = new AuditDocumentReviewService(
      { findOne: jest.fn(async () => audit) } as any,
      {} as any,
      {} as any,
      reviews as any,
      ncRepo as any,
      { query } as any,
      { createTaskForNc: jest.fn() } as any,
      {} as any,
      {} as any,
      {} as any,
    );
    jest.spyOn(service, 'listDocumentsForAudit').mockResolvedValue({
      branchDocuments:
        source === 'branch_documents'
          ? [{ id: 'doc', status: 'SUBMITTED' }]
          : [],
      contractorDocuments:
        source === 'contractor_documents'
          ? [{ id: 'doc', status: 'SUBMITTED' }]
          : [],
    } as any);
    const internal = service as any;
    internal.autoLinkChecklistItem = jest.fn();
    internal.autoCreateObservationFromRejection = jest.fn();
    internal.notifyAuditRejection = jest.fn();
    const run = () =>
      service.reviewDocumentForAudit(
        { userId: 'auditor', roleCode: 'AUDITOR' } as any,
        'audit',
        'doc',
        'NON_COMPLIED',
        'Correct this evidence',
        source,
      );
    return { run, query, ncRepo, reviews, internal, audit };
  }

  it('routes a contractor correction from a factory audit to the document owner', async () => {
    const h = setup();
    await h.run();
    expect(h.ncRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        requestedToRole: 'CONTRACTOR',
        requestedToUserId: 'document-owner',
      }),
    );
    expect(h.internal.notifyAuditRejection).toHaveBeenCalledWith(
      h.audit,
      'Evidence.pdf',
      'Correct this evidence',
      'document-owner',
    );
  });

  it('does not save a rejection when its contractor document has no owner', async () => {
    const h = setup('contractor_documents', null);
    await expect(h.run()).rejects.toThrow('No contractor user');
    expect(h.query.mock.calls.some(([sql]) => sql.includes('UPDATE'))).toBe(
      false,
    );
    expect(h.reviews.save).not.toHaveBeenCalled();
    expect(h.ncRepo.save).not.toHaveBeenCalled();
  });

  it('rejects a contractor correction when the owner account is unavailable', async () => {
    const h = setup('contractor_documents', 'document-owner', false);
    await expect(h.run()).rejects.toThrow('No active contractor user');
    expect(h.query).toHaveBeenCalledWith(
      expect.stringContaining('is_active=true AND deleted_at IS NULL'),
      ['document-owner'],
    );
    expect(h.query.mock.calls.some(([sql]) => sql.includes('UPDATE'))).toBe(
      false,
    );
    expect(h.reviews.save).not.toHaveBeenCalled();
    expect(h.ncRepo.save).not.toHaveBeenCalled();
  });

  it('routes branch corrections to a client user without notifying an unrelated contractor', async () => {
    const h = setup('branch_documents');
    await h.run();
    expect(h.ncRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        requestedToRole: 'CLIENT',
        requestedToUserId: 'client-user',
      }),
    );
    expect(h.internal.notifyAuditRejection).toHaveBeenCalledWith(
      h.audit,
      'Evidence.pdf',
      'Correct this evidence',
      null,
    );
  });

  it('does not save a branch rejection without a correction recipient', async () => {
    const h = setup('branch_documents', null, false);
    await expect(h.run()).rejects.toThrow('No client user');
    expect(h.query.mock.calls.some(([sql]) => sql.includes('UPDATE'))).toBe(
      false,
    );
    expect(h.reviews.save).not.toHaveBeenCalled();
    expect(h.ncRepo.save).not.toHaveBeenCalled();
  });
});
