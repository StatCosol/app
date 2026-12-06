import { HttpTestingController } from '@angular/common/http/testing';
import { page as browserPage } from 'vitest/browser';
import { vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { RouterTestingModule } from '@angular/router/testing';
import { AuditorDashboardComponent } from './auditor-dashboard.component';

const KEY = 'auditor_timeline_alerts_shown';

describe('Auditor dashboard usability', () => {
  let component: AuditorDashboardComponent;

  beforeEach(async () => {
    sessionStorage.removeItem(KEY);
    await TestBed.configureTestingModule({
      imports: [AuditorDashboardComponent, HttpClientTestingModule, RouterTestingModule],
    }).compileComponents();
    component = TestBed.createComponent(AuditorDashboardComponent).componentInstance;
  });
  afterEach(() => sessionStorage.removeItem(KEY));

  it('labels audit-log codes in plain words', () => {
    expect(component.activityLabel('NC_ACCEPTED')).toBe('Correction accepted');
    expect(component.activityLabel('STATUS_CHANGE')).toBe('Audit status changed');
    expect(component.activityLabel('SOME_NEW_EVENT')).toBe('Some new event');
    expect(component.activityLabel(null)).toBe('Activity');
  });

  it('pages the working queue ten rows at a time and resets on reload', () => {
    component.myAudits = Array.from({ length: 23 }, (_, i) => ({ id: String(i) }) as any);
    expect(component.pagedAudits.map((a: any) => a.id)).toEqual(
      Array.from({ length: 10 }, (_, i) => String(i)),
    );
    component.queuePage = 3;
    expect(component.pagedAudits.map((a: any) => a.id)).toEqual(['20', '21', '22']);
  });

  it('opens the overdue popup once per browser session, not on every visit', () => {
    const run = (c: AuditorDashboardComponent) => {
      (c as any).allActionableAudits = [{ dueDate: '2000-01-01' }];
      (c as any).computeAlertItems();
    };
    run(component);
    expect(component.showAlertPopup).toBe(true);
    expect(component.alertItems[0].text).toContain('overdue');

    // A fresh dashboard instance (navigating back) keeps the badge, skips the popup.
    const again = TestBed.createComponent(AuditorDashboardComponent).componentInstance;
    run(again);
    expect(again.showAlertPopup).toBe(false);
    expect(again.alertItems.length).toBe(1);
  });

  it('hands the table and the client picker the same array until their data changes', () => {
    component.myAudits = Array.from({ length: 23 }, (_, i) => ({ id: String(i) }) as any);
    const page = component.pagedAudits;
    expect(component.pagedAudits).toBe(page);
    component.queuePage = 2;
    expect(component.pagedAudits).not.toBe(page);
    component.myAudits = [...component.myAudits];
    component.queuePage = 1;
    expect(component.pagedAudits).not.toBe(page);

    (component as any).allActionableAudits = [{ clientId: 'c1', clientName: 'One' }];
    const options = component.quickClientOptions;
    expect(component.quickClientOptions).toBe(options);
    (component as any).allActionableAudits = [{ clientId: 'c2', clientName: 'Two' }];
    expect(component.quickClientOptions.map((o) => o.value)).toEqual(['', 'c2']);
  });

  function audits() {
    return [
      { auditId: 'a1', clientId: 'itc', clientName: 'ITC', branchId: 'b1', branchName: 'North', contractorName: 'Vendor One', status: 'PLANNED', dueDate: '2026-11-01' },
      { auditId: 'a2', clientId: 'itc', clientName: 'ITC', branchId: 'b2', branchName: 'South', contractorName: 'Vendor Two', status: 'IN_PROGRESS', dueDate: '2026-11-02' },
      { auditId: 'a3', clientId: 'vedha', clientName: 'Vedha', branchId: 'b3', branchName: 'Plant', status: 'PLANNED', dueDate: '2026-11-03' },
    ] as any;
  }
  it('groups vendors by client and filters details by client then branch', () => {
    component.myAudits = audits();
    expect(component.queueClients.map(c => [c.name, c.audits.length, c.branches])).toEqual([['ITC',2,2], ['Vedha',1,1]]);
    component.openQueueClient('itc');
    expect(component.pagedAudits.map(a => a.auditId)).toEqual(['a1','a2']);
    component.selectedQueueBranchId = 'b2';
    expect(component.pagedAudits.map(a => a.auditId)).toEqual(['a2']);
    component.queuePage = 5;
    component.openQueueClient('vedha');
    expect(component.selectedQueueBranchId).toBe('');
    expect(component.queuePage).toBe(1);
    expect(component.pagedAudits.map(a => a.auditId)).toEqual(['a3']);
    component.openQueueClient('');
    expect(component.selectedQueueClient).toBeUndefined();
  });
  it('includes later API pages in client counts and clears stale scopes on failed reload', () => {
    const http = TestBed.inject(HttpTestingController);
    component.loadMyAudits();
    const first = Array.from({length:500}, (_,i) => ({...audits()[0], auditId:String(i)}));
    http.expectOne(r => r.url.endsWith('/dashboard/audits') && !r.params.has('offset')).flush({items:first});
    expect(component.queueLoading).toBe(true);
    expect(component.queueClients.length).toBe(0);
    http.expectOne(r => r.params.get('offset') === '500').flush({items:[audits()[2]]});
    expect(component.queueClients.map(c => c.audits.length)).toEqual([500,1]);
    component.openQueueClient('itc');
    component.loadMyAudits();
    expect(component.selectedQueueClientId).toBe('');
    http.expectOne(r => r.url.endsWith('/dashboard/audits')).flush({}, {status:503,statusText:'Unavailable'});
    expect(component.queueError).toBe(true);
    expect(component.queueClients.length).toBe(0);
    http.verify();
  });
  it('renders client-first cards and drill-down at desktop, tablet and mobile widths', async () => {
    const init = vi.spyOn(AuditorDashboardComponent.prototype, 'ngOnInit').mockImplementation(() => {});
    const f = TestBed.createComponent(AuditorDashboardComponent);
    const c = f.componentInstance;
    c.loading = false; c.myAudits = audits();
    document.body.append(f.nativeElement);
    for (const width of [1440,768,390]) {
      await browserPage.viewport(width,1800);
      c.openQueueClient(''); f.detectChanges(); await f.whenStable();
      expect(f.nativeElement.querySelectorAll('.queue-client-card').length).toBe(2);
      expect(f.nativeElement.querySelector('.dashboard-queue')).toBeNull();
      const grid = f.nativeElement.querySelector('.queue-client-grid');
      expect(grid.scrollWidth).toBeLessThanOrEqual(grid.clientWidth + 1);
      await browserPage.screenshot({ element: grid.parentElement, path: '../../../../../docs/reviews/2026-12-06/client-first-audit-' + width + '.png' });
      f.nativeElement.querySelector('.queue-client-card button').click();
      f.detectChanges(); await f.whenStable();
      expect(f.nativeElement.querySelector('.queue-context').textContent).toContain('ITC');
      expect(f.nativeElement.querySelector('.dashboard-queue').textContent).not.toContain('Vedha');
    }
    f.destroy(); f.nativeElement.remove(); init.mockRestore();
  });
});
