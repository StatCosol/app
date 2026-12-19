import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { ChangeDetectorRef, Component, DestroyRef, EventEmitter, Input, NgZone, OnInit, Output, ChangeDetectionStrategy, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { EMPTY, Subscription, expand, finalize, forkJoin, reduce } from 'rxjs';
import { AuthService } from '../../../core/auth.service';
import { BranchComplianceDocService, ComplianceDoc } from '../../../core/branch-compliance-doc.service';
import { ComplianceApiService } from '../../../shared/services/compliance-api.service';
import { ToastService } from '../../../shared/toast/toast.service';
import { ConfirmDialogService } from '../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { ProtectedFileService } from '../../../shared/files/services/protected-file.service';

/** A monthly document the CRM sent back for correction. */
export interface ReturnedDocument {
  id: string;
  branchId: string;
  branchName: string;
  month: string;
  returnCode: string;
  returnName: string;
  remarks: string;
  reviewedAt: string | null;
}

@Component({
  selector: 'app-branch-reupload-inbox',
  standalone: true,
  imports: [IconComponent, CommonModule, FormsModule],
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './branch-reupload-inbox.component.html',
})
export class BranchReuploadInboxComponent implements OnInit {
  @Input() embedMode = false;
  @Output() readonly openReturned = new EventEmitter<ReturnedDocument>();

  /** Read again each time the tab is shown: an item corrected meanwhile must go. */
  @Input() set active(shown: boolean) {
    if (shown) this.loadReturned();
  }

  returned: ReturnedDocument[] = [];
  returnedLoading = false;
  returnedError = '';
  private returnedRequest?: Subscription;
  private readonly docs = inject(BranchComplianceDocService);
  private readonly auth = inject(AuthService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);

  loading = false;
  rows: any[] = [];

  uploadingId: string | null = null;
  submittingId: string | null = null;

  selectedFile: Record<string, File | null> = {};
  note: Record<string, string> = {};
  statusTab: 'OPEN' | 'SUBMITTED' | 'REJECTED' | 'REVERIFIED' | 'ALL' = 'OPEN';
  q = '';

  showNaModal = false;
  naRow: any = null;
  naRemarks = '';
  markingNa = false;

  constructor(
    private api: ComplianceApiService,
    private toast: ToastService,
    private dialog: ConfirmDialogService,
    private zone: NgZone,
    private files: ProtectedFileService,
  ) {}

  ngOnInit() {
    this.load();
  }

  refresh() {
    this.load();
    this.loadReturned();
  }

  private returnedForBranch(branchId: string) {
    const pageSize = 200;
    const fetchPage = (page: number) => this.docs.listBranchDocs({
      branchId, frequency: 'MONTHLY', status: 'REUPLOAD_REQUIRED', page, pageSize,
    });
    return fetchPage(1).pipe(
      expand(({ data, total }, index) =>
        data.length && (index + 1) * pageSize < total ? fetchPage(index + 2) : EMPTY,
      ),
      reduce((docs, page) => {
        for (const doc of page.data) docs.set(doc.id, doc);
        return docs;
      }, new Map<string, ComplianceDoc>()),
    );
  }

  loadReturned() {
    this.returnedRequest?.unsubscribe();
    this.returnedError = '';
    const branchIds = this.auth.getBranchIds().map(String);
    if (!branchIds.length) { this.returned = []; return; }
    this.returnedLoading = true;
    this.returnedRequest = forkJoin(
      branchIds.map((branchId) => this.returnedForBranch(branchId)),
    ).pipe(takeUntilDestroyed(this.destroyRef), finalize(() => { this.returnedLoading = false; this.cdr.markForCheck(); }))
      .subscribe({
        next: (answers) => {
          this.returned = answers
            .flatMap((answer, i) => Array.from(answer.values()).map((doc) => ({
              id: doc.id,
              branchId: branchIds[i],
              branchName: branchIds.length > 1 ? doc.branch?.branchName || '' : '',
              month: `${doc.periodYear}-${String(doc.periodMonth || 1).padStart(2, '0')}`,
              returnCode: doc.returnCode,
              returnName: doc.returnName,
              remarks: doc.remarks || '',
              reviewedAt: doc.reviewedAt,
            })))
            .sort((a, b) => b.month.localeCompare(a.month));
        },
        error: () => {
          this.returned = [];
          this.returnedError = 'Documents returned by the CRM could not be loaded. Refresh to try again.';
        },
      });
  }

  get filteredReturned(): ReturnedDocument[] {
    const q = this.norm(this.q);
    return this.returned.filter((doc) =>
      !q || this.norm(`${doc.returnName} ${doc.returnCode} ${doc.branchName} ${doc.remarks}`).includes(q));
  }

  /* ═══════ Defensive camelCase / snake_case helpers ═══════ */

  private pick<T = any>(row: any, ...keys: string[]): T | undefined {
    for (const k of keys) {
      if (row && row[k] !== undefined && row[k] !== null) return row[k];
    }
    return undefined;
  }

  id(row: any): string {
    return this.pick(row, 'id', 'requestId', 'request_id') || '';
  }

  docId(row: any): string {
    return this.pick(row, 'docId', 'doc_id', 'documentId', 'document_id') || '';
  }

  title(row: any): string {
    const name = this.pick(row, 'title', 'docName', 'doc_name');
    if (name) return name;
    // Requests often carry only their type code, such as COMPLIANCE_EVIDENCE.
    const type = this.pick(row, 'documentType', 'document_type');
    return (type ? this.words(type) : this.pick(row, 'name')) || 'Document';
  }

  statusText(row: any): string {
    return this.pick(row, 'status') || '-';
  }

  /** The status in words for the card badge; statusText keeps the code for the logic. */
  statusLabel(row: any): string {
    return this.statusWords(this.statusText(row));
  }

  private statusWords(status: string): string {
    return status === 'REVERIFIED' ? 'Re-verified' : this.words(status);
  }

  private words(code: string): string {
    return String(code).toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  }

  remarksPreview(row: any): string {
    return this.pick(row, 'remarks', 'remarksVisible', 'remarksvisible', 'lastRemark', 'last_remark', 'reason') || '';
  }

  latestFileUrl(row: any): string | null {
    return this.pick(row, 'latestFileUrl', 'latest_file_url', 'fileUrl', 'file_url') || null;
  }

  /** A corrected file was uploaded for this request, so it can be submitted. */
  hasCorrectedUpload(row: any): boolean {
    return !!this.pick(row, 'latestUpload', 'latest_upload');
  }

  /** Stored files need the sign-in, so they are fetched rather than linked. */
  openLatest(row: any): void {
    const url = this.latestFileUrl(row);
    if (!url) return;
    this.files.open(url, this.pick(row, 'latestFileName') || null).subscribe({
      error: () => this.toast.error('Could not open the file. Please try again.'),
    });
  }

  unitName(row: any): string {
    return this.pick(row, 'unitName', 'unit_name', 'branchName', 'branch_name') || '';
  }

  deadlineDate(row: any): string | null {
    return this.pick(row, 'deadlineDate', 'deadline_date') || null;
  }

  isOverdue(row: any): boolean {
    const d = this.deadlineDate(row);
    if (!d) return false;
    return new Date(d) < new Date();
  }

  statusBadgeClass(row: any): string {
    const s = this.statusText(row);
    switch (s) {
      case 'OPEN': return 'bg-brand-100 text-brand-700';
      case 'SUBMITTED': return 'bg-yellow-100 text-yellow-800';
      case 'REVERIFIED': return 'bg-green-100 text-green-800';
      case 'REJECTED': return 'bg-red-100 text-red-700';
      default: return 'bg-gray-100 text-gray-700';
    }
  }

  /* ═══════ Filtering helpers ═══════ */

  private norm(v: string): string { return (v || '').trim().toLowerCase(); }

  private matchesSearch(row: any, query: string): boolean {
    if (!query) return true;
    return (
      this.norm(this.title(row)).includes(query) ||
      this.norm(this.docId(row)).includes(query) ||
      this.norm(this.remarksPreview(row)).includes(query) ||
      this.norm(this.unitName(row)).includes(query)
    );
  }

  private matchesTab(row: any): boolean {
    if (this.statusTab === 'ALL') return true;
    return this.norm(this.statusText(row)) === this.norm(this.statusTab);
  }

  private static readonly STATUS_ORDER: Record<string, number> = {
    OPEN: 0, REJECTED: 1, SUBMITTED: 2, REVERIFIED: 3,
  };

  get filteredRows(): any[] {
    const q = this.norm(this.q);
    return this.rows
      .filter(r => this.matchesTab(r) && this.matchesSearch(r, q))
      .sort((a, b) => {
        const sa = BranchReuploadInboxComponent.STATUS_ORDER[this.statusText(a)] ?? 9;
        const sb = BranchReuploadInboxComponent.STATUS_ORDER[this.statusText(b)] ?? 9;
        if (sa !== sb) return sa - sb;
        const da = new Date(this.pick(a, 'updatedAt', 'updated_at') || 0).getTime();
        const db = new Date(this.pick(b, 'updatedAt', 'updated_at') || 0).getTime();
        return db - da;
      });
  }

  get tabCounts(): Record<string, number> {
    const c: Record<string, number> = { OPEN: 0, SUBMITTED: 0, REJECTED: 0, REVERIFIED: 0, ALL: this.rows.length };
    for (const r of this.rows) {
      const s = this.norm(this.statusText(r)).toUpperCase();
      if (s in c) c[s]++;
    }
    return c;
  }

  tabLabel(status: string): string {
    return `${this.statusWords(status)} (${this.tabCounts[status] ?? 0})`;
  }

  /* ═══════ Status guardrails ═══════ */

  canUpload(row: any): boolean {
    const s = this.statusText(row);
    return s === 'OPEN' || s === 'REJECTED';
  }

  canSubmit(row: any): boolean {
    return this.canUpload(row) && this.hasCorrectedUpload(row);
  }

  statusHint(row: any): string {
    switch (this.statusText(row)) {
      case 'OPEN':      return 'Upload the corrected file, then click Submit.';
      case 'SUBMITTED': return 'Awaiting auditor re-verification.';
      case 'REJECTED':  return 'Auditor rejected — upload a new version.';
      case 'REVERIFIED': return 'Closed — verified by auditor.';
      default:          return '';
    }
  }

  setTab(tab: 'OPEN' | 'SUBMITTED' | 'REJECTED' | 'REVERIFIED' | 'ALL') {
    this.statusTab = tab;
  }

  load() {
    this.loading = true;
    // Safety net: if the request truly hangs (network stall, interceptor swallow,
    // change-detection miss outside Angular zone), force the spinner off after 20s.
    const watchdog = setTimeout(() => {
      if (this.loading) {
        this.zone.run(() => { this.loading = false; });
      }
    }, 20000);
    this.api.branchListReuploadRequests({})
      .pipe(finalize(() => {
        clearTimeout(watchdog);
        // Ensure loading flips even if next/error never fired (e.g. unsubscribe).
        this.zone.run(() => { this.loading = false; });
      }))
      .subscribe({
        next: (res: any) => {
          this.rows = Array.isArray(res) ? res : (res?.data || res?.items || []);
          this.loading = false;
        },
        error: () => {
          this.loading = false;
          this.toast.error('Failed to load reupload requests.');
        },
      });
  }

  onFileChange(reqId: string, e: any) {
    this.selectedFile[reqId] = e?.target?.files?.[0] || null;
  }

  async upload(row: any) {
    const reqId = this.id(row);
    const f = this.selectedFile[reqId];

    if (!reqId) { this.toast.error('Request ID missing.'); return; }
    if (!f) { this.toast.error('Choose a file first.'); return; }

    const ok = await this.dialog.confirm('Upload Corrected Document', 'Upload the corrected document now?');
    if (!ok) return;

    this.uploadingId = reqId;

    this.api.branchReuploadUpload(reqId, f, (this.note[reqId] || '').trim() || undefined).subscribe({
      next: () => {
        this.uploadingId = null;
        this.toast.success('File uploaded.');
        this.load();
      },
      error: () => {
        this.uploadingId = null;
        this.toast.error('Upload failed.');
      },
    });
  }

  async submit(row: any) {
    const reqId = this.id(row);
    if (!reqId) { this.toast.error('Request ID missing.'); return; }

    const ok = await this.dialog.confirm('Submit Reupload', 'Submit the reuploaded document for re-verification?');
    if (!ok) return;

    this.submittingId = reqId;

    this.api.branchReuploadSubmit(reqId).subscribe({
      next: () => {
        this.submittingId = null;
        this.toast.success('Submitted for verification.');
        this.load();
      },
      error: () => {
        this.submittingId = null;
        this.toast.error('Submit failed.');
      },
    });
  }

  /** The button that opened the pop-up, so focus can go back to it. */
  private naOpener: HTMLElement | null = null;

  openNaModal(row: any): void {
    this.naOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.naRow = row;
    this.naRemarks = '';
    this.showNaModal = true;
    // Start in the reason box once the pop-up is drawn.
    setTimeout(() => document.getElementById('branch-na-remarks')?.focus());
  }

  closeNaModal(): void {
    this.showNaModal = false;
    this.naRow = null;
    this.naRemarks = '';
    const opener = this.naOpener;
    this.naOpener = null;
    if (opener?.isConnected) setTimeout(() => opener.focus());
  }

  submitMarkNa(): void {
    const reqId = this.id(this.naRow);
    if (!reqId || !this.naRemarks.trim()) return;

    this.markingNa = true;
    this.api.branchReuploadMarkNotApplicable(reqId, this.naRemarks.trim()).subscribe({
      next: () => {
        this.markingNa = false;
        this.toast.success('Marked as Not Applicable');
        this.closeNaModal();
        this.load();
      },
      error: (err: any) => {
        this.markingNa = false;
        this.toast.error(err?.error?.message || 'Failed. Please try again.');
      },
    });
  }
}
