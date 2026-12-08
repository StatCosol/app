import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { timeout, finalize, takeUntil, catchError } from 'rxjs/operators';
import { Subject, Subscription, forkJoin, of } from 'rxjs';
import { DashboardService } from '../../core/dashboard.service';
import { ComplianceService } from '../../core/compliance.service';
import { ContractorProfileApiService } from '../../core/contractor-profile-api.service';
import { TaskCenterService, TaskSummary, SystemTask } from '../../core/task-center.service';
import {
  DashboardHeroComponent,
  HeroMetric,
  DataTableComponent,
  TableCellDirective,
  TableColumn,
  StatusBadgeComponent,
  EmptyStateComponent,
  IconComponent,
  ChartCardComponent,
  ChartCardDataset,
} from '../../shared/ui';

interface UpcomingTask {
  id: string | number;
  complianceName: string;
  branchName: string;
  dueDate: string | null;
  daysUntilDue: number;
  dueLabel: string;
}

interface ScoreTrendPoint {
  month: string;
  score: number;
  ncPoints: number;
  uploadedPercent: number;
  rejectedCount: number;
  missingCount: number;
  auditRiskPoints: number;
}

interface ContractorTaskListItem {
  id: string | number;
  rowType?: 'TASK' | 'REUPLOAD';
  title: string;
  branchName: string;
  clientName: string;
  dueDate: string | null;
  status: string;
}

interface DashboardGuardrail {
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM';
  title: string;
  detail: string;
  statusFilter: string;
}

interface BranchStatusRow {
  branchName: string;
  total: number;
  pending: number;
  rejected: number;
  overdue: number;
  approved: number;
}

@Component({
  selector: 'app-contractor-dashboard',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CommonModule,
    DashboardHeroComponent,
    DataTableComponent,
    TableCellDirective,
    StatusBadgeComponent,
    EmptyStateComponent,
    IconComponent,
    ChartCardComponent,
  ],
  templateUrl: './contractor-dashboard.component.html',
  styleUrls: ['./shared/contractor-theme.scss', './contractor-dashboard.component.scss'],
})
export class ContractorDashboardComponent implements OnInit, OnDestroy {
  partialWarning: string | null = null;
  private partialFailures = new Set<string>();
  private recordPartialFailure<T>(label: string, fallback: T) {
    this.partialFailures.add(label);
    this.partialWarning = `Some dashboard sections could not refresh (${Array.from(this.partialFailures).join(', ')}). Showing available data.`;
    this.cdr.markForCheck();
    return of(fallback);
  }

  data: any = null;
  loading = false;
  errorMsg: string | null = null;
  private destroy$ = new Subject<void>();
  private loadSub?: Subscription;
  private taskSummarySub?: Subscription;
  private taskItemsSub?: Subscription;
  private loadSeq = 0;

  tasks: ContractorTaskListItem[] = [];
  reuploads: any[] = [];

  // Monthly document checklist (the contractor's primary workload)
  checklistItems: any[] = [];
  checklistMonthKey = '';

  upcomingTasks: UpcomingTask[] = [];
  scoreTrend: ScoreTrendPoint[] = [];
  pendingUploadsPreview: ContractorTaskListItem[] = [];
  rejectedItemsPreview: ContractorTaskListItem[] = [];
  expiringLicensesPreview: ContractorTaskListItem[] = [];
  workerOnboardingPendingPreview: ContractorTaskListItem[] = [];
  branchStatusBoard: BranchStatusRow[] = [];
  mappedBranches: string[] = [];
  mappedClient = '-';
  totalRequiredDocs = 0;
  pendingUploadsCount = 0;
  rejectedDocsCount = 0;
  expiringLicenseCount = 0;
  workerOnboardingPendingCount = 0;

  // Compliance progress ring
  readonly circumference = 2 * Math.PI * 52; // r=52
  compliancePct = 0;

  // Task Center
  taskSummary: TaskSummary = { open: 0, overdue: 0, dueSoon: 0, total: 0 };
  systemTasks: SystemTask[] = [];

  get strokeOffset(): number {
    return this.circumference - (this.compliancePct / 100) * this.circumference;
  }

  get greeting(): string {
    const h = new Date().getHours();
    if (h < 12) return 'Good morning';
    if (h < 17) return 'Good afternoon';
    return 'Good evening';
  }

  get heroSubtitle(): string {
    const branchPart = this.mappedBranches.length
      ? ` across ${this.mappedBranches.length} ${this.mappedBranches.length === 1 ? 'branch' : 'branches'}`
      : '';
    return `Working with ${this.mappedClient}${branchPart}`;
  }

