import { auditContext } from './audit-context';
import { groupAuditClients } from './audit-client-queue';
import { IconComponent } from '../../shared/ui/icon/icon.component';
import { AuditSchedulesComponent } from '../../shared/audit-schedules/audit-schedules.component';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { timeout, finalize, takeUntil, expand, reduce } from 'rxjs/operators';
import { EMPTY, Subject, Subscription } from 'rxjs';
import { DashboardService } from '../../core/dashboard.service';
import { AuditsService } from '../../core/audits.service';
import { AuditorObservationsService } from '../../core/auditor-observations.service';
import { environment } from '../../../environments/environment';
import { ToastService } from '../../shared/toast/toast.service';
import {
  PageHeaderComponent,
  DataTableComponent,
  TableCellDirective,
  TableColumn,
  LoadingSpinnerComponent,
  EmptyStateComponent,
  StatusBadgeComponent,
  ActionButtonComponent,
  FormInputComponent,
  FormSelectComponent,
  KpiTileComponent,
} from '../../shared/ui';
import {
  AuditorFilters,
  AuditorAuditItem,
  AuditorObservationPending,
  AuditorEvidencePending,
  AuditorReportPending,
  AuditorActivityItem,
} from './auditor-dashboard.dto';

@Component({
  selector: 'app-auditor-dashboard',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AuditSchedulesComponent, IconComponent,
    CommonModule,
    FormsModule,
    PageHeaderComponent,
    DataTableComponent,
    TableCellDirective,
    LoadingSpinnerComponent,
    EmptyStateComponent,
    StatusBadgeComponent,
    ActionButtonComponent,
    FormInputComponent,
    FormSelectComponent,
    KpiTileComponent,
  ],
  templateUrl: './auditor-dashboard.component.html',
  styleUrls: ['./auditor-dashboard.component.scss'],
})
export class AuditorDashboardComponent implements OnInit, OnDestroy {
  readonly auditContext = auditContext;
  loading = true;
  errorMsg: string | null = null;

  private destroy$ = new Subject<void>();
  private summarySub?: Subscription;
  private auditsSub?: Subscription;
  private obsSub?: Subscription;
  private evidenceSub?: Subscription;
  private activitySub?: Subscription;

  // Filters
  filter: AuditorFilters = {
    clientId: null,
    auditType: null,
    fromDate: null,
    toDate: null,
  };

  // Reference data for filters
  clients: Array<{ id: string; name: string }> = [];

  // Select options
  clientOptions: Array<{ value: string | null; label: string }> = [
    { value: null, label: 'All Clients' },
  ];

  auditTypeOptions = [
    { value: null, label: 'All Types' },
    { value: 'CONTRACTOR', label: 'Contractor Audit' },
    { value: 'FACTORY', label: 'Factory Audit' },
    { value: 'SAFETY', label: 'Safety Audit' },
    { value: 'TRANSPORT', label: 'Transport Audit' },
    { value: 'WAREHOUSE', label: 'Warehouse Audit' },
    { value: 'E_MARKETING', label: 'E-marketing Audit' },
    { value: 'OTHER', label: 'Other Audit' },
    { value: 'SHOPS_ESTABLISHMENT', label: 'Shops & Establishments Audit' },
    { value: 'LABOUR_EMPLOYMENT', label: 'Labour Law Audit' },
    { value: 'FSSAI', label: 'FSSAI Audit' },
    { value: 'HR', label: 'HR Audit' },
    { value: 'PAYROLL', label: 'Payroll Audit' },
    { value: 'GAP', label: 'Gap Audit' },
  ];

  // Summary KPIs (from new AuditXpert dashboard API)
  summary: any = this.normalizeSummary({});

  // Active tab for My Audits
  auditTab: 'ACTIVE' | 'OVERDUE' | 'DUE_SOON' | 'COMPLETED' = 'ACTIVE';

