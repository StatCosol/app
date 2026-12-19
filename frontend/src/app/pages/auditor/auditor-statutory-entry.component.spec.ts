import '@angular/compiler';
import { describe, expect, it, vi } from 'vitest';
import { AuditorStatutoryEntryComponent } from './auditor-statutory-entry.component';

const proto = AuditorStatutoryEntryComponent.prototype as any;

describe('Statutory audit entry scope', () => {
  it('shows a category by a readable name, not the sheet it was supplied in', () => {
    expect(proto.categoryLabel('Telangana Factory_Part B_2018')).toBe('Telangana Factory – Part B (2018)');
    expect(proto.categoryLabel('Telengana_Excise_2018')).toBe('Telangana – Excise (2018)');
    expect(proto.categoryLabel('PESO 2018')).toBe('PESO (2018)');
    expect(proto.categoryLabel('Telengana_Legal_Metrology_2018')).toBe('Telangana – Legal – Metrology (2018)');
    expect(proto.categoryLabel('Income Tax')).toBe('Income Tax');
    expect(proto.categoryLabel('2018')).toBe('2018');
  });
  it('keeps categories with recorded work ticked when the scope is edited', () => {
    const c: any = {
      items: [{ id: 'a1', category: 'A' }, { id: 'b1', category: 'B' }, { id: 'c1', category: 'C' }],
      saved: { a1: {} }, evidence: {}, documents: { c1: {} }, dirty: new Set<string>(),
      session: { categories: ['A', 'B', 'C'] }, scopeEdit: [] as string[], message: 'x',
    };
    const get = (name: string) => Object.getOwnPropertyDescriptor(proto, name)!.get!.call(c);
    Object.defineProperty(c, 'categoriesWithWork', { get: () => get('categoriesWithWork') });
    expect([...c.categoriesWithWork]).toEqual(['A', 'C']);
    proto.openScopeEdit.call(c);
    expect(c.scopeEdit).toEqual(['A', 'B', 'C']); expect(c.editingScope).toBe(true);
    expect(get('scopeEditChanged')).toBe(false);
    proto.toggleScopeEdit.call(c, 'A', false);
    expect(c.scopeEdit).toContain('A');
    proto.toggleScopeEdit.call(c, 'B', false);
    proto.toggleScopeEdit.call(c, 'D', true);
    expect(c.scopeEdit).toEqual(['A', 'C', 'D']);
    expect(get('scopeEditChanged')).toBe(true);
  });
  it('does not save a scope change while answers or review remarks are unsaved', async () => {
    const put = vi.fn();
    const c: any = {
      scopeEdit: ['A'], scopeEditAcknowledged: true, busy: false, error: '',
      dirty: new Set<string>(['a1']), hasUnsavedReviewRemarks: false, http: { put },
    };
    Object.defineProperty(c, 'hasUnsavedWork', { get: () => Object.getOwnPropertyDescriptor(proto, 'hasUnsavedWork')!.get!.call(c) });
    await proto.saveScopeEdit.call(c);
    expect(put).not.toHaveBeenCalled(); expect(c.error).toMatch(/before changing the scope/);
    c.dirty.clear(); c.hasUnsavedReviewRemarks = true; c.error = '';
    await proto.saveScopeEdit.call(c);
    expect(put).not.toHaveBeenCalled(); expect(c.error).toMatch(/before changing the scope/);
  });
  it('treats an edited artifact brief as unsaved work until it is saved', async () => {
    const getter = (c: any, name: string) => Object.getOwnPropertyDescriptor(proto, name)!.get!.call(c);
    const c: any = {
      session: {}, readonly: false, busy: false, dirty: new Set<string>(), hasUnsavedReviewRemarks: false,
      items: [{ id: 'p1' }], completed: 1, evidence: { p1: 'photo.jpg' }, error: '', message: '',
      artifactBriefs: { p1: 'Form 12 register seen' }, savedBriefs: { p1: 'Form 12 register seen' },
      briefUnsaved: proto.briefUnsaved, fail: proto.fail, base: '/x', auditId: 'audit-1',
    };
    for (const name of ['hasUnsavedBriefs', 'hasUnsavedWork', 'canSubmit'])
      Object.defineProperty(c, name, { get: () => getter(c, name) });
    expect(c.canSubmit).toBe(true);
    c.artifactBriefs.p1 = 'Form 12 register seen, entries up to Nov 2026';
    expect(c.briefUnsaved('p1')).toBe(true);
    expect(c.hasUnsavedWork).toBe(true);
    expect(c.canSubmit).toBe(false);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    expect(proto.canLeave.call(c)).toBe(false);
    expect(confirm).toHaveBeenCalled();
    confirm.mockRestore();
    const { of } = await import('rxjs');
    c.http = { put: vi.fn(() => of({ artifact_brief: 'Form 12 register seen, entries up to Nov 2026' })) };
    await proto.saveArtifactBrief.call(c, { id: 'p1' });
    expect(c.hasUnsavedWork).toBe(false);
    expect(c.canSubmit).toBe(true);
    // Trailing spaces are not a change; a brief typed with no artifact is.
    c.artifactBriefs.p1 += '  ';
    expect(c.hasUnsavedBriefs).toBe(false);
    c.artifactBriefs.p2 = 'typed before upload';
    expect(c.hasUnsavedBriefs).toBe(true);
  });
  it('drops an AI reply that arrives after the auditor moved to another audit', async () => {
    const { Subject } = await import('rxjs');
    const reply = new Subject<any>();
    const c: any = {
      readonly: false, busy: false, aiLoading: new Set<string>(), aiScrutiny: {}, aiFailures: {}, aiQueued: new Set<string>(), drafts: {}, artifactBriefs: {},
      savedBriefs: {}, aiEpoch: 0, error: '', message: '', base: '/x', auditId: 'audit-a',
      http: { post: vi.fn(() => reply) }, fail: proto.fail, resetAiState: proto.resetAiState, stopAiPoll: proto.stopAiPoll,
    };
    const pending = proto.scrutinize.call(c, { id: 'p1' });
    expect(c.aiLoading.has('p1')).toBe(true);
    // The auditor opens another audit, which shares the point id, and asks again there.
    c.resetAiState();
    c.auditId = 'audit-b';
    c.aiLoading.add('p1');
    reply.next({ suggestedStatus: 'NON_COMPLIED', suggestedRemarks: 'finding for audit A' });
    reply.complete();
    await pending;
    expect(c.aiScrutiny.p1).toBeUndefined();
    expect(c.message).toBe('');
    expect(c.aiLoading.has('p1')).toBe(true);
    // A reply for the audit still on screen is kept.
    const current = new Subject<any>();
    c.http.post = vi.fn(() => current);
    c.aiLoading.clear();
    const second = proto.scrutinize.call(c, { id: 'p1' });
    current.next({ suggestedStatus: 'COMPLIED', suggestedRemarks: 'finding for audit B' });
    current.complete();
    await second;
    expect(c.aiScrutiny.p1.suggestedRemarks).toBe('finding for audit B');
    expect(c.aiLoading.has('p1')).toBe(false);
  });
  function aiContext(extra: any = {}) {
    const c: any = {
      session: { audit_mode: 'ONLINE' }, items: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }, { id: 'p4' }],
      saved: {}, aiScrutiny: {}, aiFailures: {}, aiQueued: new Set<string>(), repeatNcs: {},
      documents: {}, evidence: {}, aiPollsLeft: 0, aiPoll: null, category: '', search: '', statusFilter: '',
      stopAiPoll: proto.stopAiPoll, scheduleAiPoll: vi.fn(), aiDraftWaiting: proto.aiDraftWaiting, ...extra,
    };
    for (const name of ['filtered', 'aiReadyCount', 'aiFailedCount', 'aiScrutinisable'])
      Object.defineProperty(c, name, { get: () => Object.getOwnPropertyDescriptor(proto, name)!.get!.call(c) });
    return c;
  }
  it('shows the drafts AI wrote on upload, the reason for a failure, and ignores a draft about a replaced document', () => {
    const c = aiContext();
    proto.applyServerDrafts.call(c, {
      aiDrafts: [
        { item_id: 'p1', state: 'READY', stale: false, suggested_status: 'COMPLIED', suggested_remarks: 'Licence valid', confidence: 'HIGH', source_file: 'licence.pdf' },
        { item_id: 'p2', state: 'FAILED', stale: false, failure_code: 'UNREADABLE', failure_reason: 'AI could not read scan.pdf. The file is password protected.' },
        { item_id: 'p3', state: 'READY', stale: true, suggested_remarks: 'About the old file' },
        { item_id: 'p4', state: 'QUEUED', stale: false },
      ],
      repeatNcs: [{ item_id: 'p2', count: 2, audit_code: 'AUD-2025-007', period_code: '2025-10' }],
    });
    expect(c.aiScrutiny.p1).toMatchObject({ suggestedStatus: 'COMPLIED', suggestedRemarks: 'Licence valid', sourceFile: 'licence.pdf' });
    expect(c.aiScrutiny.p3).toBeUndefined();
    expect(c.aiFailures.p2.reason).toContain('password protected');
    expect([...c.aiQueued]).toEqual(['p4']);
    expect(c.repeatNcs.p2).toMatchObject({ count: 2, audit_code: 'AUD-2025-007' });
    expect(c.aiReadyCount).toBe(1);
    expect(c.aiFailedCount).toBe(1);
    // Nothing is polling unless a run was started in this sitting.
    expect(c.scheduleAiPoll).not.toHaveBeenCalled();
    c.statusFilter = 'AI_READY'; expect(c.filtered.map((p: any) => p.id)).toEqual(['p1']);
    c.statusFilter = 'AI_FAILED'; expect(c.filtered.map((p: any) => p.id)).toEqual(['p2']);
    // A saved point no longer counts as a waiting draft or a failure.
    c.saved = { p1: { status: 'COMPLIED' }, p2: { status: 'NON_COMPLIED' } };
    expect(c.aiReadyCount).toBe(0); expect(c.aiFailedCount).toBe(0);
  });
  it('counts only unanswered points with something to read as ready for AI', () => {
    const c = aiContext({ documents: { p1: { id: 'd1' }, p2: { id: 'd2' } }, saved: { p2: {} } });
    expect(c.aiScrutinisable).toBe(1);
    c.session = { audit_mode: 'PHYSICAL' }; c.evidence = { p3: 'photo.jpg', p4: 'register.pdf' };
    expect(c.aiScrutinisable).toBe(2);
    c.aiQueued.add('p3');
    expect(c.aiScrutinisable).toBe(1);
  });
  it('keeps the reason on the point when a retry fails, and clears it when one succeeds', async () => {
    const { of, throwError } = await import('rxjs');
    const c = aiContext({
      readonly: false, busy: false, aiLoading: new Set<string>(), aiEpoch: 0, drafts: {}, artifactBriefs: {},
      error: '', message: '', base: '/x', auditId: 'audit-1', fail: proto.fail,
      http: { post: vi.fn(() => throwError(() => ({ error: { message: 'AI could not read scan.pdf. The scan is too faint.' } }))) },
    });
    await proto.scrutinize.call(c, { id: 'p1' });
    expect(c.aiFailures.p1.reason).toContain('too faint');
    expect(c.aiScrutiny.p1).toBeUndefined();
    c.http.post = vi.fn(() => of({ suggestedStatus: 'COMPLIED', suggestedRemarks: 'Readable now' }));
    await proto.scrutinize.call(c, { id: 'p1' });
    expect(c.aiFailures.p1).toBeUndefined();
    expect(c.aiScrutiny.p1.suggestedRemarks).toBe('Readable now');
    // A later attempt that fails does not take the good draft away.
    c.http.post = vi.fn(() => throwError(() => ({ error: { message: 'The AI service did not answer.' } })));
    await proto.scrutinize.call(c, { id: 'p1' });
    expect(c.aiScrutiny.p1.suggestedRemarks).toBe('Readable now');
    expect(c.aiFailures.p1).toBeUndefined();
    expect(c.error).toContain('earlier AI draft is kept');
  });
  it('says plainly when scrutinise-all finds nothing to read', async () => {
    const { of } = await import('rxjs');
    const c = aiContext({
      readonly: false, busy: false, aiEpoch: 0, error: '', message: '', base: '/x', auditId: 'audit-1', fail: proto.fail,
      session: { audit_mode: 'PHYSICAL' }, applyServerDrafts: vi.fn(), aiFinishedMessage: proto.aiFinishedMessage,
      http: { post: vi.fn(() => of({ queued: 0, alreadyDrafted: 0, nothingToRead: 29, remaining: 0 })), get: vi.fn(() => of({})) },
    });
    await proto.scrutinizeAll.call(c);
    expect(c.http.post).toHaveBeenCalledWith('/x/audit-1/ai-scrutiny/pending', {});
    expect(c.message).toContain('Upload an artifact on a point first');
    c.http.post = vi.fn(() => of({ queued: 3, alreadyDrafted: 1, nothingToRead: 0, remaining: 0 }));
    await proto.scrutinizeAll.call(c);
    // Nothing is still queued in this stub, so the run reads as finished.
    expect(c.message).toContain('AI scrutiny finished');
    expect(c.applyServerDrafts).toHaveBeenCalledTimes(2);
    expect(c.busy).toBe(false);
  });
  it('selects or clears every category, and counts the points chosen', () => {
    const c = { categories: [{ name: 'A', count: 10 }, { name: 'B', count: 5 }], scope: [] as string[] };
    const count = () => Object.getOwnPropertyDescriptor(proto, 'scopeCount')!.get!.call(c);
    expect(count()).toBe(0);
    proto.selectAllScope.call(c, true);
    expect(c.scope).toEqual(['A', 'B']);
    expect(count()).toBe(15);
    proto.selectAllScope.call(c, false);
    expect(c.scope).toEqual([]);
  });
});
