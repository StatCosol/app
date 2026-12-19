import { AuditDocumentReviewService } from './audit-document-review.service';
import { Logger } from '@nestjs/common';

describe('Audit document review scope and remarks', () => {
  const audit = {
    id: 'audit',
    assignedAuditorId: 'auditor',
    clientId: 'client',
    branchId: 'branch',
    contractorUserId: 'contractor',
    periodCode: '2026-08',
    periodYear: 2026,
    auditType: 'CONTRACTOR',
    status: 'IN_PROGRESS',
  };
  const user = { userId: 'auditor', roleCode: 'AUDITOR' } as any;
  function setup(reviews: any[] = []) {
    const repo = { findOne: jest.fn().mockResolvedValue({ ...audit }) };
    const query = jest.fn().mockImplementation(async (sql: string) => {
      if (sql.includes('FROM branch_documents bd'))
        return [
          {
            id: 'branch-doc',
            sourceTable: 'branch_documents',
            status: 'APPROVED',
            reviewNotes: 'Upstream remark',
          },
        ];
      if (sql.includes('FROM contractor_documents cd'))
        return [
          {
            id: 'vendor-doc',
            sourceTable: 'contractor_documents',
            status: 'APPROVED',
            reviewNotes: 'Another audit remark',
          },
        ];
      return [];
    });
    const reviewRepo = {
      find: jest.fn().mockResolvedValue(reviews),
      save: jest.fn(),
    };
    const checklistRepo = {
      find: jest.fn().mockResolvedValue([]),
      save: jest.fn(),
    };
    const service = new AuditDocumentReviewService(
      repo as any,
      {} as any,
      checklistRepo as any,
      reviewRepo as any,
      {} as any,
      { query } as any,
      {} as any,
      { getForAuditor: jest.fn().mockResolvedValue(audit) } as any,
      {} as any,
      {} as any,
    );
    return { service, repo, query, reviewRepo, checklistRepo };
  }
  it('logs notification failure without leaking sensitive error details or failing the saved review', async () => {
    const h = setup();
    h.query.mockRejectedValue(new Error('private recipient and SQL details'));
    const warning = jest.spyOn(Logger, 'warn').mockImplementation(() => {});
    try {
      await expect(
        (h.service as any).notifyAuditRejection(
          audit,
          'Sensitive document',
          'Private remarks',
        ),
      ).resolves.toBeUndefined();
      expect(warning).toHaveBeenCalledWith(
        {
          event: 'AUDIT_DOCUMENT_FOLLOW_UP_FAILED',
          auditId: 'audit',
          operation: 'Rejection notification',
        },
        AuditDocumentReviewService.name,
      );
      expect(JSON.stringify(warning.mock.calls)).not.toMatch(
        /private|Sensitive/i,
      );
    } finally {
      warning.mockRestore();
    }
  });
  it('uses the client branch table to resolve the rejection notification', async () => {
    const h = setup();
    h.query
      .mockResolvedValueOnce([
        { email: 'sample@example.invalid', branch_name: 'Sample branch' },
      ])
      .mockResolvedValue([]);
    const sendAuditRejection = jest.fn();
    (h.service as any).rejectionMail = { sendAuditRejection };
    await (h.service as any).notifyAuditRejection(
      audit,
      'Sample document',
      'Sample remark',
    );
    expect(h.query.mock.calls[0][0]).toContain('LEFT JOIN client_branches');
    expect(sendAuditRejection).toHaveBeenCalledWith(
      expect.objectContaining({ branchName: 'Sample branch' }),
    );
  });
  it.each([
    [{ ...audit, notes: 'TEST ONLY isolated audit' }, 'PF Challan'],
    [audit, 'TEST ONLY synthetic correction'],
  ])(
    'suppresses test rejection emails before recipient lookup',
    async (testAudit, documentName) => {
      const h = setup();
      const sendAuditRejection = jest.fn();
      (h.service as any).rejectionMail = { sendAuditRejection };
      await (h.service as any).notifyAuditRejection(
        testAudit,
        documentName,
        'Correction required',
      );
      expect(h.query).not.toHaveBeenCalled();
      expect(sendAuditRejection).not.toHaveBeenCalled();
    },
  );
  it('stores linked document suggestions separately from manual checkpoint remarks', async () => {
    const { service, query, checklistRepo } = setup();
    query.mockResolvedValue([{ docType: 'PF_CHALLAN', fileName: 'pf.pdf' }]);
    const item = {
      itemLabel: 'PF Challan',
      docType: 'PF_CHALLAN',
      status: 'PENDING',
      remarks: 'My saved observation',
      automatedRemarks: 'Old suggestion',
      automationReviewed: true,
    };
    checklistRepo.find.mockResolvedValue([item]);
    await (service as any).autoLinkChecklistItem(
      'audit',
      'doc',
      'contractor_documents',
      'COMPLIED',
      'New document remark',
      'auditor',
    );
    expect(checklistRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        remarks: 'My saved observation',
        automatedRemarks: 'New document remark',
        automationReviewed: false,
      }),
    );
  });
  it('restores this audit remark and requires review of upstream-approved uploads', async () => {
    const { service, query } = setup([
      {
        documentId: 'vendor-doc',
        sourceTable: 'contractor_documents',
        complianceMark: 'NON_COMPLIED',
        auditorRemark: 'Verified amount mismatch',
        reviewedBy: 'auditor',
      },
    ]);
    const documents = await service.listDocumentsForAudit(user, 'audit');
    expect(documents.contractorDocuments[0].reviewNotes).toBe(
      'Verified amount mismatch',
    );
    expect(documents.contractorDocuments[0].status).toBe('REJECTED');
    expect(documents.branchDocuments[0].status).toBe('SUBMITTED');
    expect(documents.branchDocuments[0].reviewNotes).toBe('');
    const contractorQuery = query.mock.calls.find(([sql]) =>
      sql.includes('FROM contractor_documents cd'),
    );
    expect(contractorQuery?.[1]).toEqual([
      'client',
      'contractor',
      'branch',
      'audit',
      '2026-08',
    ]);
  });
  it('rejects documents outside the loaded branch/contractor/period before writes', async () => {
    const { service, query, reviewRepo } = setup();
    await expect(
      service.reviewDocumentForAudit(
        user,
        'audit',
        'foreign-doc',
        'COMPLIED',
        'Checked',
        'contractor_documents',
      ),
    ).rejects.toThrow('not in this audit');
    expect(query.mock.calls.some(([sql]) => sql.includes('UPDATE'))).toBe(
      false,
    );
    expect(reviewRepo.save).not.toHaveBeenCalled();
  });
  it.each(['COMPLIED', 'NON_COMPLIED'] as const)(
    'blocks %s while the report is held or has left draft',
    async (decision) => {
      for (const report of [
        { status: 'DRAFT', held_at: '2026-12-07' },
        { status: 'SUBMITTED' },
        { status: 'APPROVED' },
        { status: 'PUBLISHED' },
      ]) {
        const h = setup();
        h.query.mockResolvedValueOnce([report]);
        const list = jest.spyOn(h.service, 'listDocumentsForAudit');
        await expect(
          h.service.reviewDocumentForAudit(
            user,
            'audit',
            'vendor-doc',
            decision,
            'Checked evidence',
            'contractor_documents',
          ),
        ).rejects.toThrow('Start a new draft revision');
        expect(list).not.toHaveBeenCalled();
        expect(h.query).toHaveBeenCalledTimes(1);
        expect(h.reviewRepo.save).not.toHaveBeenCalled();
        expect(h.checklistRepo.save).not.toHaveBeenCalled();
      }
    },
  );

  it('keeps closed audits read-only and rejects invalid document sources', async () => {
    const { service, repo, query } = setup();
    repo.findOne.mockResolvedValueOnce({ ...audit, status: 'CLOSED' });
    await expect(
      service.reviewDocumentForAudit(user, 'audit', 'vendor-doc', 'COMPLIED'),
    ).rejects.toThrow('read-only');
    await expect(
      service.reviewDocumentForAudit(
        user,
        'audit',
        'vendor-doc',
        'COMPLIED',
        'Checked',
        'other_table',
      ),
    ).rejects.toThrow('Invalid document source');
    expect(query).not.toHaveBeenCalled();
  });
  it('links a rejected document observation to its checklist point and keeps one per point', async () => {
    const observationRepo = {
      create: jest.fn((o) => o),
      save: jest.fn(async (o) => o),
    };
    let point: any[] = [{ id: 'point-a' }];
    let existing: any[] = [];
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('FROM branch_documents'))
        return [{ docType: 'PF', fileName: 'pf.pdf', category: null }];
      if (sql.includes('FROM audit_checklist_items')) return point;
      if (sql.includes('FROM audit_observations')) return existing;
      return [];
    });
    const service: any = new AuditDocumentReviewService(
      {} as any,
      observationRepo as any,
      {} as any,
      {} as any,
      {} as any,
      { query } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    const run = () =>
      service.autoCreateObservationFromRejection(
        'audit-a',
        'doc-a',
        'branch_documents',
        'Challan missing',
        'auditor-a',
        { auditType: 'PAYROLL' },
      );
    await run();
    expect(observationRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        checklistItemId: 'point-a',
        observation: 'PF found Non-Compliant. Challan missing',
      }),
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('checklist_item_id = $2'),
      ['audit-a', 'point-a'],
    );

    // The point already has an observation: nothing more is created.
    existing = [{ id: 'observation-a' }];
    await run();
    expect(observationRepo.save).toHaveBeenCalledTimes(1);

    // No matched point: only this document type's own generated text counts,
    // not the type appearing somewhere inside another observation.
    point = [];
    existing = [];
    await run();
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('left(observation, length($2)) = $2'),
      ['audit-a', 'PF found Non-Compliant.'],
    );
    expect(observationRepo.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ checklistItemId: null, sequenceNumber: 1 }),
    );
  });
});
