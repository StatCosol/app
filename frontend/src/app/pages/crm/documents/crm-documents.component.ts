import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, OnInit, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { Subject, Subscription } from 'rxjs';
import { finalize, takeUntil } from 'rxjs/operators';
import { CrmContractorDocumentsApi } from '../../../core/api/crm-contractor-documents.api';
import { ToastService } from '../../../shared/toast/toast.service';
import {
  PageHeaderComponent,
  Breadcrumb,
  EmptyStateComponent,
  LoadingSpinnerComponent,
  StatusBadgeComponent,
  FormSelectComponent,
  ClientContextStripComponent,
} from '../../../shared/ui';
import { ProtectedFileService } from '../../../shared/files/services/protected-file.service';
import { AiDocCheckPanelComponent } from '../../../shared/ai-doc-check/ai-doc-check-panel.component';

@Component({
  standalone: true,
  selector: 'app-crm-documents',
  imports: [IconComponent,
    CommonModule,
    FormsModule,
    PageHeaderComponent,
    EmptyStateComponent,
    LoadingSpinnerComponent,
    StatusBadgeComponent,
    FormSelectComponent,
    ClientContextStripComponent,
    AiDocCheckPanelComponent,
  ],
  template: `
    <ui-page-header
      title="Contractor Documents"
      subtitle="Review and manage contractor document uploads for this client"
      [breadcrumbs]="breadcrumbs">
      <ui-client-context-strip [inline]="true"></ui-client-context-strip>
    </ui-page-header>

    <label class="block text-sm mb-4">Evidence records
      <select aria-label="Evidence records" [(ngModel)]="recordScope" (ngModelChange)="changeRecordScope()"
        [disabled]="loading || processing.size > 0" class="border rounded-lg px-3 py-2 ml-2">
        <option value="ACTUAL">Actual records</option><option value="TEST">Test records only</option>
      </select>
    </label>
    @if (recordScope === 'TEST') { <p role="status">TEST DATA ONLY — synthetic evidence, excluded from actual totals.</p> }
    <!-- KPI Cards -->
    @if (kpis) {
<div class="kpi-strip">
      <div class="kpi-card">
        <span class="kpi-value">{{ kpis.total || 0 }}</span>
        <span class="kpi-label">Loaded Documents</span>
      </div>
      <div class="kpi-card kpi-pending">
        <span class="kpi-value">{{ kpis.pending || 0 }}</span>
        <span class="kpi-label">Pending Review</span>
      </div>
      <div class="kpi-card kpi-approved">
        <span class="kpi-value">{{ kpis.approved || 0 }}</span>
        <span class="kpi-label">Approved</span>
      </div>
      <div class="kpi-card kpi-rejected">
        <span class="kpi-value">{{ kpis.rejected || 0 }}</span>
        <span class="kpi-label">Rejected</span>
      </div>
    </div>
}

    <!-- Filters -->
    <div class="filter-bar">
      <div class="search-wrapper">
        <svg class="search-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/>
        </svg>
        <input autocomplete="off" id="cd-search-term" name="searchTerm" type="text" [(ngModel)]="searchTerm" (ngModelChange)="applyFilters()"
               placeholder="Search by contractor or file name..." class="workspace-search search-input" />
      </div>
      <ui-form-select label="" [options]="statusOptions" [(ngModel)]="filterStatus"
                      (ngModelChange)="applyFilters()"></ui-form-select>
    </div>

    @if (loading) {
<ui-loading-spinner text="Loading documents..."></ui-loading-spinner>
}

    @if (!loading && filtered.length === 0) {
<ui-empty-state

      title="No documents found"
      [description]="searchTerm || filterStatus ? 'Try adjusting your filters.' : 'Contractor documents will appear here once uploaded.'"
      icon="document">
    </ui-empty-state>
}

    <!-- Documents Table -->
    @if (!loading && filtered.length > 0) {
<div class="table-card">
      <div class="table-wrap"><table class="data-table">
        <thead>
          <tr>
            <th>Contractor</th>
            <th>Document</th>
            <th>Category</th>
            <th>Uploaded</th>
            <th>Status</th>
            <th class="text-right">Actions</th>
          </tr>
        </thead>
        <tbody>
          @for (doc of filtered; track doc) {
<tr>
            <td class="font-medium">{{ doc.contractorName || doc.contractor || '-' }}</td>
            <td>
              <div class="doc-name">{{ doc.name || doc.fileName || doc.title || '-' }}</div>
              @if (doc.fileSize) {
<div class="text-xs text-gray-400">{{ formatSize(doc.fileSize) }}</div>
}
            </td>
            <td>{{ doc.category || doc.type || '-' }}</td>
            <td class="text-sm text-gray-500">{{ doc.createdAt || doc.uploadedAt | date:'mediumDate' }}</td>
            <td><ui-status-badge [status]="doc.status || 'PENDING'"></ui-status-badge></td>
            <td class="text-right">
              <div class="action-btns">
                @if (doc.downloadUrl || doc.fileUrl || doc.filePath) {
<button
                        type="button"
                        (click)="openDocument(doc)"
                        class="compact-action btn-sm btn-outline" title="Download" aria-label="Download" data-action-label="Download" data-action-icon="download"><ui-icon name="download" [size]="20" /></button>
}
                @if (isPendingReview(doc.status)) {
<button
                        (click)="review(doc, 'APPROVED')" class="compact-action btn-sm btn-approve"
                        [disabled]="processing.size > 0" title="Approve" aria-label="Approve" data-action-label="Approve" data-action-icon="check-circle"><ui-icon name="check-circle" [size]="20" /></button>
}
                @if (isPendingReview(doc.status)) {
<button
                        (click)="review(doc, 'REJECTED')" class="compact-action btn-sm btn-reject"
                        [disabled]="processing.size > 0" title="Reject" aria-label="Reject" data-action-label="Reject" data-action-icon="x-circle"><ui-icon name="x-circle" [size]="20" /></button>
}
              </div>
            </td>
          </tr>
}
        </tbody>
      </table></div>
    </div>
}

    <!-- Review Modal -->
    @if (reviewingDoc) {
<div class="modal-overlay" (click)="reviewingDoc = null">
      <div class="modal-card" (click)="$event.stopPropagation()">
        <h3 class="modal-title">{{ reviewAction === 'REJECTED' ? 'Reject' : 'Approve' }} Document</h3>
        <p class="text-sm text-gray-600 mb-3">{{ reviewingDoc.name || reviewingDoc.fileName }}</p>
        <app-ai-doc-check-panel [documentId]="reviewingDoc.id" source="CONTRACTOR" />
        @if (reviewAction === 'REJECTED') {
<div class="mb-3">
          <label class="text-sm font-medium text-gray-700" for="cd-review-notes">Reason for rejection</label>
          <textarea autocomplete="off" id="cd-review-notes" name="reviewNotes" [(ngModel)]="reviewNotes" rows="3" class="field-input mt-1"
                    [disabled]="processing.size > 0" placeholder="Provide feedback..."></textarea>
        </div>
}
        <div class="modal-actions">
          <button (click)="reviewingDoc = null" class="standard-action btn-sm btn-outline">Cancel</button>
          <button (click)="confirmReview()" class="standard-action btn-sm"
                  [class.btn-approve]="reviewAction === 'APPROVED'"
                  [class.btn-reject]="reviewAction === 'REJECTED'"
                  [disabled]="processing.size > 0 || (reviewAction === 'REJECTED' && !reviewNotes.trim())">
            {{ processing.size > 0 ? 'Submitting…' : 'Confirm' }}
          </button>
        </div>
      </div>
    </div>
}
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [`
    .kpi-strip { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 16px; }
    .kpi-card {
      background: white; border: 1px solid #e5e7eb; border-radius: 10px;
      padding: 14px 18px; text-align: center;
    }
    .kpi-value { display: block; font-size: 1.5rem; font-weight: 700; color: #111827; }
    .kpi-label { font-size: 12px; color: #5b6472; }
    .kpi-pending .kpi-value { color: #b45309; }
    .kpi-approved .kpi-value { color: #047857; }
    .kpi-rejected .kpi-value { color: #dc2626; }

    .filter-bar { display: flex; gap: 12px; align-items: center; margin-bottom: 16px; }
    .search-wrapper { position: relative; flex: 1; }
    .search-icon { position: absolute; left: 10px; top: 50%; transform: translateY(-50%); width: 18px; height: 18px; color: #636b78; }
    .search-input {
      width: 100%; padding: 8px 12px 8px 36px; border: 1px solid #d1d5db; border-radius: 8px;
      font-size: 14px; color: #111827; background: white;
    }
    .search-input:focus { outline: none; border-color: #6366f1; box-shadow: 0 0 0 3px rgba(99,102,241,0.1); }

    .table-card { background: white; border: 1px solid #e5e7eb; border-radius: 12px; overflow-x: auto; }
    .data-table { width: 100%; border-collapse: collapse; font-size: 14px; }
    .data-table th {
      text-align: left; padding: 10px 14px; font-weight: 600; color: #5b6472;
      font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; border-bottom: 2px solid #e5e7eb;
    }
    .data-table td { padding: 12px 14px; border-bottom: 1px solid #f3f4f6; color: #111827; vertical-align: middle; }
    .data-table tbody tr:hover { background: #f9fafb; }
    .doc-name { font-weight: 500; max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

    .action-btns { display: flex; gap: 6px; justify-content: flex-end; }
    .btn-sm {
      padding: 5px 12px; border-radius: 6px; font-size: 12px; font-weight: 600;
      border: none; cursor: pointer; white-space: nowrap;
    }
    .btn-outline { background: white; border: 1px solid #d1d5db; color: #374151; }
    .btn-outline:hover { background: #f3f4f6; }
    .btn-approve { background: #059669; color: white; }
    .btn-approve:hover { opacity: 0.9; }
    .btn-approve:disabled { opacity: 0.5; cursor: not-allowed; }
    .btn-reject { background: #dc2626; color: white; }
    .btn-reject:hover { opacity: 0.9; }
    .btn-reject:disabled { opacity: 0.5; cursor: not-allowed; }

    .modal-overlay {
      position: fixed; inset: 0; background: rgba(15, 23, 42, 0.5); z-index: 50;
      display: flex; align-items: center; justify-content: center;
    }
    .modal-card { background: white; border-radius: 12px; padding: 24px; width: 420px; max-width: 90vw; }
    .modal-title { font-size: 1.1rem; font-weight: 700; color: #111827; margin-bottom: 8px; }
    .modal-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 12px; }
    .field-input {
      width: 100%; padding: 8px 10px; border: 1px solid #d1d5db; border-radius: 8px; font-size: 14px;
    }
    .field-input:focus { outline: none; border-color: #6366f1; box-shadow: 0 0 0 3px rgba(99,102,241,0.1); }

    @media (max-width: 640px) {
      .kpi-strip { grid-template-columns: repeat(2, 1fr); }
      .filter-bar { flex-direction: column; }
    }
  `],
})
export class CrmDocumentsComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();
  private documentRead?: Subscription;
  recordScope: 'ACTUAL' | 'TEST' = 'ACTUAL';
  documents: any[] = [];
  filtered: any[] = [];
  loading = true;
  kpis: any = null;

  searchTerm = '';
  filterStatus = '';
  statusOptions = [
    { label: 'All Statuses', value: '' },
    { label: 'Pending', value: 'PENDING' },
    { label: 'Approved', value: 'APPROVED' },
    { label: 'Rejected', value: 'REJECTED' },
  ];

  processing = new Set<string>();
  reviewingDoc: any = null;
  reviewAction = '';
  reviewNotes = '';

  breadcrumbs: Breadcrumb[] = [
    { label: 'Clients', route: '/crm/clients' },
    { label: 'Documents' },
  ];

  constructor(
    private api: CrmContractorDocumentsApi,
    private route: ActivatedRoute,
    private cdr: ChangeDetectorRef,
    private toast: ToastService,
    private protectedFiles: ProtectedFileService,
  ) {}

  ngOnInit(): void {
    this.loadDocuments();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  changeRecordScope(): void {
    this.reviewingDoc = null; this.documents = []; this.filtered = []; this.kpis = null;
    this.loadDocuments();
  }

  private loadDocuments(): void {
    this.documentRead?.unsubscribe();
    this.loading = true;
    const clientId = this.route.snapshot.paramMap.get('clientId') || '';
    this.documentRead = this.api.list({ clientId, recordScope: this.recordScope }).pipe(
      takeUntil(this.destroy$),
      finalize(() => { this.loading = false; this.cdr.detectChanges(); }),
    ).subscribe({
      next: (data) => {
        this.loading = false;
        this.documents = Array.isArray(data)
          ? data
          : (data as any)?.data || (data as any)?.items || [];
        this.kpis = {
          total: this.documents.length,
          pending: this.documents.filter(d => this.isPendingReview(d.status)).length,
          approved: this.documents.filter(d => d.status === 'APPROVED').length,
          rejected: this.documents.filter(d => d.status === 'REJECTED').length,
        };
        this.applyFilters();
      },
      error: () => { this.loading = false; this.documents = []; this.filtered = []; this.kpis = null; },
    });
  }

  applyFilters(): void {
    let result = [...this.documents];
    if (this.filterStatus) {
      result = result.filter(d => this.filterStatus === 'PENDING'
        ? this.isPendingReview(d.status) : d.status === this.filterStatus);
    }
    if (this.searchTerm.trim()) {
      const term = this.searchTerm.toLowerCase();
      result = result.filter(d =>
        (d.contractorName || d.contractor || '').toLowerCase().includes(term) ||
        (d.name || d.fileName || d.title || '').toLowerCase().includes(term),
      );
    }
    this.filtered = result;
  }

  isPendingReview(status: string): boolean {
    return ['UPLOADED', 'PENDING_REVIEW', 'PENDING'].includes(status);
  }

  review(doc: any, action: string): void {
    if (this.processing.size) return;
    this.reviewingDoc = doc;
    this.reviewAction = action;
    this.reviewNotes = '';
  }

  confirmReview(): void {
    if (!this.reviewingDoc) return;
    const id = this.reviewingDoc.id;
    if (this.processing.has(id)) return;
    const submittedDoc = this.reviewingDoc;
    const submittedNotes = this.reviewNotes;
    this.processing.add(id);
    this.api.review(id, { status: this.reviewAction, reviewNotes: this.reviewNotes.trim() || undefined,
      expectedFilePath: this.reviewingDoc.filePath, expectedStatus: this.reviewingDoc.status,
      expectedReviewedAt: this.reviewingDoc.reviewedAt ?? null })
      .pipe(takeUntil(this.destroy$), finalize(() => { this.processing.delete(id); this.cdr.detectChanges(); }))
      .subscribe({
        next: () => {
          this.processing.delete(id);
          if (this.reviewingDoc === submittedDoc && this.reviewNotes === submittedNotes) {
            this.reviewingDoc = null;
          }
          this.loadDocuments();
        },
        error: (e) => { this.processing.delete(id); this.toast.error(e?.error?.message || 'Review failed. Please try again.'); },
      });
  }

  formatSize(bytes: number): string {
    if (!bytes) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1048576).toFixed(1) + ' MB';
  }

  openDocument(doc: any): void {
    const url = doc?.downloadUrl || doc?.fileUrl || this.downloadUrlForPath(doc?.filePath);
    if (!url) return;
    this.protectedFiles
      .open(url, doc?.fileName || doc?.name || doc?.title || null)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        error: (err) => {
          this.toast.error(err?.error?.message || 'Unable to open document.');
        },
      });
  }

  private downloadUrlForPath(filePath: string | null | undefined): string | null {
    if (!filePath) return null;
    const normalizedInput = String(filePath).replace(/\\/g, '/');
    const marker = '/uploads/';
    const markerIndex = normalizedInput.toLowerCase().lastIndexOf(marker);
    const relative =
      markerIndex >= 0
        ? normalizedInput.slice(markerIndex + marker.length)
        : normalizedInput.replace(/^\/?uploads\//i, '').replace(/^\/+/, '');
    return relative ? `/api/v1/files/download?p=${encodeURIComponent(relative)}` : null;
  }
}