  selectedQuickClientId = '';
  quickClientsLoading = false;
  quickClientsError = false;
  private quickAuditsSub?: Subscription;
  private allActionableAudits: AuditorAuditItem[] = [];

  // The select and the table below receive these as inputs. Building a new
  // array on every render hands them a "changed" value each time, so both are
  // rebuilt only when what they are made from changes.
  private quickClientCache?: { audits: AuditorAuditItem[]; loading: boolean; options: Array<{value: string; label: string}> };
  get quickClientOptions(): Array<{value: string; label: string}> {
    const cached = this.quickClientCache;
    if (cached && cached.audits === this.allActionableAudits && cached.loading === this.quickClientsLoading) return cached.options;
    const options = this.buildQuickClientOptions();
    this.quickClientCache = { audits: this.allActionableAudits, loading: this.quickClientsLoading, options };
    return options;
  }
  private buildQuickClientOptions(): Array<{value: string; label: string}> {
    const clients = new Map<string, {name: string; count: number}>();
    for (const audit of this.allActionableAudits) {
      if (!audit.clientId) continue;
      const client = clients.get(audit.clientId) || {name: audit.clientName || 'Assigned client', count: 0};
      client.count++; clients.set(audit.clientId, client);
    }
    return [{value: '', label: this.quickClientsLoading ? 'Loading assigned clients…' : 'Choose an assigned client'},
      ...Array.from(clients, ([value, client]) => ({value, label: client.name + ' · ' + client.count + ' active audits'})).sort((a,b)=>a.label.localeCompare(b.label))];
  }

  // Phase 1 — Timeline alert popup
  showAlertPopup = false;
  alertItems: Array<{ tone: 'red' | 'amber' | 'blue'; text: string }> = [];
  private static readonly ALERT_SHOWN_KEY = 'auditor_timeline_alerts_shown';
  private get alertShownThisSession(): boolean {
    try { return sessionStorage.getItem(AuditorDashboardComponent.ALERT_SHOWN_KEY) === '1'; } catch { return false; }
  }
  private set alertShownThisSession(value: boolean) {
    try {
      if (value) sessionStorage.setItem(AuditorDashboardComponent.ALERT_SHOWN_KEY, '1');
    } catch { /* storage unavailable: the badge still shows the count */ }
  }

  selectedQueueClientId = '';
  selectedQueueBranchId = '';
  queueSearch = '';
  queueLoading = false;
  queueError = false;
  private clientGroupsCache?: { audits: AuditorAuditItem[]; groups: ReturnType<typeof groupAuditClients> };
  get queueClients() {
    if (this.clientGroupsCache?.audits !== this.myAudits)
      this.clientGroupsCache = { audits: this.myAudits, groups: groupAuditClients(this.myAudits) };
    const groups = this.clientGroupsCache!.groups;
    const search = this.queueSearch.trim().toLowerCase();
    return search ? groups.filter(c => c.name.toLowerCase().includes(search)) : groups;
  }
  get selectedQueueClient() {
    return this.queueClients.find(c => c.id === this.selectedQueueClientId);
  }
  get queueBranches() {
    const branches = new Map<string, string>();
    for (const audit of this.selectedQueueClient?.audits || [])
      branches.set(audit.branchId || '__unspecified', audit.branchName || 'Branch not specified');
    return [...branches].map(([id, name]) => ({ id, name })).sort((a,b) => a.name.localeCompare(b.name));
  }
  openQueueClient(id: string) {
    this.selectedQueueClientId = id;
    this.selectedQueueBranchId = '';
    this.queuePage = 1;
  }
  private queueRowsCache?: { audits: AuditorAuditItem[]; client: string; branch: string; rows: AuditorAuditItem[] };
  get queueRows(): AuditorAuditItem[] {
    const c = this.queueRowsCache;
    if (c?.audits === this.myAudits && c.client === this.selectedQueueClientId && c.branch === this.selectedQueueBranchId) return c.rows;
    const rows = this.myAudits.filter(a => (!this.selectedQueueClientId || a.clientId === this.selectedQueueClientId)
      && (!this.selectedQueueBranchId || (a.branchId || '__unspecified') === this.selectedQueueBranchId));
    this.queueRowsCache = { audits: this.myAudits, client: this.selectedQueueClientId, branch: this.selectedQueueBranchId, rows };
    return rows;
  }