  get heroCompliancePct(): number | null {
    const totalUnits = this.tasks.length + this.checklistItems.length;
    if (!totalUnits) return null;
    return this.compliancePct;
  }

  get heroMetrics(): HeroMetric[] {
    const vendorScoreDisplay = this.scoreTrend.length
      ? `${this.latestVendorScore}%${this.vendorScoreTrend === 'up' ? ' ▲' : this.vendorScoreTrend === 'down' ? ' ▼' : ''}`
      : '—';
    const vendorTone: HeroMetric['tone'] = !this.scoreTrend.length
      ? 'default'
      : this.latestVendorScore >= 85
        ? 'emerald'
        : this.latestVendorScore >= 70
          ? 'amber'
          : 'red';
    return [
      { label: 'Total Tasks', value: this.totalRequiredDocs, tone: 'sky' },
      { label: 'Overdue', value: this.overdueCount, tone: this.overdueCount > 0 ? 'red' : 'emerald' },
      { label: 'In Review', value: this.awaitingApprovalCount, tone: 'default' },
      { label: `Vendor Score · ${this.vendorScoreLabel}`, value: vendorScoreDisplay, tone: vendorTone },
    ];
  }

  get trendChartLabels(): string[] {
    return this.scoreTrend.map((p) => this.formatMonth(p.month));
  }

  get trendChartDatasets(): ChartCardDataset[] {
    return [
      {
        label: 'Compliance score',
        data: this.scoreTrend.map((p) => p.score),
        borderColor: '#4f46e5',
        backgroundColor: 'rgba(79, 70, 229, 0.12)',
        fill: true,
        tension: 0.35,
      },
      {
        label: 'Upload %',
        data: this.scoreTrend.map((p) => p.uploadedPercent),
        borderColor: '#0d9488',
        backgroundColor: 'rgba(13, 148, 136, 0.08)',
        fill: false,
        tension: 0.35,
      },
    ];
  }

  branchApprovedPct(row: BranchStatusRow): number {
    return row.total ? Math.round((row.approved / row.total) * 100) : 0;
  }

  get dueTodayCount(): number {
    const base = this.tasks.filter((t) =>
      ['PENDING', 'IN_PROGRESS', 'REJECTED', 'OVERDUE', 'OPEN'].includes(t.status) &&
      this.daysToDue(t.dueDate) === 0,
    ).length;
    const days = this.checklistDeadlineDays();
    return base + (days === 0 ? this.checklistPendingItems.length : 0);
  }

  get overdueCount(): number {
    const base = this.tasks.filter((t) => this.isOverdueTask(t)).length;
    const days = this.checklistDeadlineDays();
    return base + (days !== null && days < 0 ? this.checklistPendingItems.length : 0);
  }

  get inProgressCount(): number {
    return this.tasks.filter((t) => t.status === 'IN_PROGRESS').length;
  }

  get awaitingApprovalCount(): number {
    const base = this.tasks.filter((t) => t.status === 'SUBMITTED').length;
    return base + this.checklistAwaitingReviewCount;
  }

  /** Checklist items still needing contractor action (not uploaded, or latest upload rejected). */
  private get checklistPendingItems(): any[] {
    return this.checklistItems.filter(
      (i) => !i.uploaded || i.uploadedDocs?.[0]?.status === 'REJECTED',
    );
  }

  /** Uploaded checklist docs sitting with CRM for review. Uploads persist as
   *  PENDING_REVIEW (older rows may be UPLOADED); PENDING is kept for safety. */
  private static readonly AWAITING_REVIEW_STATUSES = ['PENDING_REVIEW', 'UPLOADED', 'PENDING'];

  private get checklistAwaitingReviewCount(): number {
    return this.checklistItems.filter(
      (i) =>
        i.uploaded &&
        ContractorDashboardComponent.AWAITING_REVIEW_STATUSES.includes(
          i.uploadedDocs?.[0]?.status,
        ),
    ).length;
  }

  /** Days until the MCD deadline (20th of the month after the checklist month); negative = past. */
  private checklistDeadlineDays(): number | null {
    if (!this.checklistMonthKey) return null;
    const [y, m] = this.checklistMonthKey.split('-').map(Number);
    if (!y || !m) return null;
    const deadline = new Date(y, m, 20); // month is 1-12, so index m = following month
    const today = new Date();
    deadline.setHours(0, 0, 0, 0);
    today.setHours(0, 0, 0, 0);
    return Math.ceil((deadline.getTime() - today.getTime()) / 86400000);
  }

