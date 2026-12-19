import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { ProtectedFileService } from '../../../shared/files/services/protected-file.service';
import { CommonModule } from '@angular/common';
import { Component, ChangeDetectorRef, OnInit, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { ActivatedRoute, RouterModule } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { Subject, takeUntil, finalize } from 'rxjs';
import { ComplianceApiService } from '../../../shared/services/compliance-api.service';
import { PageHeaderComponent, LoadingSpinnerComponent } from '../../../shared/ui';
import { ToastService } from '../../../shared/toast/toast.service';

type StatusTab = 'ALL' | 'OPEN' | 'SUBMITTED' | 'REJECTED' | 'REVERIFIED';

interface ReuploadRow {
  id: string;
  documentId: string;
  documentType: string;
  documentFilePath?: string | null;
  documentFileName?: string | null;
  clientId: string;
  clientName: string;
  unitId: string;
  unitName: string;
  targetRole: string;
  requestedByRole: string;
  reason: string;
  status: string;
  deadlineDate: string | null;
  submittedAt: string | null;
  reverifiedAt: string | null;
  crmRemarks: string;
  createdAt: string;
  updatedAt: string;
}

@Component({
  selector: 'app-crm-reupload-backlog',
  standalone: true,
  imports: [IconComponent, CommonModule, FormsModule, RouterModule, PageHeaderComponent, LoadingSpinnerComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './crm-reupload-backlog.component.html',
})
export class CrmReuploadBacklogComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();

  /* ── State ── */
  loading = false;
  items: ReuploadRow[] = [];
  total = 0;
  page = 1;
  limit = 25;

  /* ── Filters ── */
  statusTab: StatusTab = 'ALL';
  targetRoleFilter = '';
  searchQuery = '';
  overdue = false;
  dueSoon = false;
  slaDays = 2;
  private searchDebounce: any;

  /* ── KPI counts (from backlog endpoint) ── */
  kpi: { open: number; submitted: number; rejected: number } = {
    open: 0,
    submitted: 0,
    rejected: 0,
  };

  /* ── Top overdue units ── */
  topUnits: any[] = [];

  constructor(
    private complianceApi: ComplianceApiService,
    private toast: ToastService,
    private cdr: ChangeDetectorRef,
    private protectedFiles: ProtectedFileService,
    private route: ActivatedRoute,
  ) {}

  ngOnInit(): void {
    // Read query params for pre-selected status tab
    const qp = this.route.snapshot.queryParams;
    if (qp['status'] && this.tabs.includes(qp['status'] as StatusTab)) {
      this.statusTab = qp['status'] as StatusTab;
    }
    this.loadKpis();
    this.loadTopUnits();
    this.load();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    if (this.searchDebounce) clearTimeout(this.searchDebounce);
  }

  /* ── Tabs ── */
  readonly tabs: StatusTab[] = ['ALL', 'OPEN', 'SUBMITTED', 'REJECTED', 'REVERIFIED'];

  tabLabel(tab: StatusTab): string {
    const counts: Record<StatusTab, number | null> = {
      ALL: this.kpi.open + this.kpi.submitted + this.kpi.rejected,
      OPEN: this.kpi.open,
      SUBMITTED: this.kpi.submitted,
      REJECTED: this.kpi.rejected,
      REVERIFIED: null,
    };
    const c = counts[tab];
    const name = this.statusWords(tab);
    return c != null && c > 0 ? `${name} (${c})` : name;
  }

  selectTab(tab: StatusTab): void {
    this.statusTab = tab;
    this.page = 1;
    this.load();
  }

  /* ── Search ── */
  onSearch(): void {
    if (this.searchDebounce) clearTimeout(this.searchDebounce);
    this.searchDebounce = setTimeout(() => {
      this.page = 1;
      this.load();
    }, 350);
  }

  /* ── Target role filter ── */
  onTargetRoleChange(): void {
    this.page = 1;
    this.load();
  }

  /* ── Pagination ── */
  get maxPage(): number {
    return Math.max(1, Math.ceil(this.total / this.limit));
  }

  goPage(p: number): void {
    if (p < 1 || p > this.maxPage) return;
    this.page = p;
    this.load();
  }

  /* ── Data loading ── */
  load(): void {
    this.loading = true;
    const query: any = { page: this.page, limit: this.limit };
    if (this.statusTab !== 'ALL') query.status = this.statusTab;
    if (this.targetRoleFilter) query.targetRole = this.targetRoleFilter;
    if (this.searchQuery.trim()) query.q = this.searchQuery.trim();
    if (this.overdue) query.overdue = true;
    if (this.dueSoon) query.dueSoon = true;
    query.slaDays = this.slaDays;

    this.complianceApi
      .crmListReuploadRequests(query)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.loading = false;
          this.cdr.detectChanges();
        }),
      )
      .subscribe({
        next: (res) => {
          this.items = res.items || [];
          this.total = res.total || 0;
          this.page = res.page || 1;
        },
        error: () => this.toast.error('Failed to load reupload requests'),
      });
  }

  loadKpis(): void {
    this.complianceApi
      .crmGetReuploadBacklog()
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res: any) => {
          this.kpi = {
            open: res.open || 0,
            submitted: res.submitted || 0,
            rejected: res.rejected || 0,
          };
          this.cdr.detectChanges();
        },
      });
  }

  loadTopUnits(): void {
    this.complianceApi
      .crmTopOverdueReuploadUnits({ slaDays: this.slaDays })
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res: any) => {
          this.topUnits = Array.isArray(res) ? res : [];
          this.cdr.detectChanges();
        },
        error: () => this.toast.error('Failed to load top overdue units'),
      });
  }

  onSlaChange(): void {
    this.page = 1;
    this.loadTopUnits();
    this.load();
  }

  onOverdueToggle(): void {
    if (this.overdue) this.dueSoon = false;
    this.page = 1;
    this.load();
  }

  onDueSoonToggle(): void {
    if (this.dueSoon) this.overdue = false;
    this.page = 1;
    this.load();
  }

  /* ── Helpers ── */
  /** A code in words, as on the BranchDesk and LegitX re-upload cards: COMPLIANCE_EVIDENCE -> "Compliance evidence". */
  codeWords(code: string | null | undefined): string {
    if (!code) return '-';
    return String(code).toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  }

  /** The status in words; the filters and badge colours still use the code. */
  statusWords(status: string | null | undefined): string {
    return status === 'REVERIFIED' ? 'Re-verified' : this.codeWords(status);
  }

  statusBadgeClass(status: string): string {
    switch (status) {
      case 'OPEN':
        return 'bg-blue-100 text-blue-800';
      case 'SUBMITTED':
        return 'bg-yellow-100 text-yellow-800';
      case 'REJECTED':
        return 'bg-red-100 text-red-800';
      case 'REVERIFIED':
        return 'bg-green-100 text-green-800';
      default:
        return 'bg-gray-100 text-gray-800';
    }
  }

  roleBadgeClass(role: string): string {
    switch (role) {
      case 'CONTRACTOR':
        return 'bg-purple-100 text-purple-700';
      case 'CLIENT':
        return 'bg-teal-100 text-teal-700';
      case 'BRANCH':
        return 'bg-orange-100 text-orange-700';
      default:
        return 'bg-gray-100 text-gray-700';
    }
  }

  isOverdue(row: ReuploadRow): boolean {
    if (!row.deadlineDate || !['OPEN', 'SUBMITTED'].includes(row.status)) return false;
    // The API evaluates date-only deadlines using the UTC calendar date.
    return row.deadlineDate.slice(0, 10) < new Date().toISOString().slice(0, 10);
  }

  viewDocument(row: ReuploadRow): void {
    if (!row.documentFilePath) return;
    this.protectedFiles
      .open(row.documentFilePath, row.documentFileName)
      .pipe(takeUntil(this.destroy$))
      .subscribe({ error: () => this.toast.error('Unable to open this document') });
  }
}