  // Working queue is paged in the browser so the page, not the table, scrolls.
  readonly queuePageSize = 10;
  queuePage = 1;
  private pagedCache?: { audits: AuditorAuditItem[]; page: number; rows: AuditorAuditItem[] };
  get pagedAudits(): AuditorAuditItem[] {
    const cached = this.pagedCache;
    if (cached && cached.audits === this.queueRows && cached.page === this.queuePage) return cached.rows;
    const start = (this.queuePage - 1) * this.queuePageSize;
    const rows = this.queueRows.slice(start, start + this.queuePageSize);
    this.pagedCache = { audits: this.queueRows, page: this.queuePage, rows };
    return rows;
  }

  // Upcoming = not yet due, nearest first. Overdue work already sits in the
  // working queue, so repeating all of it here only doubled the page.
  readonly upcomingLimit = 5;
  get upcomingDue(): any[] {
    const today = localDateKey(new Date());
    return this.upcomingAudits.filter((a) => {
      const due = a?.dueDate ? localDateKey(a.dueDate) : null;
      return !due || due >= today;
    });
  }
  get upcomingShown(): any[] {
    return this.upcomingDue.slice(0, this.upcomingLimit);
  }

  // Data tables
  myAudits: AuditorAuditItem[] = [];
  upcomingAudits: any[] = [];
  recentSubmitted: any[] = [];
  observations: AuditorObservationPending[] = [];
  evidence: AuditorEvidencePending[] = [];
  reports: AuditorReportPending[] = [];
  recentActivities: AuditorActivityItem[] = [];

  // Table column definitions
  auditColumns: TableColumn[] = [
    { key: 'clientName', header: 'Client', sortable: true },
    { key: 'branchName', header: 'Branch', sortable: true },
    { key: 'auditName', header: 'Audit type / period', sortable: true },
    { key: 'dueDate', header: 'Due Date', sortable: true },
    { key: 'status', header: 'Status', align: 'center' },
    { key: 'score', header: 'Compliance score', align: 'center' },
    { key: 'actions', header: 'Actions', align: 'center' },
  ];

  observationColumns: TableColumn[] = [
    { key: 'clientName', header: 'Client', sortable: true, width: '14%' },
    { key: 'branchName', header: 'Branch', sortable: true, width: '12%' },
    { key: 'title', header: 'Observation Title', sortable: true, width: '22%' },
    { key: 'risk', header: 'Risk', align: 'center', width: '8%' },
    { key: 'ageingDays', header: 'Ageing Days', align: 'center', width: '10%' },
    { key: 'owner', header: 'Owner', width: '12%' },
    { key: 'status', header: 'Status', align: 'center', width: '8%' },
    { key: 'actions', header: 'Actions', align: 'center', width: '14%' },
  ];

  evidenceColumns: TableColumn[] = [
    { key: 'clientName', header: 'Client', sortable: true },
    { key: 'branchName', header: 'Branch', sortable: true },
    { key: 'evidenceName', header: 'Required Evidence', sortable: true },
    { key: 'requestedOn', header: 'Requested On' },
    { key: 'pendingDays', header: 'Pending Days', align: 'center' },
    { key: 'status', header: 'Status', align: 'center' },
  ];

  constructor(
    private dashboardService: DashboardService,
    private auditsService: AuditsService,
    private observationsService: AuditorObservationsService,
    private toast: ToastService,
    private router: Router,
    private http: HttpClient,
    private cdr: ChangeDetectorRef,
  ) {}

