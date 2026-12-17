import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Observable, Subject, forkJoin, of } from 'rxjs';
import { catchError, finalize, switchMap, takeUntil } from 'rxjs/operators';

import { DashboardService } from '../../core/dashboard.service';
import { CrmDueItemsService } from '../../core/crm-due-items.service';
import { CrmReturnsService } from '../../core/crm-returns.service';
import { ToastService } from '../../shared/toast/toast.service';
import {
  ActionButtonComponent,
  ChartCardComponent,
  ChartCardDataset,
  DashboardHeroComponent,
  EmptyStateComponent,
  HeroMetric,
  IconComponent,
  KpiTileComponent,
  LoadingSpinnerComponent,
  StatusBadgeComponent,
} from '../../shared/ui';
import { AtRiskNextMonthComponent } from '../../shared/ui/at-risk-next-month/at-risk-next-month.component';
import { ComplianceChartsComponent } from '../../shared/components/compliance-charts/compliance-charts.component';
import { ComplianceRiskTilesComponent } from '../../shared/components/compliance-risk-tiles/compliance-risk-tiles.component';
import {
  ComplianceDueItem,
  CrmKpis,
  CrmLowCoverageResponse,
  CrmPendingDocumentsResponse,
  CrmQueriesResponse,
  PriorityItem,
  RiskClient,
  UpcomingAudit,
} from './crm-dashboard.dto';
import { DueKpis } from '../../shared/models/crm-due-items.model';

type DueTab = 'OVERDUE' | 'DUE_SOON' | 'THIS_MONTH';

interface ActionShortcut {
  label: string;
  route: string;
  query?: Record<string, string>;
}

interface TrendPoint {
  month: string;
  overdue: number;
  completed: number;
  thisMonth: number;
}

interface AgeingBucket {
  label: string;
  count: number;
  pct: number;
}

const CLOSED_RETURN_STATUSES = new Set(['APPROVED', 'SUBMITTED', 'FILED', 'NOT_APPLICABLE']);

const DUE_LIST_LIMIT = '200';

function coerceDateValue(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') {
    return String(value);
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  return '';
}