  get dashboardGuardrails(): DashboardGuardrail[] {
    const alerts: DashboardGuardrail[] = [];
    if (this.overdueCount > 0) {
      alerts.push({
        severity: 'CRITICAL',
        title: 'Overdue task backlog',
        detail: `${this.overdueCount} tasks are overdue and require immediate upload/reply action.`,
        statusFilter: 'OVERDUE',
      });
    }
    if (this.rejectedDocsCount > 0) {
      alerts.push({
        severity: 'HIGH',
        title: 'Rejected documents pending correction',
        detail: `${this.rejectedDocsCount} items were rejected and need reupload with fixes.`,
        statusFilter: 'REJECTED',
      });
    }
    if (this.expiringLicenseCount > 0) {
      alerts.push({
        severity: 'HIGH',
        title: 'License expiry risk',
        detail: `${this.expiringLicenseCount} license-linked tasks are due within 45 days.`,
        statusFilter: 'PENDING',
      });
    }
    if (this.workerOnboardingPendingCount > 0) {
      alerts.push({
        severity: 'MEDIUM',
        title: 'Worker onboarding queue open',
        detail: `${this.workerOnboardingPendingCount} onboarding-related tasks are still open.`,
        statusFilter: 'IN_PROGRESS',
      });
    }
    if (!this.mappedBranches.length) {
      alerts.push({
        severity: 'MEDIUM',
        title: 'Branch mapping not found',
        detail: 'No active branch mapping is available for this contractor account.',
        statusFilter: '',
      });
    }
    return alerts;
  }

  overdueColumns: TableColumn[] = [
    { key: 'complianceName', header: 'Compliance', sortable: true },
    { key: 'branchName', header: 'Branch' },
    { key: 'dueDate', header: 'Due Date', width: '150px' },
    { key: 'status', header: 'Status', width: '120px' },
  ];

  constructor(
    private dash: DashboardService,
    private compliance: ComplianceService,
    private contractorProfile: ContractorProfileApiService,
    private taskCenterService: TaskCenterService,
    private router: Router,
    private cdr: ChangeDetectorRef,
  ) {}

  ngOnInit(): void {
    this.loadDashboard();
  }