  get activeFilterSummary(): string {
    const parts: string[] = [];

    if (this.filter.clientId) {
      const client = this.clientOptions.find((option) => option.value === this.filter.clientId);
      parts.push(client?.label || 'selected client');
    }

    if (this.filter.auditType) {
      const type = this.auditTypeOptions.find((option) => option.value === this.filter.auditType);
      parts.push(type?.label || 'selected audit type');
    }

    if (this.filter.fromDate || this.filter.toDate) {
      const from = this.filter.fromDate || 'start';
      const to = this.filter.toDate || 'today';
      parts.push(`${from} to ${to}`);
    }

    return parts.length ? `Filtered by ${parts.join(', ')}.` : 'Showing all assigned audit work.';
  }

  get priorityAction(): { title: string; detail: string; route: string; queryParams?: Record<string, string> } {
    if (this.summary.reverificationPending > 0) {
      return {
        title: 'Corrections are waiting for you',
        detail: `${this.summary.reverificationPending} audit(s) need reverification before they can move forward.`,
        route: '/auditor/audits',
        queryParams: { status: 'REVERIFICATION_PENDING' },
      };
    }

    if (this.summary.inProgress > 0) {
      return {
        title: 'Continue audits already in progress',
        detail: `${this.summary.inProgress} audit(s) are underway and need follow-through.`,
        route: '/auditor/audits',
        queryParams: { status: 'IN_PROGRESS' },
      };
    }

    if (this.summary.pending > 0) {
      return {
        title: 'Start planned audits',
        detail: `${this.summary.pending} audit(s) are assigned and ready to begin.`,
        route: '/auditor/audits',
        queryParams: { status: 'PLANNED' },
      };
    }

    if (this.observations.length > 0) {
      return {
        title: 'Close open observations',
        detail: `${this.observations.length} observation(s) still need follow-up or closure.`,
        route: '/auditor/observations',
      };
    }

    return {
      title: 'Dashboard is clear right now',
      detail: 'Use the audit queue to review assigned work or check recent submissions.',
      route: '/auditor/audits',
    };
  }

  get totalUrgentItems(): number {
    return Number(this.summary.pending || 0)
      + Number(this.summary.reverificationPending || 0)
      + Number(this.summary.inProgress || 0)
      + Number(this.observations.length || 0)
      + Number(this.evidence.length || 0);
  }

  ngOnInit(): void {
    this.loadReferenceData();
    this.loadAllData();
  }

  ngOnDestroy(): void {
    this.summarySub?.unsubscribe();
    this.auditsSub?.unsubscribe();
    this.obsSub?.unsubscribe();
    this.evidenceSub?.unsubscribe();
    this.activitySub?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
  }

  /** Load clients for filter dropdowns (assigned only) */
  loadReferenceData(): void {
    this.http.get<any[]>(`${environment.apiBaseUrl}/api/v1/auditor/clients/assigned`).pipe(takeUntil(this.destroy$), timeout(10000)).subscribe({
      next: (data) => {
        this.clients = (data || []).map((c: any) => ({ id: c.id, name: c.clientName || c.name }));
        this.clientOptions = [
          { value: null, label: 'All Clients' },
          ...this.clients.map(c => ({ value: c.id, label: c.name })),
        ];
        this.cdr.markForCheck();
      },
      error: () => {
        this.clients = [];
        this.cdr.markForCheck();
      },
    });
  }

  /** Load all dashboard data */
  loadAllData(): void {
    this.loadSummary();
    this.loadUpcomingAudits();
    this.loadRecentSubmitted();
    this.loadMyAudits();
    this.loadObservations();
    this.loadEvidence();
    this.loadRecentActivities();
    this.loadActionableAudits();
  }

  /** Load summary KPIs from AuditXpert dashboard API */
  loadSummary(): void {
    this.summarySub?.unsubscribe();
    this.loading = true;
    this.errorMsg = null;
    this.cdr.markForCheck();

    this.summarySub = this.auditsService.auditorDashboardSummary(this.buildFilterParams()).pipe(
      takeUntil(this.destroy$),
      timeout(10000),
      finalize(() => {
        this.loading = false;
        this.cdr.markForCheck();
      }),
    ).subscribe({
      next: (data) => {
        this.loading = false;
        this.summary = this.normalizeSummary(data);
        this.cdr.markForCheck();
      },
      error: (err) => {
        this.loading = false;
        this.errorMsg = err?.error?.message || 'Failed to load dashboard summary';
        this.cdr.markForCheck();
      },
    });
  }

