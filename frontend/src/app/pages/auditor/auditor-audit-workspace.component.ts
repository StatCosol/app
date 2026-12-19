import { AiDocCheckPanelComponent } from '../../shared/ai-doc-check/ai-doc-check-panel.component';
import { AuditFieldworkComponent } from '../../shared/audit-fieldwork/audit-fieldwork.component';
import { DialogFocusDirective } from '../../shared/directives/dialog-focus.directive';
import { AuditCopilotPanelComponent } from './copilot/audit-copilot-panel.component';
import { AuditCopilotService, CopilotObservationDraft } from '../../core/audit-copilot.service';
import { AuditFilePreviewComponent, AuditFilePreview } from '../../shared/files/components/audit-file-preview.component';
import { ActionIconPipe } from '../../shared/ui/action-icon.pipe';
import { IconComponent } from '../../shared/ui/icon/icon.component';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { environment } from '../../../environments/environment';
import { Subject, combineLatest, of } from 'rxjs';
import { catchError, finalize, takeUntil } from 'rxjs/operators';

import { AuditsService } from '../../core/audits.service';
import {
  AiApiService,
  AuditObservation as AiAuditObservation,
} from '../../core/ai-api.service';
import {
  AuditorAuditService,
  AuditorDocRow,
} from '../../core/auditor-audit.service';
import { AuditorObservationsService } from '../../core/auditor-observations.service';
import { ToastService } from '../../shared/toast/toast.service';
import { AuditContextComponent } from './audit-context.component';
import { auditContext } from './audit-context';
import { ProtectedFileService } from '../../shared/files/services/protected-file.service';
import { ConfirmDialogService } from '../../shared/ui/confirm-dialog/confirm-dialog.service';
import { describeApiError } from '../../shared/utils/api-error.util';

/** One uploader of documents for this audit: the branch, or one contractor at one branch. */
interface DocumentScope {
  key: string;
  group: 'BRANCH' | 'CONTRACTOR';
  branchId: string;
  contractorId: string;
  name: string;
  branchName: string;
  label?: string;
  total: number;
  pending: number;
}

interface ChecklistItem {
  label: string;
  done: boolean;
}

interface ProgressStep {
  label: string;
  done: boolean;
  active: boolean;
}

interface StatusAction {
  label: string;
  status: string;
  disabled?: boolean;
  reason?: string;
}

interface RiskBreakdown {
  CRITICAL: number;
  HIGH: number;
  MEDIUM: number;
  LOW: number;
}

interface GuardrailItem {
  label: string;
  passed: boolean;
  detail: string;
}

type WorkspaceTabKey =
  | 'findings'
  | 'info'
  | 'documents'
  | 'checklist'
  | 'history'
  | 'submit'
  | 'corrected'
  | 'statutory';

interface WorkspaceTabItem {
  key: WorkspaceTabKey;
  label: string;
  meta: string;
  show?: boolean;
  attention?: boolean;
  /** Position in the working order; reference tabs (Overview, History) have none. */
  step?: number;
}

/** An open or resubmitted re-upload request for a supporting file. */
type EvidenceReturn = { id: string; status: string; targetRole: string; latestUpload?: { fileName: string; filePath: string } | null };

