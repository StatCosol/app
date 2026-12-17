import { ChangeDetectorRef, Component, NgZone, OnInit, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject, Subscription, finalize, takeUntil, timeout } from 'rxjs';
import { PageHeaderComponent } from '../../../shared/ui/page-header/page-header.component';
import { LoadingSpinnerComponent } from '../../../shared/ui/loading-spinner/loading-spinner.component';
import { EmptyStateComponent } from '../../../shared/ui/empty-state/empty-state.component';
import { FilterBarComponent } from '../../../shared/ui/filter-bar/filter-bar.component';
import { NoticesService, Notice, NoticeKpis } from '../../../core/notices.service';
import { ProtectedFileService } from '../../../shared/files/services/protected-file.service';
import { downloadErrorMessage } from '../../../shared/files/utils/download-error';
import { ToastService } from '../../../shared/toast/toast.service';

@Component({
  standalone: true,
  selector: 'app-client-notices',
  imports: [CommonModule, FormsModule, PageHeaderComponent, LoadingSpinnerComponent, EmptyStateComponent, FilterBarComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="max-w-[1400px] mx-auto p-4">
      <ui-page-header
        eyebrow="CLIENT COMPLIANCE"
        title="Notices & Inspections"
        subtitle="View department notices, show-cause orders, and response status"
        icon="bell"
        [badge]="kpis ? kpis.total + ' Total' : ''"
        [badgeTone]="(kpis?.overdue ?? 0) > 0 ? 'red' : 'default'">
      </ui-page-header>

      @if (kpiError) {
        <div role="alert" class="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 flex items-center justify-between gap-4">
          <span>{{ kpiError }}</span>
          <button type="button" (click)="loadKpis()" class="px-3 py-1.5 rounded-lg bg-white border border-red-200 text-red-700 text-xs font-semibold hover:bg-red-50 shrink-0">Retry totals</button>
        </div>
      }
      @if (kpis) {
<section class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 mb-4">
        <div class="border rounded-lg p-3 bg-white"><span class="block text-xl font-bold">{{ kpis.total }}</span><span class="text-xs text-gray-500">Total</span></div>
        <div class="border border-orange-200 rounded-lg p-3 bg-orange-50"><span class="block text-xl font-bold">{{ kpis.actionRequired }}</span><span class="text-xs text-gray-500">Action Required</span></div>
        <div class="border border-red-200 rounded-lg p-3 bg-red-50"><span class="block text-xl font-bold">{{ kpis.overdue }}</span><span class="text-xs text-gray-500">Overdue</span></div>
        <div class="border border-brand-200 rounded-lg p-3 bg-brand-50"><span class="block text-xl font-bold">{{ kpis.responseSubmitted }}</span><span class="text-xs text-gray-500">Responded</span></div>
        <div class="border border-green-200 rounded-lg p-3 bg-green-50"><span class="block text-xl font-bold">{{ kpis.closed }}</span><span class="text-xs text-gray-500">Closed</span></div>
        <div class="border border-red-200 rounded-lg p-3 bg-red-50"><span class="block text-xl font-bold">{{ kpis.critical }}</span><span class="text-xs text-gray-500">Critical</span></div>
        <div class="border border-red-200 rounded-lg p-3 bg-red-50"><span class="block text-xl font-bold">{{ kpis.escalated }}</span><span class="text-xs text-gray-500">Escalated</span></div>
      </section>
}

      <ui-filter-bar ariaLabel="Notice filters" [activeCount]="(search ? 1 : 0) + (statusFilter ? 1 : 0) + (severityFilter ? 1 : 0)" (cleared)="search = ''; statusFilter = ''; severityFilter = ''; load()">
        <input type="text" class="workspace-search border rounded-lg px-3 py-2 text-sm flex-1 min-w-[200px]" placeholder="Search..." [(ngModel)]="search" (input)="load()" />
        <select class="border rounded-lg px-3 py-2 text-sm" [(ngModel)]="statusFilter" (change)="load()">
          <option value="">All Statuses</option>
          @for (s of statuses; track s) {
<option [value]="s">{{ s }}</option>
}
        </select>
        <select class="border rounded-lg px-3 py-2 text-sm" [(ngModel)]="severityFilter" (change)="load()">
          <option value="">All Severity</option>
          @for (s of severities; track s) {
<option [value]="s">{{ s }}</option>
}
        </select>
      </ui-filter-bar>
      @if (loading) {
<ui-loading-spinner text="Loading notices..."></ui-loading-spinner>
}
      @if (listError) {
        <div role="alert" class="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 flex items-center justify-between gap-4">
          <span>{{ listError }}</span>
          <button type="button" (click)="load()" class="px-3 py-1.5 rounded-lg bg-white border border-red-200 text-red-700 text-xs font-semibold hover:bg-red-50 shrink-0">Retry notices</button>
        </div>
      }
      @if (!loading && !listError && !notices.length) {
<ui-empty-state title="No notices" description="No notices found for your account."></ui-empty-state>
}

      @if (!loading && notices.length) {
<div class="grid gap-3">
        @for (n of notices; track trackById($index, n)) {
<div
             class="border rounded-lg p-4 bg-white hover:shadow-sm cursor-pointer"
             [class.border-red-300]="isOverdue(n)"
             (click)="toggleNotice(n)">
          <div class="flex items-center justify-between mb-1">
            <span class="font-mono text-xs text-gray-500">{{ n.noticeCode }}</span>
            <span class="text-xs px-2 py-0.5 rounded" [ngClass]="statusColor(n.status)">{{ n.status }}</span>
          </div>
          <h4 class="text-sm font-semibold text-gray-900 mb-1">{{ n.subject }}</h4>
          <div class="flex flex-wrap gap-3 text-xs text-gray-500">
            <span>{{ n.departmentName }}</span>
            <span>{{ n.noticeType }}</span>
            @if (n.responseDueDate) {
<span [class.text-red-600]="isOverdue(n)">Due: {{ n.responseDueDate }}</span>
}
            <span class="px-1.5 py-0.5 rounded border text-xs" [ngClass]="severityColor(n.severity)">{{ n.severity }}</span>
          </div>

          <!-- Expanded detail -->
          @if (selected?.id === n.id && detailLoading) { <p role="status">Loading notice details...</p> }
          @if (selected?.id === n.id && detailError) { <p role="alert">{{ detailError }} <button type="button" (click)="$event.stopPropagation(); loadDetail(n.id)">Retry details</button></p> }
          @if (selected?.id === n.id && detail?.id === n.id && detail) {
<div class="mt-3 pt-3 border-t">
            <div class="grid grid-cols-2 gap-2 text-xs">
              <div><span class="text-gray-400">Branch</span><br/>{{ detail.branch?.branchName || 'N/A' }}</div>
              <div><span class="text-gray-400">Reference</span><br/>{{ detail.referenceNo || '—' }}</div>
              <div><span class="text-gray-400">Notice Date</span><br/>{{ detail.noticeDate }}</div>
              <div><span class="text-gray-400">Received</span><br/>{{ detail.receivedDate }}</div>
            </div>
            @if (detail.description) {
<p class="text-xs text-gray-600 mt-2">{{ detail.description }}</p>
}
            @if (detail.documents?.length) {
<div class="mt-2">
              <span class="text-xs font-semibold text-gray-500">Documents</span>
              @for (d of detail.documents; track d) {
<div class="text-xs text-brand-600 hover:underline mt-0.5">
                <button type="button" class="standard-action text-left break-words" (click)="$event.stopPropagation(); openDocument(d)">{{ d.fileName }}</button>
              </div>
}
            </div>
}
          </div>
}
        </div>
}
      </div>
}
    </div>
  `,
})
export class ClientNoticesComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();
  private listRequest?: Subscription;
  private detailRequest?: Subscription;
  private listVersion = 0;
  private detailVersion = 0;
  private kpiRequest?: Subscription;
  kpiError = '';
  listError = '';
  detailError = '';
  detailLoading = false;
  loading = false;
  notices: Notice[] = [];
  kpis: NoticeKpis | null = null;
  selected: Notice | null = null;
  detail: Notice | null = null;
  search = '';
  statusFilter = '';
  severityFilter = '';
  statuses = ['RECEIVED', 'UNDER_REVIEW', 'ACTION_REQUIRED', 'RESPONSE_DRAFTED', 'RESPONSE_SUBMITTED', 'CLOSED', 'ESCALATED'];
  severities = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

  constructor(private api: NoticesService, private zone: NgZone, private cdr: ChangeDetectorRef, private files: ProtectedFileService, private toast: ToastService) {}
  ngOnInit() { this.load(); this.loadKpis(); }
  loadKpis() {
    this.kpiRequest?.unsubscribe();
    this.kpis = null;
    this.kpiError = '';
    this.kpiRequest = this.api.clientKpis().pipe(takeUntil(this.destroy$), timeout(15000)).subscribe({
      next: k => { this.kpis = k; this.cdr.markForCheck(); },
      error: () => { this.kpiError = 'Notice totals are unavailable. Retry to refresh them.'; this.cdr.markForCheck(); },
    });
  }
  ngOnDestroy() { this.destroy$.next(); this.destroy$.complete(); }

  private settle(arr: Notice[]) {
    this.zone.run(() => {
      this.notices = arr;
      this.loading = false;
      this.cdr.detectChanges();
    });
  }

  load() {
    const version = ++this.listVersion;
    this.listRequest?.unsubscribe();
    this.closeDetail();
    this.notices = [];
    this.listError = '';
    this.loading = true;
    const f: any = {};
    if (this.search) f.search = this.search;
    if (this.statusFilter) f.status = this.statusFilter;
    if (this.severityFilter) f.severity = this.severityFilter;
    this.listRequest = this.api.clientList(f).pipe(
      takeUntil(this.destroy$),
      timeout(10000),
      finalize(() => { if (version === this.listVersion) { this.loading = false; this.cdr.markForCheck(); } }),
    ).subscribe({
      next: (d: any) => {
        if (version !== this.listVersion) return;
        const arr = Array.isArray(d) ? d : (d?.data ?? d?.items ?? []);
        this.settle(arr);
      },
      error: () => {
        if (version !== this.listVersion) return;
        this.listError = 'Notices could not be loaded. Retry to refresh this list.';
        this.settle([]);
      },
    });
  }

  loadDetail(id: string) {
    if (this.selected?.id !== id) return;
    const version = ++this.detailVersion;
    this.detailRequest?.unsubscribe();
    this.detail = null;
    this.detailError = '';
    this.detailLoading = true;
    this.detailRequest = this.api.clientGetOne(id).pipe(
      takeUntil(this.destroy$), timeout(15000),
      finalize(() => { if (version === this.detailVersion) { this.detailLoading = false; this.cdr.markForCheck(); } }),
    ).subscribe({
      next: d => {
        if (version !== this.detailVersion || this.selected?.id !== id) return;
        if (d?.id === id) this.detail = d;
        else this.detailError = 'Notice details could not be loaded. Retry to refresh this notice.';
        this.cdr.markForCheck();
      },
      error: () => {
        if (version !== this.detailVersion || this.selected?.id !== id) return;
        this.detailError = 'Notice details could not be loaded. Retry to refresh this notice.';
        this.cdr.markForCheck();
      },
    });
  }

  openDocument(document: { fileUrl: string; fileName: string }) {
    this.files.open(document.fileUrl, document.fileName).pipe(takeUntil(this.destroy$)).subscribe({
      error: async (err) => this.toast.error(await downloadErrorMessage(err, 'Unable to open this document. Please try again.')),
    });
  }

  toggleNotice(notice: Notice) {
    if (this.selected?.id === notice.id) { this.closeDetail(); return; }
    this.selected = notice;
    this.loadDetail(notice.id);
  }

  retryDetail() {
    if (this.selected) this.loadDetail(this.selected.id);
  }

  closeDetail() {
    this.detailVersion++;
    this.detailRequest?.unsubscribe();
    this.selected = null;
    this.detail = null;
    this.detailLoading = false;
    this.detailError = '';
  }

  severityColor(s: string) {
    if (s === 'CRITICAL') return 'text-red-700 bg-red-50 border-red-200';
    if (s === 'HIGH') return 'text-orange-700 bg-orange-50 border-orange-200';
    if (s === 'MEDIUM') return 'text-yellow-700 bg-yellow-50 border-yellow-200';
    return 'text-green-700 bg-green-50 border-green-200';
  }
  statusColor(s: string) {
    if (s === 'CLOSED') return 'text-green-700 bg-green-50';
    if (s === 'ESCALATED') return 'text-red-700 bg-red-50';
    if (s === 'ACTION_REQUIRED') return 'text-orange-700 bg-orange-50';
    return 'text-gray-700 bg-gray-50';
  }
  isOverdue(n: Notice) { return !!n.responseDueDate && n.responseDueDate < new Date().toISOString().slice(0,10) && n.status !== 'CLOSED'; }
  trackById(_: number, item: any) { return item.id; }
}
