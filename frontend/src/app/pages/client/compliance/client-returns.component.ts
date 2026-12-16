import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { Component, ChangeDetectorRef, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Subject } from 'rxjs';
import { finalize, takeUntil } from 'rxjs/operators';
import { PageHeaderComponent, EmptyStateComponent, LoadingSpinnerComponent, StatusBadgeComponent } from '../../../shared/ui';
import { ReturnsService } from '../../../core/returns.service';
import { ClientComplianceService } from '../../../core/client-compliance.service';
import { AuthService } from '../../../core/auth.service';
import { ProtectedFileService } from '../../../shared/files/services/protected-file.service';
import { ToastService } from '../../../shared/toast/toast.service';
import { ComplianceContextService } from '../../../core/services/compliance-context.service';

type Filing = {
  id: string;
  branchId: string | null;
  branchName?: string;
  lawType: string;
  returnType: string;
  periodYear: number;
  periodMonth?: number | null;
  periodLabel?: string | null;
  dueDate?: string | null;
  filedDate?: string | null;
  status: string;
  ackNumber?: string | null;
  ackFilePath?: string | null;
  challanFilePath?: string | null;
  crmLastNote?: string | null;
  uploadedByRole?: string | null;
};

@Component({
  standalone: true,
  selector: 'app-client-returns',
  imports: [IconComponent, CommonModule, FormsModule, PageHeaderComponent, EmptyStateComponent, LoadingSpinnerComponent, StatusBadgeComponent],
  templateUrl: './client-returns.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['../shared/client-theme.scss', './client-returns.component.scss'],
})
export class ClientReturnsComponent implements OnDestroy {
  private destroy$ = new Subject<void>();
  isMasterUser = false;
  singleBranch = false;
  loading = true;
  focusCode = '';
  creating = false;
  submitting: Record<string, boolean> = {};
  uploading: Record<string, { ack?: boolean; challan?: boolean }> = {};

  branches: any[] = [];
  filings: Filing[] = [];
  types: any[] = [];

  filters: any = {
    branchId: '',
    status: '',
    periodYear: new Date().getFullYear(),
    periodMonth: '',
    returnType: '',
  };

  newFiling: any = {
    branchId: '',
    returnType: '',
    lawType: '',
    periodYear: new Date().getFullYear(),
    periodMonth: new Date().getMonth() + 1,
  };

  monthOptions = Array.from({ length: 12 }, (_, i) => ({ value: i + 1, label: new Date(2000, i, 1).toLocaleString('en', { month: 'short' }) }));
  yearOptions = [new Date().getFullYear() - 1, new Date().getFullYear(), new Date().getFullYear() + 1];

  constructor(
    private readonly returnsSvc: ReturnsService,
    private readonly complianceSvc: ClientComplianceService,
    private readonly auth: AuthService,
    private readonly toast: ToastService,
    private readonly files: ProtectedFileService,
    private readonly route: ActivatedRoute,
    private readonly router: Router,
    private readonly cdr: ChangeDetectorRef,
    private readonly complianceContext: ComplianceContextService,
  ) {
    this.isMasterUser = this.auth.isMasterUser();
    const user = this.auth.getUser();
    if (user) {
      this.complianceContext.setContext({
        role: this.route.snapshot.data?.['portal'] === 'branch' ? 'BRANCH' : 'CLIENT',
        clientId: user.clientId || null,
        clientCode: user.clientName || null,
        branchId: null,
        branchCode: null,
      });
    }
  }

  ngOnInit() {
    this.focusedFilingId = this.route.snapshot.queryParamMap.get('filingId') || '';
    const params = this.route.snapshot.queryParamMap;
    const branchId = params.get('branchId') || '';
    const code = this.focusedFilingId ? '' : params.get('code') || '';
    const month = Number(params.get('periodMonth') || params.get('month')?.split('-')[1] || '');
    const year = Number(params.get('periodYear') || params.get('year') || params.get('month')?.split('-')[0] || '');
    this.focusCode = this.normalizeReturnCode(code);
    if (branchId) {
      this.filters.branchId = branchId;
      this.newFiling.branchId = branchId;
    }
    if (month >= 1 && month <= 12) {
      this.filters.periodMonth = month;
      this.newFiling.periodMonth = month;
    }
    if (year >= 2000) {
      this.filters.periodYear = year;
      this.newFiling.periodYear = year;
    }
    if (this.focusCode) {
      this.filters.returnType = this.focusCode;
      this.newFiling.returnType = this.focusCode;
    }
    this.loadBranches();
    this.route.queryParamMap.pipe(takeUntil(this.destroy$)).subscribe(params => {
      const branchId = params.get('branchId') || '';
      const month = Number(params.get('periodMonth') || params.get('month')?.split('-')[1]) || '';
      const year = Number(params.get('periodYear') || params.get('year') || params.get('month')?.split('-')[0]) || new Date().getFullYear();
      const filingId = params.get('filingId') || '';
      const code = filingId ? '' : this.normalizeReturnCode(params.get('code') || '');
      if (branchId === this.filters.branchId && month === this.filters.periodMonth && year === this.filters.periodYear && filingId === this.focusedFilingId && code === this.filters.returnType) return;
      this.filters.branchId = branchId; this.filters.periodMonth = month; this.filters.periodYear = year;
      this.filters.returnType = code; this.focusCode = code; this.focusedFilingId = filingId;
      this.loadFilings();
    });
  }