  /** Load audits based on active tab */
  loadMyAudits(): void {
    this.auditsSub?.unsubscribe();
    this.queueLoading = true;
    this.queueError = false;
    this.myAudits = [];
    this.openQueueClient('');
    const params = { ...this.buildFilterParams(), tab: this.auditTab, limit: '500' };
    this.auditsSub = this.dashboardService.getAuditorAudits(params).pipe(
      expand((response, index) => response.items.length === 500
        ? this.dashboardService.getAuditorAudits({ ...params, offset: String((index + 1) * 500) }) : EMPTY),
      reduce((items, response) => [...items, ...response.items], [] as AuditorAuditItem[]),
      takeUntil(this.destroy$), timeout(30000)).subscribe({
      next: (response) => {
        this.myAudits = response;
        this.queueLoading = false;
        this.queuePage = 1;
        this.cdr.markForCheck();
      },
      error: () => {
        this.queueLoading = false;
        this.queueError = true;
        this.toast.error('Failed to load audits');
        this.cdr.markForCheck();
      },
    });
  }

  /** Load upcoming audits from AuditXpert API */
  loadUpcomingAudits(): void {
    this.auditsService.auditorUpcomingAudits(this.buildFilterParams()).pipe(takeUntil(this.destroy$), timeout(10000)).subscribe({
      next: (data) => {
        this.upcomingAudits = data || [];
        this.cdr.markForCheck();
      },
      error: () => {
        this.upcomingAudits = [];
        this.cdr.markForCheck();
      },
    });
  }

  /** Load recent submitted from AuditXpert API */
  loadRecentSubmitted(): void {
    this.auditsService.auditorRecentSubmitted(this.buildFilterParams()).pipe(takeUntil(this.destroy$), timeout(10000)).subscribe({
      next: (data) => {
        this.recentSubmitted = data || [];
        this.cdr.markForCheck();
      },
      error: () => {
        this.recentSubmitted = [];
        this.cdr.markForCheck();
      },
    });
  }

  /** Load observations pending closure */
  loadObservations(): void {
    this.obsSub?.unsubscribe();
    const params = { ...this.buildFilterParams(), status: 'OPEN' };
    this.obsSub = this.dashboardService.getAuditorObservations(params).pipe(takeUntil(this.destroy$), timeout(10000)).subscribe({
      next: (response) => {
        this.observations = response.items;
        this.cdr.markForCheck();
      },
      error: () => {
        this.toast.error('Failed to load observations');
        this.cdr.markForCheck();
      },
    });
  }

  /** Load evidence pending */
  loadEvidence(): void {
    this.evidenceSub?.unsubscribe();
    const params = this.buildFilterParams();
    this.evidenceSub = this.dashboardService.getAuditorEvidence(params).pipe(takeUntil(this.destroy$), timeout(10000)).subscribe({
      next: (response) => {
        this.evidence = response.items;
        this.cdr.markForCheck();
      },
      error: () => {
        this.toast.error('Failed to load evidence');
        this.cdr.markForCheck();
      },
    });
  }

  /** Load recent activity timeline */
  loadRecentActivities(): void {
    this.activitySub?.unsubscribe();
    this.activitySub = this.dashboardService.getAuditorActivity().pipe(takeUntil(this.destroy$), timeout(10000)).subscribe({
      next: (response) => {
        this.recentActivities = response.items;
        this.cdr.markForCheck();
      },
      error: () => {
        // Fail silently for optional timeline
        this.cdr.markForCheck();
      },
    });
  }

