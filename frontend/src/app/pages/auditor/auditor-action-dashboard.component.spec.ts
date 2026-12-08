import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import {
  AuditorActionDashboardComponent,
  deadlineDays,
} from './auditor-action-dashboard.component';
import { page } from 'vitest/browser';
const audit = {
  auditId: 'audit-a',
  auditCode: 'AUD-123',
  clientId: 'c1',
  clientName: 'Example Client',
  branchId: 'b1',
  branchName: 'Plant',
  scheduleId: 's1',
  scheduleTitle: 'November review',
  periodCode: '2026-11',
  auditType: 'CONTRACTOR',
  contractorName: 'Example Vendor',
  dueDate: '2026-12-07',
  status: 'SUBMITTED',
  deadlineActionable: true,
  actions: [
    {
      kind: 'CORRECTION',
      text: '2 corrected documents awaiting verification.',
      tab: 'corrected',
      button: 'Verify corrections',
    },
  ],
};
describe('Auditor action dashboard', () => {
  let fixture: ComponentFixture<AuditorActionDashboardComponent>;
  let http: HttpTestingController;
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AuditorActionDashboardComponent],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
    }).compileComponents();
    fixture = TestBed.createComponent(AuditorActionDashboardComponent);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => {
    http.verify();
    fixture.destroy();
  });
  function load(items: any[] = [audit]) {
    fixture.detectChanges();
    http
      .expectOne((r) => r.url.endsWith('/auditor/action-dashboard'))
      .flush({ today: '2026-12-07', items });
    fixture.detectChanges();
  }
  it('opens the exact audit and correction tab with its scope', () => {
    load();
    const link = fixture.nativeElement.querySelector('.audit-card a');
    expect(link.getAttribute('href')).toContain('/auditor/audits/audit-a/workspace');
    expect(link.getAttribute('href')).toContain('tab=corrected');
    expect(link.getAttribute('href')).toContain('scheduleId=s1');
    expect(fixture.nativeElement.textContent).toContain('Example Vendor');
    expect(fixture.nativeElement.querySelector('table')).toBeNull();
    expect(fixture.nativeElement.querySelector('.deadline').textContent).toContain('07 Dec 2026');
  });
  it('heads each card with the audit number and labels events in plain words', () => {
    load([
      audit,
      {
        ...audit,
        auditId: 'audit-b',
        auditCode: 'AUD-456',
        scheduleId: null,
        scheduleTitle: null,
        actions: [
          { kind: 'UPLOAD', text: '3 uploaded', tab: 'documents', button: 'Review uploads' },
          { kind: 'MISSING', text: '2 missing', tab: 'checklist', button: 'View' },
          { kind: 'AI_READY', text: '1 ready', tab: 'checklist', button: 'Review' },
        ],
      },
    ]);
    const cards = Array.from(
      fixture.nativeElement.querySelectorAll('.audit-card'),
    ) as HTMLElement[];
    expect(cards[0].querySelector('h3')!.textContent).toContain('Audit AUD-123');
    expect(cards[0].querySelector('.reference')!.textContent).toContain(
      'Schedule: November review',
    );
    expect(cards[1].querySelector('h3')!.textContent).toContain('Audit AUD-456');
    expect(cards[1].querySelector('.reference')).toBeNull();
    const text = fixture.nativeElement.textContent;
    expect(text).not.toContain('Standalone audit assignment');
    expect(text).not.toContain('Schedule ID');
    const labels = (card: HTMLElement) =>
      Array.from(card.querySelectorAll('.event')).map((e) => e.textContent!.trim());
    expect(labels(cards[0])).toEqual(['Resubmitted']);
    expect(labels(cards[1])).toEqual([
      'Documents uploaded',
      'Upload pending',
      'AI review completed',
    ]);
  });
  it('opens saved statutory scope without requiring reselection', () => {
    load([
      {
        ...audit,
        actions: [
          {
            kind: 'STATUTORY',
            tab: 'statutory',
            text: 'Existing imported checklist',
            button: 'Continue statutory checklist',
          },
        ],
      },
    ]);
    const href = fixture.nativeElement.querySelector('.audit-card a').getAttribute('href');
    expect(href).toContain('/auditor/entry?auditId=audit-a');
  });
  it('uses explicit action eligibility for submitted audits with draft reports', () => {
    load();
    expect(fixture.componentInstance.count('TODAY')).toBe(1);
    expect(fixture.componentInstance.count('CORRECTION')).toBe(1);
  });
  it('does not count a report awaiting CRM as overdue auditor work', () => {
    load([{ ...audit, dueDate: '2026-12-01', deadlineActionable: false }]);
    expect(fixture.componentInstance.count('OVERDUE')).toBe(0);
    expect(fixture.componentInstance.dueLabel({ ...audit, dueDate: '2026-12-01', deadlineActionable: false })).toBe('Awaiting review');
  });
  it('filters by vendor and does not mix clients', () => {
    load();
    fixture.componentInstance.search = 'other';
    expect(fixture.componentInstance.filtered.length).toBe(0);
    fixture.componentInstance.search = 'Example Vendor';
    expect(fixture.componentInstance.filtered.length).toBe(1);
    fixture.componentInstance.client = 'c2';
    expect(fixture.componentInstance.filtered.length).toBe(0);
  });
  it('shows failure instead of zero counts and recovers on retry', () => {
    fixture.detectChanges();
    http
      .expectOne((r) => r.url.endsWith('/auditor/action-dashboard'))
      .flush({}, { status: 500, statusText: 'error' });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role=alert]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.deadlines')).toBeNull();
    fixture.componentInstance.refresh();
    http
      .expectOne((r) => r.url.endsWith('/auditor/action-dashboard'))
      .flush({ today: '2026-12-07', items: [audit] });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.audit-card')).not.toBeNull();
  });
  it('cancels a superseded refresh', () => {
    fixture.detectChanges();
    const first = http.expectOne((r) => r.url.endsWith('/auditor/action-dashboard'));
    fixture.componentInstance.refresh();
    expect(first.cancelled).toBe(true);
    http
      .expectOne((r) => r.url.endsWith('/auditor/action-dashboard'))
      .flush({ today: '2026-12-07', items: [] });
  });
  it('paginates without duplicating component counts', () => {
    load(Array.from({ length: 12 }, (_, i) => ({ ...audit, auditId: 'a' + i })));
    expect(fixture.componentInstance.visible.length).toBe(10);
    fixture.componentInstance.page = 2;
    expect(fixture.componentInstance.visible.length).toBe(2);
    expect(fixture.componentInstance.count('TODAY')).toBe(12);
  });
  it('compares dates without a browser timezone shift', () => {
    expect(deadlineDays('2026-12-07', '2026-12-06')).toBe(-1);
    expect(deadlineDays('2026-12-07', null)).toBeNull();
  });
  for (const width of [390, 768, 1440])
    it('keeps action controls inside the viewport at ' + width, async () => {
      await page.viewport(width, 900);
      load();
      const el = fixture.nativeElement.querySelector('.action-dashboard');
      expect(el.scrollWidth).toBeLessThanOrEqual(el.clientWidth + 1);
      const link = fixture.nativeElement.querySelector('.audit-card a');
      expect(link.getBoundingClientRect().width).toBeGreaterThan(100);
      await page.screenshot({
        path: '../../../../../docs/reviews/2026-12-07/audit-action-dashboard-' + width + '.png',
      });
    });
});
