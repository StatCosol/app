import {
  Component,
  OnInit,
  OnDestroy,
  ChangeDetectorRef,
  ChangeDetectionStrategy,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Subject, forkJoin, of } from 'rxjs';
import { timeout, finalize, takeUntil, catchError, switchMap } from 'rxjs/operators';

import { AtRiskNextMonthComponent } from '../../shared/ui/at-risk-next-month/at-risk-next-month.component';
import { CcoDashboardService } from '../../core/cco-dashboard.service';
import { ReportsService } from '../../core/reports.service';
import {
  DashboardHeroComponent,
  HeroMetric,
  ActionButtonComponent,
  StatusBadgeComponent,
  DataTableComponent,
  TableCellDirective,
  TableColumn,
  LoadingSpinnerComponent,
  EmptyStateComponent,
  KpiTileComponent,
  ChartCardComponent,
  ChartCardDataset,
} from '../../shared/ui';

interface CcoDashboardData {
  reportsToReview: number;
  auditActionRequests: number;
  pendingApprovals: number;
  totalCrms: number;
  overdueTasks: number;
  escalations: number;
  topOverdue: Array<{ client: string; branch: string; count: number }>;
  crmsMostOverdue: Array<{ crm: string; overdue: number }>;
}

interface CrmInfo {
  name: string;
  email: string;
  status: string;
  clientCount: number;
  overdueCount: number;
  lastLogin: string;
}

interface OversightItem {
  id: string;
  client: string;
  branch: string;
  dueDate: string;
  status: string;
  escalatedAt: string;
}

@Component({
  selector: 'app-cco-dashboard',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AtRiskNextMonthComponent,
    CommonModule,
    FormsModule,
    DashboardHeroComponent,
    ActionButtonComponent,
    StatusBadgeComponent,
    DataTableComponent,
    TableCellDirective,
    LoadingSpinnerComponent,
    EmptyStateComponent,
    KpiTileComponent,
    ChartCardComponent,
  ],
  templateUrl: './cco-dashboard.component.html',
  styleUrls: ['./cco-dashboard.component.scss'],
})
export class CcoDashboardComponent implements OnInit, OnDestroy {
  private readonly destroy$ = new Subject<void>();
  private readonly reload$ = new Subject<number>();
  private loadSeq = 0;

  data: CcoDashboardData = {
    reportsToReview: 0,
    auditActionRequests: 0,
    pendingApprovals: 0,
    totalCrms: 0,
    overdueTasks: 0,
    escalations: 0,
    topOverdue: [],
    crmsMostOverdue: [],
  };

  crms: CrmInfo[] = [];
  filteredCrms: CrmInfo[] = [];
  oversight: OversightItem[] = [];
  filteredOversight: OversightItem[] = [];
  loading = true;
  dataUnavailable = false;
  fatalError = '';
  searchTerm = '';
  crmFilterMode: 'ALL' | 'OVERDUE' | 'ON_TRACK' = 'ALL';
  readonly crmFilterModes: Array<{ value: 'ALL' | 'OVERDUE' | 'ON_TRACK'; label: string }> = [
    { value: 'ALL', label: 'All CRMs' },
    { value: 'OVERDUE', label: 'With Overdue' },
    { value: 'ON_TRACK', label: 'On Track' },
  ];

  crmOverdueChartLabels: string[] = [];
  crmOverdueChartDatasets: ChartCardDataset[] = [];

  overdueColumns: TableColumn[] = [
    { key: 'client', header: 'Client' },
    { key: 'branch', header: 'Branch' },
    { key: 'count', header: 'Overdue', align: 'right' },
  ];

  crmOverdueColumns: TableColumn[] = [
    { key: 'crm', header: 'CRM' },
    { key: 'overdue', header: 'Overdue Count', align: 'right' },
  ];

  crmColumns: TableColumn[] = [
    { key: 'name', header: 'CRM Name', sortable: true },
    { key: 'status', header: 'Status', align: 'center' },
    { key: 'clientCount', header: 'Clients', align: 'center' },
    { key: 'overdueCount', header: 'Overdue', align: 'center' },
    { key: 'lastLogin', header: 'Last Login' },
  ];

  oversightColumns: TableColumn[] = [
    { key: 'client', header: 'Client', sortable: true },
    { key: 'branch', header: 'Branch' },
    { key: 'dueDate', header: 'Due Date' },
    { key: 'status', header: 'Status', align: 'center' },
  ];

  constructor(
    private dash: CcoDashboardService,
    private cdr: ChangeDetectorRef,
    private router: Router,
  ) {}

  ngOnInit(): void {
    this.setupReloadPipeline();
    this.reload();
  }

  ngOnDestroy(): void {
    this.loadSeq++;
    this.destroy$.next();
    this.destroy$.complete();
  }

  reload(): void {
    const seq = ++this.loadSeq;
    this.loading = true;
    this.dataUnavailable = false;
    this.fatalError = '';
    this.cdr.markForCheck();
    this.reload$.next(seq);
  }

  goToApprovals(): void {
    this.router.navigate(['/cco/approvals']);
  }

  goToReportReviews(): void {
    this.router.navigate(['/cco/report-quality']);
  }

