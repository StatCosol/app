import { AuditorAuditWorkspaceComponent } from './auditor-audit-workspace.component';
import { vi } from 'vitest';
import { Subject } from 'rxjs';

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
  it('offers each Correction needed point that no finding mentions, and fills the form from it', () => {
    const c = workspace(); (c as any).toast = { info: vi.fn() };
    c.checklistItems = [
      { id: '1', status: 'NON_COMPLIED', itemLabel: 'Fire Safety Certificate', remarks: 'Expired in March' },
      { id: '2', status: 'NON_COMPLIED', itemLabel: 'Building Stability Certificate', remarks: '' },
      { id: '3', status: 'COMPLIED', itemLabel: 'Factory licence' },
    ];
    c.observations = [{ observation: 'building stability certificate not renewed' }];
    expect(c.pointsWithoutFinding.map(i => i.id)).toEqual(['1']);
    // Left over from another point, typed or drafted: none of it may follow the new finding.
    c.observationForm = { categoryId: 'cat', observation: 'Old', consequences: 'Old penalty', complianceRequirements: 'Old rule', elaboration: 'Old', clause: 'Sec 6', recommendation: 'Old action', risk: 'HIGH' };
    const decide = vi.fn(() => ({ subscribe: vi.fn() }));
    (c as any).copilotApi = { decide }; c.auditId = 'a1'; c.copilotDraft = { id: 'd1' } as any; c.copilotItemId = '2'; c.aiDraft = { aiModel: 'x' } as any;
    c.startFindingFromPoint(c.pointsWithoutFinding[0]);
    expect(c.observationForm).toEqual({ categoryId: '', observation: 'Fire Safety Certificate', consequences: '', complianceRequirements: '', elaboration: 'Expired in March', clause: '', recommendation: '', risk: 'MEDIUM' });
    expect(decide).toHaveBeenCalledWith('a1', 'd1', { decision: 'REJECT' });
    expect(c.copilotDraft).toBeNull(); expect(c.copilotItemId).toBe(''); expect(c.aiDraft).toBeNull();
    expect(c.findingPointId).toBe('1'); expect(c.findingPoint?.itemLabel).toBe('Fire Safety Certificate');
    // Once a finding is saved against the point it is covered, whatever its wording.
    c.observations = [{ observation: 'NOC lapsed', checklistItemId: '1' }];
    expect(c.pointsWithoutFinding.map(i => i.id)).toEqual(['2']);
  });
  it('links a co-pilot draft to the point it was requested for, not the one selected when it arrives', () => {
    const c = workspace(); (c as any).toast = { success: vi.fn(), error: vi.fn() };
    c.checklistItems = [{ id: 'A', status: 'NON_COMPLIED', itemLabel: 'Point A' }, { id: 'B', status: 'NON_COMPLIED', itemLabel: 'Point B' }];
    const reply = new Subject<any>();
    const draftObservation = vi.fn(() => reply);
    (c as any).copilotApi = { draftObservation }; c.auditId = 'a1'; c.copilotItemId = 'A';
    c.draftObservationWithCopilot();
    c.copilotItemId = 'B';
    reply.next({ id: 'd1', observation: 'Draft about A', risk: 'HIGH' }); reply.complete();
    expect(draftObservation).toHaveBeenCalledWith('a1', 'A');
    expect(c.findingPointId).toBe('A'); expect(c.copilotItemId).toBe('A');
    expect(c.findingPoint?.itemLabel).toBe('Point A');
  });
  it('names the checklist point of a linked observation, and keeps a missing observation out of the blockers', () => {
    const c = workspace(); c.audit = { status: 'IN_PROGRESS' };
    c.checklistItems = [{ id: '1', status: 'NON_COMPLIED', itemLabel: 'Fire Safety Certificate' }];
    c.checklistSummary = { pending: 0 }; c.checklistTemplate = []; c.nonCompliances = []; c.observations = [];
    expect(c.pointLabel('1')).toBe('Fire Safety Certificate');
    expect(c.pointLabel('gone')).toBe(''); expect(c.pointLabel(null)).toBe('');
    // A reminder only: the server does not require an observation per point.
    expect(c.pointsWithoutFinding).toHaveLength(1);
    expect(c.submitBlockers.some(b => /observation/i.test(b.text))).toBe(false);
    expect(c.workspaceTabs.find(t => t.key === 'findings')?.label).toBe('Observations');
  });
  it('creates observations for the points without one, and loads a saved observation for editing', () => {
    const c: any = workspace(); c.audit = { status: 'IN_PROGRESS' }; c.auditId = 'audit-1';
    c.checklistItems = [{ id: '1', status: 'NON_COMPLIED', itemLabel: 'Fire NOC' }, { id: '2', status: 'NON_COMPLIED', itemLabel: 'Form XII' }];
    c.observations = [{ id: 'o1', checklistItemId: '2', observation: 'Form XII', risk: null, status: 'OPEN', elaboration: 'Not kept' }];
    const bulk$ = new Subject<any>(); const update$ = new Subject<any>();
    c.observationsApi = { createFromChecklistPoints: vi.fn(() => bulk$), update: vi.fn(() => update$) };
    c.toast = { success: vi.fn(), info: vi.fn(), error: vi.fn() };
    c.loadObservations = vi.fn(); c.loadChecklist = vi.fn();
    c.createObservationsForPoints();
    expect(c.observationsApi.createFromChecklistPoints).toHaveBeenCalledWith('audit-1', ['1']);
    bulk$.next({ created: 1 }); bulk$.complete();
    expect(c.toast.success).toHaveBeenCalledWith(expect.stringContaining('1 observation created'));
    expect(c.loadObservations).toHaveBeenCalled(); expect(c.busy).toBe(false);

    c.findingPointId = '1';
    c.editObservation(c.observations[0]);
    expect(c.editingObservationId).toBe('o1'); expect(c.findingPointId).toBe('');
    expect(c.observationForm).toMatchObject({ observation: 'Form XII', elaboration: 'Not kept', risk: 'MEDIUM', recommendation: '' });
    c.observationForm.risk = 'HIGH'; c.observationForm.recommendation = ' Maintain the register ';
    c.submitObservation();
    expect(c.observationsApi.update).toHaveBeenCalledWith('o1', expect.objectContaining({ risk: 'HIGH', recommendation: 'Maintain the register', observation: 'Form XII' }));
    expect(c.observationsApi.update.mock.calls[0][1]).toHaveProperty('categoryId', null);
    update$.next({}); update$.complete();
    expect(c.editingObservationId).toBe(''); expect(c.observationForm.observation).toBe('');
    expect(c.canEditObservation({ id: 'o2', status: 'CLOSED' })).toBe(false);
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
