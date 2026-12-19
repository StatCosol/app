import {
  Component,
  OnInit,
  OnDestroy,
  ChangeDetectorRef,
  ChangeDetectionStrategy,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import { forkJoin, Subject, of } from 'rxjs';
import { timeout, takeUntil, catchError, switchMap, finalize } from 'rxjs/operators';

import { AtRiskNextMonthComponent } from '../../shared/ui/at-risk-next-month/at-risk-next-month.component';
import { AdminDashboardService } from './dashboard/admin-dashboard.service';
import {
  AdminDashboardSummaryDto,
  AssignmentSummaryDto,
  RiskAlertsDto,
  AuditSummaryDto,
} from './dashboard/admin-dashboard.dto';
import { ToastService } from '../../shared/toast/toast.service';
import { LowestBranchesComponent } from '../../shared/compliance/lowest-branches.component';
import { RiskRankingComponent } from '../../shared/compliance/risk-ranking.component';
import {
  LoadingSpinnerComponent,
  EmptyStateComponent,
  ActionButtonComponent,
  DataTableComponent,
  TableCellDirective,
  TableColumn,
  StatusBadgeComponent,
  FormSelectComponent,
  FormInputComponent,
  SelectOption,
  KpiTileComponent,
  DashboardHeroComponent,
  HeroMetric,
} from '../../shared/ui';

type Range = '7d' | '30d' | '90d';

const RANGE_DAYS: Record<Range, number> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
};

@Component({
  selector: 'app-admin-dashboard',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AtRiskNextMonthComponent,
    CommonModule,
    RouterModule,
    FormsModule,
    LoadingSpinnerComponent,
    EmptyStateComponent,
    ActionButtonComponent,
    DataTableComponent,
    TableCellDirective,
    StatusBadgeComponent,
    FormSelectComponent,
    FormInputComponent,
    LowestBranchesComponent,
    RiskRankingComponent,
    KpiTileComponent,
    DashboardHeroComponent,
  ],
  templateUrl: './admin-dashboard.component.html',
  styleUrls: ['./admin-dashboard.component.scss'],
})
export class AdminDashboardComponent implements OnInit, OnDestroy {
  private readonly destroy$ = new Subject<void>();
  private readonly reload$ = new Subject<number>();
  private loadSeq = 0;

  dateRange: Range = '30d';

  clientId: string | null = null;
  stateCode: string | null = null;
  from: string | null = null;
  to: string | null = null;
  escalationSearch = '';

  clients: Array<{ id: string; name: string }> = [];
  states: string[] = [];

  cachedClientOptions: SelectOption[] = [{ value: null, label: 'All Clients' }];
  cachedStateOptions: SelectOption[] = [{ value: null, label: 'All States' }];

  loading = true;
  fatalError = '';
  partialWarning = '';
  sendingDigest = false;
  sendingAlerts = false;

  summary: AdminDashboardSummaryDto | null = null;
  assignmentSummary: AssignmentSummaryDto | null = null;
  riskAlerts: RiskAlertsDto | null = null;
  auditSummary: AuditSummaryDto[] = [];

  auditSummaryColumns: TableColumn[] = [
    { key: 'clientName', header: 'Client', sortable: true },
    { key: 'status', header: 'Status', sortable: true, width: '120px', align: 'center' },
    { key: 'overdueCount', header: 'Overdue', sortable: true, width: '100px', align: 'center' },
    { key: 'lastAuditDate', header: 'Last Audit', sortable: true, width: '130px' },
    { key: 'nextDueDate', header: 'Next Due', sortable: true, width: '130px' },
  ];

  escalationColumns: TableColumn[] = [
    { key: 'clientName', header: 'Client', sortable: true },
    { key: 'issueType', header: 'Issue Type', sortable: true, width: '120px' },
    { key: 'reason', header: 'Reason', sortable: false },
    { key: 'ownerName', header: 'Owner', sortable: true, width: '150px' },
    { key: 'daysDelayed', header: 'Delayed', sortable: true, width: '110px', align: 'center' },
    { key: 'lastUpdated', header: 'Updated', sortable: true, width: '130px' },
    { key: 'escActions', header: 'Actions', sortable: false, width: '170px', align: 'right' },
  ];

  assignmentColumns: TableColumn[] = [
    { key: 'clientName', header: 'Client', sortable: true },
    { key: 'assignmentType', header: 'Role', sortable: true, width: '110px' },
    { key: 'assignedTo', header: 'Assigned To', sortable: true },
    { key: 'rotationDueOn', header: 'Rotation Due', sortable: true, width: '130px' },
    { key: 'asgStatus', header: 'Status', sortable: true, width: '150px', align: 'center' },
    { key: 'asgActions', header: '', sortable: false, width: '110px', align: 'right' },
  ];

