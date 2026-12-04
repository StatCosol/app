import { AuditorAuditWorkspaceComponent } from './auditor-audit-workspace.component';
import { vi } from 'vitest';

function workspace() {
  const c = new AuditorAuditWorkspaceComponent({} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, { markForCheck: vi.fn() } as any, {} as any);
  c.audit = { status: 'SUBMITTED' }; return c;
}
describe('Auditor submission guidance', () => {
  it.each(['IN_PROGRESS', 'SUBMITTED', 'CORRECTION_PENDING', 'REVERIFICATION_PENDING'])('allows a correction revision for published %s audits', status => {
    const c = workspace(); c.audit = { status }; c.reportStatus = 'PUBLISHED';
    expect(c.canStartReportRevision).toBe(true);
    c.reportHeld = true; expect(c.canStartReportRevision).toBe(false);
  });
  it('does not offer revisions for cancelled audits or reports still in review', () => {
    const c = workspace(); c.reportStatus = 'SUBMITTED';
    expect(c.canStartReportRevision).toBe(false);
    c.reportStatus = 'PUBLISHED'; c.audit = { status: 'CANCELLED' };
    expect(c.canStartReportRevision).toBe(false);
  });
  it.each([null, 'DRAFT'] as const)('directs submitted fieldwork to report preparation when report stage is %s', stage => {
    const c = workspace(); c.reportStage = stage;
    expect(c.currentFocus.title).toBe('Prepare and submit the audit report'); expect(c.currentFocus.tab).toBe('submit');
  });
  it('distinguishes CRM review, hold, and approval', () => {
    const c = workspace(); c.reportStage = 'FINAL'; c.reportStatus = 'SUBMITTED';
    expect(c.currentFocus.title).toBe('Awaiting CRM report approval');
    c.reportHeld = true; expect(c.currentFocus.title).toBe('Report on hold');
    c.reportHeld = false; c.reportStatus = 'APPROVED'; expect(c.currentFocus.title).toBe('Ready to close audit');
  });
  it('does not make the score a step: submitting calculates it', () => {
    const c = workspace(); c.audit = { status: 'IN_PROGRESS', score: null }; c.checklistItems = [{ status: 'COMPLIED' }];
    c.checklistSummary = { pending: 0 }; c.checklistTemplate = [];
    expect(c.currentFocus.title).toBe('Audit is ready for final review'); expect(c.currentFocus.tab).toBe('submit');
  });
  it('lists every reason submission is blocked, with the tab that clears it', () => {
    const c = workspace(); c.audit = { status: 'IN_PROGRESS' };
    c.checklistItems = [{ status: 'PENDING' }, { status: 'COMPLIED', automatedRemarks: 'x', automationReviewed: false }];
    c.checklistSummary = { pending: 1 }; c.checklistTemplate = [];
    c.nonCompliances = [{ status: 'REUPLOADED' }, { status: 'NC_RAISED' }, { status: 'CLOSED' }];
    const blockers = c.submitBlockers;
    expect(blockers.map(b => b.tab)).toEqual(['checklist', 'checklist', 'corrected', 'corrected']);
    expect(blockers[0].text).toBe('1 checklist point still needs a decision.');
    expect(blockers[1].text).toContain('1 generated suggestion needs');
    expect(blockers[2].text).toContain('1 corrected upload is waiting');
    expect(blockers[3].text).toContain('1 rejected item is still with the client');
    expect(c.canSubmitReviewRound).toBe(false);
  });
  it('has no blockers exactly when the audit can be submitted', () => {
    const c = workspace(); c.audit = { status: 'IN_PROGRESS' };
    c.checklistItems = [{ status: 'COMPLIED' }]; c.checklistSummary = { pending: 0 }; c.checklistTemplate = [];
    c.nonCompliances = [];
    expect(c.canSubmitReviewRound).toBe(true);
    expect(c.submitBlockers).toEqual([]);
    c.checklistItems = [];
    expect(c.submitBlockers.map(b => b.text)).toEqual(['The audit checklist has not been started.']);
    expect(c.canSubmitReviewRound).toBe(false);
  });
  it('counts a progress step only when it is finished', () => {
    const c = workspace(); c.audit = { status: 'IN_PROGRESS' }; c.reportStage = 'DRAFT';
    // Started fieldwork with an empty report draft used to read 3 of 4.
    expect(c.completedProgressStepCount).toBe(1);
    c.audit = { status: 'SUBMITTED' };
    expect(c.completedProgressStepCount).toBe(2);
    c.reportStage = 'FINAL';
    expect(c.completedProgressStepCount).toBe(3);
    c.audit = { status: 'CLOSED' };
    expect(c.completedProgressStepCount).toBe(4);
  });
});
