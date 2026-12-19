import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { AuditCopilotService, summaryTemplate } from './audit-copilot.service';
import * as evidenceReader from './audit-evidence-reader';
import {
  checklistReference,
  documentsForItem,
  periodEnd,
  ruleSuggestion,
} from './audit-copilot-rules';

const AUDITOR = { id: 'aud-1', userId: 'aud-1', roleCode: 'AUDITOR' } as any;
const OTHER = { id: 'aud-2', userId: 'aud-2', roleCode: 'AUDITOR' } as any;
const AUDIT_ID = '11111111-1111-1111-1111-111111111111';
const ITEM_ID = '22222222-2222-2222-2222-222222222222';

function auditRow(over: Record<string, unknown> = {}) {
  return {
    id: AUDIT_ID,
    client_id: 'client-1',
    branch_id: 'branch-1',
    contractor_user_id: null,
    audit_type: 'CONTRACTOR',
    period_code: '2026-10',
    period_year: 2026,
    status: 'IN_PROGRESS',
    assigned_auditor_id: 'aud-1',
    created_at: new Date('2026-11-01'),
    statecode: 'TS',
    branchname: 'Plant 1',
    client_name: 'Acme',
    ...over,
  };
}

function itemRow(over: Record<string, unknown> = {}) {
  return {
    id: ITEM_ID,
    item_label: 'PF Monthly Challan',
    doc_type: 'PF_CHALLAN',
    status: 'PENDING',
    remarks: null,
    automated_remarks: null,
    evidence_revision: 0,
    evidence_kind: 'DOCUMENT',
    ...over,
  };
}

/** Routes the service's SQL to canned rows and records every statement. */
function makeDb(opts: {
  audit?: Record<string, unknown> | null;
  report?: Record<string, unknown> | null;
  items?: Record<string, unknown>[];
  ncItem?: Record<string, unknown> | null;
  evidence?: Record<string, unknown>[];
}) {
  const sql: string[] = [];
  const query = jest.fn(async (text: string) => {
    sql.push(text);
    if (/FROM audits a\s+JOIN clients/.test(text))
      return opts.audit === null ? [] : [opts.audit ?? auditRow()];
    if (/FROM audit_reports/.test(text))
      return opts.report ? [opts.report] : [];
    if (/FROM audit_checklist_items i WHERE/.test(text))
      return opts.items ?? [itemRow()];
    if (/FROM audit_item_evidence/.test(text)) return opts.evidence || [];
    if (
      /SELECT id, item_label, doc_type, status, remarks FROM audit_checklist_items/.test(
        text,
      )
    )
      return opts.ncItem ? [opts.ncItem] : [];
    if (/FROM audit_observations/.test(text)) return [];
    if (/FROM audits a\s+WHERE a.client_id/.test(text)) return [];
    return [];
  });
  return { db: { query } as any, sql };
}

function makeRepo() {
  const rows: any[] = [];
  return {
    rows,
    create: jest.fn((v: any) => ({ ...v })),
    save: jest.fn(async (v: any) => {
      const list = Array.isArray(v) ? v : [v];
      list.forEach((r, i) => {
        r.id = r.id || `sugg-${rows.length + i}`;
        rows.push(r);
      });
      return v;
    }),
    update: jest.fn(async (where: any, set: any) => {
      let affected = 0;
      for (const r of rows)
        if (Object.entries(where).every(([k, v]) => r[k] === v)) {
          Object.assign(r, set);
          affected++;
        }
      return { affected };
    }),
    findOne: jest.fn(
      async ({ where }: any) =>
        rows.find((r) => Object.entries(where).every(([k, v]) => r[k] === v)) ||
        null,
    ),
  };
}