  get clientOptions(): SelectOption[] {
    return this.cachedClientOptions;
  }

  get stateOptions(): SelectOption[] {
    return this.cachedStateOptions;
  }

  get crmCoveragePct(): number {
    const a = this.assignmentSummary;
    if (!a || !a.totalClients) return 0;
    return Math.round((a.crmAssigned / a.totalClients) * 100);
  }

  get auditorCoveragePct(): number {
    const a = this.assignmentSummary;
    if (!a || !a.totalClients) return 0;
    return Math.round((a.auditorAssigned / a.totalClients) * 100);
  }

  get totalRiskAlertCount(): number {
    const r = this.riskAlerts;
    if (!r) return 0;
    return (
      (r.auditOverdue || 0) +
      (r.noCrm || 0) +
      (r.noPayroll || 0) +
      (r.zeroBranches || 0) +
      (r.noMcdUploads || 0)
    );
  }

  constructor(
    private router: Router,
    private dash: AdminDashboardService,
    private cdr: ChangeDetectorRef,
    private toast: ToastService,
  ) {}

  ngOnInit(): void {
    this.setupReloadPipeline();
    this.loadClients();
    this.loadStates();
    this.loadAll();
  }

  ngOnDestroy(): void {
    this.loadSeq++;
    this.destroy$.next();
    this.destroy$.complete();
  }

  setRange(r: Range): void {
    if (this.dateRange === r) return;
    this.dateRange = r;
    this.loadAll();
  }

  loadAll(): void {
    const seq = ++this.loadSeq;
    this.loading = true;
    this.fatalError = '';
    this.partialWarning = '';
    this.cdr.markForCheck();
    this.reload$.next(seq);
  }

  applyFilters(): void {
    this.loadAll();
  }

  resetFilters(): void {
    this.clientId = null;
    this.stateCode = null;
    this.from = null;
    this.to = null;
    this.dateRange = '30d';
    this.escalationSearch = '';
    this.loadAll();
  }

  get activeFilterCount(): number {
    return [this.clientId, this.stateCode, this.from, this.to].filter(Boolean).length;
  }

  get heroMetrics(): HeroMetric[] {
    if (!this.summary) return [];
    return [
      { label: 'Active Clients', value: this.summary.clients, tone: 'sky' },
      { label: 'Active Branches', value: this.summary.branches, tone: 'emerald' },
      {
        label: 'Overdue Audits',
        value: this.summary.overdueAudits,
        tone: this.summary.overdueAudits > 0 ? 'red' : 'emerald',
      },
      {
        label: 'Due Soon (' + this.dateRange + ')',
        value: this.summary.dueSoon,
        tone: this.summary.dueSoon > 0 ? 'amber' : 'default',
      },
    ];
  }

  get filteredEscalations() {
    const rows = this.summary?.escalations || [];
    const term = this.escalationSearch.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter((r) =>
      [r.clientName, r.issueType, r.reason, r.ownerName, r.ownerRole]
        .join(' ')
        .toLowerCase()
        .includes(term),
    );
  }

