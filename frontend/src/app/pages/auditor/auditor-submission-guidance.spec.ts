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
  it('lets an audit in correction continue once nothing is left to correct', () => {
    const c = workspace(); c.audit = { status: 'CORRECTION_PENDING' };
    c.ncLoaded = true;
    expect(c.nextStatusActions).toEqual([{ label: 'Continue Fieldwork', status: 'IN_PROGRESS' }]);
    c.nonCompliances = [{ status: 'NC_RAISED' }]; expect(c.nextStatusActions).toEqual([]);
    c.nonCompliances = [{ status: 'ACCEPTED' }]; c.checklistItems = [{ status: 'NON_COMPLIED' }]; expect(c.nextStatusActions).toEqual([]);
    c.checklistItems = [{ status: 'COMPLIED' }]; c.documentsError = 'Could not load'; expect(c.nextStatusActions).toEqual([]);
  });
  it('requires a successful corrections read before showing or executing Continue Fieldwork', () => {
    const c = workspace();
    c.auditId = 'audit';
    c.audit = { status: 'CORRECTION_PENDING' };
    const update = vi.fn(() => new Subject());
    let pending = new Subject<any>();
    Object.assign(c, {
      auditsApi: { auditorGetNonCompliances: () => pending, auditorGetNcOverview: () => new Subject(), auditorUpdateStatus: update },
      toast: { warning: vi.fn(), error: vi.fn() },
    });
    expect(c.nextStatusActions).toEqual([]);
    c.loadNonCompliances();
    expect(c.nextStatusActions).toEqual([]);
    pending.error(new Error('offline'));
    expect(c.nextStatusActions).toEqual([]);
    c.updateAuditStatus('IN_PROGRESS');
    expect(update).not.toHaveBeenCalled();
    pending = new Subject();
    c.loadNonCompliances();
    pending.next({ items: [] });
    expect(c.nextStatusActions).toEqual([]);
    pending.complete();
    expect(c.nextStatusActions[0].label).toBe('Continue Fieldwork');
    pending = new Subject();
    c.loadNonCompliances();
    expect(c.nextStatusActions).toEqual([]);
    pending.next({});
    pending.complete();
    expect(c.nextStatusActions).toEqual([]);
    pending = new Subject();
    c.loadNonCompliances();
    pending.next({ items: [{ status: 'CLOSED' }] });
    pending.complete();
    c.updateAuditStatus('IN_PROGRESS');
    expect(update).toHaveBeenCalledWith('audit', 'IN_PROGRESS', undefined);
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
  it('numbers the steps in working order and keeps reference tabs unnumbered', () => {
    const c = workspace(); c.audit = { status: 'IN_PROGRESS' }; c.nonCompliances = [{ status: 'NC_RAISED' }];
    const steps = c.workspaceTabs.map(t => [t.key, t.step]);
    expect(steps).toEqual([['documents', 1], ['checklist', 2], ['statutory', 3], ['findings', 4], ['corrected', 5], ['submit', 6], ['info', undefined], ['history', undefined]]);
    c.auditMode = 'OFFLINE'; c.nonCompliances = [];
    expect(c.workspaceTabs.map(t => t.key).slice(0, 5)).toEqual(['checklist', 'documents', 'statutory', 'findings', 'submit']);
    expect(c.workspaceTabs.find(t => t.key === 'submit')?.step).toBe(5);
  });
  it('counts a started statutory checklist in Finish Audit, as the server does on submit', () => {
    const c = workspace(); c.audit = { status: 'IN_PROGRESS' };
    c.checklistItems = [{ status: 'COMPLIED' }]; c.checklistSummary = { pending: 0 }; c.checklistTemplate = []; c.nonCompliances = [];
    expect(c.canSubmitReviewRound).toBe(true);
    // Never started: a reminder only, exactly as the server treats it.
    c.statutoryEntry = { session: null, items: [], answers: [] };
    expect(c.canSubmitReviewRound).toBe(true); expect(c.statutoryMeta).toBe('Not started');
    // Started: unanswered points and answers given on a replaced document both block.
    c.statutoryEntry = { session: { audit_mode: 'ONLINE' }, items: [{ id: 1 }, { id: 2 }, { id: 3 }], answers: [{ item_id: 1 }, { item_id: 2, stale: true }] };
    expect(c.statutoryPendingCount).toBe(2); expect(c.statutoryMeta).toBe('2 pending');
    expect(c.canSubmitReviewRound).toBe(false);
    expect(c.submitBlockers).toEqual([{ text: '2 statutory checklist points still need a saved decision.', tab: 'statutory', button: 'Open statutory checklist' }]);
    expect(c.currentFocus.tab).toBe('statutory');
    c.statutoryEntry.answers = [{ item_id: 1 }, { item_id: 2 }, { item_id: 3 }];
    expect(c.canSubmitReviewRound).toBe(true); expect(c.statutoryMeta).toBe('3 answered'); expect(c.currentFocus.tab).toBe('submit');
  });
  it('holds submission while the statutory checklist is loading or could not be read', () => {
    const api = { auditorGetStatutoryEntry: vi.fn() };
    const c: any = new AuditorAuditWorkspaceComponent({} as any, {} as any, api as any, {} as any, {} as any, {} as any, {} as any, {} as any, { markForCheck: vi.fn() } as any, {} as any);
    c.audit = { status: 'IN_PROGRESS' }; c.auditId = 'audit-1';
    c.checklistItems = [{ status: 'COMPLIED' }]; c.checklistSummary = { pending: 0 }; c.checklistTemplate = []; c.nonCompliances = [];
    const reply = new Subject<any>(); api.auditorGetStatutoryEntry.mockReturnValue(reply);
    c.loadStatutoryEntry();
    expect(c.canSubmitReviewRound).toBe(false); expect(c.statutoryMeta).toBe('Loading');
    expect(c.submitReviewGuardMessage).toBe('Load the statutory checklist successfully before submitting.');
    reply.error(new Error('offline'));
    expect(c.statutoryError).toBe(true); expect(c.canSubmitReviewRound).toBe(false); expect(c.statutoryMeta).toBe('Could not load');
    expect(c.submitBlockers.map((b: any) => b.tab)).toEqual(['statutory']);
    // Only a successful reply saying there is no session clears it; a retry resets the error.
    const retry = new Subject<any>(); api.auditorGetStatutoryEntry.mockReturnValue(retry);
    c.loadStatutoryEntry(); expect(c.statutoryError).toBe(false); expect(c.canSubmitReviewRound).toBe(false);
    retry.next({ session: null, items: [], answers: [] }); retry.complete();
    expect(c.canSubmitReviewRound).toBe(true); expect(c.submitBlockers).toEqual([]); expect(c.statutoryMeta).toBe('Not started');
  });
  it('opens on the recommended step once loading finishes, unless a tab was chosen', () => {
    const c: any = workspace(); c.audit = { status: 'IN_PROGRESS' }; c.branchDocuments = []; c.contractorDocuments = [];
    c.auditDocuments = [{ id: 'd', status: 'SUBMITTED' }]; c.reportStatusLoaded = true; c.openRecommended = true;
    c.loadingDocs = true; c.applyRecommendedTab(); expect(c.activeTab).toBe('checklist');
    c.loadingDocs = false; c.applyRecommendedTab(); expect(c.activeTab).toBe(c.currentFocus.tab);
    // Later reloads never move the auditor again.
    c.activeTab = 'findings'; c.applyRecommendedTab(); expect(c.activeTab).toBe('findings');
    // The statutory checklist is another page: clicking its step goes there, auto-open never does.
    const navigate = vi.fn(); c.router = { navigate }; c.auditId = 'audit-1';
    c.switchTab('statutory'); expect(navigate).toHaveBeenCalledWith(['/auditor/entry'], { queryParams: { auditId: 'audit-1' } }); expect(c.activeTab).toBe('findings');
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
  it('does not ask for the older checklist a second time once a statutory checklist is in use', () => {
    const c = workspace(); c.audit = { status: 'IN_PROGRESS' }; c.nonCompliances = [];
    c.checklistItems = [{ status: 'PENDING' }, { status: 'PENDING' }]; c.checklistSummary = { pending: 2 }; c.checklistTemplate = [];
    expect(c.canSubmitReviewRound).toBe(false);
    // Every statutory point has a saved decision: the audit is ready.
    c.statutoryEntry = { session: { audit_mode: 'PHYSICAL' }, items: [{ id: 'p1' }], answers: [{ item_id: 'p1' }] };
    expect(c.checklistOutstanding).toBe(0);
    expect(c.submitBlockers).toEqual([]);
    expect(c.canSubmitReviewRound).toBe(true);
    expect(c.currentFocus.tab).toBe('submit');
    expect(c.workspaceTabs.find(t => t.key === 'checklist')!.meta).toBe('Nothing waiting');
    // Evidence attached to an older point still needs the auditor, as on the server.
    c.checklistItems = [{ status: 'PENDING' }, { status: 'UPLOADED' }];
    expect(c.checklistOutstanding).toBe(1);
    expect(c.submitBlockers.map(b => b.tab)).toEqual(['checklist']);
    expect(c.canSubmitReviewRound).toBe(false);
    expect(c.submitReviewGuardMessage).toContain('Evidence & site inspection');
  });
  it('follows the mode stored with the audit, not the one in the link', () => {
    const c = workspace(); (c as any).urlMode = 'ONLINE';
    c.statutoryEntry = { session: { audit_mode: 'PHYSICAL' }, items: [], answers: [] };
    (c as any).applyAuditMode();
    expect(c.auditMode).toBe('OFFLINE');
    c.statutoryEntry = { session: { audit_mode: 'ONLINE' }, items: [], answers: [] };
    (c as any).urlMode = 'OFFLINE'; (c as any).applyAuditMode();
    expect(c.auditMode).toBe('ONLINE');
    // No statutory checklist: the link still decides, as before.
    c.statutoryEntry = { session: null, items: [], answers: [] }; (c as any).applyAuditMode();
    expect(c.auditMode).toBe('OFFLINE');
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