  /** Build query params from filters */
  private buildFilterParams(): Record<string, string> {
    const params: Record<string, string> = {};
    if (this.filter.clientId) params['clientId'] = this.filter.clientId;
    if (this.filter.auditType) params['auditType'] = this.filter.auditType;
    if (this.filter.fromDate) params['fromDate'] = this.filter.fromDate;
    if (this.filter.toDate) params['toDate'] = this.filter.toDate;
    return params;
  }

  /** Apply filters */
  applyFilters(): void {
    if (this.filter.fromDate && this.filter.toDate && this.filter.fromDate > this.filter.toDate) {
      this.toast.error('The from date must be on or before the to date.'); return;
    }
    this.loadAllData();
  }

  /** Reset filters */
  resetFilters(): void {
    this.filter = {
      clientId: null,
      auditType: null,
      fromDate: null,
      toDate: null,
    };
    this.loadAllData();
  }

  /** Set active tab for My Audits */
  setAuditTab(tab: 'ACTIVE' | 'OVERDUE' | 'DUE_SOON' | 'COMPLETED'): void {
    this.auditTab = tab;
    this.loadMyAudits();
  }

  /** Group active assignments by client while retaining timeline alerts. */
  loadActionableAudits(): void {
    this.quickAuditsSub?.unsubscribe();
    this.quickClientsLoading = true;
    this.quickClientsError = false;
    this.allActionableAudits = [];
    const params = { ...this.buildFilterParams(), tab: 'ACTIVE', limit: '500' };
    this.quickAuditsSub = this.dashboardService.getAuditorAudits(params).pipe(takeUntil(this.destroy$), timeout(10000), finalize(()=>{this.quickClientsLoading=false;this.cdr.markForCheck();})).subscribe({
      next: (response) => {
        const items = (response?.items || []) as AuditorAuditItem[];
        // Sort: overdue first, then by due date asc
        const sorted = [...items].sort((a, b) => {
          const ad = a.dueDate || '9999-12-31';
          const bd = b.dueDate || '9999-12-31';
          return ad.localeCompare(bd);
        });
        this.allActionableAudits = sorted;
        if (!sorted.some(a => a.clientId === this.selectedQuickClientId)) this.selectedQuickClientId = '';
        this.computeAlertItems();
        this.cdr.markForCheck();
      },
      error: () => {
        this.allActionableAudits = [];
        this.selectedQuickClientId = '';
        this.quickClientsError = true;
        this.cdr.markForCheck();
      },
    });
  }

  openAssignedClient(): void {
    if (this.quickClientsLoading || !this.allActionableAudits.some(a=>a.clientId===this.selectedQuickClientId)) return;
    this.router.navigate(['/auditor/audits'], {queryParams: {clientId: this.selectedQuickClientId}});
  }

  /** Phase 1 — Compute timeline alert items from summary + actionable list. */
  private computeAlertItems(): void {
    const items: Array<{ tone: 'red' | 'amber' | 'blue'; text: string }> = [];
    const now = new Date();
    const todayStr = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
    const dueToday = this.allActionableAudits.filter((a) => a.dueDate === todayStr).length;
    const overdue = this.allActionableAudits.filter((a) => a.dueDate && a.dueDate < todayStr).length;

    if (overdue > 0) {
      items.push({ tone: 'red', text: `${overdue} audit${overdue === 1 ? '' : 's'} overdue.` });
    }
    if (dueToday > 0) {
      items.push({ tone: 'amber', text: `${dueToday} audit${dueToday === 1 ? '' : 's'} due today.` });
    }
    const reverification = Number(this.summary?.reverificationPending || 0);
    if (reverification > 0) {
      items.push({
        tone: 'amber',
        text: `${reverification} audit${reverification === 1 ? '' : 's'} returned for reverification.`,
      });
    }
    const evidencePending = (this.evidence || []).length;
    if (evidencePending > 0) {
      items.push({
        tone: 'blue',
        text: `${evidencePending} evidence item${evidencePending === 1 ? '' : 's'} awaiting submission.`,
      });
    }

    this.alertItems = items;

    // Auto-popup once per session if there is anything red/amber.
    if (!this.alertShownThisSession && items.some((i) => i.tone === 'red' || i.tone === 'amber')) {
      this.showAlertPopup = true;
      this.alertShownThisSession = true;
    }
  }

