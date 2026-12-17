import '@angular/compiler';
import { Component, Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { page } from 'vitest/browser';
import { ThreadFiltersComponent } from '../../shared/thread/components/thread-filters/thread-filters.component';
import { DataTableComponent } from '../../shared/ui/data-table/data-table.component';
import { AuditorStatutoryEntryComponent } from './auditor-statutory-entry.component';

const FINGER = 32;
const height = (node: Element | null) => Math.round(node!.getBoundingClientRect().height);

async function render<T>(type: Type<T>, state: Record<string, unknown> = {}) {
  TestBed.configureTestingModule({
    imports: [type],
    providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
  });
  const fixture = TestBed.createComponent(type);
  Object.assign(fixture.componentInstance as any, state);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement };
}

/** A data table on a portal page, where the shared workspace styles apply. */
@Component({
  standalone: true,
  imports: [DataTableComponent],
  template: `<div class="workspace-ui"><main><ui-data-table [columns]="columns" [data]="rows" /></main></div>`,
})
class ApprovalsTable {
  columns = ['Request', 'Client', 'Status', 'Raised'].map((header) => ({ key: header.toLowerCase(), header }));
  rows = [{ request: 'Audit date change', client: 'Alpha', status: 'Pending', raised: '2079-01-10' }];
}

describe('Small links and boxes are big enough to tap on a phone', () => {
  beforeEach(async () => page.viewport(375, 812));
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('checklist page links: Assigned audits, CRM queries, Review workspace documents & reports', async () => {
    vi.spyOn(AuditorStatutoryEntryComponent.prototype, 'ngOnInit').mockImplementation(async () => {});
    const audit = { id: 'a1', auditCode: 'AUD-2079-012', periodCode: '2079-01', status: 'IN_PROGRESS' };
    const { el } = await render(AuditorStatutoryEntryComponent, { loading: false, auditId: 'a1', audit });
    const links = [...el.querySelectorAll('a')].filter((a) => /Assigned audits|CRM queries|Review workspace/.test(a.textContent!));
    expect(links.map((a) => a.textContent!.trim())).toEqual(['Assigned audits', 'CRM queries', 'Review workspace documents & reports']);
    expect(links.map(height).every((h) => h >= FINGER)).toBe(true);
  });

  it('Messages "Unread only"', async () => {
    const { el } = await render(ThreadFiltersComponent);
    expect(height(el.querySelector('#tf-unread')!.closest('label'))).toBeGreaterThanOrEqual(FINGER);
  });

  it('table column picker: the Columns toggle and each column choice', async () => {
    const { el, fixture } = await render(ApprovalsTable);
    const details = el.querySelector('ui-data-table details') as HTMLDetailsElement;
    details.open = true;
    fixture.detectChanges();
    expect(height(details.querySelector('summary'))).toBeGreaterThanOrEqual(FINGER);
    const choices = [...details.querySelectorAll('.column-options label')];
    expect(choices).toHaveLength(4);
    expect(choices.map(height).every((h) => h >= FINGER)).toBe(true);
  });
});