  sendDigestNow(): void {
    if (this.sendingDigest) return;
    this.sendingDigest = true;
    this.cdr.markForCheck();
    this.dash
      .sendDigestNow()
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.sendingDigest = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: () => this.toast.success('Weekly digest sent successfully'),
        error: () => this.toast.error('Failed to send weekly digest'),
      });
  }

  sendCriticalAlertsNow(): void {
    if (this.sendingAlerts) return;
    this.sendingAlerts = true;
    this.cdr.markForCheck();
    this.dash
      .sendCriticalAlertsNow()
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.sendingAlerts = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: () => this.toast.success('Critical alerts sent'),
        error: () => this.toast.error('Failed to send critical alerts'),
      });
  }

  notifyEscalation(
    row: { clientId?: string; id?: string; issueType?: string },
    event?: Event,
  ): void {
    event?.stopPropagation();
    this.router.navigate(['/admin/notifications'], {
      queryParams: {
        ...(row?.clientId ? { clientId: row.clientId } : {}),
        ...(row?.id ? { refId: row.id } : {}),
      },
    });
  }

  viewEscalation(
    row: { clientId?: string; id?: string; issueType?: string },
    event?: Event,
  ): void {
    event?.stopPropagation();
    if (row?.issueType === 'ASSIGNMENT') {
      this.router.navigate(['/admin/assignments'], {
        queryParams: {
          ...(row.clientId ? { clientId: row.clientId } : {}),
          ...(row.id ? { assignmentId: row.id } : {}),
        },
      });
      return;
    }
    this.router.navigate(['/admin/audit-follow-ups'], {
      queryParams: {
        ...(row?.clientId ? { clientId: row.clientId } : {}),
        ...(row?.id ? { auditId: row.id } : {}),
      },
    });
  }

  openAssignment(row: { clientId?: string; id?: string }, event?: Event): void {
    event?.stopPropagation();
    this.router.navigate(['/admin/assignments'], {
      queryParams: {
        ...(row?.clientId ? { clientId: row.clientId } : {}),
        ...(row?.id ? { assignmentId: row.id } : {}),
      },
    });
  }

  private setupReloadPipeline(): void {
    this.reload$
      .pipe(
        switchMap((seq) => {
          const summaryParams = this.buildSummaryParams();
          let secondaryFailed = 0;

          return forkJoin({
            summary: this.dash.getSummary(summaryParams).pipe(
              timeout(10000),
              catchError(() => of(null as AdminDashboardSummaryDto | null)),
            ),
            assignmentSummary: this.dash.getAssignmentSummary().pipe(
              timeout(10000),
              catchError(() => {
                secondaryFailed++;
                return of(null as AssignmentSummaryDto | null);
              }),
            ),
            riskAlerts: this.dash.getRiskAlerts().pipe(
              timeout(10000),
              catchError(() => {
                secondaryFailed++;
                return of(null as RiskAlertsDto | null);
              }),
            ),
            auditSummary: this.dash.getAuditSummary().pipe(
              timeout(10000),
              catchError(() => {
                secondaryFailed++;
                return of(null as AuditSummaryDto[] | null);
              }),
            ),
          }).pipe(
            finalize(() => {
              if (seq === this.loadSeq) {
                this.loading = false;
                this.cdr.markForCheck();
              }
            }),
            switchMap((res) => of({ ...res, secondaryFailed })),
          );
        }),
        takeUntil(this.destroy$),
      )
      .subscribe({
        next: (res) => {
          this.summary = res.summary
            ? {
                ...res.summary,
                slaHealth: res.summary.slaHealth ?? { status: 'GREEN', scorePct: 0 },
                escalations: res.summary.escalations ?? [],
                assignmentsAttention: res.summary.assignmentsAttention ?? [],
                systemHealth: res.summary.systemHealth ?? {
                  available: false,
                  inactiveUsers15d: null,
                  unassignedClients: null,
                  failedNotifications7d: null,
                  failedJobs24h: null,
                },
              }
            : null;
          this.assignmentSummary = res.assignmentSummary ?? null;
          this.riskAlerts = res.riskAlerts ?? null;
          this.auditSummary = res.auditSummary ?? [];

          if (!this.summary) {
            this.fatalError = 'Failed to load live dashboard summary. Please retry.';
          } else if (res.secondaryFailed > 0) {
            this.partialWarning =
              'Some governance panels could not be refreshed. Available metrics are shown below.';
          }

          this.loading = false;
          this.cdr.markForCheck();
        },
        error: () => {
          this.loading = false;
          this.fatalError = 'Failed to load live dashboard data.';
          this.summary = null;
          this.assignmentSummary = null;
          this.riskAlerts = null;
          this.auditSummary = [];
          this.cdr.markForCheck();
        },
      });
  }

  private buildSummaryParams(): Record<string, string> {
    const params: Record<string, string> = {
      windowDays: String(RANGE_DAYS[this.dateRange]),
    };
    if (this.clientId) params['clientId'] = this.clientId;
    if (this.stateCode) params['stateCode'] = this.stateCode;
    if (this.from) params['from'] = this.from;
    if (this.to) params['to'] = this.to;
    return params;
  }

  private rebuildClientOptions(): void {
    this.cachedClientOptions = [
      { value: null, label: 'All Clients' },
      ...this.clients.map((c) => ({ value: c.id, label: c.name })),
    ];
  }

  private loadClients(): void {
    this.dash
      .getClientsMinimal()
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (rows) => {
          this.clients = rows ?? [];
          this.rebuildClientOptions();
          this.cdr.markForCheck();
        },
        error: () => {
          this.clients = [];
          this.rebuildClientOptions();
          this.cdr.markForCheck();
        },
      });
  }

  private loadStates(): void {
    this.dash
      .getAvailableStates()
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (states) => {
          this.states = states ?? [];
          this.cachedStateOptions = [
            { value: null, label: 'All States' },
            ...this.states.map((s) => ({ value: s, label: s })),
          ];
          this.cdr.markForCheck();
        },
        error: () => {
          this.states = [];
          this.cachedStateOptions = [{ value: null, label: 'All States' }];
          this.cdr.markForCheck();
        },
      });
  }
}
