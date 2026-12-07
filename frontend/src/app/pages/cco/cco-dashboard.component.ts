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
  PageHeaderComponent,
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
    PageHeaderComponent,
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
  private readonly reload$ = new Subject<void>();

  data: CcoDashboardData = {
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
  fatalError = '';
  partialWarning = '';
  searchTerm = '';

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
    this.destroy$.next();
    this.destroy$.complete();
  }

  reload(): void {
    this.loading = true;
    this.fatalError = '';
    this.partialWarning = '';
    this.cdr.markForCheck();
    this.reload$.next();
  }

  goToApprovals(): void {
    this.router.navigate(['/cco/approvals']);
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

  applySearch(): void {
    const term = (this.searchTerm || '').trim().toLowerCase();
    if (!term) {
      this.filteredCrms = [...this.crms];
      this.filteredOversight = [...this.oversight];
    } else {
      this.filteredCrms = this.crms.filter(
        (c) =>
          (c.name || '').toLowerCase().includes(term) ||
          (c.email || '').toLowerCase().includes(term),
      );
      this.filteredOversight = this.oversight.filter(
        (o) =>
          (o.client || '').toLowerCase().includes(term) ||
          (o.branch || '').toLowerCase().includes(term),
      );
    }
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
        switchMap(() => {
          let secondaryFailed = 0;
          return forkJoin({
            dashboard: this.dash.getDashboard().pipe(
              timeout(15000),
              catchError(() => of(null as CcoDashboardData | null)),
            ),
            crms: this.dash.getCrmsUnderMe().pipe(
              timeout(15000),
              catchError(() => {
                secondaryFailed++;
                return of(null as CrmInfo[] | null);
              }),
            ),
            oversight: this.dash.getOversight().pipe(
              timeout(15000),
              catchError(() => {
                secondaryFailed++;
                return of(null as OversightItem[] | null);
              }),
            ),
          }).pipe(
            finalize(() => {
              this.loading = false;
              this.cdr.markForCheck();
            }),
            switchMap((res) => of({ ...res, secondaryFailed })),
          );
        }),
        takeUntil(this.destroy$),
      )
      .subscribe({
        next: ({ dashboard, crms, oversight, secondaryFailed }) => {
          if (!dashboard) {
            this.fatalError = 'Failed to load CCO dashboard summary. Please retry.';
            this.cdr.markForCheck();
            return;
          }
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

          if (secondaryFailed > 0) {
            this.partialWarning =
              'Some oversight panels could not be refreshed. Available metrics are shown below.';
          }
          this.loading = false;
          this.cdr.markForCheck();
        },
        error: () => {
          this.loading = false;
          this.fatalError = 'Failed to load dashboard. Please try again.';
          this.cdr.markForCheck();
        },
      });
  }
}
