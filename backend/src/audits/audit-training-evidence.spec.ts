import { AuditFieldworkService } from './audit-fieldwork.service';
import { documentsForItem } from './copilot/audit-copilot-rules';

const point = {
  id: 'point',
  itemLabel:
    'Competency: Verify induction, task training and authorised supervision',
  docType: 'AX_CONTRACTOR_INDUCTION',
  status: 'PENDING',
  revision: 0,
};
const doc = {
  id: 'doc',
  sourceTable: 'contractor_documents',
  docType: 'TRAINING_REGISTER',
  fileName: 'TEST_ONLY_training.pdf',
  filePath: 'uploads/test.pdf',
  fileType: 'application/pdf',
  status: 'SUBMITTED',
};

describe('online training evidence mapping', () => {
  it('maps the training code without relying on filenames or approving evidence', () => {
    expect(documentsForItem(point, [doc])).toEqual([doc]);
    expect(doc.status).toBe('SUBMITTED');
    expect(
      documentsForItem({ ...point, docType: 'PF_CHALLAN' }, [doc]),
    ).toEqual([]);
    expect(
      documentsForItem(point, [{ ...doc, docType: 'PF_CHALLAN' }]),
    ).toEqual([]);
    expect(
      documentsForItem(
        {
          ...point,
          linkedDocId: 'other',
          linkedDocTable: 'contractor_documents',
        },
        [doc],
      ),
    ).toEqual([]);
  });
  function setup(test = true, assigned = 'auditor') {
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('FROM audits a'))
        return [
          {
            id: 'audit',
            assigned_auditor_id: assigned,
            notes: test ? 'TEST ONLY isolated audit' : '',
            status: 'SUBMITTED',
          },
        ];
      if (sql.includes('FROM audit_reports')) return [{ status: 'PUBLISHED' }];
      if (sql.includes('FROM audit_checklist_items i')) return [point];
      return [];
    });
    const documents = {
      listDocumentsForAudit: jest.fn().mockResolvedValue({
        branchDocuments: [],
        contractorDocuments: [
          doc,
          { ...doc, id: 'actual', fileName: 'training.pdf' },
        ],
      }),
    };
    const service = new AuditFieldworkService(
      { query, manager: { query } } as any,
      documents as any,
    );
    return { service, query, documents };
  }
  const user = { userId: 'auditor', roleCode: 'AUDITOR' } as any;
  it('shows only scoped synthetic evidence in a test checklist without writes', async () => {
    const t = setup();
    const result = await t.service.workspace(user, 'audit');
    expect(t.documents.listDocumentsForAudit).toHaveBeenCalledWith(
      user,
      'audit',
    );
    expect(result.items[0].evidence).toEqual([
      expect.objectContaining({
        id: 'contractor_documents:doc',
        mimeType: 'application/pdf',
        url: '/api/v1/files/download?p=uploads%2Ftest.pdf',
      }),
    ]);
    expect(result.items[0].status).toBe('PENDING');
    expect(result.canEdit).toBe(false);
    expect(
      t.query.mock.calls.every(([sql]) => sql.trim().startsWith('SELECT')),
    ).toBe(true);
  });
  it('keeps synthetic uploads out of actual audit evidence', async () => {
    const result = await setup(false).service.workspace(user, 'audit');
    expect(result.items[0].evidence.map((e) => e.id)).toEqual([
      'contractor_documents:actual',
    ]);
  });
  it('rejects a different auditor before retrieving documents', async () => {
    const t = setup(true, 'another-auditor');
    await expect(t.service.workspace(user, 'audit')).rejects.toThrow(
      'Not your assigned audit',
    );
    expect(t.documents.listDocumentsForAudit).not.toHaveBeenCalled();
  });
});
import files = require('fs/promises');
import * as storedPaths from '../common/stored-upload-path';
import { mappedEvidenceToken } from './copilot/audit-copilot-rules';

