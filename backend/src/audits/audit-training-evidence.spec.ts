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
