import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { DialogFocusDirective } from '../../../shared/directives/dialog-focus.directive';
import { AuditSchedulesComponent } from '../../../shared/audit-schedules/audit-schedules.component';
import { contractorScopeReadiness } from '../../../shared/audit-planning-readiness';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { AuditFilePreviewComponent, AuditFilePreview } from '../../../shared/files/components/audit-file-preview.component';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
  Optional,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subject, Subscription, forkJoin, of } from 'rxjs';
import { catchError, finalize, takeUntil } from 'rxjs/operators';

import { environment } from '../../../../environments/environment';
import { AuditsService } from '../../../core/audits.service';
import { CrmClientsApi, BranchDto } from '../../../core/api/crm-clients.api';
import { CrmComplianceTrackerApi } from '../../../core/api/crm-compliance-tracker.api';
import { ClientDto } from '../../../core/api/cco-clients.api';
import { ToastService } from '../../../shared/toast/toast.service';
import { ConfirmDialogService } from '../../../shared/ui/confirm-dialog/confirm-dialog.service';
import {
  ActionButtonComponent,
  EmptyStateComponent,
  LoadingSpinnerComponent,
  PageHeaderComponent,
  StatusBadgeComponent,
} from '../../../shared/ui';
import { ElementRef, ViewChild } from '@angular/core';
import { auditTypeLabel } from '../../auditor/audit-context';
import { describeApiError } from '../../../shared/utils/api-error.util';

type AuditStatus = 'PLANNED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
type AuditFrequency =
  | 'MONTHLY'
  | 'BI_MONTHLY'
  | 'QUARTERLY'
  | 'HALF_YEARLY'
  | 'YEARLY';

interface AuditRow {
  reportStatus?: string | null;
  reportHeld?: boolean;
  publishedReportAvailable?: boolean;
  id: string;
  auditCode: string;
  clientId: string;
  branchId?: string | null;
  branchName?: string | null;
  branch?: { id?: string; branchName?: string | null };
  contractorUserId?: string | null;
  frequency: AuditFrequency;
  auditType: string;
  periodYear: number;
  periodCode: string;
  assignedAuditorId: string;
  status: AuditStatus;
  score?: number | null;
  dueDate?: string | null;
  notes?: string | null;
  createdAt?: string;
  updatedAt?: string;
  client?: { id?: string; clientName?: string | null };
  contractorUser?: { id?: string; name?: string | null };
  assignedAuditor?: { id?: string; name?: string | null };
}

interface AuditorOption {
  id: string;
  name: string;
  email?: string | null;
}

interface ClosureSummary {
  auditId: string;
  auditCode: string;
  criticalOpen: number;
  majorOpen: number;
  minorOpen: number;
  totalObservations: number;
  closedObservations: number;
  closurePct: number;
}

interface CalendarRow {
  dateKey: string;
  dateLabel: string;
  planned: number;
  inProgress: number;
  completed: number;
  total: number;
}

interface ReadinessItem {
  label: string;
  ok: boolean;
  hint: string;
}

interface ReadinessResponse {
  checklist?: ReadinessItem[];
}

interface ReportStatusResponse {
  publicationQa?: { blocked: boolean; verdict: string | null; note: string | null } | null;
  stage?: 'NOT_STARTED' | 'DRAFT' | 'FINAL';
  status?: string | null;
  version?: 'INTERNAL' | 'CLIENT';
  updatedAt?: string | null;
  held?: boolean;
  holdRemarks?: string | null;
  reviewHistory?: Array<{ decision: string; remarks: string | null; revision: string; reviewedAt: string; reviewedBy: string | null }>;
  returnFeedback?: Array<{ reason: string; returnedAt: string; returnedBy: string | null }>;
  heldAt?: string | null;
}

interface ContractorOption {
  id: string;
  name: string;
  email: string;
}

interface ScheduleModel {
  clientId: string;
  branchId: string;
  contractorUserId: string;
  frequency: AuditFrequency;
  auditType: string;
  periodYear: number;
  periodCode: string;
  assignedAuditorId: string;
  dueDate: string;
  notes: string;
}

interface ClientAssignmentPreview {
  previewToken: string;
  branchCount: number;
  createCount: number;
  existingCount: number;
  canAssign: boolean;
  blocking: string[];
  uncoveredBranches: Array<{id:string;name:string}>;
  items: Array<{branchId:string;branchName:string;contractorUserId:string|null;contractorName:string|null;action:string}>;
}

