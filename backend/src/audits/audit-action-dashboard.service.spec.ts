import {
  auditActions,
  AuditActionDashboardService,
} from './audit-action-dashboard.service';
const item = {
  id: 'point',
  itemLabel: 'Training',
  docType: 'TRAINING',
  isRequired: true,
  status: 'PENDING',
  files: 0,
};
describe('audit action dashboard', () => {
  it('links resubmissions and uploads to their separate audit sections', () => {
    const actions = auditActions(
      [item],
      [
        {
          id: 'doc',
          sourceTable: 'contractor_documents',
          docType: 'TRAINING',
          fileName: 'training.pdf',
          status: 'SUBMITTED',
        },
      ],
      { resubmitted: 2 },
    );
    expect(actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'CORRECTION', tab: 'corrected' }),
        expect.objectContaining({ kind: 'UPLOAD', tab: 'documents' }),
      ]),
    );
    expect(actions.some((a) => a.kind === 'MISSING')).toBe(false);
    expect(JSON.stringify(actions)).not.toContain('training.pdf');
  });
  it('counts missing required points, excluding optional and not applicable points', () => {
    const actions = auditActions(
      [
        item,
        { ...item, isRequired: false },
        { ...item, status: 'NOT_APPLICABLE' },
      ],
      [],
      {},
    );
    expect(actions.find((a) => a.kind === 'MISSING')?.text).toContain(
      '1 required',
    );
  });
  it('does not call rule-based suggestions AI-completed', () => {
    const actions = auditActions([item], [], { aiReady: 0, aiFailed: 1 });
    expect(actions.some((a) => a.kind === 'AI_FAILED')).toBe(true);
    expect(actions.some((a) => a.kind === 'AI_READY')).toBe(false);
  });
  it.each(['SUBMITTED', 'APPROVED', 'PUBLISHED'])(
    'shows report status instead of outdated document actions for %s',
    (reportStatus) => {
      expect(auditActions([item], [], { reportStatus })).toEqual([
        expect.objectContaining({ kind: 'REPORT', tab: 'submit' }),
      ]);
    },
  );
  it('keeps a held report directed to CRM remarks', () => {
    expect(auditActions([item], [], { held: true })[0].button).toBe(
      'View CRM remarks',
    );
  });
  it('does not claim missing evidence is zero before checklist initialization', () => {
    expect(auditActions([], [], {})[0].kind).toBe('CHECKLIST');
  });
  it('keeps unrelated uploads out of this checklist action count', () => {
    const actions = auditActions(
      [item],
      [
        {
          id: 'unrelated',
          sourceTable: 'contractor_documents',
          docType: 'PF_CHALLAN',
          fileName: 'pf.pdf',
          status: 'SUBMITTED',
        },
      ],
      {},
    );
    expect(actions.some((a) => a.kind === 'UPLOAD')).toBe(false);
    expect(actions.some((a) => a.kind === 'MISSING')).toBe(true);
  });
  it('keeps resubmissions visible while an issued report is fixed', () => {
    expect(
      auditActions([item], [], {
        reportStatus: 'PUBLISHED',
        resubmitted: 1,
      }).map((a) => a.kind),
    ).toEqual(['CORRECTION', 'REPORT']);
  });
  it('shows CRM returns for the current draft', () => {
    expect(
      auditActions([item], [], { reportStatus: 'DRAFT', returned: true }).some(
        (a) => a.kind === 'RETURNED',
      ),
    ).toBe(true);
  });
  it('recognizes an existing template without creating audit rows', () => {
    const actions = auditActions([], [], {
      templateCount: 45,
      templateItems: [],
    });
    expect(actions.find((a) => a.kind === 'CHECKLIST')?.text).toContain(
      'already available',
    );
    expect(JSON.stringify(actions)).not.toContain('not been prepared');
    expect(actions.some((a) => a.kind === 'REPORT')).toBe(false);
  });
  it('matches existing uploads against available template points before initialization', () => {
    const actions = auditActions(
      [],
      [
        {
          id: 'd',
          sourceTable: 'branch_documents',
          docType: 'TRAINING',
          fileName: 'training.pdf',
          status: 'SUBMITTED',
        },
      ],
      { templateCount: 1, templateItems: [item] },
    );
    expect(actions.some((a) => a.kind === 'UPLOAD')).toBe(true);
    expect(actions.some((a) => a.kind === 'MISSING')).toBe(false);
  });
  it('does not request documents for site inspection points', () => {
    const actions = auditActions(
      [{ ...item, kind: 'SITE_INSPECTION' }],
      [],
      {},
    );
    expect(actions.some((a) => a.kind === 'MISSING')).toBe(false);
    expect(actions.some((a) => a.kind === 'SITE_REVIEW')).toBe(true);
  });
  it('does not claim report readiness with unverified generated remarks', () => {
    const actions = auditActions(
      [
        {
          ...item,
          status: 'COMPLIED',
          automatedRemarks: 'Draft',
          automationReviewed: false,
        },
      ],
      [],
      {},
    );
    expect(actions.some((a) => a.kind === 'REPORT')).toBe(false);
    expect(actions.some((a) => a.kind === 'REVIEW')).toBe(true);
  });
  it('opens the previously imported Factory catalogue and preserves saved scope', () => {
    expect(
      auditActions([item], [], {
        factoryCatalogue: true,
        entryConfigured: true,
      }).find((a) => a.kind === 'STATUTORY'),
    ).toMatchObject({
      tab: 'statutory',
      button: 'Continue statutory checklist',
    });
  });
  it('requires an auditor before any query', async () => {
    const db = { query: jest.fn() };
    await expect(
      new AuditActionDashboardService(db as any, {} as any).list({
        roleCode: 'CLIENT',
      } as any),
    ).rejects.toThrow();
    expect(db.query).not.toHaveBeenCalled();
  });
  it('returns scope and direct actions without documents or writes', async () => {
    const db = {
      query: jest
        .fn()
        .mockResolvedValueOnce([
          {
            auditId: 'audit',
            scheduleId: 'schedule',
            clientId: 'client',
            branchId: 'branch',
          },
        ])
        .mockResolvedValueOnce([item])
        .mockResolvedValueOnce([{ reportStatus: 'DRAFT' }]),
    };
    const documents = {
      listDocumentsForAudit: jest
        .fn()
        .mockResolvedValue({ branchDocuments: [], contractorDocuments: [] }),
    };
    const result = await new AuditActionDashboardService(
      db as any,
      documents as any,
    ).list({ roleCode: 'AUDITOR', userId: 'auditor' } as any);
    expect(result.items[0]).toMatchObject({
      auditId: 'audit',
      scheduleId: 'schedule',
      deadlineActionable: true,
    });
    expect(db.query.mock.calls[0][1]).toEqual(['auditor']);
    for (const [sql] of db.query.mock.calls)
      expect(sql.trim()).toMatch(/^SELECT/);
    expect(JSON.stringify(result)).not.toContain('fileName');
  });
  it('propagates failed reads instead of reporting an empty queue', async () => {
    const db = { query: jest.fn().mockRejectedValue(new Error('unavailable')) };
    await expect(
      new AuditActionDashboardService(db as any, {} as any).list({
        roleCode: 'AUDITOR',
        id: 'a',
      } as any),
    ).rejects.toThrow('unavailable');
  });
});
