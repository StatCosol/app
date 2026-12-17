import { IconComponent } from '../../../shared/ui/icon/icon.component';
import {
  Component, OnInit, OnDestroy, ChangeDetectionStrategy, ChangeDetectorRef
} from '@angular/core';

import { FormsModule } from '@angular/forms';
import { forkJoin, of, Subject } from 'rxjs';
import { catchError, takeUntil } from 'rxjs/operators';
import { ClientBranchesService } from '../../../core/client-branches.service';
import { AuthService } from '../../../core/auth.service';
import { ProtectedFileService } from '../../../shared/files/services/protected-file.service';
import { downloadErrorMessage } from '../../../shared/files/utils/download-error';
import { ToastService } from '../../../shared/toast/toast.service';

interface DocumentItem {
  id: string;
  name: string;
  category: string;
  branchId: string;
  branchName: string;
  uploadedDate: string;
  status: 'Uploaded' | 'Pending' | 'Rejected';
  uploadedBy: string;
  fileType: string;
  filePath: string | null;
}

@Component({
  selector: 'app-branch-documents',
  standalone: true,
  imports: [IconComponent, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page-container">
      <div class="page-header">
        <div>
          <h1 class="page-title">Branch Document Repository</h1>
          <p class="page-subtitle">Branch files kept for reference and review</p>
        </div>
        <div class="flex items-center gap-3">
          @if (branches.length > 1) {
<select id="bd-branch-filter" name="branchFilter" [(ngModel)]="branchFilter" (change)="applyFilter()" class="filter-select">
            <option value="all">All Branches</option>
            @for (b of branches; track b) {
<option [value]="b.id">{{ b.name }}</option>
}
          </select>
}
          <select id="bd-category-filter" name="categoryFilter" [(ngModel)]="categoryFilter" (change)="applyFilter()" class="filter-select">
            <option value="all">All Categories</option>
            @for (cat of categories; track cat) {
<option [value]="cat">{{ cat }}</option>
}
          </select>
          <select id="bd-status-filter" name="statusFilter" [(ngModel)]="statusFilter" (change)="applyFilter()" class="filter-select">
            <option value="all">All Status</option>
            <option value="Uploaded">Uploaded</option>
            <option value="Pending">Pending</option>
            <option value="Rejected">Rejected</option>
          </select>
        </div>
      </div>

      @if (loadError) { <div role="alert" class="rounded border border-amber-300 p-4">{{loadError}} <button type="button" class="compact-action underline" (click)="loadAllDocs()" title="Retry" aria-label="Retry" data-action-label="Retry" data-action-icon="refresh"><ui-icon name="refresh" [size]="20" /></button></div> }
      <!-- Summary -->
      <div class="summary-strip">
        <div class="summary-card border-l-4 border-emerald-500">
          <span class="summary-value text-emerald-600">{{ uploadedCount }}</span>
          <span class="summary-label">Uploaded</span>
        </div>
        <div class="summary-card border-l-4 border-amber-500">
          <span class="summary-value text-amber-600">{{ pendingCount }}</span>
          <span class="summary-label">Pending</span>
        </div>
        <div class="summary-card border-l-4 border-red-500">
          <span class="summary-value text-red-600">{{ rejectedCount }}</span>
          <span class="summary-label">Rejected</span>
        </div>
      </div>

      <!-- Document table -->
      <div class="table-card">
        <div class="overflow-x-auto">
          <table class="data-table">
            <thead>
              <tr>
                <th>Document Name</th>
                @if (branches.length > 1) {
<th>Branch</th>
}
                <th>Category</th>
                <th>File Type</th>
                <th>Uploaded Date</th>
                <th>Uploaded By</th>
                <th>Status</th>
                <th>File</th>
              </tr>
            </thead>
            <tbody>
              @for (doc of filteredDocs; track trackById($index, doc)) {
<tr class="data-row">
                <td class="font-medium text-slate-800 flex items-center gap-2">
                  <svg class="w-4 h-4 text-slate-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z"/>
                  </svg>
                  {{ doc.name }}
                </td>
                @if (branches.length > 1) {
<td class="text-slate-600">{{ doc.branchName }}</td>
}
                <td class="text-slate-600">{{ doc.category }}</td>
                <td class="text-slate-500 text-xs uppercase font-mono">{{ doc.fileType }}</td>
                <td class="text-slate-500 text-xs">{{ doc.uploadedDate }}</td>
                <td class="text-slate-600">{{ doc.uploadedBy }}</td>
                <td>
                  <span class="badge"
                    [class.bg-emerald-100]="doc.status === 'Uploaded'" [class.text-emerald-700]="doc.status === 'Uploaded'"
                    [class.bg-amber-100]="doc.status === 'Pending'" [class.text-amber-700]="doc.status === 'Pending'"
                    [class.bg-red-100]="doc.status === 'Rejected'" [class.text-red-700]="doc.status === 'Rejected'">
                    {{ doc.status }}
                  </span>
                </td>
                <td>
                  @if (doc.filePath) {
<div class="flex gap-2">
                    <button type="button" (click)="openDocument(doc)" class="compact-action text-emerald-600" title="View" [attr.aria-label]="'View ' + doc.name" data-action-label="View" data-action-icon="eye"><ui-icon name="eye" [size]="20" /></button>
                    <button type="button" (click)="openDocument(doc, true)" class="compact-action text-brand-600" title="Download" [attr.aria-label]="'Download ' + doc.name" data-action-label="Download" data-action-icon="download"><ui-icon name="download" [size]="20" /></button>
                  </div>
}
                </td>
              </tr>
}
              @if (filteredDocs.length === 0 && !loadError) {
<tr>
                <td [attr.colspan]="branches.length > 1 ? 8 : 7" class="text-center text-slate-400 py-12">No documents found</td>
              </tr>
}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `,
  styles: [`
    .page-container { max-width: 1280px; margin: 0 auto; }
    .page-header { display: flex; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; gap: 1rem; margin-bottom: 1.25rem; }
    .page-title { font-size: 1.25rem; font-weight: 700; color: #1e293b; }
    .page-subtitle { font-size: 0.8125rem; color: #5b6472; margin-top: 0.25rem; }
    .filter-select { padding: 0.5rem 0.75rem; border: 1px solid #e2e8f0; border-radius: 0.5rem; font-size: 0.8125rem; background: white; cursor: pointer; }
    .summary-strip { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0.75rem; margin-bottom: 1.25rem; }
    @media (max-width: 640px) { .summary-strip { grid-template-columns: 1fr; } }
    .summary-card { background: white; border-radius: 0.75rem; padding: 1rem; text-align: center; border: 1px solid #f1f5f9; box-shadow: 0 1px 3px rgba(0,0,0,0.04); }
    .summary-value { display: block; font-size: 1.5rem; font-weight: 800; }
    .summary-label { display: block; font-size: 0.6875rem; font-weight: 600; color: #5b6472; text-transform: uppercase; letter-spacing: 0.04em; margin-top: 0.25rem; }
    .table-card { background: white; border-radius: 1rem; border: 1px solid #f1f5f9; box-shadow: 0 1px 4px rgba(0,0,0,0.04); overflow: hidden; }
    .data-table { width: 100%; border-collapse: collapse; }
    .data-table th { text-align: left; padding: 0.75rem 1rem; font-size: 0.6875rem; font-weight: 600; color: #5b6472; text-transform: uppercase; letter-spacing: 0.04em; background: #f8fafc; border-bottom: 2px solid #f1f5f9; }
    .data-table td { padding: 0.75rem 1rem; font-size: 0.8125rem; border-bottom: 1px solid #f8fafc; }
    .data-row:hover { background: #f8fafc; }
    .badge { display: inline-flex; padding: 0.125rem 0.5rem; border-radius: 999px; font-size: 0.6875rem; font-weight: 600; }
  `]
})
export class BranchDocumentsComponent implements OnInit, OnDestroy {
  branchFilter = 'all';
  categoryFilter = 'all';
  statusFilter = 'all';
  categories: string[] = [];
  // All branches the user has access to. Drives the branch filter and the
  // "branch" column visibility. Loaded once via ClientBranchesService.list().
  branches: { id: string; name: string }[] = [];
  documents: DocumentItem[] = [];
  filteredDocs: DocumentItem[] = [];
  uploadedCount = 0;
  pendingCount = 0;
  rejectedCount = 0;
  loading = true;
  loadError = '';
  private loadSubscription?: import('rxjs').Subscription;
  private readonly destroy$ = new Subject<void>();

  constructor(
    private cdr: ChangeDetectorRef,
    private branchSvc: ClientBranchesService,
    private auth: AuthService,
    private files: ProtectedFileService,
    private toast: ToastService,
  ) {}

  ngOnInit(): void {
    // Resolve every branch the user can access (multi-branch users used to see
    // only branchIds[0]). Load names from the API; fall back to the JWT-issued
    // ids if the call fails so the page still loads docs for those.
    this.branchSvc.list().pipe(
      takeUntil(this.destroy$),
      catchError(() => of([])),
    ).subscribe((rows) => {
      const apiBranches = (rows || []).map((r: any) => ({
        id: r.id,
        name: r.branchName || r.branchname || r.name || 'Branch',
      }));
      if (apiBranches.length) {
        this.branches = apiBranches;
      } else {
        this.branches = (this.auth.getBranchIds() || []).map((id) => ({ id, name: id }));
      }
      this.cdr.markForCheck();
      this.loadAllDocs();
    });
  }

  loadAllDocs(): void {
    this.loadSubscription?.unsubscribe();
    this.loadError = "";
    if (!this.branches.length) {
      this.loading = false;
      this.cdr.markForCheck();
      return;
    }
    this.loading = true;
    // Fan out one listDocuments call per branch and merge — each document
    // gets its source branchId/branchName attached so the UI can group/filter.
    this.loadSubscription = forkJoin(
      this.branches.map((b) =>
        this.branchSvc.listDocuments(b.id),
      ),
    ).pipe(takeUntil(this.destroy$)).subscribe({ next: (perBranch) => {
      const all: DocumentItem[] = [];
      perBranch.forEach((rows, idx) => {
        const br = this.branches[idx];
        for (const r of rows || []) {
          let status: 'Uploaded' | 'Pending' | 'Rejected' = 'Pending';
          const s = (r.status || '').toUpperCase();
          if (s === 'REJECTED') status = 'Rejected';
          else if (s === 'UPLOADED' || s === 'APPROVED' || s === 'UNDER_REVIEW') status = 'Uploaded';

          const ext = (r.mimeType || r.mime_type || r.fileType || '').split('/').pop()?.toUpperCase() || r.fileName?.split('.').pop()?.toUpperCase() || '—';
          const fmt = (d: any) => d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

          all.push({
            id: r.id,
            name: r.fileName || r.file_name || r.docType || r.doc_type || '—',
            category: r.category || '—',
            branchId: br.id,
            branchName: br.name,
            uploadedDate: fmt(r.createdAt || r.created_at),
            status,
            uploadedBy: r.uploadedByName || r.uploaded_by || '—',
            fileType: ext,
            filePath: r.filePath || r.file_path || null,
          });
        }
      });
      // Group by branch first so the table reads naturally for multi-branch users.
      this.documents = all.sort((a, b) => {
        const bn = a.branchName.localeCompare(b.branchName);
        if (bn !== 0) return bn;
        return a.uploadedDate < b.uploadedDate ? 1 : -1;
      });
      this.categories = [...new Set(this.documents.map((d) => d.category))];
      this.computeCounts();
      this.applyFilter();
      this.loading = false;
      this.cdr.markForCheck();
    }, error: () => {
      this.loading = false;
      this.loadError = 'Documents could not be refreshed for all assigned branches. Previously loaded records may be out of date.';
      this.cdr.markForCheck();
    }});
  }

  applyFilter(): void {
    let result = [...this.documents];
    if (this.branchFilter !== 'all') result = result.filter(d => d.branchId === this.branchFilter);
    if (this.categoryFilter !== 'all') result = result.filter(d => d.category === this.categoryFilter);
    if (this.statusFilter !== 'all') result = result.filter(d => d.status === this.statusFilter);
    this.filteredDocs = result;
    this.cdr.markForCheck();
  }

  openDocument(doc: DocumentItem, download = false): void {
    if (!doc.filePath) return;
    const request = download ? this.files.download(doc.filePath, doc.name) : this.files.open(doc.filePath, doc.name);
    request.pipe(takeUntil(this.destroy$)).subscribe({
      error: async (err) => this.toast.error(await downloadErrorMessage(err, 'Unable to open this document. Please try again.')),
    });
  }

  trackById(_: number, item: DocumentItem): string { return item.id; }

  private computeCounts(): void {
    this.uploadedCount = this.documents.filter(d => d.status === 'Uploaded').length;
    this.pendingCount = this.documents.filter(d => d.status === 'Pending').length;
    this.rejectedCount = this.documents.filter(d => d.status === 'Rejected').length;
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }
}