  goToAuditActions(): void {
    this.router.navigate(['/cco/audit-action-approvals']);
  }

  goToPayrollApprovals(): void {
    this.router.navigate(['/cco/payroll-approvals']);
  }

  goToOverdueList(): void {
    this.router.navigate(['/cco/oversight']);
  }

  goToEscalations(): void {
    this.router.navigate(['/cco/escalations']);
  }

  goToCrms(): void {
    this.router.navigate(['/cco/crms-under-me']);
  }

  get onTrackCrmPct(): number | null {
    if (this.loading || this.dataUnavailable || this.fatalError) return null;
    if (!this.crms.length) return this.data.overdueTasks === 0 ? 100 : 0;
    const clean = this.crms.filter((c) => (Number(c.overdueCount) || 0) === 0).length;
    return Math.round((clean / this.crms.length) * 100);
  }

  get heroMetrics(): HeroMetric[] {
    if (this.loading || this.dataUnavailable || this.fatalError) return [];
    return [
      { label: 'Active CRMs', value: this.data.totalCrms, tone: 'sky' },
      {
        label: 'Pending Approvals',
        value: this.data.pendingApprovals,
        tone: this.data.pendingApprovals > 0 ? 'amber' : 'emerald',
      },
      {
        label: 'Overdue Tasks',
        value: this.data.overdueTasks,
        tone: this.data.overdueTasks > 0 ? 'red' : 'emerald',
      },
      {
        label: 'Open Escalations',
        value: this.data.escalations,
        tone: this.data.escalations > 0 ? 'amber' : 'emerald',
      },
    ];
  }

  setCrmFilterMode(mode: 'ALL' | 'OVERDUE' | 'ON_TRACK'): void {
    this.crmFilterMode = mode;
    this.applySearch();
  }

  applySearch(): void {
    const term = (this.searchTerm || '').trim().toLowerCase();
    this.filteredCrms = this.crms.filter((c) => {
      if (this.crmFilterMode === 'OVERDUE' && (Number(c.overdueCount) || 0) === 0) return false;
      if (this.crmFilterMode === 'ON_TRACK' && (Number(c.overdueCount) || 0) > 0) return false;
      if (!term) return true;
      return (
        (c.name || '').toLowerCase().includes(term) ||
        (c.email || '').toLowerCase().includes(term)
      );
    });
    this.filteredOversight = !term
      ? [...this.oversight]
      : this.oversight.filter(
          (o) =>
            (o.client || '').toLowerCase().includes(term) ||
            (o.branch || '').toLowerCase().includes(term),
        );
    this.cdr.markForCheck();
  }

  exportCsv(): void {
    ReportsService.exportCsv(
      this.filteredOversight,
      [
        { key: 'client', label: 'Client' },
        { key: 'branch', label: 'Branch' },
        { key: 'dueDate', label: 'Due Date' },
        { key: 'status', label: 'Status' },
        { key: 'escalatedAt', label: 'Escalated At' },
      ],
      'cco-dashboard-oversight.csv',
    );
  }

  private setupReloadPipeline(): void {
    this.reload$
      .pipe(
        switchMap((seq) => {
          let failed = false;
          const markUnavailable = <T>(fallback: T) => {
            failed = true;
            return of(fallback);
          };

          return forkJoin({
            dashboard: this.dash.getDashboard().pipe(
              timeout(15000),
              catchError(() => markUnavailable(null as CcoDashboardData | null)),
            ),
            crms: this.dash.getCrmsUnderMe().pipe(
              timeout(15000),
              catchError(() => markUnavailable(null as CrmInfo[] | null)),
            ),
            oversight: this.dash.getOversight().pipe(
              timeout(15000),
              catchError(() => markUnavailable(null as OversightItem[] | null)),
            ),
          }).pipe(
            finalize(() => {
              if (seq === this.loadSeq) {
                this.loading = false;
                this.cdr.markForCheck();
              }
            }),
            switchMap((res) => of({ ...res, failed })),
          );
        }),
        takeUntil(this.destroy$),
      )
      .subscribe({
        next: ({ dashboard, crms, oversight, failed }) => {
          if (failed || !dashboard) {
            this.dataUnavailable = true;
            this.fatalError =
              'Dashboard data could not be refreshed. Totals are unavailable until all required data loads.';
            this.cdr.markForCheck();
            return;
          }
          this.dataUnavailable = false;
          this.data = dashboard;
          this.crms = crms || [];
          this.oversight = oversight || [];
          this.applySearch();

          const topCrms = this.data.crmsMostOverdue || [];
          this.crmOverdueChartLabels = topCrms.map((r) => r.crm || 'Unassigned');
          this.crmOverdueChartDatasets = topCrms.length
            ? [
                {
                  label: 'Overdue Tasks',
                  data: topCrms.map((r) => Number(r.overdue) || 0),
                  backgroundColor: '#ef4444',
                },
              ]
            : [];

          this.loading = false;
          this.cdr.markForCheck();
        },
        error: () => {
          this.loading = false;
          this.dataUnavailable = true;
          this.fatalError = 'Failed to load dashboard. Please try again.';
          this.cdr.markForCheck();
        },
      });
  }
}
