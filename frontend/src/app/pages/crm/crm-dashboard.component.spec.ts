import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { Router } from '@angular/router';
import { RouterTestingModule } from '@angular/router/testing';
import { Subject, of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { CrmDashboardComponent } from './crm-dashboard.component';
import { DashboardService } from '../../core/dashboard.service';
import { CrmDueItemsService } from '../../core/crm-due-items.service';
import { CrmReturnsService } from '../../core/crm-returns.service';

describe('CrmDashboardComponent', () => {
  let component: CrmDashboardComponent;
  let fixture: ComponentFixture<CrmDashboardComponent>;
  let dashboardSvc: Record<string, ReturnType<typeof vi.fn>>;
  let dueItemsSvc: Record<string, ReturnType<typeof vi.fn>>;
  let crmReturnsSvc: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    dashboardSvc = {
      getCrmKpis: vi.fn(() =>
        of({
          assignedClientsCount: 5,
          compliancePct: 82,
          pendingReviewCount: 3,
          contractorPendingReviewCount: 4,
          reuploadRequiredCount: 2,
          overdueCount: 6,
          expiring30Count: 7,
          openObservationsCount: 1,
          mcdPendingCount: 9,
        }),
      ),
      getCrmDueCompliances: vi.fn(() => of({ items: [] })),
      getCrmLowCoverage: vi.fn(() => of({ items: [] })),
      getCrmPendingDocuments: vi.fn(() => of({ items: [] })),
      getCrmQueries: vi.fn(() => of({ items: [] })),
      getCrmPriorityToday: vi.fn(() => of({ items: [] })),
      getCrmTopRiskClients: vi.fn(() => of({ items: [] })),
      getCrmUpcomingAudits: vi.fn(() => of({ items: [] })),
    };
    dueItemsSvc = {
      list: vi.fn(() => of({ total: 2, items: [] })),
      getKpis: vi.fn(() => of({ overdue: 1, dueSoon: 2, thisMonth: 3, completed: 4 })),
    };
    crmReturnsSvc = {
      listFilings: vi.fn(() =>
        of([
          { id: '1', status: 'PENDING' },
          { id: '2', status: 'APPROVED' },
          { id: '3', status: 'NOT_APPLICABLE' },
          { id: '4', status: 'IN_PROGRESS' },
        ]),
      ),
    };

    await TestBed.configureTestingModule({
      imports: [CrmDashboardComponent, HttpClientTestingModule, RouterTestingModule],
      providers: [
        { provide: DashboardService, useValue: dashboardSvc },
        { provide: CrmDueItemsService, useValue: dueItemsSvc },
        { provide: CrmReturnsService, useValue: crmReturnsSvc },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(CrmDashboardComponent);
    component = fixture.componentInstance;
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should start with loading disabled before init', () => {
    expect(component.loading).toBe(false);
  });

  it('should have empty kpis initially', () => {
    expect(component.kpis.assignedClientsCount).toBe(0);
    expect(component.kpis.overdueCount).toBe(0);
  });

  it('computes openReturnsCount excluding closed and not-applicable returns', () => {
    component.ngOnInit();
    expect(component.openReturnsCount).toBe(2);
    expect(component.dataUnavailable).toBe(false);
    expect(component.partialWarning).toBe('');
  });

  it('keeps dashboard visible with a partialWarning when only secondary widgets fail', () => {
    dashboardSvc['getCrmQueries'].mockReturnValue(throwError(() => new Error('timeout')));
    component.ngOnInit();
    expect(component.dataUnavailable).toBe(false);
    expect(component.partialWarning).toContain('Open Queries');
    expect(component.kpis.assignedClientsCount).toBe(5);
  });

  it('sets dataUnavailable only when all core widgets fail', () => {
    dashboardSvc['getCrmKpis'].mockReturnValue(throwError(() => new Error('down')));
    dashboardSvc['getCrmDueCompliances'].mockReturnValue(throwError(() => new Error('down')));
    dashboardSvc['getCrmPriorityToday'].mockReturnValue(throwError(() => new Error('down')));
    dashboardSvc['getCrmTopRiskClients'].mockReturnValue(throwError(() => new Error('down')));
    component.ngOnInit();
    expect(component.dataUnavailable).toBe(true);
  });

  it('keeps loading true when a replacement reload cancels an in-flight reload', () => {
    const first = new Subject<any>();
    const second = new Subject<any>();
    dashboardSvc['getCrmKpis'].mockReturnValueOnce(first).mockReturnValueOnce(second);

    component.ngOnInit();
    expect(component.loading).toBe(true);

    component.loadAll();
    expect(component.loading).toBe(true);

    second.next({
      assignedClientsCount: 9,
      compliancePct: 90,
      pendingReviewCount: 0,
      reuploadRequiredCount: 0,
      overdueCount: 0,
      expiring30Count: 0,
      openObservationsCount: 0,
      mcdPendingCount: 0,
    });
    second.complete();
    expect(component.loading).toBe(false);
    expect(component.kpis.assignedClientsCount).toBe(9);
  });

  it('counts overdue renewals and amendments of every month, as their pages do', () => {
    component.ngOnInit();
    const queries = dueItemsSvc['list'].mock.calls.map(([q]) => q);
    expect(queries.map((q) => q.category)).toEqual(['RENEWAL', 'AMENDMENT']);
    for (const q of queries) expect(q.month).toBeUndefined();
  });

  it('shows how many of the due items are listed', () => {
    dashboardSvc['getCrmDueCompliances'].mockReturnValue(
      of({ items: [{ clientName: 'Alpha' }, { clientName: 'Beta' }], total: 240 }),
    );
    fixture.detectChanges();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Showing 2 of 240');
  });

  it('opens the page that holds the records each tile counts', () => {
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    fixture.detectChanges();
    fixture.detectChanges();
    const open = (label: string) => {
      const tile = [...fixture.nativeElement.querySelectorAll('ui-kpi-tile')].find((e: any) =>
        e.textContent.includes(label),
      ) as HTMLElement;
      (tile.firstElementChild as HTMLElement).click();
      return navigate.mock.lastCall;
    };
    const tracker = (queryParams: object) => [['/crm/compliance-tracker'], { queryParams }];
    expect(open('Contractor Reviews')).toEqual(tracker({ tab: 'DOCS', status: 'AWAITING_REVIEW' }));
    expect(open('Reupload Required')).toEqual(tracker({ tab: 'MCD' }));
    expect(open('Open Observations')).toEqual(tracker({ tab: 'AUDIT_CLOSURES' }));
  });

  it('brings the due list into view when an Overdue or Due Next 30d tile is clicked', async () => {
    vi.useFakeTimers();
    try {
      fixture.detectChanges();
      fixture.detectChanges();
      const section = fixture.nativeElement.querySelector('[data-testid="crm-due-compliances"]') as HTMLElement;
      expect(section).toBeTruthy();
      const scrolled = vi.spyOn(section, 'scrollIntoView').mockImplementation(() => {});
      const click = (label: string) => {
        const tile = [...fixture.nativeElement.querySelectorAll('ui-kpi-tile')].find((e: any) =>
          e.textContent.includes(label),
        ) as HTMLElement;
        (tile.firstElementChild as HTMLElement).click();
        vi.runOnlyPendingTimers();
      };
      // Overdue is already the open tab, so the click used to change nothing on screen.
      expect(component.dueTab).toBe('OVERDUE');
      click('Overdue Items');
      expect(scrolled).toHaveBeenCalledTimes(1);
      click('Due Next 30d');
      expect(component.dueTab).toBe('DUE_SOON');
      expect(scrolled).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