  ngOnDestroy() {
    this.destroy$.next();
    this.destroy$.complete();
  }

  loadTypes() {
    const scopedBranchId = this.newFiling.branchId || this.filters.branchId || undefined;
    this.returnsSvc.listTypes(scopedBranchId).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res: any) => {
        this.types = res?.data || res || [];
        if (this.focusCode && !this.types.some((t) => t.code === this.focusCode)) {
          this.focusCode = '';
        }
        if (this.newFiling.returnType && !this.types.some((t) => t.code === this.newFiling.returnType)) {
          this.newFiling.returnType = '';
        }
        this.cdr.detectChanges();
      },
      error: () => {
        this.types = [];
        this.toast.error('Failed to load return types');
        this.cdr.detectChanges();
      },
    });
  }

  loadBranches() {
    this.complianceSvc.getBranches().pipe(takeUntil(this.destroy$)).subscribe({
      next: (res: any) => {
        this.branches = res?.data || res || [];
        const userBranchIds = this.auth.getBranchIds();
        if (userBranchIds.length === 1) {
          this.filters.branchId = userBranchIds[0];
          this.newFiling.branchId = userBranchIds[0];
          this.singleBranch = true;
        }
        if (!this.newFiling.branchId && this.filters.branchId) {
          this.newFiling.branchId = this.filters.branchId;
        }
        this.loadTypes();
        this.cdr.detectChanges();
        this.loadFilings();
      },
      error: () => {
        this.branches = [];
        this.toast.error('Failed to load branches');
        this.cdr.detectChanges();
        this.loadFilings();
      },
    });
  }

  get visibleFilings() { return this.focusedFilingId ? this.filings.filter(f => f.id === this.focusedFilingId) : this.filings; }
  clearFilingFocus() { this.focusedFilingId = ''; this.focusCode = ''; this.filters.returnType = ''; this.loadFilings(); }
  focusedFilingId = '';
  private filingRequestVersion = 0;

  loadFilings() {
    const version = ++this.filingRequestVersion;
    this.filings = [];
    void this.router.navigate([], {relativeTo: this.route, replaceUrl: true, queryParamsHandling: 'merge',
      queryParams: {code: this.filters.returnType || null, filingId: this.focusedFilingId || null, branchId: this.filters.branchId || null, periodMonth: this.filters.periodMonth || null, periodYear: this.filters.periodYear || null}});

    this.loading = true;
    this.returnsSvc
      // A task names one filing, which can belong to any year.
      .listFilings(this.focusedFilingId
        ? { filingId: this.focusedFilingId, branchId: this.filters.branchId }
        : this.filters)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          if (version !== this.filingRequestVersion) return;
          this.loading = false;
          this.cdr.detectChanges();
        }),
      )
      .subscribe({
        next: (res: any) => {
          if (version !== this.filingRequestVersion) return;
          this.loading = false;
          this.filings = res?.data || res || [];
          if (this.focusCode && !this.newFiling.returnType) {
            this.newFiling.returnType = this.focusCode;
          }
          this.cdr.detectChanges();
        },
        error: () => {
          if (version !== this.filingRequestVersion) return;
          this.loading = false;
          this.filings = [];
          this.toast.error('Failed to load filings');
          this.cdr.detectChanges();
        },
      });
  }

  create() {
    if (!this.newFiling.branchId || !this.newFiling.returnType) {
      this.toast.info('Select branch and return type');
      return;
    }
    const chosen = this.types.find((t) => t.code === this.newFiling.returnType);
    const payload = {
      clientId: this.auth.getUser()?.clientId,
      branchId: this.newFiling.branchId,
      returnType: chosen?.code || this.newFiling.returnType,
      lawType: chosen?.lawType || this.newFiling.lawType || 'GENERAL',
      periodYear: Number(this.newFiling.periodYear),
      periodMonth: this.requiresPeriodMonth(chosen?.frequency) ? Number(this.newFiling.periodMonth) : null,
    };
    this.creating = true;
    this.returnsSvc
      .createFiling(payload)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.creating = false;
          this.cdr.detectChanges();
        }),
      )
      .subscribe({
        next: () => {
          this.creating = false;
          this.toast.info('Return created');
          // Sync list filters to match the newly created filing so it appears
          if (this.newFiling.branchId) this.filters.branchId = this.newFiling.branchId;
          if (this.newFiling.periodYear) this.filters.periodYear = this.newFiling.periodYear;
          if (this.newFiling.periodMonth) this.filters.periodMonth = this.newFiling.periodMonth;
          this.loadFilings();
        },
        error: (err) => {
          this.creating = false;
          this.toast.error(err?.error?.message || 'Could not create return');
        },
      });
  }

  upload(kind: 'ack' | 'challan', filing: Filing, event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input?.files?.[0];
    if (!file) return;
    if (kind === 'ack' && !filing.ackNumber?.trim()) {
      input.value = '';
      this.toast.info('Enter the acknowledgement number first. Your CRM needs it to approve the filing.');
      return;
    }
    const entry = (this.uploading[filing.id] = this.uploading[filing.id] || {});
    entry[kind] = true;
    const obs = kind === 'ack'
      ? this.returnsSvc.uploadAck(filing.id, file, filing.ackNumber?.trim())
      : this.returnsSvc.uploadChallan(filing.id, file);

    obs
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          entry[kind] = false;
          if (input) input.value = '';
          this.cdr.detectChanges();
        }),
      )
      .subscribe({
        next: () => {
          entry[kind] = false;
          this.toast.info(`${kind === 'ack' ? 'Acknowledgement' : 'Challan'} uploaded`);
          this.loadFilings();
        },
        error: (err) => { entry[kind] = false; this.toast.error(err?.error?.message || 'Upload failed'); },
      });
  }

  submit(filing: Filing) {
    this.submitting[filing.id] = true;
    this.returnsSvc
      .submitFiling(filing.id)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.submitting[filing.id] = false;
          this.cdr.detectChanges();
        }),
      )
      .subscribe({
        next: () => {
          this.submitting[filing.id] = false;
          this.toast.info('Submitted for review');
          this.loadFilings();
        },
        error: (err) => { this.submitting[filing.id] = false; this.toast.error(err?.error?.message || 'Submit failed'); },
      });
  }

  periodText(f: Filing) {
    if (f.periodLabel) return f.periodLabel;
    if (!f.periodMonth || !f.periodYear) return `${f.periodYear}`;
    const name = this.monthOptions.find((m) => m.value === Number(f.periodMonth))?.label;
    return `${name} ${f.periodYear}`;
  }

  /** The server accepts proof and submission from branch users only. */
  canUpload(): boolean {
    return !this.isMasterUser;
  }

  /** Proof stays as sent while the CRM reviews it, and once the filing is closed. */
  canAddProof(f: Filing, path: string | null | undefined): boolean {
    if (!this.canUpload() || ['APPROVED', 'NOT_APPLICABLE'].includes(f.status)) return false;
    return f.status !== 'SUBMITTED' || !path;
  }

  /** The server accepts a submission only from In progress, which the first upload sets. */
  submitHint(f: Filing): string {
    if (f.status === 'PENDING') return 'No proof yet';
    if (f.status === 'REJECTED') return 'Replace the proof to resubmit';
    if (f.status === 'SUBMITTED') return f.ackFilePath ? 'With your CRM for review' : 'With your CRM. Acknowledgement still needed';
    if (f.status === 'APPROVED') return 'Approved';
    if (f.status === 'NOT_APPLICABLE') return 'Not applicable';
    return '';
  }

  returnName(f: Filing): string {
    return this.types.find((t) => t.code === f.returnType)?.label || f.returnType;
  }

  openFile(path: string | null | undefined): void {
    if (!path) return;
    this.files
      .open(path)
      .pipe(takeUntil(this.destroy$))
      .subscribe({ error: (err) => this.toast.error(err?.error?.message || 'Unable to open file.') });
  }

  branchName(f: Filing): string {
    if (f.branchName) return f.branchName;
    const branch = this.branches?.find((b) => b?.id === f.branchId);
    return branch?.branchName || branch?.name || 'Branch';
  }

  hasFocusTarget(): boolean {
    return !!this.focusCode;
  }

  focusLabel(): string {
    const match = this.types.find((t) => t.code === this.focusCode);
    return match?.label || this.focusCode;
  }

  isFocusedFiling(filing: Filing): boolean {
    if (!this.focusCode) return false;
    return this.normalizeReturnCode(filing.returnType) === this.focusCode;
  }

  hasFocusedFiling(): boolean {
    if (!this.focusCode) return false;
    return this.filings.some((filing) => this.isFocusedFiling(filing));
  }

  onCreateBranchChange() {
    this.loadTypes();
  }

  private requiresPeriodMonth(frequency?: string | null): boolean {
    return ['MONTHLY', 'MONTHLY_RETURN', 'QUARTERLY', 'HALF_YEARLY'].includes(String(frequency || '').toUpperCase());
  }

  private normalizeReturnCode(value: unknown): string {
    const normalized = String(value || '').trim().toUpperCase();
    if (!normalized) return '';
    const tokens = normalized
      .replace(/&/g, 'AND')
      .replace(/[^A-Z0-9]+/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const knownCodes = ['PF', 'ESI', 'PT', 'LWF', 'GST', 'TDS', 'ROC'];
    const match = knownCodes.find((code) => tokens.includes(code));
    return match || normalized.replace(/[^A-Z0-9]+/g, '');
  }
}