function setup(
  dbOpts: Parameters<typeof makeDb>[0] = {},
  aiReady = false,
  // The auditor's review of the one real document in this audit.
  docStatus = 'SUBMITTED',
) {
  const { db, sql } = makeDb(dbOpts);
  const repo = makeRepo();
  const documents = {
    listDocumentsForAudit: jest.fn().mockResolvedValue({
      branchDocuments: [],
      contractorDocuments: [
        {
          id: 'doc-1',
          sourceTable: 'contractor_documents',
          docType: 'PF_CHALLAN',
          fileName: 'pf-oct.pdf',
          title: 'PF challan Oct',
          status: docStatus,
        },
        {
          id: 'doc-test',
          sourceTable: 'contractor_documents',
          docType: 'PF_CHALLAN',
          fileName: 'TEST_pf.pdf',
          title: null,
          status: 'REJECTED',
        },
      ],
    }),
  };
  const fieldwork = {
    review: jest.fn().mockResolvedValue({ saved: true }),
    file: jest.fn().mockResolvedValue({ path: 'uploads/test-artifact.pdf' }),
  };
  const aiCore = {
    isReady: jest.fn().mockResolvedValue(aiReady),
    completeWithTracking: jest.fn(),
  };
  const aiAudit = { generateObservation: jest.fn() };
  const remarks = {
    findSimilar: jest.fn().mockResolvedValue([]),
    recordUsage: jest.fn().mockResolvedValue(undefined),
  };
  const service = new AuditCopilotService(
    db,
    repo as any,
    documents as any,
    fieldwork as any,
    aiCore as any,
    aiAudit as any,
    remarks as any,
  );
  return {
    service,
    db,
    sql,
    repo,
    documents,
    fieldwork,
    aiCore,
    aiAudit,
    remarks,
  };
}

