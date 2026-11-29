import { TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { page } from 'vitest/browser';
import { AdminDashboardComponent } from './admin-dashboard.component';
import { AdminDashboardService } from './dashboard/admin-dashboard.service';
import { LowestBranchesComponent } from '../../shared/compliance/lowest-branches.component';
import { RiskRankingComponent } from '../../shared/compliance/risk-ranking.component';

describe('Admin system health', () => {
  afterEach(() => TestBed.resetTestingModule());
  function mount(health: unknown) {
    const summary = {
      clients: 4,
      branches: 8,
      slaHealth: { status: 'GREEN', scorePct: 100 },
      overdueAudits: 0,
      dueSoon: 0,
      unreadNotifications: 0,
      escalations: [],
      assignmentsAttention: [],
      systemHealth: health,
    };
    const empty = () => of([]);
    TestBed.configureTestingModule({
      imports: [AdminDashboardComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        {
          provide: AdminDashboardService,
          useValue: {
            getSummary: () => of(summary),
            getStats: () =>
              of({
                clients: 4,
                branches: 8,
                users: 0,
                openQueries: 0,
                overdueTasks: 0,
                slaBreaches: 0,
                pendingApprovals: 0,
                unreadNotifications: 0,
              }),
            getTaskStatus: () => of({ completed: 0, pending: 0, overdue: 0 }),
            getSlaTrend: () => of({ values: [] }),
            getCrmLoad: empty,
            getAuditorLoad: empty,
            getAttention: empty,
            getAssignmentSummary: () => of(null),
            getRiskAlerts: () => of(null),
            getAuditSummary: empty,
            getClientsMinimal: empty,
            getAvailableStates: empty,
          },
        },
      ],
    });
    TestBed.overrideComponent(AdminDashboardComponent, {
      remove: { imports: [LowestBranchesComponent, RiskRankingComponent] },
      add: { schemas: [NO_ERRORS_SCHEMA] },
    });
    const fixture = TestBed.createComponent(AdminDashboardComponent);
    fixture.detectChanges();
    return fixture;
  }
  const health = {
    available: true,
    inactiveUsers15d: 0,
    unassignedClients: 0,
    failedNotifications7d: 0,
    failedJobs24h: 3,
  };
  function tile(f: ReturnType<typeof mount>) {
    return [...f.nativeElement.querySelectorAll('ui-kpi-tile')].find((e: any) =>
      e.textContent.includes('Failed Jobs'),
    ) as HTMLElement;
  }
  for (const width of [390, 768, 1440]) {
    it(`renders failed and partial run counts at ${width}px`, async () => {
      await page.viewport(width, 900);
      const f = mount(health);
      expect(tile(f).textContent).toContain('3');
      expect(tile(f).textContent).toContain('Failed or partial runs');
      expect(tile(f).textContent).not.toContain('Unavailable');
    });
  }
  it('shows genuine zero when the query succeeds', () => {
    const f = mount({ ...health, failedJobs24h: 0 });
    expect(tile(f).textContent).toContain('0');
    expect(tile(f).textContent).not.toContain('Unavailable');
  });
  it.each([
    undefined,
    {
      available: false,
      inactiveUsers15d: null,
      unassignedClients: null,
      failedNotifications7d: null,
      failedJobs24h: null,
    },
  ])('does not turn missing or failed health data into zero', (input) => {
    const f = mount(input);
    expect(tile(f).textContent).toContain('Unavailable');
    expect(f.nativeElement.textContent).toContain('System health could not be loaded');
  });
});
