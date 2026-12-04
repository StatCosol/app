import { vi } from 'vitest';
import { of } from 'rxjs';
import { AuditorAuditWorkspaceComponent } from './auditor-audit-workspace.component';

function setup() {
  const api = { auditorReverseDocumentApproval: vi.fn(() => of({ status: 'REJECTED' })) };
  const dialog = { prompt: vi.fn().mockResolvedValue({ confirmed: true, value: 'Wrong month reviewed' }) };
  const toast = { warning: vi.fn(), success: vi.fn(), error: vi.fn() };
  const vm = new AuditorAuditWorkspaceComponent({} as any, {} as any, api as any, {} as any, {} as any, {} as any,
    toast as any, dialog as any, { markForCheck: vi.fn() } as any, {} as any);
  vm.auditId = 'audit';
  vm.audit = { status: 'IN_PROGRESS' };
  vm.reportStatus = 'DRAFT';
  for (const method of ['refreshCockpit', 'loadAuditDocuments', 'loadNonCompliances', 'loadChecklist']) {
    vi.spyOn(vm as any, method).mockImplementation(() => {});
  }
  const doc = { id: 'doc', status: 'APPROVED', reviewId: 'review', sourceTable: 'branch_documents' };
  return { vm, api, dialog, toast, doc };
}

describe('Reverse document approval', () => {
  it('allows submitted audits with a draft report but not a held draft', async () => {
    const h = setup(); h.vm.audit = { status: 'SUBMITTED' };
    await h.vm.reverseDocumentApproval(h.doc);
    expect(h.api.auditorReverseDocumentApproval).toHaveBeenCalledTimes(1);
    h.vm.reportHeld = true;
    expect(h.vm.canReverseDocumentApproval).toBe(false);
  });
  it('confirms a reason and sends the displayed review identity', async () => {
    const h = setup();
    await h.vm.reverseDocumentApproval(h.doc);
    expect(h.api.auditorReverseDocumentApproval).toHaveBeenCalledWith('audit', 'doc', 'branch_documents', 'review', 'Wrong month reviewed');
    expect(h.vm.reviewingDocId).toBeNull();
    expect(h.vm.refreshCockpit).toHaveBeenCalled();
  });
  it.each(['PUBLISHED', 'APPROVED', 'SUBMITTED'])('does not reverse a %s report', async reportStatus => {
    const h = setup(); h.vm.reportStatus = reportStatus;
    await h.vm.reverseDocumentApproval(h.doc);
    expect(h.dialog.prompt).not.toHaveBeenCalled();
    expect(h.api.auditorReverseDocumentApproval).not.toHaveBeenCalled();
  });
  it('does not act after the selected audit changes during confirmation', async () => {
    const h = setup();
    h.dialog.prompt.mockImplementation(async () => { h.vm.auditId = 'other'; return { confirmed: true, value: 'Wrong month reviewed' }; });
    await h.vm.reverseDocumentApproval(h.doc);
    expect(h.api.auditorReverseDocumentApproval).not.toHaveBeenCalled();
  });
  it.each([{ confirmed: false, value: 'No change' }, { confirmed: true, value: '' }])('does not send cancelled or empty reasons', async result => {
    const h = setup(); h.dialog.prompt.mockResolvedValue(result);
    await h.vm.reverseDocumentApproval(h.doc);
    expect(h.api.auditorReverseDocumentApproval).not.toHaveBeenCalled();
  });
});