  private loadDashboard(): void {
    this.loadSub?.unsubscribe();
    this.taskSummarySub?.unsubscribe();
    this.taskItemsSub?.unsubscribe();
    const seq = ++this.loadSeq;

    this.partialFailures.clear();
    this.partialWarning = null;
    this.loading = true;
    this.errorMsg = null;

    // Compute last 6 months range for trend
    const now = new Date();
    const fromMonth = new Date(now.getFullYear(), now.getMonth() - 5, 1);
    const from = `${fromMonth.getFullYear()}-${String(fromMonth.getMonth() + 1).padStart(2, '0')}`;
    const to = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

    // Monthly-doc checklist to measure: documents for month M are due on the
    // 20th of M+1, so the deadline currently in play belongs to the PREVIOUS
    // calendar month. Loading the current month would always yield a future
    // deadline, hiding real Due Today / Overdue backlog.
    const checklistMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const checklistMonth = `${checklistMonthDate.getFullYear()}-${String(checklistMonthDate.getMonth() + 1).padStart(2, '0')}`;

    // Load task center data (non-blocking)
    this.taskSummarySub = this.taskCenterService.getMySummary({ role: 'CONTRACTOR' })
      .pipe(
        takeUntil(this.destroy$),
        catchError(() => this.recordPartialFailure('task summary', { open: 0, overdue: 0, dueSoon: 0, total: 0 })),
      )
      .subscribe((s) => {
        if (seq !== this.loadSeq) return;
        this.taskSummary = s;
        this.cdr.markForCheck();
      });

    this.taskItemsSub = this.taskCenterService.getMyItems({ role: 'CONTRACTOR', status: 'OPEN' })
      .pipe(
        takeUntil(this.destroy$),
        catchError(() => this.recordPartialFailure('system tasks', [])),
      )
      .subscribe((items) => {
        if (seq !== this.loadSeq) return;
        this.systemTasks = items.slice(0, 10);
        this.cdr.markForCheck();
      });

    this.loadSub = forkJoin({
      dashboard: this.dash.contractor().pipe(timeout(10000)),
      trend: this.dash.contractorScoreTrend(from, to).pipe(
        catchError(() => this.recordPartialFailure('score trend', [] as ScoreTrendPoint[])),
      ),
      tasks: this.compliance.getContractorTasks({}).pipe(
        catchError(() => this.recordPartialFailure('compliance tasks', { data: [] as any[] })),
      ),
      reuploads: this.compliance.contractorGetReuploadRequests({}).pipe(
        catchError(() => this.recordPartialFailure('reupload requests', { data: [] as any[] })),
      ),
      checklist: this.contractorProfile.getMonthlyDocChecklist(checklistMonth).pipe(
        catchError(() => this.recordPartialFailure('monthly checklist', { month: checklistMonth, items: [] as any[] })),
      ),
    })
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          if (seq !== this.loadSeq) return;
          this.loading = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (res) => {
          if (seq !== this.loadSeq) return;
          this.loading = false;
          this.data = res.dashboard || null;
          this.scoreTrend = res.trend || [];
          this.tasks = this.toArray(res.tasks).map((row: any) =>
            this.normalizeTask(row),
          );
          this.reuploads = this.toArray(res.reuploads);
          this.checklistItems = Array.isArray(res.checklist?.items) ? res.checklist.items : [];
          this.checklistMonthKey = res.checklist?.month || checklistMonth;
          this.computeOperationalWidgets();
          this.buildUpcomingTasks();
          this.computeCompliancePct();
          this.cdr.markForCheck();
        },
        error: (err) => {
          if (seq !== this.loadSeq) return;
          this.loading = false;
          this.errorMsg = err?.error?.message || 'Failed to load dashboard';
          this.cdr.markForCheck();
        },
      });
  }

  ngOnDestroy(): void {
    this.loadSub?.unsubscribe();
    this.taskSummarySub?.unsubscribe();
    this.taskItemsSub?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
  }

  retry(): void {
    this.loadDashboard();
  }

  openSystemTask(_task: SystemTask): void {
    this.goToTasks('');
  }


  get overdueTableData(): any[] {
    return this.tasks
      .filter((t: ContractorTaskListItem) => this.isOverdueTask(t))
      .map((t: ContractorTaskListItem) => ({
        id: t.id,
        complianceName: t.title,
        branchName: t.branchName,
        dueDate: t.dueDate,
        status: t.status || 'OVERDUE',
      }));
  }

  goToTasks(filter: string): void {
    this.router.navigate(['/contractor/tasks'], {
      queryParams: { status: filter || undefined, month: this.checklistMonthKey || undefined },
    });
  }

  openTask(t: any): void {
    if (t?.id === 'rejected-docs') {
      this.router.navigate(['/contractor/profile']);
      return;
    }
    if (t?.checklist) {
      // Checklist pseudo-items live on the tasks page's monthly checklist, not a task detail
      this.router.navigate(['/contractor/tasks'], {
        queryParams: { month: this.checklistMonthKey },
      });
      return;
    }
    if (t?.rowType === 'REUPLOAD') {
      this.router.navigate(['/contractor/tasks', t.id], {
        queryParams: { type: 'REUPLOAD' },
      });
      return;
    }
    this.router.navigate(['/contractor/tasks', t.id]);
  }

  private buildUpcomingTasks(): void {
    if (!this.tasks.length) {
      this.upcomingTasks = [];
      return;
    }

    const mapped = this.tasks
      .filter(
        (t: ContractorTaskListItem) =>
          t.status !== 'APPROVED' && t.status !== 'SUBMITTED' && !!t.dueDate,
      )
      .map((t: ContractorTaskListItem) => {
        const diff = this.daysToDue(t.dueDate);
        return {
          id: t.id,
          complianceName: t.title,
          branchName: t.branchName || '-',
          dueDate: t.dueDate,
          daysUntilDue: diff,
          dueLabel:
            diff < 0
              ? `${Math.abs(diff)}d overdue`
              : diff === 0
                ? 'Due today'
                : `${diff}d left`,
        };
      })
      .sort((a: UpcomingTask, b: UpcomingTask) => a.daysUntilDue - b.daysUntilDue);

    // Deduplicate by id
    const seen = new Set<string>();
    this.upcomingTasks = mapped.filter((t: UpcomingTask) => {
      const key = String(t.id);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 5);
  }

  private computeCompliancePct(): void {
    const totalUnits = this.tasks.length + this.checklistItems.length;
    if (!totalUnits) {
      this.compliancePct = 0;
      return;
    }
    const approvedTasks = this.tasks.filter((t) => t.status === 'APPROVED').length;
    const submittedChecklist = this.checklistItems.filter((i) => i.uploaded).length;
    this.compliancePct = Math.round(((approvedTasks + submittedChecklist) / totalUnits) * 100);
  }

  getScoreColor(score: number): string {
    if (score >= 85) return 'bg-green-500';
    if (score >= 70) return 'bg-amber-500';
    return 'bg-red-500';
  }

  getScoreTextColor(score: number): string {
    if (score >= 85) return 'text-green-700';
    if (score >= 70) return 'text-amber-700';
    return 'text-red-700';
  }

  get latestVendorScore(): number {
    if (!this.scoreTrend.length) return 0;
    return this.scoreTrend[this.scoreTrend.length - 1].score;
  }

  get vendorScoreTrend(): 'up' | 'down' | 'flat' {
    if (this.scoreTrend.length < 2) return 'flat';
    const last = this.scoreTrend[this.scoreTrend.length - 1].score;
    const prev = this.scoreTrend[this.scoreTrend.length - 2].score;
    if (last > prev) return 'up';
    if (last < prev) return 'down';
    return 'flat';
  }

  get vendorScoreLabel(): string {
    if (!this.scoreTrend.length) return 'No Data';
    if (this.latestVendorScore >= 85) return 'Good Standing';
    if (this.latestVendorScore >= 70) return 'Needs Attention';
    return 'At Risk';
  }

  formatMonth(month: string): string {
    const [y, m] = month.split('-');
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${months[parseInt(m, 10) - 1]} ${y.slice(2)}`;
  }

  private computeOperationalWidgets(): void {
    this.mappedClient = this.data?.clientName || this.tasks.find((t) => t.clientName && t.clientName !== '-')?.clientName || '-';
    // Use dashboard branches array (authoritative source) and fall back to task branch names
    const dashBranches: string[] = Array.isArray(this.data?.branches)
      ? (this.data.branches as any[]).map((b) => b.name || b.branchName).filter((n: string) => !!n)
      : [];
    this.mappedBranches = dashBranches.length
      ? dashBranches
      : Array.from(new Set(this.tasks.map((t) => t.branchName).filter((b) => !!b && b !== '-')));
    this.totalRequiredDocs = this.tasks.length + this.checklistItems.length;

    const pendingUploads = this.tasks.filter((t) =>
      ['PENDING', 'IN_PROGRESS', 'REJECTED', 'OVERDUE'].includes(t.status),
    );
    // Include reupload requests the contractor still needs to act on
    const openReuploads: ContractorTaskListItem[] = this.reuploads
      .filter((r: any) => ['OPEN', 'REJECTED'].includes(String(r?.status || '').toUpperCase()))
      .map((r: any): ContractorTaskListItem => ({
        id: r.id,
        rowType: 'REUPLOAD',
        title: r.documentType
          ? `Reupload required: ${r.documentType}`
          : (r.reason || 'Reupload required'),
        branchName: '-',
        clientName: '-',
        dueDate: r.deadlineDate || r.deadline_date || null,
        status: 'PENDING',
      }));
    // Monthly checklist items still needing upload (or re-upload after rejection)
    const checklistPending: ContractorTaskListItem[] = this.checklistPendingItems.map(
      (i: any): ContractorTaskListItem & { checklist: boolean } => ({
        id: i.id,
        title: `Monthly doc: ${String(i.docType || '').replace(/_/g, ' ')}`,
        branchName: '-',
        clientName: '-',
        dueDate: null,
        status: i.uploadedDocs?.[0]?.status === 'REJECTED' ? 'REJECTED' : 'PENDING',
        checklist: true,
      }),
    );
    this.pendingUploadsCount =
      pendingUploads.length + openReuploads.length + checklistPending.length;
    // List capped generously; the card scrolls internally past a few rows.
    this.pendingUploadsPreview = [...checklistPending, ...pendingUploads, ...openReuploads].slice(0, 25);

    const rejectedItems = this.tasks.filter((t) => t.status === 'REJECTED');
    // Add contractor_documents rejected by auditor (AuditXpert) from dashboard API
    const apiRejectedDocs: number = Number(this.data?.rejectedDocs ?? 0);
    this.rejectedDocsCount = rejectedItems.length + apiRejectedDocs;
    const checklistRejected = checklistPending.filter((i) => i.status === 'REJECTED');
    this.rejectedItemsPreview = [...checklistRejected, ...rejectedItems].slice(0, 25);
    if (!this.rejectedItemsPreview.length && apiRejectedDocs > 0) {
      this.rejectedItemsPreview = [
        {
          id: 'rejected-docs',
          title:
            apiRejectedDocs === 1
              ? '1 contractor document rejected'
              : `${apiRejectedDocs} contractor documents rejected`,
          branchName: 'Open Profile → Recent Documents',
          clientName: '-',
          dueDate: null,
          status: 'REJECTED',
        },
      ];
    }

    const expiringLicenses = this.tasks
      .filter((t) => this.looksLikeLicenseTask(t.title))
      .filter((t) => this.daysToDue(t.dueDate) >= 0 && this.daysToDue(t.dueDate) <= 45);
    this.expiringLicenseCount = expiringLicenses.length;
    this.expiringLicensesPreview = expiringLicenses.slice(0, 25);

    const workerOnboardingPending = this.tasks
      .filter((t) => this.looksLikeOnboardingTask(t.title))
      .filter((t) => ['PENDING', 'IN_PROGRESS', 'REJECTED', 'OVERDUE'].includes(t.status));
    this.workerOnboardingPendingCount = workerOnboardingPending.length;
    this.workerOnboardingPendingPreview = workerOnboardingPending.slice(0, 6);

    this.branchStatusBoard = this.buildBranchStatusBoard(this.tasks).slice(0, 8);
  }

  private normalizeTask(task: any): ContractorTaskListItem {
    return {
      id: task?.id || '',
      title:
        task?.compliance?.complianceName ||
        task?.compliance?.title ||
        task?.complianceTitle ||
        'Compliance Task',
      branchName: task?.branch?.branchName || task?.branchName || '-',
      clientName: task?.client?.clientName || task?.clientName || '-',
      dueDate: task?.dueDate || task?.due_date || null,
      status: String(task?.status || 'PENDING').toUpperCase(),
    };
  }

  private toArray(payload: any): any[] {
    if (Array.isArray(payload)) return payload;
    if (Array.isArray(payload?.data)) return payload.data;
    if (Array.isArray(payload?.items)) return payload.items;
    return [];
  }

  private isOverdueTask(task: ContractorTaskListItem): boolean {
    if (task.status === 'OVERDUE') return true;
    const days = this.daysToDue(task.dueDate);
    return days < 0 && task.status !== 'APPROVED' && task.status !== 'SUBMITTED';
  }

  private daysToDue(dueDate: string | null): number {
    if (!dueDate) return Number.MAX_SAFE_INTEGER;
    const raw = String(dueDate).trim();
    const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    const due = dateOnlyMatch
      ? new Date(Number(dateOnlyMatch[1]), Number(dateOnlyMatch[2]) - 1, Number(dateOnlyMatch[3]))
      : new Date(raw);
    if (Number.isNaN(due.getTime())) return Number.MAX_SAFE_INTEGER;
    const today = new Date();
    due.setHours(0, 0, 0, 0);
    today.setHours(0, 0, 0, 0);
    return Math.round((due.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
  }

  private looksLikeLicenseTask(title: string): boolean {
    const value = String(title || '').toLowerCase();
    return value.includes('license') || value.includes('licence') || value.includes('registration') || value.includes('renewal');
  }

  private looksLikeOnboardingTask(title: string): boolean {
    const value = String(title || '').toLowerCase();
    return value.includes('onboard') || value.includes('joining') || value.includes('new employee') || value.includes('worker');
  }

  private buildBranchStatusBoard(tasks: ContractorTaskListItem[]): BranchStatusRow[] {
    const grouped = new Map<string, BranchStatusRow>();
    for (const task of tasks) {
      const key = task.branchName || '-';
      if (!grouped.has(key)) {
        grouped.set(key, {
          branchName: key,
          total: 0,
          pending: 0,
          rejected: 0,
          overdue: 0,
          approved: 0,
        });
      }
      const row = grouped.get(key)!;
      row.total += 1;
      if (['PENDING', 'IN_PROGRESS'].includes(task.status)) row.pending += 1;
      if (task.status === 'REJECTED') row.rejected += 1;
      if (task.status === 'OVERDUE' || this.isOverdueTask(task)) row.overdue += 1;
      if (task.status === 'APPROVED' || task.status === 'SUBMITTED') row.approved += 1;
    }

    return Array.from(grouped.values()).sort(
      (a, b) => b.overdue - a.overdue || b.pending - a.pending || b.total - a.total,
    );
  }
}
