import { Component, ViewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { WorkspaceToolsComponent, openCommandPalette } from './workspace-tools.component';
import { MenuRegistry } from '../../navigation/menu-registry';
import { applyRememberedGroups, loadOpenGroups, toggleRememberedGroup } from '../../navigation/nav-group-memory';

@Component({ standalone: true, imports: [WorkspaceToolsComponent], template: `<div class="workspace-ui"><app-workspace-tools /></div>` })
class Harness { @ViewChild(WorkspaceToolsComponent) tools!: WorkspaceToolsComponent; }

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

describe('Command palette', () => {
  afterEach(() => { TestBed.resetTestingModule(); vi.restoreAllMocks(); localStorage.clear(); });

  async function setup() {
    const router = { url: '/client/dashboard', navigateByUrl: vi.fn().mockResolvedValue(true) };
    const http = { get: vi.fn(() => of({ results: [
      { type: 'employee', id: 'e1', title: 'Asha Rao', subtitle: 'EMP-7 · Hyderabad', route: '/client/employees/e1' },
      { type: 'branch', id: 'b1', title: 'Payroll Hub', subtitle: 'BR-1', route: '/client/branches/b1' },
    ] })) };
    await TestBed.configureTestingModule({ imports: [Harness], providers: [{ provide: Router, useValue: router }, { provide: HttpClient, useValue: http }] }).compileComponents();
    TestBed.inject(MenuRegistry).publish([
      { label: 'Home', items: [{ label: 'Dashboard', route: '/client/dashboard' }, { label: 'Action Queue', route: '/client/my-work' }] },
      { label: 'Payroll & Workforce', items: [{ label: 'Payroll', route: '/client/payroll' }, { label: 'Employees', route: '/client/employees' }] },
      { label: 'Other portal', items: [{ label: 'Users', route: '/admin/users' }] },
    ]);
    const fixture = TestBed.createComponent(Harness); fixture.detectChanges();
    const tools = fixture.componentInstance.tools;
    const el = fixture.nativeElement as HTMLElement;
    const input = () => el.querySelector<HTMLInputElement>('#module-finder-search')!;
    const key = (k: string) => { input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); fixture.detectChanges(); };
    const type = (v: string) => { input().value = v; input().dispatchEvent(new Event('input')); fixture.detectChanges(); };
    return { fixture, tools, el, input, key, type, router, http };
  }

  it('opens from the header event and lists every menu page of this portal only', async () => {
    const { tools, fixture, el } = await setup();
    openCommandPalette(document); fixture.detectChanges();
    expect(tools.finder.nativeElement.open).toBe(true);
    expect(document.activeElement?.id).toBe('module-finder-search');
    const labels = [...el.querySelectorAll('[role="option"]')].map(o => o.querySelector('.module-finder__label')!.textContent);
    expect(labels).toEqual(['Dashboard', 'Action Queue', 'Payroll', 'Employees']);
    tools.close();
  });

  it('is an ARIA combobox: arrows move the active option, Enter opens it', async () => {
    const { tools, fixture, input, key, type, router } = await setup();
    tools.open(); fixture.detectChanges();
    expect(input().getAttribute('role')).toBe('combobox');
    expect(input().getAttribute('aria-controls')).toBe('module-finder-listbox');
    type('pay');
    const first = input().getAttribute('aria-activedescendant')!;
    expect(document.getElementById(first)?.getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById(first)?.textContent).toContain('Payroll');
    key('ArrowDown');
    expect(input().getAttribute('aria-activedescendant')).not.toBe(first);
    key('ArrowUp');
    expect(input().getAttribute('aria-activedescendant')).toBe(first);
    key('ArrowUp'); // wraps to the last option
    expect(input().getAttribute('aria-activedescendant')).not.toBe(first);
    key('Home');
    expect(input().getAttribute('aria-activedescendant')).toBe(first);
    key('Enter'); await fixture.whenStable();
    expect(router.navigateByUrl).toHaveBeenCalledWith('/client/payroll');
    expect(tools.finder.nativeElement.open).toBe(false);
  });

  it('adds record results grouped by type after typing, and opens one', async () => {
    const { tools, fixture, el, type, key, router, http } = await setup();
    tools.open(); type('a'); await wait(260); fixture.detectChanges();
    expect(http.get).not.toHaveBeenCalled(); // under two characters
    type('as'); await wait(260); fixture.detectChanges();
    expect(http.get).toHaveBeenCalledTimes(1);
    const sections = [...el.querySelectorAll('.module-finder__section')].map(s => s.textContent);
    expect(sections).toEqual(expect.arrayContaining(['Employees', 'Branches']));
    key('End'); key('Enter'); await fixture.whenStable();
    expect(router.navigateByUrl).toHaveBeenLastCalledWith('/client/branches/b1');
  });

  it('remembers recent pages but never records or search text', async () => {
    const { tools, fixture, type, key } = await setup();
    tools.open(); type('employees'); key('Enter'); await fixture.whenStable();
    const stored = localStorage.getItem('statco.palette.recent.client')!;
    expect(JSON.parse(stored)[0].url).toBe('/client/employees');
    tools.open(); type('as'); await wait(260); fixture.detectChanges(); key('End'); key('Enter'); await fixture.whenStable();
    expect(localStorage.getItem('statco.palette.recent.client')).toBe(stored);
    tools.open(); fixture.detectChanges();
    expect(tools.sections()[0].title).toBe('Recent');
    tools.close();
  });
});

describe('Remembered sidebar groups', () => {
  afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

  it('keeps pinned groups open alongside the active one, per portal', () => {
    expect(toggleRememberedGroup('crm', 'Audits', false)).toBe(true);
    const groups = [{ label: 'Home' }, { label: 'Audits' }, { label: 'Monitoring' }] as { label: string; expanded?: boolean }[];
    applyRememberedGroups('crm', groups, g => g.label === 'Home');
    expect(groups.map(g => g.expanded)).toEqual([true, true, false]);
    expect(loadOpenGroups('client').size).toBe(0);
    expect(toggleRememberedGroup('crm', 'Audits', true)).toBe(false);
    expect(loadOpenGroups('crm').has('Audits')).toBe(false);
  });

  it('still works when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(toggleRememberedGroup('crm', 'Audits', false)).toBe(true);
    expect(loadOpenGroups('crm').size).toBe(0);
  });
});