@Component({
  standalone: true,
  selector: 'app-auditor-audit-workspace',
  imports: [AuditFieldworkComponent, AuditCopilotPanelComponent, AuditFilePreviewComponent, ActionIconPipe, IconComponent, CommonModule, FormsModule, AuditContextComponent, AiDocCheckPanelComponent, DialogFocusDirective],
  templateUrl: './auditor-audit-workspace.component.html',
  styleUrls: ['./auditor-audit-workspace.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AuditorAuditWorkspaceComponent implements OnInit, OnDestroy {
  preview: AuditFilePreview | null = null;
  private readonly destroy$ = new Subject<void>();
  private readonly scopeChanged$ = new Subject<void>();

  loading = true;
  loadingAudit = false;
  loadingEvidence = false;
  /** Supporting evidence was refused (403): this login holds the audit, not the client's task evidence. */
  evidenceRefused = false;
  loadingObservations = false;
  aiDrafting = false;
  busy = false;

  auditId: string | null = null;
  audit: any | null = null;
  assignedAudits: any[] = [];

  evidenceRows: AuditorDocRow[] = [];
  /** Open or resubmitted re-upload requests for supporting evidence, by document id. */
  evidenceReturns: Record<string, EvidenceReturn> = {};
  returningEvidenceId: number | null = null;
  /** Documents whose AI check panel is open (loaded on demand). */
  aiOpen: Record<string, boolean> = {};
  evidenceSearch = '';

  observations: any[] = [];
  categories: any[] = [];
  observationForm = {
    categoryId: '',
    observation: '',
    consequences: '',
    complianceRequirements: '',
    elaboration: '',
    clause: '',
    recommendation: '',
    risk: 'MEDIUM',
  };

  statusNote = '';
  reportStage: 'DRAFT' | 'FINAL' | null = null;
  reportStatus: string | null = null;
  reportHeld = false;
  reportUpdatedAt: string | null = null;
  aiDraft: AiAuditObservation | null = null;
  // AI co-pilot: the observation draft stays a suggestion until Add Observation.
  copilotItemId = '';
  copilotDraft: CopilotObservationDraft | null = null;
  copilotDrafting = false;
  fieldworkVersion = 0;

  // ─── Document Review (AuditXpert) ──────────────
  branchDocuments: any[] = [];
  contractorDocuments: any[] = [];
  auditDocuments: any[] = [];
  loadingDocs = false;
  reviewingDocId: string | null = null;
  docRemarks: Record<string, string> = {};
  correctedRemarks: Record<string, string> = {};
  // Empty scope displays no documents. Broad views require an explicit choice.
  contractorDocBranchFilter = '';
  documentGroup = '';
  documentContractorFilter = '';
  documentTypeFilter = '';
  documentStatusFilter = '';
  documentFileFilter = '';
  documentSearch = '';

  private get documentGroupRows(): any[] {
    if (this.documentGroup === 'BRANCH') return this.branchDocuments;
    if (this.documentGroup === 'CONTRACTOR') return this.contractorDocuments;
    if (this.documentGroup === 'SUPPORTING') return this.evidenceRows;
    return [];
  }

  private documentBranchId(row: any): string {
    return String(row.branchId || row.task?.branchId || row.task?.branch_id || '__UNASSIGNED__');
  }

  private documentOptions(rows: any[], key: (row: any) => string, label: (row: any) => string): Array<{ id: string; name: string }> {
    return Array.from(new Map(rows.map(row => [key(row), { id: key(row), name: label(row) }])).values())
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  get documentBranchOptions(): Array<{ id: string; name: string }> {
    const options = this.documentOptions(this.documentGroupRows, row => this.documentBranchId(row), row =>
      row.branchName || row.task?.branch?.branchName || row.task?.branch?.branchname ||
      (this.documentBranchId(row) === '__UNASSIGNED__' ? 'No branch specified' : this.audit?.branch?.branchName || 'Audit branch'));
    // The assignment still identifies the scope when this group has no uploads.
    if (this.documentGroup && this.audit?.branchId && !options.some(option => option.id === this.audit.branchId)) {
      options.push({ id: this.audit.branchId, name: auditContext(this.audit).branch });
    }
    return options;
  }

  private get branchScopedDocuments(): any[] {
    if (!this.contractorDocBranchFilter) return [];
    return this.documentGroupRows.filter(row => this.contractorDocBranchFilter === 'ALL' || this.documentBranchId(row) === this.contractorDocBranchFilter);
  }

  get documentContractorOptions(): Array<{ id: string; name: string }> {
    const options = this.documentOptions(this.branchScopedDocuments, row => String(row.contractorUserId || '__UNASSIGNED__'), row => row.contractorName || row.contractorEmail || 'No contractor specified');
    if (this.documentGroup === 'CONTRACTOR' && this.audit?.branchId &&
        this.contractorDocBranchFilter === this.audit.branchId && this.audit?.contractorUserId &&
        !options.some(option => option.id === this.audit.contractorUserId)) {
      options.push({ id: this.audit.contractorUserId, name: auditContext(this.audit).contractor });
    }
    return options;
  }

  private get contractorScopedDocuments(): any[] {
    if (this.documentGroup !== 'CONTRACTOR') return this.branchScopedDocuments;
    if (!this.documentContractorFilter) return [];
    return this.branchScopedDocuments.filter(row => this.documentContractorFilter === 'ALL' || String(row.contractorUserId || '__UNASSIGNED__') === this.documentContractorFilter);
  }

  private documentType(row: any): string {
    return row.docType || row.category || row.task?.compliance?.title || 'Unspecified';
  }

  get documentTypeOptions(): Array<{ id: string; name: string }> {
    return this.documentOptions(this.contractorScopedDocuments, row => this.documentType(row), row => this.formatLabel(this.documentType(row)));
  }

  private get matchingDocuments(): any[] {
    const query = this.documentSearch.trim().toLowerCase();
    return this.contractorScopedDocuments.filter(row =>
      (!this.documentTypeFilter || this.documentType(row) === this.documentTypeFilter) &&
      (!this.documentStatusFilter || this.statusKey(row.status || row.task?.status || 'PENDING_REVIEW') === this.documentStatusFilter) &&
      (!query || [row.fileName, row.title, row.contractorName, row.branchName, this.documentType(row)].filter(Boolean).join(' ').toLowerCase().includes(query)));
  }

  get documentFileOptions(): Array<{ id: string; name: string }> {
    return this.orderDocuments(this.matchingDocuments).map(row => ({ id: String(row.id), name: row.fileName || row.title || this.documentType(row) }));
  }

  get documentSelectionReady(): boolean {
    return !!this.documentGroup && !!this.contractorDocBranchFilter && (this.documentGroup !== 'CONTRACTOR' || !!this.documentContractorFilter);
  }

  get visibleDocuments(): any[] {
    if (!this.documentSelectionReady) return [];
    const rows = this.matchingDocuments.filter(row => !this.documentFileFilter || String(row.id) === this.documentFileFilter);
    return this.orderDocuments(rows);
  }

  private documentNeedsReview(row: any): boolean {
    return !['APPROVED', 'REJECTED', 'NOT_APPLICABLE'].includes(String(row.status || '').toUpperCase());
  }

  /**
   * Files waiting for a decision come first, then by document type and name.
   * When several contractors are shown together each contractor's files stay
   * in one block, so one vendor's challan is never read as another's.
   */
  private orderDocuments(rows: any[]): any[] {
    const byVendor = this.showsSeveralContractors;
    const rank = (row: any) => this.documentNeedsReview(row) ? 0 : row.status === 'REJECTED' ? 1 : 2;
    const text = (value: unknown) => String(value || '').toLowerCase();
    return rows
      .map((row, index) => ({ row, index }))
      .sort((a, b) =>
        (byVendor ? text(a.row.contractorName).localeCompare(text(b.row.contractorName)) : 0) ||
        (byVendor ? String(a.row.contractorUserId || '').localeCompare(String(b.row.contractorUserId || '')) : 0) ||
        rank(a.row) - rank(b.row) ||
        text(this.formatLabel(this.documentType(a.row))).localeCompare(text(this.formatLabel(this.documentType(b.row)))) ||
        text(a.row.title || a.row.fileName).localeCompare(text(b.row.title || b.row.fileName)) ||
        a.index - b.index)
      .map(entry => entry.row);
  }

  get showsSeveralContractors(): boolean {
    return this.documentGroup === 'CONTRACTOR' && this.documentContractorFilter === 'ALL';
  }

  /** True for the first file of each contractor when several are listed together. */
  startsContractorBlock(rows: any[], index: number): boolean {
    if (!this.showsSeveralContractors) return false;
    return index === 0 || String(rows[index - 1].contractorUserId || '') !== String(rows[index].contractorUserId || '');
  }

  contractorBlockSummary(rows: any[], row: any): string {
    const own = rows.filter(other => String(other.contractorUserId || '') === String(row.contractorUserId || ''));
    const pending = own.filter(other => this.documentNeedsReview(other)).length;
    return `${own.length} file(s) · ${pending ? pending + ' to review' : 'all reviewed'}`;
  }

  get visibleNeedReviewCount(): number {
    return this.documentGroup === 'SUPPORTING' ? 0 : this.visibleDocuments.filter(row => this.documentNeedsReview(row)).length;
  }

  /**
   * Who has uploaded for this audit, with what is still waiting for a
   * decision. One click selects that uploader's files; nothing is combined.
   */
  get documentScopes(): DocumentScope[] {
    const scopes = new Map<string, DocumentScope>();
    const add = (group: 'BRANCH' | 'CONTRACTOR', row: any) => {
      const branchId = this.documentBranchId(row);
      const contractorId = group === 'CONTRACTOR' ? String(row.contractorUserId || '__UNASSIGNED__') : '';
      const key = `${group}|${branchId}|${contractorId}`;
      const scope = scopes.get(key) || {
        key, group, branchId, contractorId,
        name: group === 'BRANCH' ? 'Branch / unit documents' : row.contractorName || row.contractorEmail || 'No contractor specified',
        branchName: row.branchName || (branchId === '__UNASSIGNED__' ? 'No branch specified' : this.audit?.branch?.branchName || 'Audit branch'),
        total: 0, pending: 0,
      };
      scope.total++;
      if (this.documentNeedsReview(row)) scope.pending++;
      scopes.set(key, scope);
    };
    this.branchDocuments.forEach(row => add('BRANCH', row));
    this.contractorDocuments.forEach(row => add('CONTRACTOR', row));
    const list = Array.from(scopes.values());
    const severalBranches = new Set(list.map(scope => scope.branchId)).size > 1;
    return list
      .map(scope => ({ ...scope, label: severalBranches ? `${scope.name} — ${scope.branchName}` : scope.name }))
      .sort((a, b) => (a.group === b.group ? 0 : a.group === 'BRANCH' ? -1 : 1) || a.label!.localeCompare(b.label!));
  }

  isDocumentScopeActive(scope: DocumentScope): boolean {
    return this.documentGroup === scope.group && this.contractorDocBranchFilter === scope.branchId &&
      (scope.group !== 'CONTRACTOR' || this.documentContractorFilter === scope.contractorId);
  }

  selectDocumentScope(scope: DocumentScope): void {
    this.documentGroup = scope.group;
    this.changeDocumentFilters('group');
    this.contractorDocBranchFilter = scope.branchId;
    this.changeDocumentFilters('branch');
    if (scope.group === 'CONTRACTOR') {
      this.documentContractorFilter = scope.contractorId;
      this.changeDocumentFilters('contractor');
    }
  }

  get filteredBranchDocuments(): any[] {
    return this.documentGroup === 'BRANCH' ? this.visibleDocuments : [];
  }

  changeDocumentFilters(level: 'group' | 'branch' | 'contractor' | 'detail'): void {
    this.preview = null;
    if (level !== 'detail') {
      this.documentTypeFilter = '';
      this.documentStatusFilter = '';
      this.documentSearch = '';
    }
    this.documentFileFilter = '';
    if (level === 'group') {
      const branches = this.documentBranchOptions;
      this.contractorDocBranchFilter = this.audit?.branchId || (branches.length === 1 ? branches[0].id : '');
    }
    if (level === 'group' || level === 'branch') {
      const contractors = this.documentContractorOptions;
      this.documentContractorFilter = this.audit?.contractorUserId || (contractors.length === 1 ? contractors[0].id : '');
    }
  }

  // ─── Workspace Tabs ───────────────────────────
  activeTab: WorkspaceTabKey = 'checklist';
  /** Statutory checklist of this audit as the server returns it; null until loaded or when it could not be read. */
  statutoryEntry: { session: any; items: any[]; answers: any[] } | null = null;
  /** Only a successful read may clear the statutory checklist: loading and a failed read both hold submission. */
  statutoryLoading = false;
  statutoryError = false;
  /** True until the first full load has opened the recommended step, or the auditor picked a tab. */
  private openRecommended = false;
  auditMode: 'ONLINE'|'OFFLINE' = 'ONLINE';
  /** The mode the link asked for; used only until the audit's own stored mode is known. */
  private urlMode: 'ONLINE'|'OFFLINE' = 'ONLINE';
  auditInfo: any = null;
  loadingInfo = false;
  submissionHistory: any[] = [];
  loadingHistory = false;
  nonCompliances: any[] = [];
  ncSummary: any = {};
  ncOverview: any = null;
  loadingNc = false;
  ncLoaded = false;
  finalRemark = '';

  // ─── Checklist ─────────────────────────────────
  checklistItems: any[] = [];
  checklistSummary: any = {};
  loadingChecklist = false;
  newChecklistLabel = '';
  checklistTemplate: Array<[string, string?]> = [];
  checklistError = '';
  checklistSavingId = '';
  checklistRemarks: Record<string, string> = {};
  checklistDecisions: Record<string, string> = {};
  checklistVerified: Record<string, boolean> = {};
  addingChecklistItem = false;
  documentsError = '';
  automationVerified: Record<string, boolean> = {};

  // ─── Upload Lock ────────────────────────────────
  uploadLockFrom: string = '';
  uploadLockUntil: string = '';
  uploadLockLoading = false;
  uploadLockSaving = false;

  readonly riskOptions = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];

  constructor(
    private readonly route: ActivatedRoute,
    private readonly router: Router,
    private readonly auditsApi: AuditsService,
    private readonly aiApi: AiApiService,
    private readonly auditApi: AuditorAuditService,
    private readonly observationsApi: AuditorObservationsService,
    private readonly toast: ToastService,
    private readonly dialog: ConfirmDialogService,
    private readonly cdr: ChangeDetectorRef,
    private readonly protectedFiles: ProtectedFileService,
    // Optional so hand-built specs need not supply it; DI always provides it.
    private readonly copilotApi?: AuditCopilotService,
  ) {}

  ngOnInit(): void {
    combineLatest([this.route.paramMap, this.route.queryParamMap])
      .pipe(takeUntil(this.destroy$))
      .subscribe(([params, query]) => {
        this.urlMode = query.get('mode') === 'OFFLINE' ? 'OFFLINE' : 'ONLINE';
        this.applyAuditMode();
        const paramAuditId = params.get('auditId');
        const queryAuditId = query.get('auditId');
        const nextAuditId = paramAuditId || queryAuditId || null;
        if (nextAuditId !== this.auditId || (!this.audit && !this.loadingAudit)) {
          this.initializeForAudit(nextAuditId);
        }
        // Corrections only becomes a tab once the audit's non-compliances
        // have loaded, so the request is kept and applied again then.
        this.requestedTab = query.get('tab');
        if (this.requestedTab) this.openRecommended = false;
        this.applyRequestedTab();
      });
  }

  ngOnDestroy(): void {
    this.scopeChanged$.next();
    this.scopeChanged$.complete();
    this.destroy$.next();
    this.destroy$.complete();
  }

  get hasAuditContext(): boolean {
    return !!this.auditId;
  }

  get filteredEvidenceRows(): AuditorDocRow[] {
    return this.documentGroup === 'SUPPORTING' ? this.visibleDocuments : [];
  }

  get evidenceFileCount(): number {
    return this.evidenceRows.length + this.checklistItems.reduce((n, item) => n + (item.evidenceRevision || 0), 0);
  }
  get availableDocumentCount(): number { return this.auditDocuments.length + this.evidenceFileCount; }

  get checklist(): ChecklistItem[] {
    return [
      { label: 'Audit scope loaded', done: !!this.audit },
      { label: 'Uploaded documents available', done: this.availableDocumentCount > 0 },
      { label: 'No open observations remaining', done: this.openObservationsCount === 0 },
      { label: 'Severity score calculated', done: this.audit?.score !== null && this.audit?.score !== undefined },
      { label: 'Report draft finalized', done: this.isReportFinalized },
      { label: 'Audit marked completed', done: ['COMPLETED', 'CLOSED'].includes(this.statusKey(this.audit?.status)) },
    ];
  }

  get workspaceTabs(): WorkspaceTabItem[] {
    const tabs: WorkspaceTabItem[] = [
      {
        key: 'documents',
        label: 'Uploaded records',
        meta: this.pendingReviewCount > 0
          ? `${this.pendingReviewCount} pending`
          : `${this.reviewedDocumentCount} reviewed`,
        attention: this.pendingReviewCount > 0,
      },
      {
        key: 'checklist',
        label: 'Evidence & site inspection',
        meta: this.statutoryInUse
          ? (this.checklistOutstanding ? `${this.checklistOutstanding} to review` : 'Nothing waiting')
          : `${this.checklistSummary.pending || 0} pending`,
      },
      {
        key: 'statutory',
        label: 'Statutory checklist',
        meta: this.statutoryMeta,
        attention: this.canReviewDocuments && (this.statutoryError || this.statutoryPendingCount > 0),
      },
      {
        key: 'findings',
        label: 'Observations',
        meta: `${this.observations.length} findings`,
      },
      {
        key: 'corrected',
        label: 'Corrections',
        meta: this.correctedPendingReviewCount > 0
          ? `${this.correctedPendingReviewCount} waiting`
          : `${this.unresolvedCorrectionCount} open`,
        show:
          this.statusKey(this.audit?.status) === 'CORRECTION_PENDING' ||
          this.statusKey(this.audit?.status) === 'REVERIFICATION_PENDING' ||
          this.nonCompliances.length > 0,
        attention: this.correctedPendingReviewCount > 0,
      },
      {
        key: 'submit',
        label: 'Finish Audit',
        meta: this.canReviewDocuments ? (this.canSubmitReviewRound ? 'Ready' : 'Blocked') : this.formatLabel(this.audit?.status),
        attention: this.canReviewDocuments && !this.canSubmitReviewRound,
      },
      {
        key: 'info',
        label: 'Overview',
        meta: this.formatLabel(this.audit?.status),
      },
      {
        key: 'history',
        label: 'Review History',
        meta: `${this.submissionHistory.length} rounds`,
      },
    ];

    const visible = tabs.filter((tab) => tab.show !== false);
    // A physical audit starts on site, so its checklist comes first.
    const ordered = this.auditMode === 'OFFLINE'
      ? visible.sort((a, b) => Number(b.key === 'checklist') - Number(a.key === 'checklist'))
      : visible;
    let step = 0;
    for (const tab of ordered) if (tab.key !== 'info' && tab.key !== 'history') tab.step = ++step;
    return ordered;
  }

  /** Points in the selected statutory scope with no saved decision, or one made on a since-replaced document. */
  /** True once this audit has a statutory checklist: its points are then the audit's checklist. */
  get statutoryInUse(): boolean {
    return !!this.statutoryEntry?.session;
  }

  /**
   * Workspace checklist points that still stand before submission. With a
   * statutory checklist in use, an older point nobody touched is not asked for
   * a second time; one with evidence attached still needs a decision. The
   * server applies the same rule.
   */
  get checklistOutstanding(): number {
    if (!this.statutoryInUse) return Number(this.checklistSummary.pending || 0);
    return this.checklistItems.filter(item => this.statusKey(item.status) === 'UPLOADED').length;
  }

  get checklistNotStarted(): boolean {
    return !this.statutoryInUse && (!this.checklistItems.length || this.checklistTemplate.length > 0);
  }

  /** The audit's stored mode wins over whatever the link said. */
  private applyAuditMode(): void {
    const stored = this.statutoryEntry?.session?.audit_mode;
    this.auditMode = stored ? (stored === 'ONLINE' ? 'ONLINE' : 'OFFLINE') : this.urlMode;
  }

  get statutoryPendingCount(): number {
    const entry = this.statutoryEntry;
    if (!entry?.session) return 0;
    const current = new Set((entry.answers || []).filter((a: any) => !a.stale).map((a: any) => String(a.item_id)));
    return (entry.items || []).filter((item: any) => !current.has(String(item.id))).length;
  }

  get statutoryMeta(): string {
    const entry = this.statutoryEntry;
    if (this.statutoryLoading) return 'Loading';
    if (this.statutoryError) return 'Could not load';
    if (!entry) return 'Open';
    if (!entry.session) return 'Not started';
    const pending = this.statutoryPendingCount;
    return pending > 0 ? `${pending} pending` : `${(entry.items || []).length} answered`;
  }

  get reviewedDocumentCount(): number {
    return this.compliedCount + this.nonCompliedCount;
  }

  get currentFocus(): { title: string; detail: string; tab: WorkspaceTabKey; button: string } {
    const status = this.statusKey(this.audit?.status);
    if (['CLOSED','COMPLETED','CANCELLED'].includes(status)) return { title: `Audit ${this.formatLabel(status)}`, detail: 'This audit is read-only. Published reports remain available; reopen a closed or completed audit to make corrections.', tab: 'submit', button: 'View audit status' };
    if (status === 'SUBMITTED') {
      if (!this.reportStage || this.reportStage === 'DRAFT') return { title: 'Prepare and submit the audit report', detail: 'Fieldwork is submitted. Save and submit the report from Report Builder before CRM can review it.', tab: 'submit', button: 'Open report preparation' };
      if (this.reportHeld) return { title: 'Report on hold', detail: 'CRM has placed this report on hold. Check Report Builder for the hold reason.', tab: 'submit', button: 'View report status' };
      return { title: ['APPROVED','PUBLISHED'].includes(this.reportStatus || '') ? 'Ready to close audit' : 'Awaiting CRM report approval', detail: 'Close the audit from Overview after CRM approves the latest report and all findings are resolved.', tab: 'info', button: 'View closure controls' };
    }
    if (this.pendingReviewCount > 0) {
      return {
        title: 'Review uploaded documents',
        detail: `${this.pendingReviewCount} document(s) still need an approve or reject decision.`,
        tab: 'documents',
        button: 'Open document review',
      };
    }

    if (this.correctedPendingReviewCount > 0) {
      return {
        title: 'Reverify corrected uploads',
        detail: `${this.correctedPendingReviewCount} corrected document(s) are ready for review.`,
        tab: 'corrected',
        button: 'Open corrections',
      };
    }

    if (this.unresolvedCorrectionCount > 0) {
      return {
        title: 'Wait for stakeholder corrections',
        detail: `${this.unresolvedCorrectionCount} rejected item(s) are still waiting for a corrected upload.`,
        tab: 'corrected',
        button: 'View correction queue',
      };
    }

    if (this.checklistNotStarted || this.checklistOutstanding || this.checklistError || this.checklistItems.some(item => item.automatedRemarks && !item.automationReviewed)) {
      return { title: 'Complete the audit checklist', detail: 'Record decisions and remarks, and verify generated suggestions for each checkpoint.', tab: 'checklist', button: 'Open checklist' };
    }
    if (this.statutoryPendingCount > 0) {
      return { title: 'Finish the statutory checklist', detail: `${this.statutoryPendingCount} statutory point(s) still need a saved decision. The audit cannot be submitted until they have one.`, tab: 'statutory', button: 'Open statutory checklist' };
    }
    return {
      title: 'Audit is ready for final review',
      detail: 'You can add a final remark and submit the audit now.',
      tab: 'submit',
      button: 'Open finish audit',
    };
  }

  get progressSteps(): ProgressStep[] {
    const status = this.statusKey(this.audit?.status);
    // A step counts as done only when it is finished. An audit that has merely
    // been started, with an empty report draft, used to show 3 of 4.
    const closed = ['COMPLETED', 'CLOSED'].includes(status);
    const fieldworkDone = closed || status === 'SUBMITTED';
    const reportDone = closed || this.isReportFinalized;
    return [
      { label: 'Assigned', done: status !== 'CANCELLED', active: status === 'PLANNED' },
      { label: 'Fieldwork submitted', done: fieldworkDone, active: ['IN_PROGRESS', 'CORRECTION_PENDING', 'REVERIFICATION_PENDING'].includes(status) },
      { label: 'Report submitted', done: reportDone, active: fieldworkDone && !reportDone },
      { label: 'Closed', done: closed, active: closed },
    ];
  }

  get completedProgressStepCount(): number {
    return this.progressSteps.filter((step) => step.done).length;
  }

  get openObservationsCount(): number {
    return this.observations.filter((o) => !['CLOSED', 'RESOLVED'].includes(this.statusKey(o.status))).length;
  }

  get highRiskCount(): number {
    return this.observations.filter((o) => ['CRITICAL', 'HIGH'].includes(this.statusKey(o.risk))).length;
  }

  get riskBreakdown(): RiskBreakdown {
    return this.observations.reduce(
      (acc, o) => {
        const risk = this.statusKey(o.risk) || 'LOW';
        if (risk === 'CRITICAL') acc.CRITICAL += 1;
        else if (risk === 'HIGH') acc.HIGH += 1;
        else if (risk === 'MEDIUM') acc.MEDIUM += 1;
        else acc.LOW += 1;
        return acc;
      },
      { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 } as RiskBreakdown,
    );
  }

  get canSubmitObservation(): boolean {
    return (this.canReviewDocuments || (this.audit?.status === 'SUBMITTED' && this.reportStatus === 'DRAFT')) && (!this.reportStatus || this.reportStatus === 'DRAFT') && !!this.auditId && this.observationForm.observation.trim().length >= 5;
  }

  /** Observations can be added or edited: open audit, or a submitted one whose report is still a draft. */
  get canChangeObservations(): boolean {
    return (this.canReviewDocuments || (this.audit?.status === 'SUBMITTED' && this.reportStatus === 'DRAFT')) && (!this.reportStatus || this.reportStatus === 'DRAFT') && !!this.auditId;
  }

  canEditObservation(obs: any): boolean {
    return this.canChangeObservations && !!obs?.id && this.statusKey(obs.status) !== 'CLOSED';
  }

  private blankObservationForm() {
    return { categoryId: '', observation: '', consequences: '', complianceRequirements: '', elaboration: '', clause: '', recommendation: '', risk: 'MEDIUM' };
  }

  /** Loads a saved observation into the form so its risk, clause and recommendation can be completed. */
  editObservation(obs: any): void {
    if (!this.canEditObservation(obs) || this.busy) return;
    this.discardCopilotDraft();
    this.copilotItemId = '';
    this.aiDraft = null;
    this.findingPointId = '';
    this.editingObservationId = obs.id;
    const text = (value: unknown) => String(value ?? '');
    const risk = this.statusKey(obs.risk);
    this.observationForm = {
      categoryId: text(obs.categoryId),
      observation: text(obs.observation),
      consequences: text(obs.consequences),
      complianceRequirements: text(obs.complianceRequirements),
      elaboration: text(obs.elaboration),
      clause: text(obs.clause),
      recommendation: text(obs.recommendation),
      risk: this.riskOptions.includes(risk) ? risk : 'MEDIUM',
    };
  }

  cancelObservationEdit(): void {
    this.editingObservationId = '';
    this.observationForm = this.blankObservationForm();
  }

  private saveObservationEdit(): void {
    const id = this.editingObservationId;
    const form = this.observationForm;
    this.busy = true;
    this.observationsApi
      .update(id, {
        categoryId: form.categoryId || null,
        observation: form.observation.trim(),
        consequences: form.consequences.trim(),
        complianceRequirements: form.complianceRequirements.trim(),
        elaboration: form.elaboration.trim(),
        clause: form.clause.trim(),
        recommendation: form.recommendation.trim(),
        risk: form.risk,
      })
      .pipe(
        takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
        finalize(() => {
          this.busy = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: () => {
          this.toast.success('Observation updated');
          if (this.editingObservationId === id) this.cancelObservationEdit();
          this.loadObservations();
        },
        error: (err) => this.toast.error(err?.error?.message || 'Failed to update the observation'),
      });
  }

  /** One observation for every Correction needed point that has none, from the point and its remark. */
  createObservationsForPoints(): void {
    const ids = this.pointsWithoutFinding.map((item) => item.id).filter(Boolean);
    if (!ids.length || !this.canChangeObservations || this.busy || !this.auditId) return;
    this.busy = true;
    this.observationsApi
      .createFromChecklistPoints(this.auditId, ids)
      .pipe(
        takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
        finalize(() => {
          this.busy = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (result) => {
          const created = Number(result?.created || 0);
          if (created) this.toast.success(`${created === 1 ? '1 observation' : created + ' observations'} created at Medium risk. Use Edit on each to set the risk, clause and recommendation.`);
          else this.toast.info('No observations were created: these points already have one or are no longer marked Correction needed.');
          this.loadObservations();
          this.loadChecklist();
        },
        error: (err) => this.toast.error(err?.error?.message || 'Failed to create the observations'),
      });
  }

  /** Same rule as the server: open audit, or a submitted one whose report is an unheld draft. */
  get copilotAvailable(): boolean {
    return (this.canReviewDocuments || (this.statusKey(this.audit?.status) === 'SUBMITTED' && this.reportStatus === 'DRAFT')) && (!this.reportStatus || this.reportStatus === 'DRAFT') && !this.reportHeld && !!this.auditId;
  }

  get nonCompliedItems(): any[] {
    return this.checklistItems.filter((item) => item.status === 'NON_COMPLIED');
  }

  /** Name of a checklist point of this audit, for showing against a saved observation. */
  pointLabel(id: string | null | undefined): string {
    return id ? String(this.checklistItems.find((item) => item.id === id)?.itemLabel || '') : '';
  }

  /** The checklist point the finding in the form will be saved against. */
  findingPointId = '';
  /** The saved observation loaded into the form for editing, if any. */
  editingObservationId = '';
  get findingPoint(): any | null {
    return this.findingPointId ? this.checklistItems.find((item) => item.id === this.findingPointId) || null : null;
  }

  /**
   * Checklist points marked Correction needed that have no finding yet.
   * A point is covered by a finding saved against it. Findings saved before
   * that link existed carry none, so a finding whose text contains the
   * point's name still counts.
   */
  get pointsWithoutFinding(): any[] {
    const linked = new Set(this.observations.map((o) => o.checklistItemId).filter(Boolean));
    const logged = this.observations.filter((o) => !o.checklistItemId).map((o) => `${o.observation || ''} ${o.elaboration || ''}`.toLowerCase());
    return this.nonCompliedItems.filter((item) => {
      if (linked.has(item.id)) return false;
      const label = String(item.itemLabel || '').trim().toLowerCase();
      return label && !logged.some((text) => text.includes(label));
    });
  }

  /**
   * Starts a fresh finding from the point and the auditor's own remarks.
   * The whole form is reset: a clause, recommendation or category typed or
   * drafted for another point must not be saved against this one.
   */
  startFindingFromPoint(item: any): void {
    const label = String(item?.itemLabel || '').trim();
    if (!label) return;
    this.discardCopilotDraft();
    this.copilotItemId = '';
    this.aiDraft = null;
    this.findingPointId = item.id || '';
    this.editingObservationId = '';
    this.observationForm = {
      categoryId: '',
      observation: label,
      consequences: '',
      complianceRequirements: '',
      elaboration: String(item.remarks || '').trim(),
      clause: '',
      recommendation: '',
      risk: 'MEDIUM',
    };
    this.toast.info('Point placed in the form below. Add the risk and recommendation, then add the observation.');
  }

  openObservationFromFieldwork(point: { id: string; itemLabel: string; remarks?: string }): void {
    this.switchTab('findings');
    this.startFindingFromPoint(point);
  }

  onCopilotApplied(): void {
    this.fieldworkVersion++;
    this.loadChecklist();
  }

  draftObservationWithCopilot(): void {
    if (!this.auditId || !this.copilotItemId || this.copilotDrafting) return;
    this.copilotDrafting = true;
    // The point the draft is requested for. The dropdown stays usable while the
    // request is out, so its value may have moved on by the time the draft arrives.
    const requestedItemId = this.copilotItemId;
    this.copilotApi!
      .draftObservation(this.auditId, requestedItemId)
      .pipe(takeUntil(this.scopeChanged$), takeUntil(this.destroy$), finalize(() => { this.copilotDrafting = false; this.cdr.markForCheck(); }))
      .subscribe({
        next: (draft) => {
          // A point-specific draft creates a finding, never edits the previously loaded one.
          this.cancelObservationEdit();
          this.copilotDraft = draft;
          this.aiDraft = null;
          // The draft is about the point it was requested for; show that point again.
          this.findingPointId = requestedItemId;
          this.copilotItemId = requestedItemId;
          this.observationForm = {
            ...this.observationForm,
            // Same layout as the existing AI draft: title in Observation, wording in Elaboration.
            observation: (draft.observationTitle || draft.observation || '').trim(),
            elaboration: draft.observation?.trim() || '',
            consequences: draft.consequences?.trim() || '',
            clause: draft.clause?.trim() || '',
            complianceRequirements: draft.reference?.trim() || draft.clause?.trim() || '',
            recommendation: draft.recommendation?.trim() || '',
            risk: this.normalizeRisk(draft.risk),
          };
          this.toast.success('Co-pilot draft placed in the form. Review it before adding.');
        },
        error: (err) => this.toast.error(err?.error?.message || 'Could not draft the observation'),
      });
  }

  discardCopilotDraft(): void {
    const draft = this.copilotDraft;
    if (!draft || !this.auditId) return;
    this.copilotDraft = null;
    this.copilotApi?.decide(this.auditId, draft.id, { decision: 'REJECT' }).subscribe({ error: () => undefined });
  }

  /** Records what the auditor actually saved against the co-pilot draft. */
  private recordCopilotObservation(saved: { elaboration: string; risk: string; clause: string; recommendation: string }): void {
    const draft = this.copilotDraft;
    this.copilotDraft = null;
    this.copilotItemId = '';
    if (!draft || !this.auditId) return;
    this.copilotApi!
      .decide(this.auditId, draft.id, { decision: 'ACCEPT', text: saved.elaboration, risk: saved.risk, clause: saved.clause, recommendation: saved.recommendation })
      .subscribe({ error: () => undefined });
  }

  get canGenerateAiDraft(): boolean {
    return this.canReviewDocuments && (!this.reportStatus || this.reportStatus === 'DRAFT') && !!this.auditId && !!this.audit?.clientId && this.observationForm.observation.trim().length >= 10;
  }

  get isReportFinalized(): boolean {
    return this.reportStage === 'FINAL';
  }

  get canCompleteAudit(): boolean {
    return this.openObservationsCount === 0 && this.isReportFinalized && this.scoreSettled;
  }

  get hasScore(): boolean {
    return this.audit?.score !== null && this.audit?.score !== undefined;
  }

  /** A statutory checklist sets its own score on submission and may have none (nothing scored); closing does not wait for one. */
  get scoreSettled(): boolean {
    return this.hasScore || this.statutoryInUse;
  }

  private get evidenceAccessHint(): string {
    return this.evidenceRefused ? ' Supporting task evidence for this client is not shared with your login; ask your audit manager if you need it.' : '';
  }

  get statusGuardrails(): GuardrailItem[] {
    return [
      {
        label: 'Scope Loaded',
        passed: !!this.audit,
        detail: this.audit ? `Audit ${this.audit.auditCode || this.audit.id}` : 'Audit context is missing',
      },
      {
        label: 'Evidence Readiness',
        passed: this.availableDocumentCount > 0,
        detail: this.availableDocumentCount
          ? `${this.auditDocuments.length} uploaded documents and ${this.evidenceFileCount} additional evidence files`
          : 'No evidence uploaded in this scope.' + this.evidenceAccessHint,
      },
      {
        label: 'Observation Closure',
        passed: this.openObservationsCount === 0,
        detail:
          this.openObservationsCount === 0
            ? 'All observations are resolved/closed'
            : `${this.openObservationsCount} observations still open`,
      },
      {
        label: 'Report Finalization',
        passed: this.isReportFinalized,
        detail: this.isReportFinalized
          ? `Final report available (${this.formatDate(this.reportUpdatedAt)})`
          : 'Finalize report draft in Report Builder',
      },
      {
        label: 'Severity Score',
        passed: this.scoreSettled,
        detail: this.hasScore
          ? `Score ${this.audit?.score}`
          : this.statutoryInUse
            ? 'Not scored: no checkpoint in the statutory checklist carried a score'
            : 'Calculated when the audit is submitted',
      },
    ];
  }

  get nextStatusActions(): StatusAction[] {
    const status = this.statusKey(this.audit?.status);
    if (status === 'PLANNED') {
      const reason = this.actionGuardReason('IN_PROGRESS');
      return [
        {
          label: 'Start Fieldwork',
          status: 'IN_PROGRESS',
          disabled: !!reason,
          reason: reason || undefined,
        },
      ];
    }
    if (status === 'CORRECTION_PENDING' && this.nothingLeftToCorrect)
      return [{ label: 'Continue Fieldwork', status: 'IN_PROGRESS' }];
    if (status === 'SUBMITTED') {
      const reason = this.actionGuardReason('CLOSED');
      return [
        {
          label: 'Close Audit',
          status: 'CLOSED',
          disabled: !!reason,
          reason: reason || undefined,
        },
      ];
    }
    return [];
  }

  get reportStageText(): string {
    if (!this.reportStage) return 'Not Started';
    return this.reportStage === 'FINAL' ? 'Final' : 'Draft';
  }

  get aiDraftConfidence(): number | null {
    if (this.aiDraft?.confidenceScore === null || this.aiDraft?.confidenceScore === undefined) {
      return null;
    }
    const value = Number(this.aiDraft.confidenceScore);
    if (!Number.isFinite(value)) return null;
    return Math.max(0, Math.min(100, Math.round(value)));
  }

  trackAudit(_: number, row: any): string {
    return String(row?.id || '');
  }

  trackEvidence(_: number, row: AuditorDocRow): string {
    return String(row.id);
  }

  trackObservation(_: number, row: any): string {
    return String(row?.id || '');
  }

  openAuditWorkspace(row: any): void {
    if (!row?.id) return;
    this.router.navigate(['/auditor/audits', row.id, 'workspace']);
  }

  refreshCockpit(): void {
    if (!this.auditId) return;
    this.loadCockpit(this.auditId);
  }

  // ── Phase 4: Preliminary Findings ─────────────────────────────
  preliminaryWindowDays = 6;
  preliminaryRemark = '';
  showPreliminaryDialog = false;

  openPreliminaryDialog(): void {
    this.preliminaryWindowDays = 6;
    this.preliminaryRemark = '';
    this.showPreliminaryDialog = true;
  }

  closePreliminaryDialog(): void {
    this.showPreliminaryDialog = false;
  }

  publishPreliminaryFindings(): void {
    if (!this.auditId || this.busy) return;
    const days = Number(this.preliminaryWindowDays) || 6;
    if (days < 1 || days > 30) {
      this.toast.warning('Closure window must be between 1 and 30 days.');
      return;
    }
    this.busy = true;
    this.auditsApi
      .auditorPreliminaryPublish(this.auditId, { windowDays: days, remark: this.preliminaryRemark || undefined })
      .pipe(takeUntil(this.scopeChanged$), takeUntil(this.destroy$), finalize(() => { this.busy = false; this.cdr.markForCheck(); }))
      .subscribe({
        next: (res: any) => {
          const n = Number(res?.ncsPublished ?? 0);
          this.toast.success(n
            ? `Preliminary findings published. ${n} NC(s) sent to vendor with a ${days}-day closure window.`
            : 'Preliminary result published with no open findings. Continue the audit and submit it when complete.');
          this.showPreliminaryDialog = false;
          this.refreshCockpit();
        },
        error: (err) => this.toast.error(err?.error?.message || 'Failed to publish preliminary findings'),
      });
  }

  downloadPreliminaryReport(): void {
    if (!this.auditId) return;
    const url = this.auditsApi.auditorPreliminaryReportUrl(this.auditId);
    this.preview = { url, name: `preliminary-findings-${this.auditId}.pdf` };
    this.cdr.markForCheck();
  }

  // ─── Tab switching ─────────────────────────────
  private requestedTab: string | null = null;

  private applyRequestedTab(): void {
    const wanted = this.requestedTab;
    if (!wanted || !this.workspaceTabs.some(tab => tab.key === wanted)) return;
    this.requestedTab = null;
    this.activeTab = wanted as WorkspaceTabKey;
  }

  /**
   * Opens the workspace on the step the banner recommends, once, after the
   * first load. A tab named in the link, or one the auditor already chose, wins.
   */
  private applyRecommendedTab(): void {
    if (!this.openRecommended || !this.audit || this.loadingDocs || this.loadingChecklist || this.loadingNc || !this.reportStatusLoaded) return;
    this.openRecommended = false;
    const tab = this.currentFocus.tab;
    // The statutory checklist is its own page; Finish Audit lists it with a link.
    const target: WorkspaceTabKey = tab === 'statutory' ? 'submit' : tab;
    if (this.workspaceTabs.some(item => item.key === target)) this.activeTab = target;
  }
  private reportStatusLoaded = false;

  switchTab(tab: typeof this.activeTab): void {
    this.requestedTab = null;
    this.openRecommended = false;
    if (tab === 'statutory') { this.openStatutoryEntry(); return; }
    this.activeTab = tab;
    if (tab === 'info') this.loadAuditInfo();
    if (tab === 'history') this.loadSubmissionHistory();
    if (tab === 'corrected') this.loadNonCompliances();
    if (tab === 'checklist' || (tab === 'findings' && !this.checklistItems.length)) this.loadChecklist();
    if (tab === 'documents') this.loadAuditDocuments();
    this.cdr.markForCheck();
  }

  jumpToTab(tab: WorkspaceTabKey): void {
    this.switchTab(tab);
  }

  loadAuditInfo(): void {
    if (!this.auditId || this.loadingInfo) return;
    this.loadingInfo = true;
    this.auditsApi.auditorGetAuditInfo(this.auditId).pipe(
      takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
      finalize(() => { this.loadingInfo = false; this.cdr.markForCheck(); }),
    ).subscribe({
      next: (data) => { this.auditInfo = data; },
      error: () => this.toast.error('Failed to load audit info'),
    });
  }

  loadSubmissionHistory(): void {
    if (!this.auditId || this.loadingHistory) return;
    this.loadingHistory = true;
    this.auditsApi.auditorGetSubmissionHistory(this.auditId).pipe(
      takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
      finalize(() => { this.loadingHistory = false; this.cdr.markForCheck(); }),
    ).subscribe({
      next: (data: any) => { this.submissionHistory = data?.submissions || []; },
      error: () => this.toast.error('Failed to load submission history'),
    });
  }

  loadNonCompliances(): void {
    if (!this.auditId || this.loadingNc) return;
    this.ncLoaded = false;
    this.loadingNc = true;
    this.auditsApi.auditorGetNonCompliances(this.auditId).pipe(
      takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
      finalize(() => { this.loadingNc = false; this.applyRecommendedTab(); this.cdr.markForCheck(); }),
    ).subscribe({
      next: (res: any) => {
        if (!Array.isArray(res?.items)) return;
        this.nonCompliances = res.items;
        this.ncSummary = res.summary || {};
        this.ncLoaded = true;
        this.applyRequestedTab();
        this.requestedTab = null;
      },
      error: () => this.toast.error('Failed to load non-compliances'),
    });
    // Phase 5 — also load NC overview (counts + recurring) for the banner
    this.auditsApi.auditorGetNcOverview(this.auditId).pipe(
      takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
    ).subscribe({
      next: (res: any) => { this.ncOverview = res || null; this.cdr.markForCheck(); },
      error: () => { /* non-critical */ },
    });
  }

  submitAuditWithRemark(): void {
    if (!this.auditId || this.busy) return;
    if (!this.canSubmitReviewRound) {
      this.toast.warning(this.submitReviewGuardMessage || 'Complete all document reviews before submission.');
      return;
    }
    this.busy = true;
    this.auditsApi.auditorSubmitAuditWithRemark(this.auditId, this.finalRemark || undefined).pipe(
      takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
      finalize(() => { this.busy = false; this.cdr.markForCheck(); }),
    ).subscribe({
      next: (res: any) => {
        if (res.openNonCompliances > 0) {
          this.toast.warning(`Audit submitted with ${res.openNonCompliances} non-compliances pending correction`);
        } else {
          this.toast.success('Audit submitted successfully! Score: ' + (res.score ?? '-'));
        }
        this.finalRemark = '';
        // Sync new score immediately before cockpit refresh
        if (res.score !== undefined) {
          if (this.audit) this.audit.score = res.score;
          if (this.auditInfo) this.auditInfo = { ...this.auditInfo, score: res.score };
        }
        this.refreshCockpit();
      },
      error: (err) => this.toast.error(err?.error?.message || 'Failed to submit audit'),
    });
  }

  async forceCompleteAudit(): Promise<void> {
    if (!this.auditId || this.busy) return;
    const ok = await this.dialog.confirm(
      'Submit exceptional review round',
      'Submit this review round? This does not finalize the report or close the audit. Managed evidence still requires normal review. Legacy document decisions may remain outstanding.',
      { variant: 'danger', confirmText: 'Submit review round' },
    );
    if (!ok) return;
    this.busy = true;
    this.auditsApi.auditorForceCompleteAudit(this.auditId, this.finalRemark || undefined).pipe(
      takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
      finalize(() => { this.busy = false; this.cdr.markForCheck(); }),
    ).subscribe({
      next: (res: any) => {
        this.toast.success('Review round submitted. Report preparation and CRM approval are separate steps.');
        this.finalRemark = '';
        this.refreshCockpit();
      },
      error: (err) => this.toast.error(err?.error?.message || 'Failed to finalize audit'),
    });
  }

  loadUploadLock(): void {
    if (!this.auditId) return;
    this.uploadLockLoading = true;
    this.auditsApi.auditorGetUploadLock(this.auditId).pipe(
      takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
      finalize(() => { this.uploadLockLoading = false; this.cdr.markForCheck(); }),
    ).subscribe({
      next: (res: any) => {
        this.uploadLockFrom = res?.uploadLockFrom ?? '';
        this.uploadLockUntil = res?.uploadLockUntil ?? '';
      },
      error: () => {},
    });
  }

  saveUploadLock(): void {
    if (!this.auditId || this.uploadLockSaving || !this.canReviewDocuments) return;
    if (!this.uploadLockFrom || !this.uploadLockUntil) {
      this.toast.warning('Please set both lock start and end dates.');
      return;
    }
    if (this.uploadLockFrom > this.uploadLockUntil) {
      this.toast.warning('Lock start must be on or before lock end date.');
      return;
    }
    this.uploadLockSaving = true;
    this.auditsApi.auditorSetUploadLock(this.auditId, this.uploadLockFrom, this.uploadLockUntil).pipe(
      takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
      finalize(() => { this.uploadLockSaving = false; this.cdr.markForCheck(); }),
    ).subscribe({
      next: () => this.toast.success('Upload lock window saved.'),
      error: (err) => this.toast.error(err?.error?.message || 'Failed to save lock'),
    });
  }

  clearUploadLock(): void {
    if (!this.auditId || this.uploadLockSaving || !this.canReviewDocuments) return;
    this.uploadLockSaving = true;
    this.auditsApi.auditorSetUploadLock(this.auditId, null, null).pipe(
      takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
      finalize(() => { this.uploadLockSaving = false; this.cdr.markForCheck(); }),
    ).subscribe({
      next: () => {
        this.uploadLockFrom = '';
        this.uploadLockUntil = '';
        this.toast.success('Upload lock cleared.');
      },
      error: (err) => this.toast.error(err?.error?.message || 'Failed to clear lock'),
    });
  }

  goBack(): void {
    const query = this.route.snapshot.queryParamMap;
    this.router.navigate(['/auditor/audits'], {queryParams: {
      recordScope: query.get('recordScope') === 'TEST' ? 'TEST' : null,
      fromAuditId: this.auditId || null,
      clientId: query.get('returnClientId') || this.audit?.clientId || null,
      branchId: query.get('returnBranchId') || this.audit?.branchId || null,
      contractorUserId: query.get('returnContractorUserId') || null,
      periodCode: query.get('returnPeriodCode') || null,
      auditType: query.get('returnAuditType') || null,
      status: query.get('returnStatus') || null,
      search: query.get('returnSearch') || null,
    }});
  }

  openStatutoryEntry(): void {
    this.router.navigate(['/auditor/entry'], {queryParams: {auditId: this.auditId}});
  }

  openReportBuilder(): void {
    if (!this.auditId) return;
    this.router.navigate(['/auditor/reports', this.auditId, 'builder']);
  }

  updateAuditStatus(nextStatus: string): void {
    if (!this.auditId || !nextStatus || this.busy) return;
    const reason = this.actionGuardReason(nextStatus);
    if (reason) {
      this.toast.warning(reason);
      return;
    }

    this.busy = true;
    this.auditsApi
      .auditorUpdateStatus(this.auditId, nextStatus, this.statusNote || undefined)
      .pipe(
        takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
        finalize(() => {
          this.busy = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: () => {
          this.toast.success(`Audit status moved to ${nextStatus}`);
          this.loadUploadLock();
          this.statusNote = '';
          this.refreshCockpit();
        },
        error: (err) => this.toast.error(err?.error?.message || 'Failed to update audit status'),
      });
  }

  calculateScore(): void {
    if (!this.auditId || this.busy || ['COMPLETED','CLOSED','CANCELLED'].includes(this.statusKey(this.audit?.status))) return;
    this.busy = true;
    this.auditsApi
      .auditorCalculateScore(this.auditId)
      .pipe(
        takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
        finalize(() => {
          this.busy = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (res: any) => {
          const newScore = Number(res?.score ?? 0);
          if (this.audit) {
            this.audit.score = newScore;
          }
          if (this.auditInfo) {
            this.auditInfo = { ...this.auditInfo, score: newScore };
          }
          this.toast.success(`Score calculated: ${res?.score ?? '-'}`);
        },
        error: (err) => this.toast.error(err?.error?.message || 'Failed to calculate score'),
      });
  }

  submitObservation(): void {
    if (!this.canSubmitObservation || this.busy || !this.auditId) return;
    if (this.editingObservationId) return this.saveObservationEdit();
    this.busy = true;
    const saved = {
      elaboration: this.observationForm.elaboration.trim(),
      risk: this.observationForm.risk,
      clause: this.observationForm.clause.trim(),
      recommendation: this.observationForm.recommendation.trim(),
    };
    this.observationsApi
      .create({
        auditId: this.auditId,
        categoryId: this.observationForm.categoryId || undefined,
        checklistItemId: this.findingPoint ? this.findingPointId : undefined,
        observation: this.observationForm.observation.trim(),
        consequences: this.observationForm.consequences.trim() || undefined,
        complianceRequirements: this.observationForm.complianceRequirements.trim() || undefined,
        elaboration: this.observationForm.elaboration.trim() || undefined,
        clause: this.observationForm.clause.trim() || undefined,
        recommendation: this.observationForm.recommendation.trim() || undefined,
        risk: this.observationForm.risk,
      })
      .pipe(
        takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
        finalize(() => {
          this.busy = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: () => {
          this.toast.success('Observation added');
          this.recordCopilotObservation(saved);
          this.findingPointId = '';
          this.observationForm = {
            categoryId: '',
            observation: '',
            consequences: '',
            complianceRequirements: '',
            elaboration: '',
            clause: '',
            recommendation: '',
            risk: 'MEDIUM',
          };
          this.aiDraft = null;
          this.loadObservations();
        },
        error: (err) => this.toast.error(err?.error?.message || 'Failed to add observation'),
      });
  }

  generateAiDraft(): void {
    if (!this.canGenerateAiDraft || this.busy || this.aiDrafting || !this.auditId || !this.audit?.clientId) {
      return;
    }

    this.aiDrafting = true;
    this.aiApi
      .generateAuditObservation({
        auditId: this.auditId,
        clientId: String(this.audit.clientId),
        branchId: this.audit.branchId ? String(this.audit.branchId) : undefined,
        findingDescription: this.observationForm.observation.trim(),
        applicableState: this.audit?.branch?.stateCode || undefined,
      })
      .pipe(
        takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
        finalize(() => {
          this.aiDrafting = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (draft) => {
          this.aiDraft = draft;
          this.applyAiDraftToForm(draft);
          if (draft.aiModel) this.toast.success('AI draft applied to the observation form');
          else this.toast.info('No AI analysis was available. A starting template was placed in the form: add the clause, consequences and recommendation yourself.');
        },
        error: (err) => {
          this.toast.error(err?.error?.message || 'Failed to generate AI draft');
        },
      });
  }

  evidenceReturn(row: AuditorDocRow): EvidenceReturn | null {
    return this.evidenceReturns[String(row.id)] || null;
  }

  evidenceReturnLabel(row: AuditorDocRow): string {
    const r = this.evidenceReturn(row);
    if (!r) return '';
    const who = r.targetRole === 'BRANCH' ? 'branch' : r.targetRole === 'CLIENT' ? 'client' : 'contractor';
    return r.status === 'SUBMITTED' ? `Corrected file sent by the ${who}` : `Returned to the ${who} for re-upload`;
  }

  /** Return a supporting file to whoever owns it (contractor, branch or client) for a corrected upload. */
  async returnEvidence(row: AuditorDocRow): Promise<void> {
    const taskId = row.task?.id;
    if (!taskId || !this.canReviewDocuments || this.returningEvidenceId || this.evidenceReturn(row)) return;
    const owner = row.task?.assignedToUserId ? 'the contractor' : row.task?.branchId ? 'the branch' : 'the client';
    const res = await this.dialog.prompt('Return for re-upload', `Tell ${owner} what to correct in ${row.fileName}.`, {
      placeholder: 'What needs to be corrected (at least 5 characters)',
      confirmText: 'Return',
    });
    if (!res.confirmed) return;
    const remarks = (res.value || '').trim();
    if (remarks.length < 5) {
      this.toast.warning('Add at least 5 characters saying what to correct.');
      return;
    }
    this.returningEvidenceId = row.id;
    this.cdr.markForCheck();
    this.auditApi
      .createReuploadRequests(taskId, [{ docId: row.id, remarks }])
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.returningEvidenceId = null;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: () => {
          this.toast.success(`Returned to ${owner} for re-upload.`);
          this.loadEvidenceReturns();
        },
        error: (err) => this.toast.error(describeApiError(err, 'Could not return the file. Please try again.')),
      });
  }

  /** The corrected file of a resubmitted return, opened with the sign-in. */
  openCorrectedFile(row: AuditorDocRow): void {
    const upload = this.evidenceReturn(row)?.latestUpload;
    if (!upload?.filePath) return;
    this.openEvidenceFile(this.getDownloadUrl({ filePath: upload.filePath } as AuditorDocRow), upload.fileName);
  }

  /** Accept the corrected file (closes the request) or send it back with remarks (opens a new one). */
  async decideCorrectedFile(row: AuditorDocRow, accept: boolean): Promise<void> {
    const req = this.evidenceReturn(row);
    if (!req || req.status !== 'SUBMITTED' || !this.canReviewDocuments || this.returningEvidenceId) return;
    let remarks = '';
    if (!accept) {
      const res = await this.dialog.prompt('Send back for re-upload', `Say what is still wrong in ${row.fileName}.`, {
        placeholder: 'What still needs to be corrected (at least 5 characters)',
        confirmText: 'Send back',
      });
      if (!res.confirmed) return;
      remarks = (res.value || '').trim();
      if (remarks.length < 5) {
        this.toast.warning('Add at least 5 characters saying what to correct.');
        return;
      }
    }
    this.returningEvidenceId = row.id;
    this.cdr.markForCheck();
    (accept ? this.auditApi.approveReuploadRequest(req.id) : this.auditApi.rejectReuploadRequest(req.id, remarks))
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.returningEvidenceId = null;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: () => {
          this.toast.success(accept ? 'Corrected file accepted.' : 'Sent back for another re-upload.');
          this.loadEvidence();
        },
        error: (err) => this.toast.error(describeApiError(err, 'Could not save your decision. Please try again.')),
      });
  }

  private loadEvidenceReturns(): void {
    if (!this.audit?.clientId) return;
    this.auditApi
      .listReuploadRequests({ status: 'ACTIVE', clientId: String(this.audit.clientId) })
      .pipe(takeUntil(this.scopeChanged$), takeUntil(this.destroy$), catchError(() => of({ data: [] })))
      .subscribe((res) => {
        const map: Record<string, EvidenceReturn> = {};
        for (const r of (res?.data || []) as any[]) {
          if (r.documentType === 'COMPLIANCE_EVIDENCE') {
            map[String(r.documentId)] = { id: r.id, status: r.status, targetRole: r.targetRole, latestUpload: r.latestUpload || null };
          }
        }
        this.evidenceReturns = map;
        this.cdr.markForCheck();
      });
  }

  evidenceStatus(row: AuditorDocRow): string {
    return this.statusKey(row?.task?.status || 'PENDING_REVIEW');
  }

  riskClass(risk: string | null | undefined): string {
    const key = this.statusKey(risk);
    if (key === 'CRITICAL') return 'badge badge--bad';
    if (key === 'HIGH') return 'badge badge--warn';
    if (key === 'MEDIUM') return 'badge badge--info';
    return 'badge badge--muted';
  }

  statusClass(status: string | null | undefined): string {
    const key = this.statusKey(status);
    if (['COMPLETED', 'CLOSED', 'RESOLVED', 'COMPLIED', 'APPROVED', 'ACCEPTED', 'SUBMITTED'].includes(key)) {
      return 'badge badge--good';
    }
    if (['IN_PROGRESS', 'ACKNOWLEDGED', 'REVERIFICATION_PENDING'].includes(key)) {
      return 'badge badge--info';
    }
    if (['REJECTED', 'CANCELLED', 'NON_COMPLIED'].includes(key)) {
      return 'badge badge--bad';
    }
    if (key === 'NOT_APPLICABLE') return 'badge badge--muted';
    return 'badge badge--warn';
  }

  formatLabel(value: string | null | undefined): string {
    const key = this.statusKey(value);
    if (!key) return '-';
    return key
      .toLowerCase()
      .split('_')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }

  formatDate(input?: string | Date | null): string {
    if (!input) return '-';
    const d = input instanceof Date ? input : new Date(input);
    if (Number.isNaN(d.getTime())) return '-';
    return d.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  }

  getDownloadUrl(doc: AuditorDocRow): string {
    return `${environment.apiBaseUrl}/api/v1/files/download?p=${encodeURIComponent(doc.filePath)}`;
  }

  openEvidenceFile(url: string, fileName?: string | null, mode: 'open' | 'download' = 'open'): void {
    if (mode === 'open') {
      this.preview = { url, name: fileName || 'Audit document' };
      this.cdr.markForCheck();
      return;
    }
    this.protectedFiles.download(url, fileName || null).pipe(takeUntil(this.scopeChanged$), takeUntil(this.destroy$)).subscribe({
      error: () => this.toast.error('Unable to download file.'),
    });
  }

  // ─── Document Review Methods (AuditXpert) ──────
  get compliedCount(): number {
    return this.auditDocuments.filter((d) => d.status === 'APPROVED').length;
  }

  get filteredContractorDocuments(): any[] {
    return this.documentGroup === 'CONTRACTOR' ? this.visibleDocuments : [];
  }

  get nonCompliedCount(): number {
    return this.auditDocuments.filter((d) => d.status === 'REJECTED').length;
  }

  get pendingReviewCount(): number {
    return this.auditDocuments.filter(
      (d) => !['APPROVED', 'REJECTED', 'NOT_APPLICABLE'].includes(d.status),
    ).length;
  }

  /** In correction, yet no finding or checkpoint is waiting on anyone. */
  get nothingLeftToCorrect(): boolean {
    return (
      this.ncLoaded && !this.loadingNc &&
      !this.loadingDocs && !this.documentsError && !this.loadingChecklist && !this.checklistError &&
      this.unresolvedCorrectionCount === 0 &&
      !this.checklistItems.some((item) => item.status === 'NON_COMPLIED')
    );
  }

  get unresolvedCorrectionCount(): number {
    return this.nonCompliances.filter(
      (nc) => !['ACCEPTED', 'CLOSED'].includes(this.statusKey(nc.status)),
    ).length;
  }

  get correctedPendingReviewCount(): number {
    return this.nonCompliances.filter((nc) =>
      ['REUPLOADED', 'REVERIFICATION_PENDING'].includes(this.statusKey(nc.status)),
    ).length;
  }

  get canSubmitReviewRound(): boolean {
    return !this.loadingDocs && !this.documentsError && !this.loadingChecklist && !this.checklistError && !this.checklistNotStarted && !this.checklistOutstanding && !this.checklistItems.some(item => item.automatedRemarks && !item.automationReviewed) && this.pendingReviewCount === 0 && this.unresolvedCorrectionCount === 0 && !this.statutoryLoading && !this.statutoryError && this.statutoryPendingCount === 0;
  }

  /**
   * Everything still standing between this audit and submission, each with the
   * tab that clears it. Built from the same conditions as canSubmitReviewRound,
   * so "Blocked" always comes with the reasons.
   */
  get submitBlockers(): Array<{ text: string; tab: WorkspaceTabKey; button: string }> {
    const out: Array<{ text: string; tab: WorkspaceTabKey; button: string }> = [];
    const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
    if (this.checklistError) {
      out.push({ text: 'The audit checklist could not be loaded.', tab: 'checklist', button: 'Open checklist' });
    } else if (!this.loadingChecklist) {
      const pending = this.checklistOutstanding;
      if (this.checklistNotStarted)
        out.push({ text: 'The audit checklist has not been started.', tab: 'checklist', button: 'Open checklist' });
      else if (pending > 0)
        out.push({ text: `${n(pending, 'checklist point still needs', 'checklist points still need')} a decision.`, tab: 'checklist', button: 'Open checklist' });
      const unchecked = this.checklistItems.filter(item => item.automatedRemarks && !item.automationReviewed).length;
      if (unchecked > 0)
        out.push({ text: `${n(unchecked, 'generated suggestion needs', 'generated suggestions need')} your cross-check.`, tab: 'checklist', button: 'Open checklist' });
    }
    if (this.documentsError) {
      out.push({ text: 'The audit documents could not be loaded.', tab: 'documents', button: 'Open uploaded records' });
    } else if (!this.loadingDocs && this.pendingReviewCount > 0) {
      out.push({ text: `${n(this.pendingReviewCount, 'uploaded document still needs', 'uploaded documents still need')} your decision.`, tab: 'documents', button: 'Open uploaded records' });
    }
    if (this.statutoryError)
      out.push({ text: 'The statutory checklist could not be loaded. Use Refresh, or open it to check.', tab: 'statutory', button: 'Open statutory checklist' });
    else if (this.statutoryPendingCount > 0)
      out.push({ text: `${n(this.statutoryPendingCount, 'statutory checklist point still needs', 'statutory checklist points still need')} a saved decision.`, tab: 'statutory', button: 'Open statutory checklist' });
    const corrected = this.correctedPendingReviewCount;
    const waiting = this.unresolvedCorrectionCount - corrected;
    if (corrected > 0)
      out.push({ text: `${n(corrected, 'corrected upload is', 'corrected uploads are')} waiting for you to verify.`, tab: 'corrected', button: 'Open corrections' });
    if (waiting > 0)
      out.push({ text: `${n(waiting, 'rejected item is', 'rejected items are')} still with the client or contractor for correction.`, tab: 'corrected', button: 'View corrections' });
    return out;
  }

  get submitReviewGuardMessage(): string | null {
    if (this.loadingChecklist || this.checklistError) return 'Load the audit checklist successfully before submitting.';
    if (this.checklistNotStarted || this.checklistOutstanding) return this.statutoryInUse ? 'Review the evidence attached in Evidence & site inspection before submitting.' : 'Complete every audit checkpoint before submitting.';
    if (this.checklistItems.some(item => item.automatedRemarks && !item.automationReviewed)) return 'Cross-check and save all generated checklist remarks before submitting.';
    if (this.loadingDocs || this.documentsError) return 'Load the audit documents successfully before submitting.';
    if (this.pendingReviewCount > 0) {
      return `${this.pendingReviewCount} uploaded document(s) still need an auditor decision.`;
    }
    if (this.correctedPendingReviewCount > 0) {
      return `${this.correctedPendingReviewCount} corrected submission(s) still need reverification.`;
    }
    if (this.unresolvedCorrectionCount > 0) {
      return `${this.unresolvedCorrectionCount} rejection item(s) are still awaiting stakeholder correction.`;
    }
    if (this.statutoryLoading || this.statutoryError) return 'Load the statutory checklist successfully before submitting.';
    if (this.statutoryPendingCount > 0) return `${this.statutoryPendingCount} statutory checklist point(s) still need a saved decision.`;
    return null;
  }

  get docCompliancePercent(): number {
    const total = this.auditDocuments.length;
    if (!total) return 0;
    return Math.round((this.compliedCount / total) * 100);
  }

  getDocDownloadUrl(doc: any): string {
    return `${environment.apiBaseUrl}/api/v1/files/download?p=${encodeURIComponent(doc.filePath)}`;
  }

  getCorrectedFileUrl(nc: any): string | null {
    const filePath = nc?.correctedFilePath;
    if (!filePath) return null;
    return `${environment.apiBaseUrl}/api/v1/files/download?p=${encodeURIComponent(filePath)}`;
  }



  get canReviewDocuments(): boolean {
    return ['PLANNED', 'IN_PROGRESS', 'CORRECTION_PENDING', 'REVERIFICATION_PENDING'].includes(this.statusKey(this.audit?.status));
  }

  suggestedRemarks(doc: any): string {
    return (doc.payrollCheck?.findings || []).map((finding: any) =>
      [finding.employeeCode, finding.field, finding.remark,
        finding.expected != null ? 'Expected: ' + finding.expected : '',
        finding.submitted != null ? 'Uploaded: ' + finding.submitted : ''].filter(Boolean).join(' · '),
    ).join('; ');
  }

  useSuggestedRemarks(doc: any): void {
    const suggestion = this.suggestedRemarks(doc);
    if (!suggestion || !this.canReviewDocuments) return;
    const current = this.docRemarks[doc.id] || '';
    this.docRemarks[doc.id] = current ? `${current}\n${suggestion}` : suggestion;
  }

  reconcileDocument(doc: any): void {
    if (!this.auditId || this.reviewingDocId) return;
    this.reviewingDocId = doc.id;
    this.auditsApi
      .auditorReconcileDocument(this.auditId, doc.id)
      .pipe(
        takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
        finalize(() => {
          this.reviewingDocId = null;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (result) => {
          doc.payrollCheck = result;
          this.automationVerified[doc.id] = false;
          this.toast.success('Payroll comparison completed: ' + result.status);
        },
        error: (err) => this.toast.error(err?.error?.message || 'Document comparison failed'),
      });
  }

  get canReverseDocumentApproval(): boolean {
    const editable = this.canReviewDocuments || (this.statusKey(this.audit?.status) === 'SUBMITTED' && this.reportStatus === 'DRAFT');
    return editable && !this.reportHeld && (!this.reportStatus || this.reportStatus === 'DRAFT');
  }

  async reverseDocumentApproval(doc: any): Promise<void> {
    if (!this.auditId || this.reviewingDocId || !this.canReverseDocumentApproval || doc.status !== 'APPROVED' || !doc.reviewId) return;
    const auditId = this.auditId;
    const reviewId = doc.reviewId;
    const result = await this.dialog.prompt('Reverse document approval',
      'This returns the document for correction. The original approval remains in the review history. Enter the reason for changing your decision.',
      { placeholder: 'Reason for reversal', confirmText: 'Reverse approval' });
    if (!result.confirmed || this.auditId !== auditId || doc.reviewId !== reviewId || this.reviewingDocId || !this.canReverseDocumentApproval) return;
    const reason = (result.value || '').trim();
    if (reason.length < 5 || reason.length > 2000) { this.toast.warning('Enter a reason of 5 to 2000 characters'); return; }
    this.reviewingDocId = doc.id;
    this.auditsApi.auditorReverseDocumentApproval(auditId, doc.id, doc.sourceTable || 'contractor_documents', reviewId, reason)
      .pipe(takeUntil(this.scopeChanged$), takeUntil(this.destroy$), finalize(() => {
        this.reviewingDocId = null;
        this.cdr.markForCheck();
      })).subscribe({
        next: () => {
          this.toast.success('Approval reversed. The document is awaiting correction.');
          this.refreshCockpit();
          this.loadAuditDocuments();
          this.loadNonCompliances();
          this.loadChecklist();
        },
        error: err => this.toast.error(err?.error?.message || 'Could not reverse approval'),
      });
  }

  reviewDocument(doc: any, decision: 'COMPLIED' | 'NON_COMPLIED'): void {
    if (!this.auditId || this.reviewingDocId || !this.canReviewDocuments) return;
    if (doc.payrollCheck && !this.automationVerified[doc.id]) {
      this.toast.warning('Cross-check the automated findings against the document before saving your decision.');
      return;
    }
    const remarks = (this.docRemarks[doc.id] || '').trim();
    if (decision === 'NON_COMPLIED' && remarks.length < 5) {
      this.toast.warning('Add at least 5 characters in remarks before rejecting a document.');
      return;
    }
    this.reviewingDocId = doc.id;
    const sourceTable = doc.sourceTable || 'contractor_documents';

    this.auditsApi
      .auditorReviewDocument(this.auditId, doc.id, decision, remarks, sourceTable)
      .pipe(
        takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
        finalize(() => {
          this.reviewingDocId = null;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: () => {
          this.toast.success(
            decision === 'COMPLIED'
              ? 'Document approved'
              : 'Document rejected. Stakeholder can upload a corrected file for reverification.',
          );
          this.loadAuditDocuments();
          this.loadNonCompliances();
          this.loadChecklist();
          this.loadObservations();
        },
        error: (err) =>
          this.toast.error(err?.error?.message || 'Failed to review document'),
      });
  }

  reviewCorrectedDocument(nc: any, decision: 'COMPLIED' | 'NON_COMPLIED'): void {
    if (this.busy) return;
    const remarks = (this.correctedRemarks[nc.id] || '').trim();
    if (decision === 'NON_COMPLIED' && remarks.length < 5) {
      this.toast.warning('Add at least 5 characters in remarks before rejecting a corrected document.');
      return;
    }

    this.busy = true;
    this.auditsApi
      .auditorReviewCorrectedDoc(String(nc.id), decision, remarks || undefined)
      .pipe(
        takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
        finalize(() => {
          this.busy = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (result) => {
          this.toast.success(
            decision === 'COMPLIED'
              ? 'Corrected document approved'
              : 'Corrected document rejected with remarks',
          );
          for (const warning of result?.warnings || []) this.toast.warning(warning);
          delete this.correctedRemarks[nc.id];
          this.loadAuditDocuments();
          this.loadNonCompliances();
          this.refreshCockpit();
        },
        error: (err) =>
          this.toast.error(err?.error?.message || 'Failed to review corrected document'),
      });
  }

  submitAudit(): void {
    if (!this.auditId || this.busy) return;
    this.busy = true;
    this.auditsApi
      .auditorSubmitAudit(this.auditId)
      .pipe(
        takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
        finalize(() => {
          this.busy = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (res: any) => {
          this.toast.success(
            `Audit submitted! Score: ${res?.score ?? '-'}/100`,
          );
          this.refreshCockpit();
        },
        error: (err) =>
          this.toast.error(err?.error?.message || 'Failed to submit audit'),
      });
  }

  get canStartReportRevision(): boolean {
    if (this.reportHeld) return false;
    const status = this.statusKey(this.audit?.status);
    return ['COMPLETED', 'CLOSED'].includes(status) ||
      (this.reportStatus === 'PUBLISHED' &&
        ['IN_PROGRESS', 'SUBMITTED', 'CORRECTION_PENDING', 'REVERIFICATION_PENDING'].includes(status));
  }

  async reopenForReaudit(): Promise<void> {
    if (!this.auditId || this.busy || !this.canStartReportRevision) return;
    const result = await this.dialog.prompt('Reopen audit', 'Explain the corrections required. The last published report remains available while a new draft is reviewed.', { placeholder: 'Reason for reopening', confirmText: 'Reopen audit' });
    if (!result.confirmed) return;
    const reason = (result.value || '').trim();
    if (reason.length < 5) { this.toast.error('Enter a reason of at least 5 characters'); return; }
    this.busy = true;
    this.auditsApi
      .auditorReopenAudit(this.auditId, reason)
      .pipe(
        takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
        finalize(() => {
          this.busy = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: () => {
          this.toast.success('Audit reopened for re-audit');
          this.loadUploadLock();
          this.refreshCockpit();
        },
        error: (err) =>
          this.toast.error(err?.error?.message || 'Failed to reopen audit'),
      });
  }

  // ─── Checklist Methods ─────────────────────────
  loadChecklist(): void {
    if (!this.auditId) return;
    this.loadingChecklist = true;
    this.checklistError = '';
    this.auditsApi.auditorGetChecklist(this.auditId)
      .pipe(
        takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
        finalize(() => { this.loadingChecklist = false; this.applyRecommendedTab(); this.cdr.markForCheck(); }),
      )
      .subscribe({
        next: (res: any) => {
          const previousItems = this.checklistItems;
          this.checklistItems = res?.items || [];
          this.checklistSummary = res?.summary || {};
          this.checklistTemplate = res?.template || [];
          for (const item of this.checklistItems) {
            this.checklistRemarks[item.id] ??= item.remarks || '';
            this.checklistDecisions[item.id] ??= item.status || 'PENDING';
            const previous = previousItems.find(old => old.id === item.id);
            if (previous && previous.automatedRemarks !== item.automatedRemarks) this.checklistVerified[item.id] = false;
            this.checklistVerified[item.id] ??= !!item.automationReviewed;
          }

        },
        error: () => { this.checklistItems = []; this.checklistError = 'Checklist could not be loaded. Retry before submitting.'; },
      });
  }

  generateChecklist(): void {
    if (!this.auditId || !this.canReviewDocuments) return;
    this.loadingChecklist = true;
    this.auditsApi.auditorGenerateChecklist(this.auditId)
      .pipe(
        takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
        finalize(() => { this.loadingChecklist = false; this.cdr.markForCheck(); }),
      )
      .subscribe({
        next: (res: any) => {
          this.toast.success(`Generated ${res?.created || 0} checklist items`);
          this.loadChecklist();
        },
        error: (err) => this.toast.error(err?.error?.message || 'Failed to generate checklist'),
      });
  }

  addChecklistItem(): void {
    if (!this.auditId || !this.canReviewDocuments || !this.newChecklistLabel.trim()) return;
    this.addingChecklistItem = true;
    this.auditsApi.auditorAddChecklistItem(this.auditId, { itemLabel: this.newChecklistLabel.trim() })
      .pipe(
        takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
        finalize(() => { this.addingChecklistItem = false; this.cdr.markForCheck(); }),
      )
      .subscribe({
        next: () => {
          this.newChecklistLabel = '';
          this.loadChecklist();
        },
        error: (err) => this.toast.error(err?.error?.message || 'Failed to add item'),
      });
  }

  saveChecklistItem(item: any): void {
    if (!this.auditId || !this.canReviewDocuments || this.checklistSavingId) return;
    const status = this.checklistDecisions[item.id] || item.status;
    const remarks = (this.checklistRemarks[item.id] || '').trim();
    if (['NON_COMPLIED', 'NOT_APPLICABLE'].includes(status) && remarks.length < 5) {
      this.toast.warning('Write a reason for non-compliance or non-applicability.'); return;
    }
    if (item.automatedRemarks && ['COMPLIED', 'NON_COMPLIED', 'NOT_APPLICABLE'].includes(status) && !this.checklistVerified[item.id]) {
      this.toast.warning('Review and confirm the generated remarks first.'); return;
    }
    this.checklistSavingId = item.id;
    this.auditsApi.auditorUpdateChecklistItem(this.auditId, item.id, {
      status, remarks, automationReviewed: !!this.checklistVerified[item.id],
    }).pipe(takeUntil(this.scopeChanged$), takeUntil(this.destroy$), finalize(() => { this.checklistSavingId = ''; this.cdr.markForCheck(); })).subscribe({
      next: () => {
        delete this.checklistRemarks[item.id]; delete this.checklistDecisions[item.id]; delete this.checklistVerified[item.id];
        this.toast.success('Checklist decision and remarks saved'); this.loadChecklist();
      },
      error: err => this.toast.error(err?.error?.message || 'Checklist could not be saved. Your draft has been kept.'),
    });
  }

  useChecklistSuggestion(item: any): void {
    if (!this.canReviewDocuments || !item.automatedRemarks) return;
    const draft = this.checklistRemarks[item.id] || '';
    this.checklistRemarks[item.id] = draft ? `${draft}\n${item.automatedRemarks}` : item.automatedRemarks;
  }

  deleteChecklistItem(item: any): void {
    if (!this.auditId) return;
    this.auditsApi.auditorDeleteChecklistItem(this.auditId, item.id)
      .pipe(takeUntil(this.scopeChanged$), takeUntil(this.destroy$))
      .subscribe({
        next: () => { this.loadChecklist(); },
        error: (err) => this.toast.error(err?.error?.message || 'Failed to delete'),
      });
  }

  loadAuditDocuments(): void {
    if (!this.auditId) return;
    this.loadingDocs = true;
    this.documentsError = '';
    this.auditsApi
      .auditorListAuditDocuments(this.auditId)
      .pipe(
        takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
        finalize(() => {
          this.loadingDocs = false;
          this.applyRecommendedTab();
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (res: any) => {
          this.branchDocuments = res?.branchDocuments || [];
          this.contractorDocuments = res?.contractorDocuments || [];
          // Combined list for scoring counts
          this.auditDocuments = [...this.branchDocuments, ...this.contractorDocuments];
          for (const doc of this.auditDocuments) {
            if (this.docRemarks[doc.id] === undefined || ['APPROVED', 'REJECTED'].includes(doc.status)) {
              this.docRemarks[doc.id] = doc.reviewNotes || '';
            }
          }
          // Complete default scope selection once contractor documents arrive
          // (avoids blank list on multi-contractor audits before manual click).
          if (this.documentGroup === 'CONTRACTOR' && !this.documentContractorFilter && this.audit?.branchId) {
            this.changeDocumentFilters('branch');
          }
        },
        error: () => {
          this.branchDocuments = [];
          this.contractorDocuments = [];
          this.auditDocuments = [];
          this.documentsError = 'Documents could not be loaded. Retry before reviewing or submitting.';
        },
      });
  }

  private initializeForAudit(auditId: string | null): void {
    this.scopeChanged$.next();
    this.preview = null;
    this.busy = false;
    this.auditDocuments = [];
    this.documentGroup = '';
    this.contractorDocBranchFilter = '';
    this.documentContractorFilter = '';
    this.documentTypeFilter = '';
    this.documentStatusFilter = '';
    this.documentFileFilter = '';
    this.documentSearch = '';
    this.evidenceSearch = '';
    this.reportStatus = null;
    this.reportHeld = false;
    this.auditId = auditId;
    this.audit = null;
    this.assignedAudits = [];
    this.evidenceRows = [];
    this.evidenceRefused = false;
    this.observations = [];
    this.ncLoaded = false;
    this.nonCompliances = [];
    this.ncSummary = {};
    this.auditInfo = null;
    this.submissionHistory = [];
    this.reportStage = null;
    this.reportUpdatedAt = null;
    this.aiDraft = null;
    this.checklistItems = []; this.checklistSummary = {}; this.checklistTemplate = []; this.findingPointId = ''; this.editingObservationId = '';
    this.checklistRemarks = {}; this.checklistDecisions = {}; this.checklistVerified = {}; this.checklistError = '';
    this.docRemarks = {};
    this.correctedRemarks = {};
    this.automationVerified = {};
    this.branchDocuments = [];
    this.contractorDocuments = [];
    this.documentsError = '';
    this.activeTab = 'checklist';
    this.statutoryEntry = null;
    this.applyAuditMode();
    this.statutoryLoading = false;
    this.statutoryError = false;
    this.reportStatusLoaded = false;
    this.openRecommended = !!auditId && !this.requestedTab;
    this.uploadLockFrom = '';
    this.uploadLockUntil = '';
    this.loading = true;

    this.loadCategories();

    if (!auditId) {
      this.loadAuditSelector();
      return;
    }
    this.loadCockpit(auditId);
    this.loadUploadLock();
  }

  private loadAuditSelector(): void {
    this.auditsApi
      .auditorListAudits({ pageSize: 50 })
      .pipe(
        takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
        finalize(() => {
          this.loading = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (res: any) => {
          this.assignedAudits = Array.isArray(res) ? res : (res?.data || []);
        },
        error: (err) => {
          this.assignedAudits = [];
          this.toast.error(err?.error?.message || 'Failed to load assigned audits');
        },
      });
  }

  private loadCockpit(auditId: string): void {
    this.loadingAudit = true;
    this.auditsApi
      .auditorGetAudit(auditId)
      .pipe(
        takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
        finalize(() => {
          this.loadingAudit = false;
          this.loading = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (audit) => {
          this.audit = audit || null;
          // An assigned audit already establishes its exact document scope.
          // Legacy audits without a branch still require an explicit choice.
          if (!this.documentGroup && this.audit?.branchId) {
            this.documentGroup = this.audit.auditType === 'CONTRACTOR' ? 'CONTRACTOR' : 'BRANCH';
            this.changeDocumentFilters('group');
          }
          this.loadReportStatus();
          this.loadStatutoryEntry();
          this.loadEvidence();
          this.loadObservations();
          this.loadAuditDocuments();
          this.loadNonCompliances();
          this.loadChecklist();
          this.loadAuditInfo();
          this.loadSubmissionHistory();
        },
        error: (err) => {
          this.audit = null;
          this.toast.error(err?.error?.message || 'Failed to load audit details');
        },
      });
  }

  private loadEvidence(): void {
    if (!this.audit) return;
    this.evidenceRefused = false;
    this.loadingEvidence = true;
    this.loadEvidenceReturns();
    const filters: {
      clientId: string;
      month?: string;
      year?: string;
    } = {
      clientId: String(this.audit.clientId),
    };

    const monthlyPeriod = this.parseMonthlyPeriod(this.audit.periodCode);
    if (monthlyPeriod) {
      filters['month'] = String(monthlyPeriod.month);
      filters['year'] = String(monthlyPeriod.year);
    } else {
      const year = Number(this.audit.periodYear || /^(\d{4})/.exec(String(this.audit.periodCode || ''))?.[1]);
      if (year) filters.year = String(year);
    }

    this.auditApi
      .listDocs(filters)
      .pipe(
        takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
        finalize(() => {
          this.loadingEvidence = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (res) => {
          const docs = res?.data || [];
          this.evidenceRows = docs.filter((d) => {
            const taskClientId = d.task?.clientId || d.task?.client_id;
            if (String(taskClientId || '') !== String(this.audit?.clientId)) {
              return false;
            }
            if (this.audit?.branchId) {
              const taskBranchId = d.task?.branchId || d.task?.branch_id;
              if (String(taskBranchId || '') !== String(this.audit.branchId)) {
                return false;
              }
            }
            return true;
          });
        },
        error: (err) => {
          this.evidenceRows = [];
          this.evidenceRefused = err?.status === 403;
          // Refused (403) means this auditor holds the audit only, not the client: there is no extra evidence to show, so say so quietly in the page instead of a toast.
          if (err?.status !== 403) this.toast.error('Supporting evidence could not be loaded. Use Refresh to try again.');
        },
      });
  }

  private loadObservations(): void {
    if (!this.auditId) return;
    this.loadingObservations = true;
    this.observationsApi
      .list(this.auditId)
      .pipe(
        takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
        finalize(() => {
          this.loadingObservations = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (rows: any) => {
          this.observations = Array.isArray(rows) ? rows : [];
        },
        error: () => {
          this.observations = [];
        },
      });
  }

  private loadCategories(): void {
    if (this.categories.length) return;
    this.observationsApi
      .listCategories()
      .pipe(takeUntil(this.scopeChanged$), takeUntil(this.destroy$))
      .subscribe({
        next: (rows: any) => {
          this.categories = Array.isArray(rows) ? rows : [];
          this.cdr.markForCheck();
        },
        error: () => {
          this.categories = [];
        },
      });
  }

  private applyAiDraftToForm(draft: AiAuditObservation): void {
    this.observationForm = {
      ...this.observationForm,
      observation: draft.observationTitle?.trim() || this.observationForm.observation,
      // A field the draft leaves empty never erases what the auditor typed.
      consequences: draft.consequence?.trim() || this.observationForm.consequences,
      complianceRequirements: this.buildAiComplianceRequirements(draft) || this.observationForm.complianceRequirements,
      elaboration: draft.observationText?.trim() || this.observationForm.elaboration,
      clause: draft.sectionReference?.trim() || this.observationForm.clause,
      recommendation: draft.correctiveAction?.trim() || this.observationForm.recommendation,
      // A template (no model) carries no assessed risk.
      risk: draft.aiModel ? this.normalizeRisk(draft.riskRating) : this.observationForm.risk,
    };
  }

  private buildAiComplianceRequirements(draft: AiAuditObservation): string {
    const parts = [draft.sectionReference, draft.stateSpecificRules]
      .map((value) => value?.trim())
      .filter((value): value is string => !!value);
    return parts.join('\n\n');
  }

  private normalizeRisk(risk: string | null | undefined): string {
    const key = this.statusKey(risk);
    return this.riskOptions.includes(key) ? key : this.observationForm.risk;
  }

  /** The statutory checklist lives on its own page; its progress is read here so this page can count it. */
  private loadStatutoryEntry(): void {
    if (!this.auditId) return;
    this.statutoryLoading = true;
    this.statutoryError = false;
    this.auditsApi
      .auditorGetStatutoryEntry(this.auditId)
      .pipe(
        takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
        finalize(() => { this.statutoryLoading = false; this.cdr.markForCheck(); }),
      )
      .subscribe({
        next: (entry) => {
          // An empty reply is not proof that nothing is pending.
          if (!entry) { this.statutoryEntry = null; this.statutoryError = true; return; }
          this.statutoryEntry = { session: entry.session || null, items: entry.items || [], answers: entry.answers || [] };
          this.applyAuditMode();
        },
        error: () => { this.statutoryEntry = null; this.statutoryError = true; },
      });
  }

  private loadReportStatus(): void {
    if (!this.auditId) {
      this.reportStatus = null;
      this.reportHeld = false;
      this.reportStage = null;
      this.reportUpdatedAt = null;
      return;
    }

    this.auditsApi
      .auditorGetReport(this.auditId)
      .pipe(
        takeUntil(this.scopeChanged$), takeUntil(this.destroy$),
        catchError(() => of(null)),
        finalize(() => { this.reportStatusLoaded = true; this.applyRecommendedTab(); this.cdr.markForCheck(); }),
      )
      .subscribe((report) => {
        if (!report) {
          this.reportStatus = null;
      this.reportHeld = false;
      this.reportStage = null;
          this.reportUpdatedAt = null;
          this.cdr.markForCheck();
          return;
        }

        this.reportStatus = report.status || null;
        this.reportHeld = !!report.held;
        const stage = String(report.stage || '').toUpperCase();
        this.reportStage = stage === 'FINAL' ? 'FINAL' : stage === 'DRAFT' ? 'DRAFT' : null;
        this.reportUpdatedAt = report.updatedAt || null;
        this.cdr.markForCheck();
      });
  }

  private parseMonthlyPeriod(periodCode?: string | null): { year: number; month: number } | null {
    if (!periodCode) return null;
    const match = /^(\d{4})-(\d{2})$/.exec(String(periodCode));
    if (!match) return null;
    return { year: Number(match[1]), month: Number(match[2]) };
  }

  statusKey(value: string | null | undefined): string {
    return String(value || '').toUpperCase();
  }

  private actionGuardReason(nextStatus: string): string | null {
    const status = this.statusKey(this.audit?.status);
    const next = this.statusKey(nextStatus);
    if (next === 'IN_PROGRESS') {
      if (status === 'CORRECTION_PENDING') {
        return this.nothingLeftToCorrect ? null : 'Check outstanding corrections before continuing fieldwork.';
      }
      if (status !== 'PLANNED') return `Current status ${status} cannot move to ${next}.`;
      if (!this.audit) return 'Audit scope is not loaded.';
      if (!this.availableDocumentCount) return 'Add evidence before starting fieldwork.' + this.evidenceAccessHint;
      return null;
    }

    if (next === 'CLOSED') {
      if (this.reportHeld) return 'Release the report hold before closing the audit.';
      if (!['APPROVED', 'PUBLISHED'].includes(this.reportStatus || '')) return 'CRM must approve the latest report before closing the audit.';
      if (status !== 'SUBMITTED') return `Current status ${status} cannot move to ${next}.`;
      if (!this.isReportFinalized) return 'Finalize report before completing audit.';
      if (this.openObservationsCount > 0) return 'Close all open observations before completion.';
      // A statutory checklist is scored on submission; with every point not applicable it has no score.
      if (!this.hasScore && !this.statutoryInUse) return 'Calculate severity score before completion.';
      return null;
    }

    return null;
  }
}
