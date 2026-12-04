import '@angular/compiler';
import { describe, expect, it } from 'vitest';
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
