import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditorCrossRegisterCheckComponent, CrossCheckView } from './auditor-cross-register-check.component';
import { AuditorStatutoryEntryComponent } from './auditor-statutory-entry.component';

const base: CrossCheckView = { configured: true, limit: 12, mode: 'ONLINE', state: 'NONE', available: 3, stale: false };
const ready: CrossCheckView = {
  ...base,
  state: 'READY',
  summary: 'Three registers compared.',
  updatedAt: '2026-12-11T09:00:00Z',
  findings: [
    {
      title: 'Headcount differs',
      detail: 'Document 1 lists 140 workers; Document 2 pays PF for 132.',
      severity: 'HIGH',
      documents: [
        { number: 1, filename: 'muster-roll.pdf', itemId: 'p1', serial: 4 },
        { number: 2, filename: 'pf-challan.pdf', itemId: 'p2', serial: 9 },
      ],
    },
  ],
  sources: [
    { number: 1, filename: 'muster-roll.pdf', itemId: 'p1', serial: 4, head: 'Registers', read: 'TEXT', note: '' },
    { number: 2, filename: 'pf-challan.pdf', itemId: 'p2', serial: 9, head: 'PF', read: 'IMAGE', note: 'Read as a scanned image.' },
    { number: 3, filename: 'licence.pdf', itemId: 'p3', serial: 1, head: 'Licence', read: 'UNREADABLE', note: 'The file is password protected.' },
  ],
};

