import {
  auditActions,
  auditRank,
  categoryLabel,
  statutoryPending,
  AuditActionDashboardService,
} from './audit-action-dashboard.service';
import { evidenceSourceToken } from './statutory-draft-source';
import { ENTRY_CATEGORIES } from './statutory-audit-entry.catalogue';
const item = {
  id: 'point',
  itemLabel: 'Training',
  docType: 'TRAINING',
  isRequired: true,
  status: 'PENDING',
  files: 0,
};
// A submitted audit with no checklist rows used to read "Audit not started".
it('does not ask the auditor to start or scope an audit that is already submitted', () => {
  const facts = {
    templateCount: 45,
    factoryCatalogue: true,
    entryConfigured: false,
  };
  const kinds = (f: any) => auditActions([], [], f).map((a: any) => a.kind);
  expect(kinds({ ...facts, auditStatus: 'PLANNED' })).toEqual(
    expect.arrayContaining(['CHECKLIST', 'STATUTORY']),
  );
  expect(kinds({ ...facts, auditStatus: 'IN_PROGRESS' })).toEqual(
    expect.arrayContaining(['CHECKLIST', 'STATUTORY']),
  );
  for (const auditStatus of ['SUBMITTED', 'COMPLETED', 'CORRECTION_PENDING']) {
    expect(kinds({ ...facts, auditStatus })).not.toContain('CHECKLIST');
    expect(kinds({ ...facts, auditStatus })).not.toContain('STATUTORY');
  }
});