describe('online and offline evidence drafts', () => {
  it('honours explicit checklist links and never substitutes a matching filename outside that link', () => {
    const docs = [
      {
        id: 'a',
        sourceTable: 'branch_documents',
        docType: 'PF_CHALLAN',
        fileName: 'pf.pdf',
        status: 'APPROVED',
      },
      {
        id: 'b',
        sourceTable: 'contractor_documents',
        docType: 'PF_CHALLAN',
        fileName: 'pf.pdf',
        status: 'SUBMITTED',
      },
    ];
    const item = {
      itemLabel: 'PF Monthly Challan',
      docType: 'PF_CHALLAN',
      linkedDocId: 'b',
      linkedDocTable: 'contractor_documents',
    };
    expect(documentsForItem(item, docs)).toEqual([docs[1]]);
    expect(documentsForItem({ ...item, linkedDocId: 'missing' }, docs)).toEqual(
      [],
    );
  });
  afterEach(() => jest.restoreAllMocks());
  const artifact = {
    id: 'artifact-1',
    item_id: ITEM_ID,
    file_name: 'site.pdf',
    description: 'Exit inspected',
  };
  it('uses current point artifacts and the brief for an offline draft without saving a checklist decision', async () => {
    const t = setup({ evidence: [artifact] }, true);
    jest.spyOn(evidenceReader, 'readAuditEvidence').mockResolvedValue({
      text: 'Emergency exit obstructed by stored material\nRavi | 100234567891 | XXXXXXXXXX6789 | HDFC0001234',
      hash: 'hash1',
      limitation: 'Limited extract',
    });
    t.aiCore.completeWithTracking.mockResolvedValue({
      model: 'test-model',
      content: JSON.stringify({
        items: [
          {
            itemId: ITEM_ID,
            verdict: 'NON_COMPLIED',
            reason: 'Clear the obstructed emergency exit.',
          },
        ],
      }),
    });
    const result = await t.service.suggestChecklist(AUDITOR, AUDIT_ID, {
      mode: 'OFFLINE',
      brief: 'Exit inspected during site visit',
    });
    expect(t.documents.listDocumentsForAudit).not.toHaveBeenCalled();
    expect(t.fieldwork.file).toHaveBeenCalledWith(
      AUDITOR,
      AUDIT_ID,
      'artifact-1',
    );
    const payload = JSON.parse(t.aiCore.completeWithTracking.mock.calls[0][1]);
    expect(payload.mode).toBe('OFFLINE');
    expect(payload.items[0].evidence[0].content).toContain('obstructed');
    expect(payload.items[0].evidence[0].content).toContain(
      'Ravi | 100234567891 | XXXXXXXXXX6789 | HDFC0001234',
    );
    expect(payload.items[0].auditorBrief).toContain('site visit');
    expect(result.suggestions[0].documents).toEqual([
      { id: 'artifact-1', name: 'site.pdf', source: 'audit_item_evidence' },
    ]);
    expect(t.fieldwork.review).not.toHaveBeenCalled();
    expect(t.repo.rows[0].suggestion.evidenceHashes).toEqual({
      'artifact-1': 'hash1',
    });
  });
  it('rejects acceptance after the source artifact changes', async () => {
    const t = setup({ evidence: [artifact] }, true);
    jest.spyOn(evidenceReader, 'readAuditEvidence').mockResolvedValue({
      text: 'Source content',
      hash: 'old',
      limitation: 'Limited',
    });
    jest.spyOn(evidenceReader, 'auditEvidenceHash').mockResolvedValue('new');
    t.aiCore.completeWithTracking.mockResolvedValue({
      model: 'test',
      content: JSON.stringify({ items: [] }),
    });
    const result = await t.service.suggestChecklist(AUDITOR, AUDIT_ID, {
      mode: 'OFFLINE',
      brief: 'Site visit',
    });
    await expect(
      t.service.decide(AUDITOR, AUDIT_ID, result.suggestions[0].id, {
        decision: 'ACCEPT',
        status: 'NON_COMPLIED',
        remarks: 'Auditor checked the evidence',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(t.fieldwork.review).not.toHaveBeenCalled();
  });
  it('does not infer offline compliance from an unreadable artifact', async () => {
    const t = setup({ evidence: [artifact] }, true);
    jest
      .spyOn(evidenceReader, 'readAuditEvidence')
      .mockResolvedValue({ limitation: 'Unreadable' });
    t.aiCore.completeWithTracking.mockResolvedValue({
      model: 'test',
      content: JSON.stringify({
        items: [{ itemId: ITEM_ID, verdict: 'COMPLIED', reason: 'Looks fine' }],
      }),
    });
    const result = await t.service.suggestChecklist(AUDITOR, AUDIT_ID, {
      mode: 'OFFLINE',
      brief: 'Please inspect',
    });
    expect(result.suggestions[0].verdict).not.toBe('COMPLIED');
  });
  it('reads only mapped online documents returned by the authorized document service', async () => {
    const t = setup({}, true);
    t.documents.listDocumentsForAudit.mockResolvedValue({
      branchDocuments: [],
      contractorDocuments: [
        {
          id: 'doc-1',
          docType: 'PF_CHALLAN',
          fileName: 'pf.pdf',
          filePath: 'uploads/scoped.pdf',
          status: 'SUBMITTED',
        },
        {
          id: 'unmapped',
          docType: 'UNRELATED',
          fileName: 'unrelated.pdf',
          filePath: 'uploads/unrelated.pdf',
          status: 'SUBMITTED',
        },
      ],
    } as any);
    const reader = jest
      .spyOn(evidenceReader, 'readAuditEvidence')
      .mockResolvedValue({
        text: 'Ravi | 100234567891 | XXXXXXXXXX6789 | HDFC0001234',
        hash: 'hash',
        limitation: 'Limited',
      });
    t.aiCore.completeWithTracking.mockResolvedValue({
      model: 'test',
      content: JSON.stringify({ items: [] }),
    });
    await t.service.suggestChecklist(AUDITOR, AUDIT_ID, { mode: 'ONLINE' });
    expect(reader).toHaveBeenCalledTimes(1);
    expect(reader).toHaveBeenCalledWith('uploads/scoped.pdf');
    const payload = JSON.parse(t.aiCore.completeWithTracking.mock.calls[0][1]);
    expect(payload.items[0].documents[0].content).toBe(
      'Ravi | 100234567891 | XXXXXXXXXX6789 | HDFC0001234',
    );
    expect(t.fieldwork.review).not.toHaveBeenCalled();
  });
});

describe('AuditCopilotService scope', () => {
  it('refuses an auditor who is not assigned to the audit', async () => {
    const { service, documents, repo } = setup();
    await expect(
      service.suggestChecklist(OTHER, AUDIT_ID),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(documents.listDocumentsForAudit).not.toHaveBeenCalled();
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('refuses non-auditor roles', async () => {
    const { service } = setup();
    await expect(
      service.draftSummary(
        { id: 'x', userId: 'x', roleCode: 'CRM' } as any,
        AUDIT_ID,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each([
    ['CLOSED', null],
    ['COMPLETED', null],
    ['SUBMITTED', { status: 'PUBLISHED', held_at: null }],
    ['IN_PROGRESS', { status: 'DRAFT', held_at: new Date() }],
  ])('refuses a %s audit (report %j)', async (status, report) => {
    const { service, repo, fieldwork } = setup({
      audit: auditRow({ status }),
      report: report as any,
    });
    await expect(
      service.suggestChecklist(AUDITOR, AUDIT_ID),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.draftSummary(AUDITOR, AUDIT_ID),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.decide(AUDITOR, AUDIT_ID, 'sugg-0', { decision: 'ACCEPT' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(repo.save).not.toHaveBeenCalled();
    expect(fieldwork.review).not.toHaveBeenCalled();
  });
});

describe('AuditCopilotService checklist pre-fill', () => {
  it('suggests without touching the audit answers; acceptance writes via fieldwork review', async () => {
    const { service, sql, fieldwork, repo } = setup({}, false, 'APPROVED');
    const res = await service.suggestChecklist(AUDITOR, AUDIT_ID);

    expect(res.aiEnabled).toBe(false);
    expect(res.model).toBe('rules');
    expect(res.suggestions).toHaveLength(1);
    const [s] = res.suggestions;
    expect(s.verdict).toBe('COMPLIED');
    // The synthetic TEST_ upload is not evidence.
    expect((s.documents as any[]).map((d: any) => d.id)).toEqual(['doc-1']);
    // Nothing written to the checklist by suggesting.
    expect(
      sql.some((q) =>
        /UPDATE audit_checklist_items|INSERT INTO audit_item_reviews/i.test(q),
      ),
    ).toBe(false);
    expect(fieldwork.review).not.toHaveBeenCalled();
    expect(repo.rows[0].outcome).toBe('PENDING');

    const out = await service.decide(AUDITOR, AUDIT_ID, s.id, {
      decision: 'ACCEPT',
    });
    expect(out).toMatchObject({ outcome: 'ACCEPTED', applied: true });
    expect(fieldwork.review).toHaveBeenCalledWith(AUDITOR, AUDIT_ID, ITEM_ID, {
      decision: 'COMPLIED',
      remarks: s.reason,
      mappedEvidenceToken: expect.any(String),
      revision: 0,
      automationReviewed: undefined,
    });
    expect(repo.rows[0]).toMatchObject({
      outcome: 'ACCEPTED',
      decidedBy: 'aud-1',
    });
  });

  it('records an edited acceptance and a rejection without writing on reject', async () => {
    const { service, fieldwork, repo } = setup({
      items: [
        itemRow(),
        itemRow({
          id: 'item-2',
          item_label: 'ESI Challan',
          doc_type: 'ESI_CHALLAN',
        }),
      ],
    });
    const res = await service.suggestChecklist(AUDITOR, AUDIT_ID);
    const [a, b] = res.suggestions;
    expect(b.verdict).toBe('NEEDS_EVIDENCE');

    const bulk = await service.decideMany(AUDITOR, AUDIT_ID, [
      {
        suggestionId: a.id,
        decision: 'ACCEPT',
        status: 'NON_COMPLIED',
        remarks: 'Challan short by one employee',
      },
      { suggestionId: b.id, decision: 'REJECT' },
    ]);
    expect(bulk).toMatchObject({ decided: 2, failed: 0 });
    expect(fieldwork.review).toHaveBeenCalledTimes(1);
    expect(repo.rows.find((r) => r.id === a.id).outcome).toBe('EDITED');
    expect(repo.rows.find((r) => r.id === b.id).outcome).toBe('REJECTED');
  });

  it('does not save the audit answer when the evidence changed since the suggestion', async () => {
    const { service, fieldwork, repo } = setup({}, false, 'APPROVED');
    fieldwork.review.mockRejectedValueOnce(
      new ConflictException('New evidence'),
    );
    const res = await service.suggestChecklist(AUDITOR, AUDIT_ID);
    await expect(
      service.decide(AUDITOR, AUDIT_ID, res.suggestions[0].id, {
        decision: 'ACCEPT',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(repo.rows[0].outcome).toBe('PENDING');
  });

  it('accepting "needs evidence" leaves the point open', async () => {
    const { service, fieldwork } = setup({
      items: [
        itemRow({
          item_label: 'Register of Fines',
          doc_type: 'REGISTER_OF_FINES',
        }),
      ],
    });
    const res = await service.suggestChecklist(AUDITOR, AUDIT_ID);
    const out = await service.decide(AUDITOR, AUDIT_ID, res.suggestions[0].id, {
      decision: 'ACCEPT',
    });
    expect(out).toMatchObject({ applied: false });
    expect(fieldwork.review).not.toHaveBeenCalled();
  });

  it('a new run supersedes undecided suggestions; they cannot then be accepted', async () => {
    const { service, repo } = setup();
    const first = await service.suggestChecklist(AUDITOR, AUDIT_ID);
    await service.suggestChecklist(AUDITOR, AUDIT_ID);
    expect(repo.rows[0].outcome).toBe('SUPERSEDED');
    await expect(
      service.decide(AUDITOR, AUDIT_ID, first.suggestions[0].id, {
        decision: 'ACCEPT',
      }),
    ).rejects.toThrow(/replaced by a newer run/);
  });

  it('uses the AI verdict when configured but never lets it claim compliance with no documents', async () => {
    const { service, aiCore } = setup(
      {
        items: [
          itemRow(),
          itemRow({
            id: 'item-2',
            item_label: 'ESI Challan',
            doc_type: 'ESI_CHALLAN',
          }),
        ],
      },
      true,
    );
    aiCore.completeWithTracking.mockResolvedValue({
      model: 'gpt-test',
      content: JSON.stringify({
        items: [
          {
            itemId: ITEM_ID,
            verdict: 'NON_COMPLIED',
            reason: 'Challan amount below wage register',
          },
          { itemId: 'item-2', verdict: 'COMPLIED', reason: 'Looks fine' },
          { itemId: 'unknown', verdict: 'COMPLIED', reason: 'x' },
        ],
      }),
    });
    const res = await service.suggestChecklist(AUDITOR, AUDIT_ID);
    expect(res).toMatchObject({ model: 'gpt-test', aiEnabled: true });
    expect(res.suggestions[0]).toMatchObject({
      verdict: 'NON_COMPLIED',
      reason: 'Challan amount below wage register',
    });
    expect(res.suggestions[1].verdict).toBe('NEEDS_EVIDENCE');
    expect(res.suggestions).toHaveLength(2);
  });

  it.each(['ONLINE', 'OFFLINE'] as const)(
    'keeps malformed %s responses out of AI results',
    async (mode) => {
      const t = setup({}, true);
      t.aiCore.completeWithTracking.mockResolvedValue({
        model: 'test',
        content: 'malformed',
      });
      const res = await t.service.suggestChecklist(AUDITOR, AUDIT_ID, {
        mode,
        brief: 'Site visit',
      });
      expect(res).toMatchObject({
        aiEnabled: false,
        aiFailed: true,
        model: 'rules',
      });
      expect(t.repo.rows[0].source).toBe('RULES');
      expect(t.fieldwork.review).not.toHaveBeenCalled();
    },
  );

  it('keeps AI decisions within the batch and identifies each fallback', async () => {
    const t = setup(
      { items: Array.from({ length: 61 }, (_, i) => itemRow({ id: 'p' + i })) },
      true,
    );
    const answer = { verdict: 'NON_COMPLIED', reason: 'Missing entry' };
    t.aiCore.completeWithTracking
      .mockResolvedValueOnce({
        model: 'test',
        content: JSON.stringify({
          items: [
            { ...answer, itemId: 'p0' },
            { ...answer, itemId: 'p60' },
          ],
        }),
      })
      .mockResolvedValueOnce(null);
    const res = await t.service.suggestChecklist(AUDITOR, AUDIT_ID);
    expect(res).toMatchObject({ aiEnabled: true, aiFailed: true });
    expect(res.suggestions[0]).toMatchObject({
      source: 'AI',
      reason: 'Missing entry',
    });
    expect(res.suggestions[60]).toMatchObject({ source: 'RULES' });
    expect(res.suggestions[60].reason).not.toBe('Missing entry');
    expect(t.repo.rows[60]).toMatchObject({ source: 'RULES', model: 'rules' });
  });

  it('falls back to rules when AI is configured but the call fails', async () => {
    const { service, aiCore } = setup({}, true);
    aiCore.completeWithTracking.mockResolvedValue(null);
    const res = await service.suggestChecklist(AUDITOR, AUDIT_ID);
    // Rules only, and the auditor is told the AI did not answer.
    expect(res).toMatchObject({
      model: 'rules',
      aiEnabled: false,
      aiFailed: true,
    });
    expect(res.suggestions[0].verdict).toBe('NEEDS_EVIDENCE');
  });

  it('does not report an AI failure when AI is simply not configured', async () => {
    const { service } = setup();
    const res = await service.suggestChecklist(AUDITOR, AUDIT_ID);
    expect(res).toMatchObject({ aiEnabled: false, aiFailed: false });
  });

  it('never suggests Complied for a document nobody has reviewed, even if the AI says so', async () => {
    const plain = setup();
    const byRules = await plain.service.suggestChecklist(AUDITOR, AUDIT_ID);
    expect(byRules.suggestions[0].verdict).toBe('NEEDS_EVIDENCE');
    expect(byRules.suggestions[0].reason).toMatch(/not reviewed yet/);

    const { service, aiCore } = setup({}, true);
    aiCore.completeWithTracking.mockResolvedValue({
      model: 'gpt-test',
      content: JSON.stringify({
        items: [{ itemId: ITEM_ID, verdict: 'COMPLIED', reason: 'On file' }],
      }),
    });
    const res = await service.suggestChecklist(AUDITOR, AUDIT_ID);
    // The AI answered and was overruled: that is not an AI failure to retry.
    expect(res).toMatchObject({ aiEnabled: true, aiFailed: false });
    expect(res.suggestions[0]).toMatchObject({
      verdict: 'NEEDS_EVIDENCE',
      source: 'RULES',
    });
  });

  it('masks identity numbers on the way to the AI and in its reasons', async () => {
    const { service, aiCore } = setup({}, true);
    aiCore.completeWithTracking.mockResolvedValue({
      model: 'gpt-test',
      content: JSON.stringify({
        items: [
          {
            itemId: ITEM_ID,
            verdict: 'NON_COMPLIED',
            reason: 'Aadhaar 2341 2341 2346 is missing from the register',
          },
        ],
      }),
    });
    const res = await service.suggestChecklist(AUDITOR, AUDIT_ID, {
      brief: 'Worker with Aadhaar 2341 2341 2346 was on site',
    } as any);
    const sent: string = aiCore.completeWithTracking.mock.calls[0][1];
    expect(sent).toContain('was on site');
    expect(sent).toContain(ITEM_ID);
    expect(sent).not.toContain('2341 2341');
    expect(res.suggestions[0].reason).toContain('is missing from the register');
    expect(res.suggestions[0].reason).not.toContain('2341 2341');
  });

  it('brings what the AI document check found into the suggestion', async () => {
    const DOC = '33333333-3333-4333-8333-333333333333';
    const { service, db, documents, aiCore } = setup({}, true);
    documents.listDocumentsForAudit.mockResolvedValue({
      branchDocuments: [],
      contractorDocuments: [
        {
          id: DOC,
          sourceTable: 'contractor_documents',
          docType: 'PF_CHALLAN',
          fileName: 'pf-oct.pdf',
          title: 'PF challan Oct',
          status: 'SUBMITTED',
        },
      ],
    });
    const original = db.query.getMockImplementation();
    db.query.mockImplementation(async (text: string, params?: unknown[]) => {
      if (/FROM ai_document_checks/.test(text)) {
        expect(params).toEqual([[DOC]]);
        return [
          {
            source: 'CONTRACTOR',
            document_id: DOC,
            result: 'FAIL',
            summary: 'ESI challan for September',
            content_read: true,
            issues: [
              { severity: 'LOW', code: 'X', message: 'No seal seen.' },
              {
                severity: 'HIGH',
                code: 'AI_TYPE_MISMATCH',
                message: 'This looks like an ESI challan, not a PF challan.',
              },
            ],
          },
        ];
      }
      return original(text, params);
    });
    aiCore.completeWithTracking.mockResolvedValue(null);
    const res = await service.suggestChecklist(AUDITOR, AUDIT_ID);
    expect(res.suggestions[0].verdict).toBe('NEEDS_EVIDENCE');
    expect(res.suggestions[0].reason).toBe(
      'AI check flagged PF challan Oct: This looks like an ESI challan, not a PF challan. Check the document before answering.',
    );
    // The model is given the finding too.
    const sent = JSON.parse(aiCore.completeWithTracking.mock.calls[0][1]);
    expect(sent.items[0].documents[0].aiDocumentCheck).toMatchObject({
      result: 'FAIL',
    });
  });
});

describe('ruleSuggestion and the AI document check', () => {
  const item = {
    id: ITEM_ID,
    itemLabel: 'PF Monthly Challan',
    docType: 'PF_CHALLAN',
    status: 'PENDING',
    remarks: null,
    automatedRemarks: null,
    evidenceRevision: 0,
    kind: 'DOCUMENT',
    evidence: [],
  };
  const doc = (over: Record<string, unknown> = {}) =>
    ({
      id: 'd1',
      sourceTable: 'contractor_documents',
      docType: 'PF_CHALLAN',
      fileName: 'pf.pdf',
      title: 'PF challan',
      status: 'SUBMITTED',
      ...over,
    }) as any;
  const end = new Date(Date.UTC(2026, 10, 0));

  it('says when the AI check read an unreviewed file and flagged nothing', () => {
    const s = ruleSuggestion(
      item,
      [
        doc({
          aiCheck: { result: 'PASS', contentRead: true, issues: [] },
        }),
      ],
      end,
    );
    expect(s.verdict).toBe('NEEDS_EVIDENCE');
    expect(s.reason).toMatch(/AI check read it and flagged nothing/);
    expect(s.unreviewed).toBe(true);
  });

  it('ignores an AI check that never read the file', () => {
    const s = ruleSuggestion(
      item,
      [
        doc({
          aiCheck: {
            result: 'FAIL',
            contentRead: false,
            issues: [{ severity: 'HIGH', message: 'x' }],
          },
        }),
      ],
      end,
    );
    expect(s.reason).not.toMatch(/AI check/);
  });

  it("leaves the auditor's approval alone when the AI check disagrees", () => {
    const s = ruleSuggestion(
      item,
      [
        doc({
          status: 'APPROVED',
          aiCheck: {
            result: 'FAIL',
            contentRead: true,
            issues: [{ severity: 'HIGH', message: 'Wrong period' }],
          },
        }),
      ],
      end,
    );
    expect(s.verdict).toBe('COMPLIED');
    expect(s.unreviewed).toBeUndefined();
  });
});

describe('AuditCopilotService observation drafting', () => {
  const ncItem = itemRow({
    status: 'NON_COMPLIED',
    remarks: 'October challan not remitted',
  });

  it('prefers an approved remark-master entry over generation', async () => {
    const { service, remarks, aiAudit, repo } = setup({ ncItem });
    remarks.findSimilar.mockResolvedValue([
      {
        similarity: 0.8,
        remark: {
          id: 'r-unapproved',
          approvedBy: null,
          observationText: 'unapproved',
        },
      },
      {
        similarity: 0.7,
        remark: {
          id: 'r-approved',
          approvedBy: 'cco-1',
          observationTitle: 'PF not remitted',
          observationText: 'Standard wording',
          consequence: 'Damages u/s 14B',
          sectionReference: 'EPF Act Section 14B',
          riskRating: 'high',
          correctiveAction: 'Remit with interest',
          timelineDays: 15,
        },
      },
    ]);
    const draft: any = await service.draftObservation(
      AUDITOR,
      AUDIT_ID,
      ITEM_ID,
    );
    expect(draft).toMatchObject({
      source: 'REMARK_MASTER',
      model: 'remark-master',
      remarkId: 'r-approved',
      observation: 'Standard wording',
      risk: 'HIGH',
      recommendation: 'Remit with interest',
    });
    expect(aiAudit.generateObservation).not.toHaveBeenCalled();
    expect(remarks.recordUsage).toHaveBeenCalledWith('r-approved');
    expect(repo.rows[0]).toMatchObject({
      kind: 'OBSERVATION',
      outcome: 'PENDING',
    });
  });

  it('AI off: generates the rule-based draft and cites the checklist reference', async () => {
    const { service, aiAudit } = setup({ ncItem });
    aiAudit.generateObservation.mockResolvedValue({
      id: 'ai-obs-1',
      observationTitle: 'Non-Compliance',
      observationText: 'During the audit...',
      consequence: 'Penalty',
      sectionReference: 'Applicable section under relevant labour law',
      riskRating: 'MEDIUM',
      correctiveAction: '1. Fix',
      timelineDays: 30,
      aiModel: undefined,
    });
    const draft: any = await service.draftObservation(
      AUDITOR,
      AUDIT_ID,
      ITEM_ID,
    );
    expect(draft.source).toBe('RULES');
    expect(draft.clause).toMatch(/Provident Funds/);
    expect(
      aiAudit.generateObservation.mock.calls[0][0].findingDescription,
    ).toMatch(/checklist reference: .*Provident Funds/);
  });

  it('only drafts for points marked non-complied', async () => {
    const { service } = setup({ ncItem: itemRow({ status: 'COMPLIED' }) });
    await expect(
      service.draftObservation(AUDITOR, AUDIT_ID, ITEM_ID),
    ).rejects.toThrow(/Non-complied/);
  });

  it('auditor edits are written back to the AI draft for the learning library', async () => {
    const { service, aiAudit, sql } = setup({ ncItem });
    aiAudit.generateObservation.mockResolvedValue({
      id: 'ai-obs-1',
      observationText: 'Draft',
      sectionReference: 'EPF Act',
      riskRating: 'HIGH',
      correctiveAction: 'Remit',
      aiModel: 'gpt-test',
    });
    const draft: any = await service.draftObservation(
      AUDITOR,
      AUDIT_ID,
      ITEM_ID,
    );
    const out = await service.decide(AUDITOR, AUDIT_ID, draft.id, {
      decision: 'ACCEPT',
      text: 'Draft, edited by auditor',
    });
    expect(out.outcome).toBe('EDITED');
    expect(
      sql.some((q) =>
        /UPDATE ai_audit_observations SET .*observation_text/s.test(q),
      ),
    ).toBe(true);
  });
});

describe('AuditCopilotService summary', () => {
  it('drafts from counts with no AI and stores it as a pending suggestion', async () => {
    const { service, repo } = setup({
      items: [
        itemRow({ status: 'COMPLIED' }),
        itemRow({
          id: 'i2',
          status: 'NON_COMPLIED',
          item_label: 'Wage Register',
        }),
      ],
    });
    const res = await service.draftSummary(AUDITOR, AUDIT_ID);
    expect(res.source).toBe('RULES');
    expect(res.text).toMatch(/1 complied, 1 non-complied/);
    expect(res.text).toMatch(/Non-complied: Wage Register/);
    expect(repo.rows[0]).toMatchObject({ kind: 'SUMMARY', outcome: 'PENDING' });
  });

  it('reports repeat findings against the previous audit', () => {
    const text = summaryTemplate({
      auditee: 'Acme – Plant 1',
      auditType: 'CONTRACTOR',
      period: '2026-10',
      counts: {
        total: 3,
        complied: 1,
        nonComplied: 2,
        notApplicable: 0,
        pending: 0,
      },
      observationsByRisk: { CRITICAL: 0, HIGH: 1, MEDIUM: 0, LOW: 0 },
      topRisks: ['HIGH: PF short'],
      previousAudit: { code: 'AX-1', period: '2026-09' },
      repeatFindings: ['Wage Register'],
    });
    expect(text).toMatch(
      /Repeat findings from the previous audit \(AX-1\): Wage Register/,
    );
  });
});

describe('copilot rules', () => {
  it('matches documents by code and ignores unrelated codes', () => {
    const docs: any[] = [
      { id: 'a', docType: 'PF_CHALLAN', status: 'SUBMITTED' },
      { id: 'b', docType: 'ESI_CHALLAN', status: 'SUBMITTED' },
    ];
    expect(
      documentsForItem(
        { itemLabel: 'PF Monthly Challan', docType: 'PF_CHALLAN' },
        docs,
      ).map((d) => d.id),
    ).toEqual(['a']);
  });

  it('flags rejected and expired documents as non-complied', () => {
    const item: any = {
      id: 'i',
      itemLabel: 'CLRA License',
      docType: 'CLRA_LICENSE',
      evidence: [],
      kind: 'DOCUMENT',
    };
    const end = periodEnd('2026-10', 2026);
    expect(
      ruleSuggestion(
        item,
        [
          {
            id: 'd',
            sourceTable: 't',
            docType: 'CLRA_LICENSE',
            fileName: 'l.pdf',
            status: 'SUBMITTED',
            expiryDate: '2026-09-30',
          },
        ],
        end,
      ).verdict,
    ).toBe('NON_COMPLIED');
    expect(
      ruleSuggestion(
        item,
        [
          {
            id: 'd',
            sourceTable: 't',
            docType: 'CLRA_LICENSE',
            fileName: 'l.pdf',
            status: 'REJECTED',
          },
        ],
        end,
      ).verdict,
    ).toBe('NON_COMPLIED');
  });

  it('suggests not applicable for conditional points with nothing uploaded', () => {
    const item: any = {
      id: 'i',
      itemLabel: 'Creche Facility (if applicable)',
      docType: 'CRECHE_FACILITY',
      evidence: [],
      kind: 'DOCUMENT',
    };
    expect(ruleSuggestion(item, [], periodEnd('2026', 2026)).verdict).toBe(
      'NOT_APPLICABLE',
    );
  });

  it('cites CLRA rules for contractor registers', () => {
    expect(checklistReference('Wage Register', 'WAGE_REGISTER')).toMatch(
      /Rule 78/,
    );
  });
});