describe('Cross-register check panel', () => {
  let fixture: ComponentFixture<AuditorCrossRegisterCheckComponent>;
  let http: HttpTestingController;
  const el = () => fixture.nativeElement as HTMLElement;
  const text = () => el().textContent || '';
  const button = () => el().querySelector('[data-testid=cross-check-run]') as HTMLButtonElement;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AuditorCrossRegisterCheckComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    fixture = TestBed.createComponent(AuditorCrossRegisterCheckComponent);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => {
    fixture.destroy();
    http.verify();
    vi.useRealTimers();
  });
  async function open(view: CrossCheckView, readonly = false) {
    fixture.componentRef.setInput('auditId', 'audit-1');
    fixture.componentRef.setInput('readonly', readonly);
    fixture.detectChanges();
    http.expectOne((r) => r.method === 'GET' && r.url.endsWith('/audit-1/cross-check')).flush(view);
    await fixture.whenStable();
    fixture.detectChanges();
  }

  it('offers the check when there are at least two documents', async () => {
    await open(base);
    expect(text()).toContain('3 different documents on this audit');
    expect(button().disabled).toBe(false);
    expect(button().textContent).toContain('Run cross-register check');
  });

  it('reads the panel again when a document of the same audit is added or replaced', async () => {
    await open({ ...base, available: 1 });
    expect(button().disabled).toBe(true);
    // The auditor uploads a second artifact: the page counts the change.
    fixture.componentRef.setInput('documentsChanged', 1);
    fixture.detectChanges();
    http.expectOne((r) => r.method === 'GET' && r.url.endsWith('/audit-1/cross-check')).flush({ ...base, available: 2 });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(button().disabled).toBe(false);
    // A finished check whose document is then replaced shows as out of date.
    fixture.componentRef.setInput('documentsChanged', 2);
    fixture.detectChanges();
    http.expectOne((r) => r.method === 'GET' && r.url.endsWith('/audit-1/cross-check')).flush({ ...ready, stale: true });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(text()).toContain('Headcount differs');
    expect(el().querySelector('[data-testid=cross-check-stale]')).not.toBeNull();
  });
  it('explains why the check cannot run', async () => {
    await open({ ...base, available: 1 });
    expect(button().disabled).toBe(true);
    expect(button().title).toContain('at least two different documents');
    fixture.componentInstance.view = { ...base, configured: false };
    expect(fixture.componentInstance.runTitle(fixture.componentInstance.view)).toContain('not configured');
    expect(fixture.componentInstance.runTitle({ ...base, mode: 'PHYSICAL', available: 0 })).toContain('onsite artifacts');
  });

  it('lists each contradiction with the documents it is between, and what was read', async () => {
    await open(ready);
    expect(text()).toContain('Three registers compared.');
    expect(text()).toContain('Headcount differs');
    expect(text()).toContain('140 workers');
    const pills = [...el().querySelectorAll('.pill')].map((p) => (p.textContent || '').replace(/\s+/g, ' ').trim());
    expect(pills).toEqual(['muster-roll.pdf · point 4', 'pf-challan.pdf · point 9']);
    expect(text()).toContain('2 compared of 3');
    expect(text()).toContain('Could not be read');
    expect(text()).toContain('password protected');
    expect(text()).toContain('not findings');
    expect(button().textContent).toContain('Run again');
  });

  it('opens the point a document belongs to', async () => {
    await open(ready);
    const opened: string[] = [];
    fixture.componentInstance.openPoint.subscribe((id) => opened.push(id));
    (el().querySelectorAll('.pill')[1] as HTMLButtonElement).click();
    expect(opened).toEqual(['p2']);
  });

  it('says when nothing contradicts, without calling the documents correct', async () => {
    await open({ ...ready, findings: [] });
    expect(el().querySelector('[data-testid=cross-check-clean]')!.textContent).toContain('does not confirm each document is');
  });

  it('warns when documents changed after the check, and shows why a check failed', async () => {
    await open({ ...ready, stale: true });
    expect(el().querySelector('[data-testid=cross-check-stale]')!.textContent).toContain('added or replaced');
    fixture.componentRef.setInput('auditId', 'audit-2');
    fixture.detectChanges();
    http
      .expectOne((r) => r.url.endsWith('/audit-2/cross-check'))
      .flush({ ...base, state: 'FAILED', failureReason: 'AI could read only one of the documents.' });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el().querySelector('[data-testid=cross-check-failed]')!.textContent).toContain('only one of the documents');
    expect(text()).not.toContain('Headcount differs');
  });

  it('starts a check, waits for it, and shows the result', async () => {
    vi.useFakeTimers();
    await open(base);
    button().click();
    http.expectOne((r) => r.method === 'POST' && r.url.endsWith('/audit-1/cross-check')).flush({ state: 'QUEUED' });
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
    expect(button().disabled).toBe(true);
    expect(text()).toContain('AI is reading and comparing');
    await vi.advanceTimersByTimeAsync(5000);
    http.expectOne((r) => r.method === 'GET').flush({ ...base, state: 'QUEUED' });
    await vi.advanceTimersByTimeAsync(5000);
    http.expectOne((r) => r.method === 'GET').flush(ready);
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
    expect(text()).toContain('Headcount differs');
    await vi.advanceTimersByTimeAsync(20000);
    http.expectNone((r) => r.method === 'GET');
  });

  it('shows the server reason when a check is refused', async () => {
    await open(base);
    button().click();
    http
      .expectOne((r) => r.method === 'POST')
      .flush({ message: 'Audit entry already submitted' }, { status: 409, statusText: 'Conflict' });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(text()).toContain('Audit entry already submitted');
    expect(button().disabled).toBe(false);
  });

  it('gives a read-only audit the result without the button, and stays out of the way when it cannot load', async () => {
    await open(ready, true);
    expect(button()).toBeNull();
    expect(text()).toContain('Headcount differs');
    fixture.componentRef.setInput('auditId', 'audit-3');
    fixture.detectChanges();
    http.expectOne((r) => r.url.endsWith('/audit-3/cross-check')).flush('down', { status: 500, statusText: 'Server Error' });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el().querySelector('[data-testid=cross-check]')).toBeNull();
  });
});

describe('Statutory audit entry: showing one point', () => {
  it('clears the filters and turns to the page the point is on', () => {
    const proto = AuditorStatutoryEntryComponent.prototype as any;
    const c: any = {
      items: Array.from({ length: 45 }, (_, i) => ({ id: 'p' + i, serial: i + 1, category: 'Cat_2018' })),
      pageSize: 20, page: 1, category: 'Other', statusFilter: 'COMPLIED', search: 'wage', message: '',
      categoryLabel: proto.categoryLabel,
    };
    proto.showPoint.call(c, 'p41');
    expect(c.page).toBe(3);
    expect([c.category, c.statusFilter, c.search]).toEqual(['', '', '']);
    expect(c.message).toContain('Showing point 42');
    proto.showPoint.call(c, 'not-in-scope');
    expect(c.page).toBe(3);
  });
});