describe('audit action dashboard', () => {
  it('lists files uploaded for statutory points, and never calls a started checklist unstarted', () => {
    const facts = {
      templateCount: 45,
      factoryCatalogue: true,
      entryConfigured: true,
      auditStatus: 'IN_PROGRESS',
      entryUploads: 2,
    };
    expect(auditActions([], [], facts)).toEqual([
      expect.objectContaining({
        kind: 'UPLOAD',
        tab: 'statutory',
        text: expect.stringContaining('2 document(s)'),
      }),
    ]);
    // After submission the checklist is locked: corrections have their own line.
    expect(
      auditActions([], [], { ...facts, auditStatus: 'CORRECTION_PENDING' }).map(
        (a) => a.kind,
      ),
    ).not.toContain('UPLOAD');
  });
  it('asks for the report once fieldwork is submitted, until it is sent', () => {
    const facts = { templateCount: 1, auditStatus: 'SUBMITTED' };
    const buttons = (f: any, items: any[] = []) =>
      auditActions(items, [], f).map((a) => a.button);
    const decided = [{ ...item, status: 'COMPLIED', files: 1 }];
    for (const reportStatus of [null, 'DRAFT'])
      for (const items of [[], decided])
        expect(buttons({ ...facts, reportStatus }, items)).toEqual([
          'Prepare report',
        ]);
    expect(buttons({ ...facts, reportStatus: 'SUBMITTED' })).toEqual([
      'View report status',
    ]);
    expect(
      buttons({ ...facts, reportStatus: 'DRAFT', returned: true }),
    ).toEqual(['Correct report']);
  });
  it('names uploads that match no point but still hold back submission', () => {
    const doc: any = {
      id: 'stray',
      sourceTable: 'branch_documents',
      title: 'Canteen menu',
      status: 'SUBMITTED',
    };
    const decided = [{ ...item, status: 'COMPLIED', files: 1 }];
    const facts = { templateCount: 1, auditStatus: 'IN_PROGRESS' };
    const open = auditActions(decided, [doc], facts);
    expect(open).toContainEqual(
      expect.objectContaining({ kind: 'REVIEW', tab: 'documents' }),
    );
    expect(open.some((a) => a.kind === 'REPORT')).toBe(false);
    expect(
      auditActions(decided, [{ ...doc, status: 'APPROVED' }], facts).map(
        (a) => a.kind,
      ),
    ).toEqual(['REPORT']);
  });
  describe('a checklist audit whose corrections are all verified', () => {
    const facts = {
      templateCount: 45,
      factoryCatalogue: true,
      entryConfigured: true,
      entrySubmitted: true,
      auditStatus: 'IN_PROGRESS',
    };
    const lines = (f: any) =>
      auditActions([], [], f).map((a: any) => [a.kind, a.button, a.tab]);
    it('asks for the final submit, not for the audit to be started', () => {
      expect(lines(facts)).toEqual([['REPORT', 'Finish audit', 'submit']]);
    });
    it('still asks when the report was sent to CRM first', () => {
      expect(lines({ ...facts, reportStatus: 'SUBMITTED' })).toEqual([
        ['REPORT', 'Finish audit', 'submit'],
        ['REPORT', 'View report status', 'submit'],
      ]);
    });
    it.each([
      ['a correction still awaits upload', { waiting: 1 }],
      ['a corrected file awaits verification', { resubmitted: 1 }],
      ['the checklist is not submitted yet', { entrySubmitted: false }],
      ['the audit is in correction', { auditStatus: 'CORRECTION_PENDING' }],
      ['the audit is submitted', { auditStatus: 'SUBMITTED' }],
    ])('does not ask while %s', (_label, change) => {
      expect(
        lines({ ...facts, ...change }).map(([, button]) => button),
      ).not.toContain('Finish audit');
    });
  });
  it('puts a CRM query on a statutory point first, even after the report is submitted', () => {
    const actions = auditActions([item], [], {
      crmQueries: 2,
      reportStatus: 'SUBMITTED',
      auditStatus: 'SUBMITTED',
    });
    expect(actions.map((a) => a.kind)).toEqual(['CRM_QUERY', 'REPORT']);
    expect(actions[0]).toEqual(
      expect.objectContaining({
        tab: 'crm-queries',
        button: 'Answer CRM queries',
        text: expect.stringContaining('2 statutory points'),
      }),
    );
    expect(auditRank(actions)).toBe(0);
    expect(
      auditActions([item], [], { crmQueries: 1, held: true })[0].text,
    ).toContain('1 statutory point.');
    expect(
      auditActions([item], [], {
        crmQueries: 0,
        reportStatus: 'SUBMITTED',
      }).map((a) => a.kind),
    ).toEqual(['REPORT']);
  });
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
  it.each(['SUBMITTED', 'APPROVED', 'PUBLISHED'])(
    'says that an internal report (%s) does not reach the client',
    (reportStatus) => {
      const text = (reportVersion?: string) =>
        auditActions([], [], { reportStatus, reportVersion })[0].text;
      expect(text('INTERNAL')).toContain(
        'internal version: the client will not receive it',
      );
      expect(text('CLIENT')).not.toContain('internal version');
      // Facts read before the version was added say nothing either way.
      expect(text()).not.toContain('internal version');
    },
  );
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
  it('names the statutory parts that still have unanswered points', () => {
    expect(
      auditActions([item], [], {
        factoryCatalogue: true,
        entryConfigured: true,
        statutoryPending: [
          { name: 'Telangana Factory Part B', pending: 12 },
          { name: 'Environment', pending: 3 },
          { name: 'PESO', pending: 1 },
          { name: 'FSSAI', pending: 4 },
        ],
      }).find((a) => a.kind === 'STATUTORY'),
    ).toEqual({
      kind: 'STATUTORY',
      text: 'Statutory checklist pending: 20 point(s) awaiting review in Telangana Factory Part B (12), Environment (3), PESO (1) and 1 more.',
      tab: 'statutory',
      button: 'Continue statutory checklist',
    });
  });
  it('does not list an untouched older point once the statutory checklist is in use', () => {
    const kinds = (facts: any, rows: any[] = [item]) =>
      auditActions(rows, [], facts).map((a) => a.kind);
    const statutory = {
      factoryCatalogue: true,
      entryConfigured: true,
      statutoryPending: [{ name: 'Environment', pending: 3 }],
    };
    expect(kinds({})).toEqual(expect.arrayContaining(['REVIEW', 'MISSING']));
    expect(kinds(statutory)).toEqual(['STATUTORY']);
    // Evidence attached to an older point still needs the auditor.
    expect(
      kinds(statutory, [{ ...item, status: 'UPLOADED', files: 1 }]),
    ).toEqual(expect.arrayContaining(['REVIEW', 'STATUTORY']));
  });
  it('sends statutory AI drafts and failures to the statutory checklist', () => {
    const actions = auditActions([], [], {
      factoryCatalogue: true,
      entryConfigured: true,
      statutoryPending: [{ name: 'Environment', pending: 3 }],
      entryAiReady: 2,
      entryAiFailed: 1,
    });
    expect(actions.find((a) => a.kind === 'AI_READY')).toMatchObject({
      tab: 'statutory',
      text: expect.stringContaining('2 AI draft(s)'),
    });
    expect(actions.find((a) => a.kind === 'AI_FAILED')).toMatchObject({
      tab: 'statutory',
      button: 'Review AI failures',
    });
  });
  it('says nothing about a statutory checklist that is fully answered', () => {
    expect(
      auditActions([item], [], {
        factoryCatalogue: true,
        entryConfigured: true,
        statutoryPending: [],
      }).some((a) => a.kind === 'STATUTORY'),
    ).toBe(false);
  });
  it('asks for the statutory scope only while none is selected', () => {
    expect(
      auditActions([item], [], { factoryCatalogue: true }).find(
        (a) => a.kind === 'STATUTORY',
      ),
    ).toMatchObject({ tab: 'statutory', button: 'Select statutory scope' });
  });
  it('does not report extra template points as an event', () => {
    const actions = auditActions([item], [], { missingTemplateCount: 5 });
    expect(JSON.stringify(actions)).not.toContain('additional template');
  });
  it('puts what was just received first and what is awaited from others last', () => {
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
      { waiting: 1, resubmitted: 1, aiReady: 2, aiFailed: 1 },
    );
    expect(actions.map((a) => a.kind)).toEqual([
      'CORRECTION',
      'UPLOAD',
      'AI_FAILED',
      'AI_READY',
      'REVIEW',
      'WAITING',
    ]);
  });
  it('counts unanswered statutory points per selected category', () => {
    const [first, second] = ENTRY_CATEGORIES;
    const answered = first.items.slice(1).map((i) => i.id);
    expect(statutoryPending([first.name, second.name], answered)).toEqual([
      { name: categoryLabel(first.name), pending: 1 },
      { name: categoryLabel(second.name), pending: second.items.length },
    ]);
    expect(
      statutoryPending(
        [first.name],
        first.items.map((i) => i.id),
      ),
    ).toEqual([]);
    expect(categoryLabel('Telangana Factory_Part B_2018')).toBe(
      'Telangana Factory Part B',
    );
    expect(categoryLabel('PESO 2018')).toBe('PESO');
  });
  it('ranks audits with resubmissions, then uploads, then CRM returns first', () => {
    const kind = (k: string) => [{ kind: k, text: '', tab: '', button: '' }];
    expect(
      ['MISSING', 'RETURNED', 'UPLOAD', 'CORRECTION'].map((k) =>
        auditRank(kind(k)),
      ),
    ).toEqual([3, 2, 1, 0]);
  });
  it('lists an audit with a resubmission before an earlier-due audit without one', async () => {
    const db = {
      query: jest.fn(async (sql: string, params: any[]) => {
        if (sql.includes('FROM audits a'))
          return [
            { auditId: 'early', clientId: 'c', branchId: 'b' },
            { auditId: 'resubmitted', clientId: 'c', branchId: 'b' },
          ];
        if (sql.includes('FROM audit_checklist_items i'))
          return [
            { ...item, auditId: 'early' },
            { ...item, auditId: 'resubmitted' },
          ];
        if (sql.includes('AS resubmitted')) {
          expect(params[0]).toEqual(['early', 'resubmitted']);
          return [
            { auditId: 'early', resubmitted: 0 },
            { auditId: 'resubmitted', resubmitted: 1 },
          ];
        }
        return [];
      }),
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
    expect(result.items.map((a: any) => a.auditId)).toEqual([
      'resubmitted',
      'early',
    ]);
    // Batched: audits + checklist + facts + open CRM point queries = 4 DB queries for 2 audits
    expect(db.query).toHaveBeenCalledTimes(4);
  });
  it('reads open CRM point queries per audit and survives that read failing', async () => {
    const run = async (pointQueries: () => Promise<any[]>) => {
      const db = {
        query: jest.fn(async (sql: string) => {
          if (sql.includes('FROM audits a'))
            return [{ auditId: 'asked', clientId: 'c', branchId: 'b' }];
          if (sql.includes('FROM audit_checklist_items i'))
            return [{ ...item, auditId: 'asked' }];
          if (sql.includes('AS resubmitted'))
            return [{ auditId: 'asked', reportStatus: 'SUBMITTED' }];
          if (sql.includes('FROM audit_entry_point_queries')) {
            expect(sql).toContain("q.status = 'OPEN'");
            return pointQueries();
          }
          return [];
        }),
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
      return result.items[0].actions.map((a: any) => a.kind);
    };
    expect(await run(async () => [{ auditId: 'asked', open: 3 }])).toEqual([
      'CRM_QUERY',
      'REPORT',
    ]);
    expect(
      await run(async () => {
        throw new Error('relation "audit_entry_point_queries" does not exist');
      }),
    ).toEqual(['REPORT']);
  });
  it('counts AI drafts as the audit page shows them: out of date left out, interrupted failed', async () => {
    const uploaded_at = new Date('2026-12-01T04:00:00Z');
    const artifact = { artifact_brief: 'Licence seen', uploaded_at };
    const now = new Date();
    const category = ENTRY_CATEGORIES[0];
    const draft = (over: any) => ({
      auditId: 'audit',
      item_id: category.items[0].id,
      state: 'READY',
      audit_mode: 'PHYSICAL',
      updated_at: now,
      document_id: null,
      ...artifact,
      source_token: evidenceSourceToken(artifact),
      ...over,
    });
    const kinds = async (drafts: any[]) => {
      const db = {
        query: jest.fn(async (sql: string) => {
          if (sql.includes('FROM audits a'))
            return [
              {
                auditId: 'audit',
                clientId: 'c',
                auditType: 'FACTORY',
                status: 'IN_PROGRESS',
              },
            ];
          if (sql.includes('FROM audit_entry_ai_drafts')) return drafts;
          if (sql.includes('FROM audit_entry_sessions s'))
            return [{ auditId: 'audit', categories: [category.name] }];
          return [];
        }),
      };
      const documents = {
        listDocumentsForAudit: async () => ({
          branchDocuments: [],
          contractorDocuments: [],
        }),
      };
      const { items } = await new AuditActionDashboardService(
        db as any,
        documents as any,
      ).list({ roleCode: 'AUDITOR', userId: 'auditor' } as any);
      return items[0].actions
        .filter((a: any) => a.kind.startsWith('AI_'))
        .map((a: any) => `${a.kind} ${/\d+/.exec(a.text)![0]}`);
    };
    expect(
      await kinds([draft({}), draft({ item_id: category.items[1].id })]),
    ).toEqual(['AI_READY 2']);
    expect(
      await kinds([draft({ item_id: ENTRY_CATEGORIES[1].items[0].id })]),
    ).toEqual([]);
    // The brief was changed, or the file replaced, after the draft was written.
    expect(await kinds([draft({ artifact_brief: 'Changed' })])).toEqual([]);
    expect(
      await kinds([draft({ uploaded_at: new Date(+uploaded_at + 1) })]),
    ).toEqual([]);
    const online = { audit_mode: 'ONLINE', source_token: 'doc:one' };
    expect(await kinds([draft({ ...online, document_id: 'one' })])).toEqual([
      'AI_READY 1',
    ]);
    expect(await kinds([draft({ ...online, document_id: 'two' })])).toEqual([]);
    // A queued draft is running for ten minutes; after that it was interrupted.
    const queued = { state: 'QUEUED' };
    expect(await kinds([draft(queued)])).toEqual([]);
    expect(
      await kinds([
        draft({ ...queued, updated_at: new Date(+now - 11 * 60_000) }),
      ]),
    ).toEqual(['AI_FAILED 1']);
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
        .mockResolvedValueOnce([{ ...item, auditId: 'audit' }])
        .mockResolvedValueOnce([{ auditId: 'audit', reportStatus: 'DRAFT' }]),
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
