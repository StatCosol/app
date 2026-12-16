import 'reflect-metadata';
import { BranchComplianceService } from './branch-compliance.service';

/** A document CRM returned for correction, through its due date and re-upload. */
describe('Compliance document returned for correction', () => {
  const service = (parts: Record<string, unknown>) =>
    Object.assign(Object.create(BranchComplianceService.prototype), parts);

  it('is not turned into plain overdue by the daily check', async () => {
    const query = jest.fn(async (_sql: string, _p?: unknown[]) => [[], 0]);
    await service({ dataSource: { query } }).markOverdueDocuments();
    const where = query.mock.calls[0][0].split('WHERE')[1];
    expect(where).toContain("status = 'NOT_UPLOADED'");
    expect(where).not.toContain("'REUPLOAD_REQUIRED'");
  });

  const returned = { reviewedAt: new Date(), uploadedFileUrl: '/old.pdf' };
  it.each([
    ['returned', { status: 'REUPLOAD_REQUIRED', ...returned }, 'RESUBMITTED'],
    [
      'returned, then overdue',
      { status: 'OVERDUE', ...returned },
      'RESUBMITTED',
    ],
    ['never uploaded', { status: 'OVERDUE' }, 'SUBMITTED'],
  ])('marks the next upload of one %s', async (_name, state, expected) => {
    const svc = service({
      allowedMimeTypes: new Set(['application/pdf']),
      masterRepo: {
        findOne: async () => ({
          returnCode: 'PT',
          dueDay: 20,
          frequency: 'MONTHLY',
        }),
      },
      assertBranchAccess: async () => undefined,
      findExistingDoc: async () => ({ version: 1, isLocked: false, ...state }),
      saveFile: async () => '/new.pdf',
      persistUpload: async (doc: unknown) => doc,
    });
    const saved = await svc.uploadDocument(
      { userId: 'u', clientId: 'c' } as any,
      {
        branchId: 'b',
        returnCode: 'PT',
        frequency: 'MONTHLY',
        periodYear: 2026,
        periodMonth: 5,
      } as any,
      {
        originalname: 'pt.pdf',
        mimetype: 'application/pdf',
        buffer: Buffer.from('%PDF-1.7'),
      } as any,
    );
    expect(saved).toMatchObject({
      status: expected,
      version: 2,
      reviewedAt: null,
    });
  });

  it('reads the branch name from the table that has it, and reports a failure', async () => {
    const sendMcdRejection = jest.fn();
    const warn = jest.fn();
    const query = jest.fn(async (_sql: string) => [
      { email: 'u@example.invalid', branch_name: 'Pune' },
    ]);
    const doc = {
      uploadedFileName: 'pt.pdf',
      uploadedByUserId: 'u',
      branchId: 'b',
    };
    const svc = service({
      dataSource: { query },
      rejectionMail: { sendMcdRejection },
      logger: { warn },
    });
    await svc.notifyMcdRejection(doc, 'Page 2 missing');
    expect(query.mock.calls[0][0]).toContain('JOIN client_branches b');
    expect(sendMcdRejection).toHaveBeenCalledWith(
      expect.objectContaining({
        branchName: 'Pune',
        crmRemarks: 'Page 2 missing',
      }),
    );
    query.mockRejectedValueOnce(new Error('no such column'));
    await expect(svc.notifyMcdRejection(doc, 'x')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('no such column'),
    );
  });
});