  /** Phase 1 — Dismiss timeline alert popup. */
  closeAlertPopup(): void {
    this.showAlertPopup = false;
  }

  /** Phase 1 — Re-open alerts (header bell). */
  openAlertPopup(): void {
    if (this.alertItems.length === 0) {
      this.toast.info('No timeline alerts right now. You are all caught up.');
      return;
    }
    this.showAlertPopup = true;
  }

  /** Open audit for execution */
  openAudit(audit: any): void {
    const id = audit.auditId || audit.id;
    if (id) this.router.navigate(['/auditor/audits', id, 'workspace']);
  }

  openPriorityAction(): void {
    this.router.navigate([this.priorityAction.route], {
      queryParams: this.priorityAction.queryParams,
    });
  }

  private static readonly ACTIVITY_LABELS: Record<string, string> = {
    NC_ACCEPTED: 'Correction accepted',
    NC_REJECTED: 'Correction returned',
    NC_REUPLOADED: 'Correction re-uploaded',
    NC_OVERDUE_ESCALATED: 'Overdue correction escalated',
    STATUS_CHANGE: 'Audit status changed',
    VERIFY: 'Finding verified',
    RETURN: 'Finding returned for correction',
    RETURNED_FOR_CORRECTION: 'Returned for correction',
    REPORT_REVIEW: 'Report reviewed',
    OBSERVATION_DELETED: 'Observation deleted',
    EVIDENCE_RESUBMITTED: 'Evidence resubmitted',
    REMINDER_SENT: 'Reminder sent',
  };

  /** Readable text for an audit-log action code, e.g. NC_ACCEPTED becomes "Correction accepted". */
  activityLabel(code: string | null | undefined): string {
    const key = String(code || '').trim().toUpperCase();
    if (!key) return 'Activity';
    const known = AuditorDashboardComponent.ACTIVITY_LABELS[key];
    if (known) return known;
    const words = key.toLowerCase().replace(/_/g, ' ');
    return words.charAt(0).toUpperCase() + words.slice(1);
  }

  getAuditActionLabel(audit: AuditorAuditItem): string {
    const status = this.statusKey(audit.status);
    if (['PLANNED', 'ASSIGNED', 'NOT_STARTED'].includes(status)) return 'Start Audit';
    if (status === 'IN_PROGRESS') return 'Continue Audit';
    if (status === 'SUBMITTED') return 'View Submission';
    return 'Open Workspace';
  }

  getAuditHint(audit: AuditorAuditItem): string {
    const status = this.statusKey(audit.status);
    if (['PLANNED', 'ASSIGNED', 'NOT_STARTED'].includes(status)) return 'Ready to begin review.';
    if (status === 'IN_PROGRESS') return 'Continue document review and findings.';
    if (status === 'SUBMITTED') return 'Submitted and waiting for downstream review.';
    if (status === 'COMPLETED') return 'Audit cycle is complete.';
    return 'Open the workspace for details.';
  }

  formatStatus(value: string | null | undefined): string {
    const key = this.statusKey(value);
    if (!key) return '-';
    if (key === 'NOT_STARTED') return 'Planned';
    return key
      .toLowerCase()
      .split('_')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }

  formatAuditType(value: string | null | undefined): string {
    const key = this.statusKey(value);
    const labels: Record<string, string> = {
      CONTRACTOR: 'Contractor Audit',
      FACTORY: 'Factory Audit',
      SAFETY: 'Safety Audit',
      TRANSPORT: 'Transport Audit',
      WAREHOUSE: 'Warehouse Audit',
      E_MARKETING: 'E-marketing Audit',
      OTHER: 'Other Audit',
      SHOPS_ESTABLISHMENT: 'Shops & Establishments Audit',
      LABOUR_EMPLOYMENT: 'Labour Law Audit',
      FSSAI: 'FSSAI Audit',
      HR: 'HR Audit',
      PAYROLL: 'Payroll Audit',
      GAP: 'Gap Audit',
    };
    return labels[key] || this.formatStatus(key);
  }

