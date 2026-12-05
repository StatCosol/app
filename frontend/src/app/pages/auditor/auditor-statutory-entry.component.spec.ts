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