@Component({
  selector: 'app-crm-dashboard',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    AtRiskNextMonthComponent,
    IconComponent,
    DashboardHeroComponent,
    KpiTileComponent,
    ChartCardComponent,
    ActionButtonComponent,
    LoadingSpinnerComponent,
    EmptyStateComponent,
    StatusBadgeComponent,
    ComplianceChartsComponent,
    ComplianceRiskTilesComponent,
  ],
  templateUrl: './crm-dashboard.component.html',
  styleUrls: ['./crm-dashboard.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CrmDashboardComponent implements OnInit, OnDestroy {
  @ViewChild('dueSection') dueSection?: ElementRef<HTMLElement>;
  dataUnavailable = false;
  partialWarning = '';

  private readonly destroy$ = new Subject<void>();
  private readonly reload$ = new Subject<number>();
  private readonly dueTabReload$ = new Subject<{ tab: DueTab; seq: number }>();
  private loadSeq = 0;
  private dueTabSeq = 0;

  loading = false;
  detailLoading = false;
  errorMsg = '';
  searchTerm = '';

  dueTab: DueTab = 'OVERDUE';

  kpis: CrmKpis = {
    assignedClientsCount: 0,
    compliancePct: 0,
    pendingReviewCount: 0,
    contractorPendingReviewCount: 0,
    reuploadRequiredCount: 0,
    overdueCount: 0,
    expiring30Count: 0,
    openObservationsCount: 0,
    mcdPendingCount: 0,
    reuploadOpen: 0,
    reuploadSubmitted: 0,
    reuploadOpenClient: 0,
    reuploadOpenBranch: 0,
    reuploadSubmittedClient: 0,
    reuploadSubmittedBranch: 0,
    onBehalfTotal: 0,
    onBehalfApproved: 0,
    onBehalfPending: 0,
  };

  dueItems: ComplianceDueItem[] = [];
  dueTotal = 0;
  lowCoverage: CrmLowCoverageResponse['items'] = [];
  pendingDocs: CrmPendingDocumentsResponse['items'] = [];
  openQueries: CrmQueriesResponse['items'] = [];
  priorityItems: PriorityItem[] = [];
  riskClients: RiskClient[] = [];
  upcomingAudits: UpcomingAudit[] = [];

  renewalsCount = 0;
  amendmentsCount = 0;
  registrationsHintCount = 0;

  trend: TrendPoint[] = [];
  ageing: AgeingBucket[] = [];
  trendChartLabels: string[] = [];
  trendChartDatasets: ChartCardDataset[] = [];

  returnTasksForDashboard: any[] = [];
  expiryTasksForDashboard: any[] = [];

  readonly shortcuts: ActionShortcut[] = [
    { label: 'Review Queue', route: '/crm/branch-docs-review' },
    { label: 'Returns Workspace', route: '/crm/returns' },
    { label: 'Renewals Workspace', route: '/crm/renewals' },
    { label: 'Amendments Workspace', route: '/crm/amendments' },
    { label: 'Compliance Tracker', route: '/crm/compliance-tracker' },
    { label: 'Audit Management', route: '/crm/audits' },
  ];

  constructor(
    private readonly dashboardSvc: DashboardService,
    private readonly dueItemsSvc: CrmDueItemsService,
    private readonly crmReturnsSvc: CrmReturnsService,
    private readonly router: Router,
    private readonly toast: ToastService,
    private readonly cdr: ChangeDetectorRef,
  ) {}

  ngOnInit(): void {
    this.setupPipelines();
    this.loadAll();
  }

  ngOnDestroy(): void {
    this.loadSeq += 1;
    this.dueTabSeq += 1;
    this.destroy$.next();
    this.destroy$.complete();
  }

  get openReturnsCount(): number {
    return (this.returnTasksForDashboard || []).filter(
      (row) => !CLOSED_RETURN_STATUSES.has(String(row?.status || '').toUpperCase()),
    ).length;
  }

  get complianceTileColor(): 'emerald' | 'amber' | 'red' {
    if (this.kpis.compliancePct >= 80) return 'emerald';
    if (this.kpis.compliancePct >= 50) return 'amber';
    return 'red';
  }

  get heroMetrics(): HeroMetric[] {
    return [
      { label: 'Assigned Clients', value: this.kpis.assignedClientsCount, tone: 'sky' },
      {
        label: 'Overdue Items',
        value: this.kpis.overdueCount,
        tone: this.kpis.overdueCount > 0 ? 'red' : 'emerald',
      },
      {
        label: 'Pending Reviews',
        value:
          (this.kpis.pendingReviewCount || 0) +
          (this.kpis.contractorPendingReviewCount || 0),
        tone: 'amber',
      },
      {
        label: 'Open Observations',
        value: this.kpis.openObservationsCount,
        tone: this.kpis.openObservationsCount > 0 ? 'red' : 'emerald',
      },
    ];
  }

  get filteredDueItems(): ComplianceDueItem[] {
    const q = this.searchTerm.trim().toLowerCase();
    if (!q) return this.dueItems;
    return this.dueItems.filter((r) =>
      `${r.clientName || ''} ${r.branchName || ''} ${r.complianceItem || ''}`
        .toLowerCase()
        .includes(q),
    );
  }

  get filteredLowCoverage(): CrmLowCoverageResponse['items'] {
    const q = this.searchTerm.trim().toLowerCase();
    if (!q) return this.lowCoverage;
    return this.lowCoverage.filter((r) =>
      `${r.clientName || ''} ${r.branchName || ''}`.toLowerCase().includes(q),
    );
  }

  get filteredRiskClients(): RiskClient[] {
    const q = this.searchTerm.trim().toLowerCase();
    if (!q) return this.riskClients;
    return this.riskClients.filter((r) => (r.clientName || '').toLowerCase().includes(q));
  }

  get filteredUpcomingAudits(): UpcomingAudit[] {
    const q = this.searchTerm.trim().toLowerCase();
    if (!q) return this.upcomingAudits;
    return this.upcomingAudits.filter((r) =>
      `${r.auditCode || ''} ${r.auditType || ''} ${r.clientName || ''} ${r.branchName || ''}`
        .toLowerCase()
        .includes(q),
    );
  }

  loadAll(): void {
    const seq = ++this.loadSeq;
    this.reload$.next(seq);
  }

  setDueTab(tab: DueTab): void {
    if (this.dueTab === tab) return;
    this.dueTab = tab;
    this.loadDueTab();
  }

  /** Overdue Items and Due Next 30d tiles: open that tab and bring the list into view (on a phone it sits far below). */
  showDueList(tab: DueTab): void {
    this.setDueTab(tab);
    setTimeout(() => this.dueSection?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  loadDueTab(): void {
    const seq = ++this.dueTabSeq;
    this.dueTabReload$.next({ tab: this.dueTab, seq });
  }

  openShortcut(shortcut: ActionShortcut): void {
    this.router.navigate([shortcut.route], {
      queryParams: shortcut.query || undefined,
    });
  }

  openContractorReviews(): void {
    this.router.navigate(['/crm/compliance-tracker'], {
      queryParams: { tab: 'DOCS', status: 'AWAITING_REVIEW' },
    });
  }

  openClients(): void {
    this.router.navigate(['/crm/clients']);
  }

  openClientWorkspace(clientId: string): void {
    if (!clientId) return;
    this.router.navigate(['/crm/clients', clientId, 'overview']);
  }

  openComplianceTracker(tab?: string): void {
    this.router.navigate(['/crm/compliance-tracker'], {
      queryParams: tab ? { tab } : undefined,
    });
  }

  openWorkflowBoard(kind: 'RENEWAL' | 'AMENDMENT' | 'REGISTRATION'): void {
    if (kind === 'RENEWAL') {
      this.router.navigate(['/crm/renewals']);
      return;
    }
    if (kind === 'AMENDMENT') {
      this.router.navigate(['/crm/amendments']);
      return;
    }
    this.router.navigate(['/crm/registrations']);
  }

  complianceCardClass(value: number): string {
    if (value >= 80) return 'kpi-card good';
    if (value >= 50) return 'kpi-card warn';
    return 'kpi-card bad';
  }

  trendOverdueWidth(row: TrendPoint): number {
    const max = Math.max(...this.trend.map((x) => x.overdue), 1);
    return Math.max(8, Math.round((row.overdue / max) * 100));
  }

  trendCompletedWidth(row: TrendPoint): number {
    const max = Math.max(...this.trend.map((x) => x.completed), 1);
    return Math.max(8, Math.round((row.completed / max) * 100));
  }

  private setupPipelines(): void {
    this.reload$
      .pipe(
        switchMap((seq) => {
          this.dataUnavailable = false;
          this.partialWarning = '';
          this.errorMsg = '';
          this.loading = true;
          this.cdr.markForCheck();

          const failed = new Set<string>();
          const capture = <T, F = T>(
            obs$: Observable<T>,
            key: string,
            fallback: F,
          ): Observable<T | F> =>
            obs$.pipe(
              catchError(() => {
                failed.add(key);
                return of(fallback);
              }),
            );

          const months = this.lastMonths(4);

          return forkJoin({
            kpis: capture<CrmKpis, CrmKpis | null>(
              this.dashboardSvc.getCrmKpis(),
              'KPIs',
              null,
            ),
            due: capture(
              this.dashboardSvc.getCrmDueCompliances({ tab: this.dueTab, limit: DUE_LIST_LIMIT }),
              'Due Compliances',
              { items: [] as ComplianceDueItem[], total: 0 },
            ),
            lowCoverage: capture(
              this.dashboardSvc.getCrmLowCoverage({ limit: '12' }),
              'Low Coverage Branches',
              { items: [] },
            ),
            pendingDocs: capture(
              this.dashboardSvc.getCrmPendingDocuments({ limit: '12' }),
              'Pending Contractor Docs',
              { items: [] },
            ),
            queries: capture(
              this.dashboardSvc.getCrmQueries({ status: 'UNREAD', limit: '8' }),
              'Open Queries',
              { items: [] },
            ),
            priority: capture(
              this.dashboardSvc.getCrmPriorityToday(12),
              'Priority Queue',
              { items: [] },
            ),
            risk: capture(
              this.dashboardSvc.getCrmTopRiskClients(8),
              'Top Risk Clients',
              { items: [] },
            ),
            audits: capture(
              this.dashboardSvc.getCrmUpcomingAudits(15),
              'Upcoming Audits',
              { items: [] },
            ),
            renewals: capture(
              this.dueItemsSvc.list({ tab: 'OVERDUE', category: 'RENEWAL', page: 1, limit: 1 }),
              'Renewals',
              { total: 0 } as any,
            ),
            amendments: capture(
              this.dueItemsSvc.list({ tab: 'OVERDUE', category: 'AMENDMENT', page: 1, limit: 1 }),
              'Amendments',
              { total: 0 } as any,
            ),
            returns: capture(this.crmReturnsSvc.listFilings({}), 'Returns', [] as any[]),
            trendRows: forkJoin(
              months.map((m) =>
                capture(this.dueItemsSvc.getKpis({ month: m }), 'Trend', {
                  overdue: 0,
                  dueSoon: 0,
                  thisMonth: 0,
                  completed: 0,
                } as DueKpis),
              ),
            ),
          }).pipe(
            finalize(() => {
              if (seq === this.loadSeq) {
                this.loading = false;
                this.cdr.markForCheck();
              }
            }),
            switchMap((res) => of({ res, failed, months, seq })),
          );
        }),
        takeUntil(this.destroy$),
      )
      .subscribe({
        next: ({ res, failed, months, seq }) => {
          if (seq !== this.loadSeq) return;

          const coreFailed =
            failed.has('KPIs') &&
            failed.has('Due Compliances') &&
            failed.has('Priority Queue') &&
            failed.has('Top Risk Clients');

          if (coreFailed) {
            this.dataUnavailable = true;
            this.errorMsg = 'CRM dashboard data could not be loaded. Please retry.';
            this.cdr.markForCheck();
            return;
          }

          if (res.kpis) {
            this.kpis = res.kpis;
          }
          this.dueTotal = res.due?.total ?? 0;
          this.dueItems = (res.due?.items || []).map((row) => ({
            ...row,
            dueDate: coerceDateValue(row?.dueDate),
          }));
          this.lowCoverage = res.lowCoverage?.items || [];
          this.pendingDocs = (res.pendingDocs?.items || []).map((row) => ({
            ...row,
            requestedOn: coerceDateValue((row as any)?.requestedOn ?? (row as any)?.uploadedAt),
          }));
          this.openQueries = res.queries?.items || [];
          this.priorityItems = (res.priority?.items || []).map((row) => ({
            ...row,
            branchName: row?.branchName ?? (row as any)?.branchname ?? '',
          }));
          this.riskClients = res.risk?.items || [];
          this.upcomingAudits = (res.audits?.items || []).map((row) => ({
            ...row,
            branchName: row?.branchName ?? (row as any)?.branchname ?? '',
            dueDate: coerceDateValue(row?.dueDate),
          }));
          this.renewalsCount = Number(res.renewals?.total || 0);
          this.amendmentsCount = Number(res.amendments?.total || 0);
          this.returnTasksForDashboard = Array.isArray(res.returns) ? res.returns : [];

          if (this.dueTab === 'OVERDUE') {
            this.registrationsHintCount = this.dueItems.filter((item) =>
              String(item?.complianceItem || '')
                .toLowerCase()
                .includes('regist'),
            ).length;
          }

          this.trend = (res.trendRows || []).map((kpi, idx) => ({
            month: months[idx],
            overdue: Number(kpi?.overdue || 0),
            completed: Number(kpi?.completed || 0),
            thisMonth: Number(kpi?.thisMonth || 0),
          }));
          this.trendChartLabels = this.trend.map((t) => t.month);
          this.trendChartDatasets = [
            {
              label: 'Overdue',
              data: this.trend.map((t) => t.overdue),
              backgroundColor: '#ef4444',
            },
            {
              label: 'Completed',
              data: this.trend.map((t) => t.completed),
              backgroundColor: '#10b981',
            },
          ];

          this.computeAgeing();

          if (failed.size > 0) {
            this.partialWarning = `Some sections could not be refreshed (${Array.from(failed).join(', ')}). Showing available data.`;
          }
          this.cdr.markForCheck();
        },
        error: (err) => {
          this.dataUnavailable = true;
          this.errorMsg = err?.error?.message || 'Failed to load CRM dashboard.';
          this.toast.error('Load Failed', this.errorMsg);
          this.cdr.markForCheck();
        },
      });

    this.dueTabReload$
      .pipe(
        switchMap(({ tab, seq }) => {
          this.detailLoading = true;
          this.cdr.markForCheck();
          return this.dashboardSvc
            .getCrmDueCompliances({ tab, limit: DUE_LIST_LIMIT })
            .pipe(
              catchError(() => {
                this.toast.error('Unable to load due compliances tab.');
                return of({ items: [] as ComplianceDueItem[], total: 0 });
              }),
              finalize(() => {
                if (seq === this.dueTabSeq) {
                  this.detailLoading = false;
                  this.cdr.markForCheck();
                }
              }),
              switchMap((res) => of({ res, seq })),
            );
        }),
        takeUntil(this.destroy$),
      )
      .subscribe(({ res, seq }) => {
        if (seq !== this.dueTabSeq) return;
        this.dueTotal = res?.total ?? 0;
        this.dueItems = (res?.items || []).map((row) => ({
          ...row,
          dueDate: coerceDateValue(row?.dueDate),
        }));
        if (this.dueTab === 'OVERDUE') {
          this.registrationsHintCount = this.dueItems.filter((item) =>
            String(item?.complianceItem || '')
              .toLowerCase()
              .includes('regist'),
          ).length;
        }
        this.cdr.markForCheck();
      });
  }

  private computeAgeing(): void {
    const buckets = { '0-3d': 0, '4-7d': 0, '8+d': 0 };
    for (const item of this.priorityItems || []) {
      const days = Number(item?.daysOverdue || 0);
      if (days <= 3) buckets['0-3d'] += 1;
      else if (days <= 7) buckets['4-7d'] += 1;
      else buckets['8+d'] += 1;
    }
    const total = Math.max(1, this.priorityItems.length);
    this.ageing = [
      { label: '0-3d', count: buckets['0-3d'], pct: Math.round((buckets['0-3d'] / total) * 100) },
      { label: '4-7d', count: buckets['4-7d'], pct: Math.round((buckets['4-7d'] / total) * 100) },
      { label: '8+d', count: buckets['8+d'], pct: Math.round((buckets['8+d'] / total) * 100) },
    ];
  }

  private lastMonths(count: number): string[] {
    const out: string[] = [];
    const d = new Date();
    d.setDate(1);
    for (let i = count - 1; i >= 0; i -= 1) {
      const x = new Date(d);
      x.setMonth(d.getMonth() - i);
      out.push(`${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`);
    }
    return out;
  }
}