  /** Open the assigned correction workflow; verification requires evidence and notes. */
  followUpObservation(obs: AuditorObservationPending): void {
    this.updateObservation(obs);
  }

  updateObservation(obs: AuditorObservationPending): void {
    this.router.navigate(['/auditor/observations'], {
      queryParams: { auditId: obs.auditId, observationId: obs.observationId },
    });
  }

  closeObservation(obs: AuditorObservationPending): void {
    this.updateObservation(obs);
  }

  openStatusQueue(status: string): void {
    this.router.navigate(['/auditor/audits'], { queryParams: { ...this.buildFilterParams(), status } });
  }
  // KPI Card Drill-down Handlers
  drillAssignedAudits() {
    this.router.navigate(['/auditor/audits'], { queryParams: this.buildFilterParams() });
  }

  drillPending() {
    this.router.navigate(['/auditor/audits'], { queryParams: { ...this.buildFilterParams(), status: 'PLANNED' } });
  }

  drillInProgress() {
    this.router.navigate(['/auditor/audits'], { queryParams: { ...this.buildFilterParams(), status: 'IN_PROGRESS' } });
  }

  drillSubmitted() {
    this.router.navigate(['/auditor/audits'], { queryParams: { ...this.buildFilterParams(), status: 'SUBMITTED' } });
  }

  drillReverification() {
    this.router.navigate(['/auditor/audits'], { queryParams: { ...this.buildFilterParams(), status: 'REVERIFICATION_PENDING' } });
  }

  drillClosed() {
    this.router.navigate(['/auditor/audits'], { queryParams: { ...this.buildFilterParams(), status: 'CLOSED' } });
  }

  drillOverdueAudits() {
    this.router.navigate(['/auditor/audits'], {
      queryParams: { tab: 'OVERDUE' }
    });
  }

  drillDueSoon() {
    this.router.navigate(['/auditor/audits'], {
      queryParams: { tab: 'DUE_SOON' }
    });
  }

  drillObservationsOpen() {
    this.router.navigate(['/auditor/observations'], {
      queryParams: { status: 'OPEN' }
    });
  }

  drillHighRiskOpen() {
    this.router.navigate(['/auditor/observations'], {
      queryParams: { risk: 'HIGH', status: 'OPEN' }
    });
  }

  drillReportsPending() {
    this.router.navigate(['/auditor/reports'], {
      queryParams: { status: 'PENDING_SUBMISSION' }
    });
  }

  private normalizeSummary(data: any): any {
    const totalAssigned = Number(data?.totalAssigned ?? data?.assignedAuditsCount ?? 0);
    const reverificationPending = Number(
      data?.reverificationPending ?? data?.overdueAuditsCount ?? 0,
    );
    const submitted = Number(data?.submitted ?? 0);

    return {
      totalAssigned,
      pending: Number(data?.pending ?? 0),
      inProgress: Number(data?.inProgress ?? 0),
      submitted,
      reverificationPending,
      closed: Number(data?.closed ?? 0),
      correctionPending: Number(data?.correctionPending ?? 0),
      completed: Number(data?.completed ?? 0),
      assignedAuditsCount: totalAssigned,
      overdueAuditsCount: reverificationPending,
      reportsPendingCount: Number(data?.reportsPendingCount ?? submitted),
    };
  }

  private statusKey(value: string | null | undefined): string {
    return String(value || '').trim().toUpperCase();
  }
}

/** YYYY-MM-DD in the viewer's own timezone; plain date strings pass through. */
export function localDateKey(value: string | Date): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}