@Component({
  selector: 'app-crm-audit-management-page',
  standalone: true,
  imports: [AuditSchedulesComponent, AuditFilePreviewComponent, IconComponent, DialogFocusDirective,
    CommonModule,
    RouterLink,
    FormsModule,
    PageHeaderComponent,
    LoadingSpinnerComponent,
    EmptyStateComponent,
    StatusBadgeComponent,
    ActionButtonComponent,
  ],
  templateUrl: './crm-audit-management-page.component.html',
  styleUrls: ['./crm-audit-management-page.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CrmAuditManagementPageComponent implements OnInit, OnDestroy {
  private readonly destroy$ = new Subject<void>();
  private destroyed = false;
  private readonly workspaceReload$ = new Subject<void>();
  private readonly detailReload$ = new Subject<void>();
  private readonly baseUrl = environment.apiBaseUrl;

  loading = true;
  listBusy = false;
  detailBusy = false;
  actionBusy = false;

  clients: ClientDto[] = [];
  auditors: AuditorOption[] = [];
  branchesByClient: Record<string, BranchDto[]> = {};
  contractorsByClient: Record<string, ContractorOption[]> = {};
  private branchLookup?: Subscription;
  private branchContractors?: { branchId: string; ids: Set<string> };
  private branchLookupFailed = false;
  readonly failedBranchLists = new Set<string>();
  private readonly failedClientLookups = new Set<string>();

  audits: AuditRow[] = [];
  filteredAudits: AuditRow[] = [];
  selectedAudit: AuditRow | null = null;
  selectedDetail: AuditRow | null = null;
  closuresByAuditId: Record<string, ClosureSummary> = {};

  calendarMonth = this.currentMonth();
  calendarRows: CalendarRow[] = [];

  search = '';
  statusFilter = '';
  clientFilter = '';
  yearFilter = '';
  typeFilter = '';
  recordScope: 'ACTUAL' | 'TEST' = 'ACTUAL';
  showProgrammes = false;

  showScheduleModal = false;
  private scheduleOpener: HTMLElement | null = null;
  scheduleSaving = false;
  scheduleError = '';
  clientWideSchedule = false;
  assignmentPreview: ClientAssignmentPreview | null = null;
  private assignmentPreviewKey = '';
  scheduleMode: 'CREATE' | 'ASSIGN' = 'CREATE';
  scheduleAuditId: string | null = null;
  scheduleModel: ScheduleModel = this.defaultScheduleModel();
  latestReadiness: ReadinessResponse | null = null;
  latestReportStatus: ReportStatusResponse | null = null;
  actionRequests: any[] = [];
  governanceBusy = false;
  private reviewRemarksDraft: { auditId: string; action: string; value: string } | null = null;
  reportPreview: AuditFilePreview | null = null;
  reportPreviewBusy = false;

  previewReport(): void {
    const audit = this.currentAudit;
    if (!audit || this.reportPreviewBusy || !['SUBMITTED','APPROVED','PUBLISHED'].includes(this.latestReportStatus?.status || '')) return;
    this.reportPreviewBusy = true;
    this.http.get(`${this.baseUrl}/api/v1/crm/audits/${audit.id}/report/preview`, {responseType:'blob'})
      .pipe(takeUntil(this.destroy$), finalize(() => { this.reportPreviewBusy=false; this.cdr.markForCheck(); }))
      .subscribe({
        next: blob => {
          if (this.currentAudit?.id === audit.id) this.reportPreview={blob,name:`${audit.auditCode || 'Audit'} - report.pdf`};
          this.cdr.markForCheck();
        },
        error: () => this.toast.error('Unable to preview the report. Refresh its status and try again.'),
      });
  }

  readonly statusOptions = [
    { value: '', label: 'All statuses' },
    { value: 'PLANNED', label: 'Planned' },
    { value: 'IN_PROGRESS', label: 'In progress' },
    { value: 'SUBMITTED', label: 'Submitted' },
    { value: 'CORRECTION_PENDING', label: 'Correction Pending' },
    { value: 'REVERIFICATION_PENDING', label: 'Reverification Pending' },
    { value: 'COMPLETED', label: 'Completed' },
    { value: 'CANCELLED', label: 'Cancelled' },
    { value: 'CLOSED', label: 'Closed' },
  ];

  readonly frequencyOptions: { value: AuditFrequency; label: string }[] = [
    { value: 'MONTHLY', label: 'Monthly' },
    { value: 'BI_MONTHLY', label: 'Bi-monthly' },
    { value: 'QUARTERLY', label: 'Quarterly' },
    { value: 'HALF_YEARLY', label: 'Half-yearly' },
    { value: 'YEARLY', label: 'Yearly' },
  ];

  /** Audits recorded point by point: factory, shops, warehouse and any audit of a contractor. */
  hasStatutoryPoints(audit: { auditType: string; contractorUserId?: string | null }): boolean {
    return (
      !!audit.contractorUserId ||
      ['FACTORY', 'SHOPS_ESTABLISHMENT', 'WAREHOUSE', 'CONTRACTOR'].includes(audit.auditType)
    );
  }
  readonly auditTypes = [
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

  constructor(
    private readonly auditsService: AuditsService,
    private readonly crmClientsApi: CrmClientsApi,
    private readonly trackerApi: CrmComplianceTrackerApi,
    private readonly http: HttpClient,
    private readonly toast: ToastService,
    private readonly dialog: ConfirmDialogService,
    private readonly router: Router,
    private readonly cdr: ChangeDetectorRef,
    @Optional() private readonly route?: ActivatedRoute,
  ) {}

  ngOnInit(): void {
    this.loadInitialData();
    this.route?.queryParamMap.pipe(takeUntil(this.destroy$)).subscribe((params) => {
      this.linkedAuditId = params.get('auditId');
      if (!this.loading && !this.listBusy) this.openLinkedAudit();
    });
  }

  /** An audit opened from the search: selected once the list is there. */
  private linkedAuditId: string | null = null;

  private openLinkedAudit(): void {
    const id = this.linkedAuditId;
    if (!id || this.loadError) return;
    this.linkedAuditId = null;
    const row = this.audits.find((x) => x.id === id);
    if (!row) {
      this.toast.error('This audit is not in the list shown here. If it is a test audit, choose the test audits first.');
      return;
    }
    if (!this.filteredAudits.includes(row)) this.clearFilters();
    this.selectAudit(row);
  }

  goBack(): void {
    this.router.navigate(['/crm/dashboard']);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.reviewRemarksDraft = null;
    this.destroy$.next();
    this.destroy$.complete();
    this.workspaceReload$.complete();
    this.detailReload$.complete();
  }

  get totalCount(): number {
    return this.filteredAudits.length;
  }

  get plannedCount(): number {
    return this.filteredAudits.filter((x) => x.status === 'PLANNED').length;
  }

  get inProgressCount(): number {
    return this.filteredAudits.filter((x) => x.status === 'IN_PROGRESS').length;
  }

  /** An audit stays SUBMITTED after the client has its report; it is finished all the same. */
  private isFinished(x: { status: string; publishedReportAvailable?: boolean }): boolean {
    return ['COMPLETED', 'CLOSED'].includes(x.status) || (x.status === 'SUBMITTED' && !!x.publishedReportAvailable);
  }

  get completedCount(): number {
    return this.filteredAudits.filter((x) => this.isFinished(x)).length;
  }

  get overdueCount(): number {
    // Calendar dates in India: an audit due today is not overdue yet.
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    return this.filteredAudits.filter(
      (x) => !!x.dueDate && x.status !== 'CANCELLED' && !this.isFinished(x) && x.dueDate.slice(0, 10) < today,
    ).length;
  }

  get completionPct(): number {
    if (!this.totalCount) return 0;
    return Math.round((this.completedCount / this.totalCount) * 100);
  }

  get readyCount(): number {
    return this.filteredAudits.filter((row) => this.isAuditReady(row)).length;
  }

  get reportSubmittedCount(): number {
    return this.filteredAudits.filter((row) => ['SUBMITTED', 'APPROVED', 'PUBLISHED'].includes(row.reportStatus || '')).length;
  }

  get capaOpenCount(): number {
    return this.filteredAudits.reduce((sum, row) => {
      const closure = this.closuresByAuditId[row.id];
      if (!closure) return sum;
      return sum + Number(closure.criticalOpen || 0) + Number(closure.majorOpen || 0) + Number(closure.minorOpen || 0);
    }, 0);
  }

  get currentAudit(): AuditRow | null {
    return this.selectedDetail || this.selectedAudit;
  }

  get currentClosure(): ClosureSummary | null {
    const auditId = this.currentAudit?.id;
    if (!auditId) return null;
    return this.closuresByAuditId[auditId] || null;
  }

  get reportPhase(): string {
    const stage = this.latestReportStatus?.stage;
    if (this.latestReportStatus?.held) return 'On hold';
    if (this.latestReportStatus?.status === 'PUBLISHED') return 'Published';
    if (this.latestReportStatus?.publicationQa?.blocked) return this.latestReportStatus.publicationQa.verdict ? 'CCO requested corrections' : 'Awaiting CCO sample review';
    if (this.latestReportStatus?.status === 'APPROVED') return 'Approved — ready to publish';
    if (stage === 'FINAL') return 'Submitted for review';
    if (stage === 'DRAFT') return 'Draft in progress';
    const status = this.currentAudit?.status;
    if (status === 'CANCELLED') return 'Cancelled';
    return 'Not started';
  }

  get reportPhaseClass(): string {
    const stage = this.latestReportStatus?.stage;
    if (stage === 'FINAL') return 'phase phase--done';
    if (stage === 'DRAFT') return 'phase phase--work';
    const status = this.currentAudit?.status;
    if (status === 'CANCELLED') return 'phase phase--muted';
    return 'phase phase--todo';
  }

  get readinessChecklist(): ReadinessItem[] {
    if (this.latestReadiness?.checklist?.length) return this.latestReadiness.checklist;
    const audit = this.currentAudit;
    const closure = this.currentClosure;
    if (!audit) return [];
    return [
      ...contractorScopeReadiness(audit),
      {
        label: 'Client scope linked',
        ok: !!audit.clientId,
        hint: audit.clientId ? 'Client mapping available' : 'Client scope missing',
      },
      {
        label: 'Period configured',
        ok: !!audit.periodYear && !!audit.periodCode,
        hint:
          audit.periodYear && audit.periodCode
            ? `${audit.periodCode}`
            : 'Period year/code missing',
      },
      {
        label: 'Auditor assigned',
        ok: !!audit.assignedAuditorId || !!audit.assignedAuditor?.id,
        hint: this.auditAuditorName(audit) || 'Assignment required',
      },
      {
        label: 'Schedule locked',
        ok: !!audit.dueDate,
        hint: audit.dueDate ? this.formatDate(audit.dueDate) : 'Due date not set',
      },
      {
        label: 'Execution started',
        ok: ['IN_PROGRESS', 'SUBMITTED', 'CORRECTION_PENDING', 'REVERIFICATION_PENDING', 'COMPLETED', 'CLOSED'].includes(audit.status),
        hint:
          audit.status === 'PLANNED'
            ? 'Audit not started'
            : `Current status: ${audit.status.replace('_', ' ')}`,
      },
      {
        label: 'CAPA tracking present',
        ok: !!closure && Number(closure.totalObservations || 0) > 0,
        hint:
          closure && closure.totalObservations > 0
            ? `${closure.totalObservations} observations`
            : 'No observations linked yet',
      },
    ];
  }

  get readinessCompletedCount(): number {
    return this.readinessChecklist.filter((item) => item.ok).length;
  }

  get readinessPct(): number {
    const total = this.readinessChecklist.length;
    if (!total) return 0;
    return Math.round((this.readinessCompletedCount / total) * 100);
  }

  get modalBranches(): BranchDto[] {
    const clientId = this.scheduleModel.clientId;
    if (!clientId) return [];
    return this.branchesByClient[clientId] || [];
  }

  get isAssignMode(): boolean {
    return this.scheduleMode === 'ASSIGN';
  }

  trackAudit(_: number, row: AuditRow): string {
    return row.id;
  }

  trackCalendar(_: number, row: CalendarRow): string {
    return row.dateKey;
  }

  applyFilters(): void {
    const q = this.search.trim().toLowerCase();
    const year = String(this.yearFilter ?? '').trim();
    this.filteredAudits = this.audits
      .filter((row) => {
        if (this.statusFilter && row.status !== this.statusFilter) return false;
        if (this.clientFilter && row.clientId !== this.clientFilter) return false;
        if (year && String(row.periodYear) !== year) return false;
        if (this.typeFilter && row.auditType !== this.typeFilter) return false;
        if (!q) return true;
        const text = [
          row.auditCode,
          this.auditClientName(row),
          this.auditAuditorName(row),
          row.auditType,
          auditTypeLabel(row.auditType),
          row.periodCode,
        ]
          .join(' ')
          .toLowerCase();
        return text.includes(q);
      })
      .sort((a, b) => {
        const dueDiff = this.timeValue(a.dueDate) - this.timeValue(b.dueDate);
        if (dueDiff !== 0) return dueDiff;
        return this.timeValue(b.createdAt) - this.timeValue(a.createdAt);
      });

    this.hydrateSelection(this.selectedAudit?.id || null);
    this.rebuildCalendar();
  }

  clearFilters(): void {
    this.search = '';
    this.statusFilter = '';
    this.clientFilter = '';
    this.yearFilter = '';
    this.typeFilter = '';
    this.applyFilters();
  }

  changeRecordScope(): void {
    this.refreshWorkspace(null);
  }

  private resetAuditView(): void {
    this.detailReload$.next();
    this.audits = [];
    this.filteredAudits = [];
    this.calendarRows = [];
    this.closuresByAuditId = {};
    this.selectedAudit = null;
    this.selectedDetail = null;
    this.latestReadiness = null;
    this.latestReportStatus = null;
    this.actionRequests = [];
    this.reportPreview = null;
    this.detailBusy = false;
  }

  readonly typeLabel = auditTypeLabel;
  @ViewChild('auditDetail') private detailCard?: ElementRef<HTMLElement>;
  /** On a phone or tablet the details open below the list: take the reader there. */
  showDetail(): void {
    const card = this.detailCard?.nativeElement;
    if (card && card.getBoundingClientRect().top > window.innerHeight - 100) card.scrollIntoView({ block: 'start' });
  }

  selectAudit(row: AuditRow): void {
    this.selectedAudit = row;
    if (this.selectedDetail?.id === row.id) {
      this.cdr.markForCheck();
      return;
    }
    this.loadAuditDetail(row.id);
  }

  getNextStatuses(status: AuditStatus): { label: string; value: AuditStatus; variant: 'primary' | 'danger' }[] {
    // CRM is a scheduler, not an executor. Only Cancel is allowed here.
    // Auditors start/complete audits from the AuditXpert (Auditor) portal.
    const map: Record<
      AuditStatus,
      { label: string; value: AuditStatus; variant: 'primary' | 'danger' }[]
    > = {
      PLANNED: [
        { label: 'Cancel', value: 'CANCELLED', variant: 'danger' },
      ],
      IN_PROGRESS: [{ label: 'Cancel audit', value: 'CANCELLED', variant: 'danger' }],
      COMPLETED: [],
      CANCELLED: [],
    };
    return map[status] || [];
  }

  async changeStatus(audit: AuditRow, newStatus: AuditStatus): Promise<void> {
    if (this.actionBusy || newStatus !== 'CANCELLED' || !this.canCancel(audit)) return;
    const result = await this.dialog.prompt(
      'Request cancellation',
      `Ask CCO to cancel ${audit.auditCode} for ${this.auditClientName(audit)}, ${audit.periodCode}? The audit stays unchanged until CCO approval. Evidence and history will be retained. Enter the reason.`,
      { confirmText: 'Send to CCO', cancelText: 'Back', placeholder: 'Reason (at least 5 characters)' },
    );
    if (!result.confirmed) return;
    const reason = result.value?.trim() || '';
    if (reason.length < 5 || reason.length > 2000) { this.toast.error('Enter a reason between 5 and 2000 characters'); return; }

    this.actionBusy = true;
    this.auditsService
      .crmUpdateStatus(audit.id, newStatus, reason)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.actionBusy = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: () => {
          this.toast.success('Cancellation request sent to CCO; audit unchanged');
          this.refreshWorkspace(audit.id);
        },
        error: (err) => this.toast.error(err?.error?.message || 'Failed to update status'),
      });
  }

  canCancel(audit: AuditRow): boolean {
    return ['PLANNED', 'IN_PROGRESS'].includes(audit.status) && !['SUBMITTED', 'APPROVED', 'PUBLISHED'].includes(audit.reportStatus || '');
  }

  async deleteSchedule(audit: AuditRow): Promise<void> {
    if (this.actionBusy || audit.status !== 'PLANNED') return;
    const result = await this.dialog.prompt('Request schedule deletion',
      `Ask CCO to delete ${audit.auditCode} for ${this.auditClientName(audit)}, ${audit.periodCode}? The schedule remains until CCO approves. Only unused planned audits can be deleted. Enter the reason.`,
      { confirmText: 'Send to CCO', cancelText: 'Back', placeholder: 'Reason (at least 5 characters)' });
    if (!result.confirmed) return;
    const reason = result.value?.trim() || '';
    if (reason.length < 5 || reason.length > 2000) { this.toast.error('Enter a reason between 5 and 2000 characters'); return; }
    this.actionBusy = true;
    this.auditsService.crmDeleteSchedule(audit.id, reason)
      .pipe(takeUntil(this.destroy$), finalize(() => { this.actionBusy = false; this.cdr.markForCheck(); }))
      .subscribe({
        next: () => {
          this.toast.success('Deletion request sent to CCO; schedule unchanged'); this.refreshWorkspace(audit.id);
        },
        error: err => this.toast.error(err?.error?.message || 'Unable to delete the schedule'),
      });
  }

  async openScheduleModal(base?: AuditRow): Promise<void> {
    if (base && ['CANCELLED', 'COMPLETED', 'CLOSED'].includes(base.status)) return;
    this.scheduleOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.scheduleError = '';
    this.clientWideSchedule = false;
    this.assignmentPreview = null;
    this.loadContractorsForBranch('');
    this.scheduleModel = this.defaultScheduleModel();
    this.scheduleMode = base ? 'ASSIGN' : 'CREATE';
    this.scheduleAuditId = base?.id || null;
    if (base) {
      this.scheduleModel = {
        ...this.scheduleModel,
        clientId: base.clientId,
        branchId: base.branchId || '',
        frequency: base.frequency || 'MONTHLY',
        auditType: base.auditType || 'CONTRACTOR',
        periodYear: base.periodYear || new Date().getFullYear(),
        periodCode: base.periodCode || this.defaultPeriodCode(),
        assignedAuditorId: base.assignedAuditorId || '',
        contractorUserId: base.contractorUserId || '',
        dueDate: base.dueDate?.slice(0, 10) || '',
        notes: base.notes || '',
      };
    }
    this.showScheduleModal = true;
    if (this.scheduleModel.clientId) {
      this.loadBranchesForClient(this.scheduleModel.clientId);
      this.loadContractorsForClient(this.scheduleModel.clientId);
    }
  }

  closeScheduleModal(): void {
    if (this.scheduleSaving) return;
    this.scheduleOpener = null; // the dialog itself returns focus on cancel
    this.showScheduleModal = false;
    this.scheduleMode = 'CREATE';
    this.scheduleAuditId = null;
  }

  onScheduleClientChange(): void {
    this.scheduleError = '';
    this.loadContractorsForBranch('');
    this.scheduleModel.branchId = '';
    this.scheduleModel.contractorUserId = '';
    if (this.scheduleModel.clientId) {
      this.loadBranchesForClient(this.scheduleModel.clientId);
      this.loadContractorsForClient(this.scheduleModel.clientId);
    }
  }

  get contractorLookupState(): 'branch' | 'loading' | 'failed' | 'ready' {
    const { clientId, branchId } = this.scheduleModel;
    if (this.isAssignMode) return 'ready';
    if (!branchId && this.isContractorSchedule) return 'branch';
    if (this.failedClientLookups.has(clientId) || (branchId && this.branchLookupFailed)) return 'failed';
    if (clientId && !this.contractorsByClient[clientId]) return 'loading';
    if (branchId && this.branchContractors?.branchId !== branchId) return 'loading';
    return 'ready';
  }

  get modalContractors(): ContractorOption[] {
    if (this.contractorLookupState !== 'ready') return [];
    const { clientId, branchId } = this.scheduleModel;
    const all = this.contractorsByClient[clientId] || [];
    if (this.isAssignMode || !branchId) return all;
    return all.filter((c) => this.branchContractors?.ids.has(c.id));
  }

  retryContractors(): void {
    const { clientId, branchId } = this.scheduleModel;
    if (this.failedClientLookups.has(clientId)) this.loadContractorsForClient(clientId);
    if (this.branchLookupFailed) this.loadContractorsForBranch(branchId);
  }

  get isContractorSchedule(): boolean {
    return this.scheduleModel.auditType === 'CONTRACTOR';
  }

  get contractorScheduleScopeIncomplete(): boolean {
    if (this.isAssignMode || this.clientWideSchedule) return false;
    const { branchId, contractorUserId } = this.scheduleModel;
    if (this.isContractorSchedule && (!branchId || !contractorUserId)) return true;
    return !!contractorUserId && !this.modalContractors.some((c) => c.id === contractorUserId);
  }

  onScheduleBranchChange(): void {
    this.scheduleError = '';
    this.scheduleModel.contractorUserId = '';
    this.loadContractorsForBranch(this.scheduleModel.branchId);
  }

  get currentAssignmentPreview(): ClientAssignmentPreview | null {
    return this.clientWideSchedule && this.assignmentPreviewKey === this.assignmentDraftKey()
      ? this.assignmentPreview : null;
  }

  private assignmentDraftKey(): string {
    return JSON.stringify({model:this.scheduleModel,recordScope:this.recordScope});
  }

  onAssignmentScopeChange(): void {
    this.assignmentPreview = null;
    this.scheduleError = '';
    this.scheduleModel.branchId = '';
    this.scheduleModel.contractorUserId = '';
  }

  private saveClientAssignment(payload: Record<string, any>): void {
    const preview = this.currentAssignmentPreview;
    if (preview && (!preview.canAssign || !preview.createCount)) return;
    delete payload['branchId']; delete payload['contractorUserId'];
    if (preview) payload['previewToken'] = preview.previewToken;
    const key = this.assignmentDraftKey();
    this.scheduleSaving = true;
    this.auditsService.crmClientAssignment(payload, !preview)
      .pipe(takeUntil(this.destroy$), finalize(() => { this.scheduleSaving = false; this.cdr.markForCheck(); }))
      .subscribe({
        next: response => {
          if (!preview) {
            if (this.showScheduleModal && this.clientWideSchedule && key === this.assignmentDraftKey()) {
              this.assignmentPreview = response;
              this.assignmentPreviewKey = key;
            }
          } else {
            this.toast.success(`Client assignment complete: ${response.created.length} audits created; ${response.existingCount} already assigned.`);
            this.showScheduleModal = false;
            this.refreshWorkspace(response.created[0]?.id || null);
          }
        },
        error: err => {
          this.assignmentPreview = null;
          const message = err?.error?.message;
          this.scheduleError = Array.isArray(message) ? message.join(' ') : message || 'Unable to assign client. Preview the coverage and try again.';
        },
      });
  }

  saveSchedule(): void {
    if (this.scheduleSaving) return;
    this.scheduleError = '';
    if (this.contractorScheduleScopeIncomplete) {
      this.scheduleError = 'Select one branch and one contractor. Create a separate audit for each branch-contractor pair.';
      return;
    }
    if (this.scheduleMode === 'ASSIGN') {
      if (!this.scheduleModel.assignedAuditorId) {
        this.toast.error('Auditor is required.');
        return;
      }
      if (!this.scheduleModel.dueDate) {
        this.toast.error('Due date is required.');
        return;
      }
    } else if (
      !this.scheduleModel.clientId ||
      !this.scheduleModel.assignedAuditorId ||
      !this.scheduleModel.periodCode ||
      !this.scheduleModel.dueDate
    ) {
      this.toast.error('Client, auditor, period code, and due date are required.');
      return;
    }

    const periodYear = Number(this.scheduleModel.periodYear);
    if (!Number.isFinite(periodYear) || periodYear < 2000 || periodYear > 2100) {
      this.toast.error('Period year must be between 2000 and 2100.');
      return;
    }

    const payload: Record<string, any> = {
      clientId: this.scheduleModel.clientId,
      frequency: this.scheduleModel.frequency,
      auditType: this.scheduleModel.auditType,
      periodYear,
      periodCode: this.scheduleModel.periodCode.trim(),
      assignedAuditorId: this.scheduleModel.assignedAuditorId,
    };
    if (this.scheduleModel.branchId) payload['branchId'] = this.scheduleModel.branchId;
    if (this.scheduleModel.contractorUserId) payload['contractorUserId'] = this.scheduleModel.contractorUserId;
    if (this.scheduleModel.dueDate) payload['dueDate'] = this.scheduleModel.dueDate;
    if (this.scheduleModel.notes.trim()) payload['notes'] = this.scheduleModel.notes.trim();
    // Both individual and client-wide CREATE paths must preserve test isolation,
    // even when the user clears or replaces the visible notes.
    if (!this.isAssignMode && this.recordScope === 'TEST' &&
        !/^(TEST ONLY|SYNTHETIC TEST ONLY)([ _-]|$)/i.test(payload['notes'] || '')) {
      payload['notes'] = `TEST ONLY — ${payload['notes'] || 'Audit scheduling verification'}`;
    }

    if (this.clientWideSchedule && !this.isAssignMode) {
      this.saveClientAssignment(payload);
      return;
    }

    this.scheduleSaving = true;
    if (this.scheduleMode === 'ASSIGN' && this.scheduleAuditId) {
      this.auditsService
        .crmAssignAuditor(this.scheduleAuditId, {
          assignedAuditorId: this.scheduleModel.assignedAuditorId,
          dueDate: this.scheduleModel.dueDate || null,
          notes: this.scheduleModel.notes.trim() || null,
        })
        .pipe(
          takeUntil(this.destroy$),
          finalize(() => {
            this.scheduleSaving = false;
            this.cdr.markForCheck();
          }),
        )
        .subscribe({
          next: () => {
            this.toast.success('Auditor assignment updated.');
            this.showScheduleModal = false;
            this.refreshWorkspace(this.scheduleAuditId);
          },
          error: (err) => this.toast.error(describeApiError(err, 'Unable to update assignment')),
        });
      return;
    }

    this.auditsService
      .crmCreateAudit(payload)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.scheduleSaving = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (res) => {
          this.toast.success(`Audit scheduled: ${res?.auditCode || 'success'}`);
          this.showScheduleModal = false;
          this.refreshWorkspace(res?.id || null);
        },
        error: (err) => {
          const message = err?.error?.message;
          this.scheduleError = Array.isArray(message) ? message.join(' ') : message || 'Unable to schedule audit. Please try again.';
        },
      });
  }

  setCalendarMonth(value: string): void {
    this.calendarMonth = value || this.currentMonth();
    this.rebuildCalendar();
  }

  auditClientName(row: AuditRow): string {
    return row.client?.clientName || this.clients.find((c) => c.id === row.clientId)?.clientName || '-';
  }

  auditAuditorName(row: AuditRow): string {
    return row.assignedAuditor?.name || this.auditors.find((a) => a.id === row.assignedAuditorId)?.name || '-';
  }

  formatDate(input?: string | null): string {
    if (!input) return '-';
    const d = new Date(input);
    if (Number.isNaN(d.getTime())) return '-';
    return d.toLocaleDateString();
  }

  shortId(input?: string | null): string {
    if (!input) return '-';
    return input.slice(0, 8).toUpperCase();
  }

  auditReadinessLabel(row: AuditRow): string {
    return this.isAuditReady(row) ? 'Ready' : 'Needs prep';
  }

  auditReadinessClass(row: AuditRow): string {
    return this.isAuditReady(row) ? 'readiness-chip readiness-chip--ok' : 'readiness-chip readiness-chip--warn';
  }

  auditReportLabel(row: AuditRow): string {
    if (row.reportHeld) return 'On hold';
    const labels: Record<string, string> = { DRAFT: 'Draft', SUBMITTED: 'Submitted for review', APPROVED: 'Approved', PUBLISHED: 'Published' };
    return labels[row.reportStatus || ''] || 'Not started';
  }

  auditReportClass(row: AuditRow): string {
    if (row.reportHeld) return 'report-chip report-chip--muted';
    if (['APPROVED', 'PUBLISHED'].includes(row.reportStatus || '')) return 'report-chip report-chip--ok';
    if (row.reportStatus) return 'report-chip report-chip--work';
    return 'report-chip report-chip--todo';
  }

  loadError = '';

  retryLoad(): void { this.loadInitialData(); }

  private loadInitialData(): void {
    this.workspaceReload$.next();
    this.resetAuditView();
    this.loading = true;
    this.loadError = '';
    forkJoin({
      clients: this.crmClientsApi.getAssignedClients(),
      auditors: this.http
        .get<AuditorOption[]>(`${this.baseUrl}/api/v1/crm/users/auditors`),
      audits: this.auditsService
        .crmAllAudits(this.recordScope),
      closures: this.recordScope === 'ACTUAL' ? this.trackerApi.getAuditClosures() : of({ data: [] }),
    })
      .pipe(
        takeUntil(this.destroy$),
        takeUntil(this.workspaceReload$),
        finalize(() => {
          this.loading = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        error: () => { this.loadError = 'Audit workspace could not be loaded. Please retry.'; this.toast.error(this.loadError); },
        next: ({ clients, auditors, audits, closures }) => {
          this.clients = clients || [];
          this.auditors = auditors || [];
          this.audits = (audits?.data || []) as AuditRow[];
          this.closuresByAuditId = this.toClosureMap(closures?.data || []);
          this.applyFilters();
          this.openLinkedAudit();
        },
      });
  }

  /** After a successful schedule the opener is disabled while the list reloads; give focus back once it is usable. */
  private returnFocusAfterSchedule(): void {
    const opener = this.scheduleOpener;
    if (!opener || this.showScheduleModal) return;
    this.scheduleOpener = null;
    setTimeout(() => {
      this.cdr.detectChanges();
      if (opener.isConnected) opener.focus();
    });
  }

  refreshWorkspace(preferredAuditId: string | null): void {
    this.workspaceReload$.next();
    this.resetAuditView();
    this.listBusy = true;
    forkJoin({
      audits: this.auditsService.crmAllAudits(this.recordScope),
      closures: this.recordScope === 'ACTUAL' ? this.trackerApi.getAuditClosures() : of({ data: [] }),
    })
      .pipe(
        takeUntil(this.destroy$),
        takeUntil(this.workspaceReload$),
        finalize(() => {
          this.listBusy = false;
          this.cdr.markForCheck();
          this.returnFocusAfterSchedule();
        }),
      )
      .subscribe({
        next: ({ audits, closures }) => {
          this.audits = (audits?.data || []) as AuditRow[];
          this.closuresByAuditId = this.toClosureMap(closures?.data || []);
          this.applyFilters();
          if (preferredAuditId) {
            const found = this.filteredAudits.find((x) => x.id === preferredAuditId);
            if (found) this.selectAudit(found);
          }
          this.openLinkedAudit();
        },
        error: () => this.toast.error('Failed to refresh audits'),
      });
  }

  private hydrateSelection(id: string | null): void {
    if (!this.filteredAudits.length) {
      this.selectedAudit = null;
      this.selectedDetail = null;
      this.latestReadiness = null;
      this.latestReportStatus = null;
      return;
    }
    if (id) {
      const found = this.filteredAudits.find((x) => x.id === id);
      if (found) {
        this.selectedAudit = found;
        if (this.selectedDetail?.id !== found.id) {
          this.loadAuditDetail(found.id);
        }
        return;
      }
    }
    this.selectAudit(this.filteredAudits[0]);
  }

  private loadAuditDetail(auditId: string): void {
    this.detailReload$.next();
    this.selectedDetail = null;
    this.latestReadiness = null;
    this.latestReportStatus = null;
    this.actionRequests = [];
    this.detailBusy = true;
    this.auditsService
      .crmGetAudit(auditId)
      .pipe(
        takeUntil(this.destroy$),
        takeUntil(this.detailReload$),
        finalize(() => {
          this.detailBusy = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (row) => {
          if (this.selectedAudit?.id !== auditId) return;
          this.selectedDetail = (row || null) as AuditRow | null;
          this.loadAuditInsights(auditId);
        },
        error: () => {
          if (this.selectedAudit?.id !== auditId) return;
          this.selectedDetail = this.selectedAudit;
          this.loadAuditInsights(auditId);
        },
      });
  }

  private loadAuditInsights(auditId: string): void {
    this.actionRequests = [];
    forkJoin({
      actionRequests: this.auditsService.crmAuditActionRequests(auditId).pipe(catchError(() => of([]))),
      readiness: this.auditsService
        .crmGetReadiness(auditId)
        .pipe(catchError(() => of(null))),
      reportStatus: this.auditsService
        .crmGetReportStatus(auditId)
        .pipe(catchError(() => of(null))),
    })
      .pipe(takeUntil(this.destroy$), takeUntil(this.detailReload$))
      .subscribe(({ readiness, reportStatus, actionRequests }) => {
        if (this.currentAudit?.id !== auditId) return;
        this.actionRequests = actionRequests;
        this.latestReadiness = readiness as ReadinessResponse | null;
        this.latestReportStatus = reportStatus as ReportStatusResponse | null;
        for (const row of this.audits) if (row.id === auditId) {
          row.reportStatus = this.latestReportStatus?.status || null;
          row.reportHeld = !!this.latestReportStatus?.held;
        }
        this.cdr.markForCheck();
      });
  }

  loadBranchesForClient(clientId: string): void {
    if (!clientId || this.branchesByClient[clientId]) return;
    this.failedBranchLists.delete(clientId);
    this.crmClientsApi
      .getBranchesForClient(clientId)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (rows) => {
          this.failedBranchLists.delete(clientId);
          this.branchesByClient[clientId] = rows || [];
          this.cdr.markForCheck();
        },
        error: () => {
          this.failedBranchLists.add(clientId);
          this.cdr.markForCheck();
        },
      });
  }

  private loadContractorsForBranch(branchId: string): void {
    // A late response must not restore stale mappings, even on A → B → A.
    this.branchLookup?.unsubscribe();
    this.branchContractors = undefined;
    this.branchLookupFailed = false;
    if (!branchId || this.isAssignMode) return;
    this.branchLookup = this.crmClientsApi
      .listBranchContractors(branchId)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (rows) => {
          this.branchContractors = { branchId, ids: new Set((rows || []).map((r) => r.userId)) };
          this.cdr.markForCheck();
        },
        error: () => {
          this.branchLookupFailed = true;
          this.cdr.markForCheck();
        },
      });
  }

  private loadContractorsForClient(clientId: string): void {
    if (!clientId || this.contractorsByClient[clientId]) return;
    this.failedClientLookups.delete(clientId);
    this.http
      .get<ContractorOption[]>(`${this.baseUrl}/api/v1/crm/users/contractors`, {
        params: { clientId },
      })
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (rows) => {
          this.failedClientLookups.delete(clientId);
          this.contractorsByClient[clientId] = rows || [];
          this.cdr.markForCheck();
        },
        error: () => {
          this.failedClientLookups.add(clientId);
          this.cdr.markForCheck();
        },
      });
  }

  private rebuildCalendar(): void {
    const map = new Map<string, CalendarRow>();
    for (const row of this.filteredAudits) {
      if (!row.dueDate || !row.dueDate.startsWith(this.calendarMonth)) continue;
      const key = row.dueDate.slice(0, 10);
      const found = map.get(key) || {
        dateKey: key,
        dateLabel: this.formatDate(key),
        planned: 0,
        inProgress: 0,
        completed: 0,
        total: 0,
      };
      if (row.status === 'PLANNED') found.planned += 1;
      if (row.status === 'IN_PROGRESS') found.inProgress += 1;
      if (this.isFinished(row)) found.completed += 1;
      found.total += 1;
      map.set(key, found);
    }

    this.calendarRows = Array.from(map.values()).sort((a, b) => a.dateKey.localeCompare(b.dateKey));
  }

  private toClosureMap(rows: any[]): Record<string, ClosureSummary> {
    const map: Record<string, ClosureSummary> = {};
    for (const raw of rows || []) {
      const normalized: ClosureSummary = {
        auditId: String(raw?.auditId || ''),
        auditCode: String(raw?.auditCode || ''),
        criticalOpen: Number(raw?.criticalOpen || 0),
        majorOpen: Number(raw?.majorOpen || 0),
        minorOpen: Number(raw?.minorOpen || 0),
        totalObservations: Number(raw?.totalObservations || 0),
        closedObservations: Number(raw?.closedObservations || 0),
        closurePct: Number(raw?.closurePct || 0),
      };
      if (normalized.auditId) map[normalized.auditId] = normalized;
    }
    return map;
  }

  private defaultScheduleModel(): ScheduleModel {
    return {
      clientId: '',
      branchId: '',
      contractorUserId: '',
      frequency: 'MONTHLY',
      auditType: 'CONTRACTOR',
      periodYear: new Date().getFullYear(),
      periodCode: this.defaultPeriodCode(),
      assignedAuditorId: '',
      dueDate: '',
      notes: '',
    };
  }

  private defaultPeriodCode(): string {
    const today = new Date();
    return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
  }

  private currentMonth(): string {
    return new Date().toISOString().slice(0, 7);
  }

  private isAuditReady(row: AuditRow): boolean {
    return !!(
      contractorScopeReadiness(row).every(item => item.ok) &&
      row.clientId &&
      row.periodYear &&
      row.periodCode &&
      (row.assignedAuditorId || row.assignedAuditor?.id) &&
      row.dueDate
    );
  }

  private timeValue(input?: string | null): number {
    if (!input) return Number.MAX_SAFE_INTEGER;
    const value = new Date(input).getTime();
    return Number.isNaN(value) ? Number.MAX_SAFE_INTEGER : value;
  }

  /** The client and branch only ever receive a report saved as the Client version. */
  get internalReport(): boolean {
    return this.latestReportStatus?.version === 'INTERNAL' && !!this.latestReportStatus?.status
      && this.latestReportStatus.status !== 'DRAFT';
  }

  approveReport(): Promise<void> {
    return this.reviewReport('approve');
  }

  publishReport(): Promise<void> {
    return this.reviewReport('publish');
  }

  private async reviewReport(action: 'approve' | 'publish'): Promise<void> {
    const id = this.currentAudit?.id;
    const requiredStatus = action === 'approve' ? 'SUBMITTED' : 'APPROVED';
    if (!id || this.governanceBusy || this.latestReportStatus?.held || this.latestReportStatus?.status !== requiredStatus) return;
    const seen = this.latestReportStatus.updatedAt;
    this.governanceBusy = true;
    const result = await this.dialog.prompt(
      action === 'approve' ? 'Approve report' : 'Publish report',
      (this.internalReport
        ? 'This is the internal version. The client and branch will not receive it, even after it is published. To issue their report, send this one back and ask the auditor for the Client version.\n\n'
        : '') + 'Review remarks (optional, up to 2000 characters). These will be saved with this report decision.',
      {
        placeholder: 'Review remarks',
        confirmText: action === 'approve' ? 'Approve' : 'Publish',
        defaultValue: this.reviewRemarksDraft?.auditId === id && this.reviewRemarksDraft.action === action
          ? this.reviewRemarksDraft.value : '',
      },
    );
    if (!result.confirmed || this.destroyed || this.currentAudit?.id !== id || this.latestReportStatus?.held || this.latestReportStatus?.status !== requiredStatus) {
      this.governanceBusy = false;
      this.cdr.markForCheck();
      return;
    }
    const remarks = (result.value || '').trim();
    this.reviewRemarksDraft = { auditId: id, action, value: remarks };
    if (remarks.length > 2000) {
      this.toast.error('Review remarks must be at most 2000 characters');
      this.governanceBusy = false;
      this.cdr.markForCheck();
      return;
    }
    const internal = this.internalReport;
    const request = action === 'approve'
      ? this.auditsService.crmApproveReport(id, remarks, seen)
      : this.auditsService.crmPublishReport(id, remarks, seen);
    request.pipe(takeUntil(this.destroy$)).subscribe({
      next: () => {
        if (action === 'publish' && internal) this.toast.warning('Internal report published. The client has not received a report.');
        else this.toast.success(action === 'approve' ? 'Report approved' : 'Report published');
        this.reviewRemarksDraft = null;
        this.governanceBusy = false;
        // The list owns the client publication flag, including earlier issued revisions.
        if (action === 'publish') this.refreshWorkspace(this.currentAudit?.id ?? null);
        else if (this.currentAudit?.id === id) this.loadAuditInsights(id);
        this.cdr.markForCheck();
      },
      error: (e: any) => {
        this.toast.error(e?.error?.message || 'Failed to save report decision');
        this.governanceBusy = false;
        this.reloadRefusedReport(id, e);
        this.cdr.markForCheck();
      },
    });
  }

  /** The server refused the decision, so the report on screen is out of date: show the current one. */
  private reloadRefusedReport(id: string, e: any): void {
    if ([400, 409].includes(e?.status) && this.currentAudit?.id === id) {
      this.reportPreview = null;
      this.loadAuditInsights(id);
    }
  }

  async sendBackReport(): Promise<void> {
    const id = this.currentAudit?.id;
    if (!id || this.governanceBusy) return;
    const seen = this.latestReportStatus?.updatedAt;
    const draft = this.reviewRemarksDraft;
    const result = await this.dialog.prompt(
      'Send Back Report',
      'Reason for sending back (required):',
      { placeholder: 'Reason', confirmText: 'Send Back',
        defaultValue: draft?.auditId === id && draft.action === 'send-back' ? draft.value : '' },
    );
    if (!result.confirmed) return;
    const reason = (result.value ?? '').trim();
    this.reviewRemarksDraft = { auditId: id, action: 'send-back', value: reason };
    if (!reason) { this.toast.error('Enter the corrections the auditor needs to make'); return; }
    this.governanceBusy = true;
    this.auditsService.crmSendBackReport(id, reason, seen).pipe(takeUntil(this.destroy$)).subscribe({
      next: () => {
        this.toast.success('Report sent back to auditor');
        this.reviewRemarksDraft = null;
        this.governanceBusy = false;
        this.loadAuditInsights(id);
        this.cdr.markForCheck();
      },
      error: (e: any) => {
        this.toast.error(e?.error?.message || 'Failed to send back report');
        this.governanceBusy = false;
        this.reloadRefusedReport(id, e);
        this.cdr.markForCheck();
      },
    });
  }

  async holdReport(): Promise<void> {
    const id = this.currentAudit?.id;
    if (!id || this.governanceBusy) return;
    const result = await this.dialog.prompt(
      'Hold Report',
      'Hold notes (optional):',
      { placeholder: 'Notes', confirmText: 'Hold' },
    );
    if (!result.confirmed) return;
    const notes = result.value ?? '';
    this.governanceBusy = true;
    this.auditsService.crmHoldReport(id, notes).pipe(takeUntil(this.destroy$)).subscribe({
      next: () => {
        this.toast.success('Report placed on hold');
        this.governanceBusy = false;
        this.loadAuditInsights(id);
        this.cdr.markForCheck();
      },
      error: (e: any) => {
        this.toast.error(e?.error?.message || 'Failed to hold report');
        this.governanceBusy = false;
        this.cdr.markForCheck();
      },
    });
  }

  releaseReportHold(): void {
    const id = this.currentAudit?.id;
    if (!id || this.governanceBusy || !this.latestReportStatus?.held) return;
    this.governanceBusy = true;
    this.auditsService.crmReleaseReportHold(id).pipe(takeUntil(this.destroy$)).subscribe({
      next: () => {
        this.toast.success('Report hold released');
        this.governanceBusy = false;
        this.loadAuditInsights(id);
        this.cdr.markForCheck();
      },
      error: (e: any) => {
        this.toast.error(e?.error?.message || 'Failed to release report hold');
        this.governanceBusy = false;
        this.cdr.markForCheck();
      },
    });
  }
}