describe('mapped evidence review snapshots', () => {
  afterEach(() => jest.restoreAllMocks());
  function setup(currentPath = doc.filePath, failInsert = false) {
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('FROM audits a'))
        return [
          {
            id: 'audit',
            assigned_auditor_id: 'auditor',
            notes: 'TEST ONLY isolated audit',
            status: 'IN_PROGRESS',
          },
        ];
      if (sql.includes('FROM audit_reports')) return [];
      if (sql.includes('FROM audit_checklist_items WHERE'))
        return [
          {
            id: 'point',
            item_label: point.itemLabel,
            doc_type: point.docType,
            status: 'PENDING',
            evidence_revision: 0,
          },
        ];
      if (sql.includes('SELECT file_path')) return [{ file_path: currentPath }];
      if (failInsert && sql.includes('INSERT INTO audit_item_evidence'))
        throw new Error('database unavailable');
      return [];
    });
    const db = { query, transaction: (fn: any) => fn({ query }) };
    const documents = {
      listDocumentsForAudit: jest
        .fn()
        .mockResolvedValue({ branchDocuments: [], contractorDocuments: [doc] }),
    };
    return {
      service: new AuditFieldworkService(db as any, documents as any),
      query,
    };
  }
  const user = { userId: 'auditor', roleCode: 'AUDITOR' } as any;
  const body = {
    decision: 'COMPLIED',
    remarks: 'Verified synthetic training evidence',
    revision: 0,
    mappedEvidenceToken: mappedEvidenceToken([doc]),
  };
  it('rejects a stale or missing preview token before saving a decision', async () => {
    const t = setup();
    await expect(
      t.service.review(user, 'audit', 'point', {
        ...body,
        mappedEvidenceToken: '',
      }),
    ).rejects.toThrow('Mapped evidence changed');
    expect(
      t.query.mock.calls.every(
        ([sql]) => !sql.startsWith('INSERT') && !sql.startsWith('UPDATE'),
      ),
    ).toBe(true);
  });
  it('rejects replacement between listing and transaction lock', async () => {
    const t = setup('uploads/new-training.pdf');
    await expect(
      t.service.review(user, 'audit', 'point', body),
    ).rejects.toThrow('Mapped evidence changed');
  });
  function mockFiles() {
    jest
      .spyOn(storedPaths, 'resolveStoredUploadPath')
      .mockReturnValue('uploads/test.pdf');
    jest.spyOn(files, 'mkdir').mockResolvedValue(undefined);
    jest
      .spyOn(files, 'readFile')
      .mockResolvedValue(Buffer.from('synthetic PDF'));
    jest.spyOn(files, 'writeFile').mockResolvedValue(undefined);
    return jest.spyOn(files, 'unlink').mockResolvedValue(undefined);
  }
  it('retains reviewed bytes and filename in report evidence at a new revision', async () => {
    const remove = mockFiles();
    const t = setup();
    await expect(
      t.service.review(user, 'audit', 'point', body),
    ).resolves.toEqual({ saved: true });
    const calls = t.query.mock.calls as any[];
    const evidence = calls.find(([sql]) =>
      sql.includes('INSERT INTO audit_item_evidence'),
    );
    expect(evidence[1]).toEqual(
      expect.arrayContaining(['TEST_ONLY_training.pdf', 'AUDITOR', 1]),
    );
    const history = calls.find(([sql]) =>
      sql.includes('INSERT INTO audit_item_reviews'),
    );
    expect(history[1][4]).toBe(1);
    expect(remove).not.toHaveBeenCalled();
  });
  it('removes only the new snapshot if its database transaction fails', async () => {
    const remove = mockFiles();
    const t = setup(doc.filePath, true);
    await expect(
      t.service.review(user, 'audit', 'point', body),
    ).rejects.toThrow('database unavailable');
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls[0][0]).toMatch(/audit-evidence/);
  });
});
