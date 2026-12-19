import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyRememberedGroups, loadOpenGroups, toggleRememberedGroup } from './nav-group-memory';

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; },
    clear: () => data.clear(),
    getItem: (k: string) => data.get(k) ?? null,
    key: (i: number) => [...data.keys()][i] ?? null,
    removeItem: (k: string) => { data.delete(k); },
    setItem: (k: string, v: string) => { data.set(k, String(v)); },
  };
}

describe('Remembered sidebar groups', () => {
  beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it('collapses previously open groups when another group is opened (accordion), per portal', () => {
    expect(toggleRememberedGroup('crm', 'Audits', false)).toBe(true);
    expect(loadOpenGroups('crm').has('Audits')).toBe(true);
    expect(toggleRememberedGroup('crm', 'Monitoring', false)).toBe(true);
    expect([...loadOpenGroups('crm')]).toEqual(['Monitoring']);
    const groups = [{ label: 'Home' }, { label: 'Audits' }, { label: 'Monitoring' }] as { label: string; expanded?: boolean }[];
    applyRememberedGroups('crm', groups, g => g.label === 'Home');
    expect(groups.map(g => g.expanded)).toEqual([true, false, false]);
    expect(loadOpenGroups('client').size).toBe(0);
    expect(toggleRememberedGroup('crm', 'Monitoring', true)).toBe(false);
    expect(loadOpenGroups('crm').size).toBe(0);
  });

  it('ignores corrupt stored values', () => {
    localStorage.setItem('statco.nav.openGroups.crm', '{"not":"a list"}');
    expect(loadOpenGroups('crm').size).toBe(0);
    localStorage.setItem('statco.nav.openGroups.crm', 'not json');
    expect(loadOpenGroups('crm').size).toBe(0);
  });

  it('still works when storage is unavailable', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
    });
    expect(toggleRememberedGroup('crm', 'Audits', false)).toBe(true);
    expect(loadOpenGroups('crm').size).toBe(0);
  });
});
