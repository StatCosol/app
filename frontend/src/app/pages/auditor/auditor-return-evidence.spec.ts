import { of } from 'rxjs';
import { vi } from 'vitest';
import { AuditorAuditWorkspaceComponent } from './auditor-audit-workspace.component';

/**
 * Supporting task evidence can be returned for a corrected upload, with
 * remarks, to whoever owns it; an open request is shown on the row and the
 * file cannot be returned twice.
 */
function setup(answer: { confirmed: boolean; value?: string }) {
  const auditApi = {
    createReuploadRequests: vi.fn(() => of({ created: 1 })),
    listReuploadRequests: vi.fn(() =>
      of({ data: [{ documentId: 7, documentType: 'COMPLIANCE_EVIDENCE', status: 'OPEN', targetRole: 'BRANCH' }] }),
    ),
  };
  const toast = { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() };
  const dialog = { prompt: vi.fn(async () => answer) };
  const c = new AuditorAuditWorkspaceComponent(
    {} as any, {} as any, {} as any, {} as any, auditApi as any, {} as any,
    toast as any, dialog as any, { markForCheck: vi.fn() } as any, {} as any,
  );
  c.audit = { status: 'IN_PROGRESS', clientId: 'client' };
  const row = { id: 7, fileName: 'wages.pdf', task: { id: 5, branchId: 'branch-a' } } as any;
  return { c, auditApi, toast, dialog, row };
}

describe('Auditor returns supporting evidence for re-upload', () => {
  it('sends the remarks to the existing endpoint and then shows the open request', async () => {
    const { c, auditApi, dialog, row } = setup({ confirmed: true, value: '  wrong month  ' });
    await c.returnEvidence(row);
    expect(dialog.prompt).toHaveBeenCalledWith('Return for re-upload', expect.stringContaining('the branch'), expect.anything());
    expect(auditApi.createReuploadRequests).toHaveBeenCalledWith(5, [{ docId: 7, remarks: 'wrong month' }]);
    expect(auditApi.listReuploadRequests).toHaveBeenCalledWith({ status: 'ACTIVE', clientId: 'client' });
    expect(c.evidenceReturnLabel(row)).toBe('Returned to the branch for re-upload');
    await c.returnEvidence(row);
    expect(auditApi.createReuploadRequests).toHaveBeenCalledTimes(1);
  });

  it('requires remarks', async () => {
    const { c, auditApi, toast, row } = setup({ confirmed: true, value: 'no' });
    await c.returnEvidence(row);
    expect(auditApi.createReuploadRequests).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalled();
  });
});

describe('Auditor decides on a corrected file', () => {
  function resubmitted(answer: { confirmed: boolean; value?: string }) {
    const t = setup(answer);
    Object.assign(t.auditApi, {
      approveReuploadRequest: vi.fn(() => of({ status: 'REVERIFIED' })),
      rejectReuploadRequest: vi.fn(() => of({ status: 'REJECTED' })),
      listDocs: vi.fn(() => of({ data: [] })),
    });
    t.c.evidenceReturns = {
      '7': { id: 'req-1', status: 'SUBMITTED', targetRole: 'BRANCH', latestUpload: { fileName: 'fixed.pdf', filePath: 'uploads/compliance/fixed.pdf' } },
    };
    return t;
  }

  it('opens the corrected file and accepts it', async () => {
    const { c, auditApi, row } = resubmitted({ confirmed: true });
    c.openCorrectedFile(row);
    expect(c.preview?.name).toBe('fixed.pdf');
    expect(c.preview?.url).toContain(encodeURIComponent('uploads/compliance/fixed.pdf'));
    await c.decideCorrectedFile(row, true);
    expect((auditApi as any).approveReuploadRequest).toHaveBeenCalledWith('req-1');
  });

  it('sends it back only with remarks', async () => {
    const short = resubmitted({ confirmed: true, value: 'no' });
    await short.c.decideCorrectedFile(short.row, false);
    expect((short.auditApi as any).rejectReuploadRequest).not.toHaveBeenCalled();
    const ok = resubmitted({ confirmed: true, value: 'still unsigned' });
    await ok.c.decideCorrectedFile(ok.row, false);
    expect((ok.auditApi as any).rejectReuploadRequest).toHaveBeenCalledWith('req-1', 'still unsigned');
  });
});
