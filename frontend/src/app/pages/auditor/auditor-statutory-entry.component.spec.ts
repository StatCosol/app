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
      readonly: false, busy: false, aiLoading: new Set<string>(), aiScrutiny: {}, drafts: {}, artifactBriefs: {},
      savedBriefs: {}, aiEpoch: 0, error: '', message: '', base: '/x', auditId: 'audit-a',
      http: { post: vi.fn(() => reply) }, fail: proto.fail, resetAiState: proto.resetAiState,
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
