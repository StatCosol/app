import { BranchFilterComponent, BranchLabelOption } from '../../../shared/ui/branch-filter/branch-filter.component';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject, forkJoin, of } from 'rxjs';
import { catchError, finalize, takeUntil } from 'rxjs/operators';

import {
  ActionButtonComponent,
  EmptyStateComponent,
  LoadingSpinnerComponent,
  PageHeaderComponent,
  StatusBadgeComponent,
} from '../../../shared/ui';
import { ToastService } from '../../../shared/toast/toast.service';
import { describeApiError } from '../../../shared/utils/api-error.util';
import {
  BranchApprovalsApiService,
  PendingLeave,
  PendingNomination,
} from './branch-approvals-api.service';

type ApprovalType = 'LEAVE' | 'NOMINATION';
type QueueTab = 'ALL' | ApprovalType;
type AgeingFilter = 'ALL' | '0_3' | '4_7' | '8_PLUS';
type SortOrder = 'AGE_DESC' | 'AGE_ASC' | 'NEWEST' | 'OLDEST';

interface TimelineEvent {
  label: string;
  timeLabel: string;
  note?: string;
}

interface CompareRow {
  field: string;
  before: string;
  after: string;
}

interface DecisionAuditEntry {
  id: string;
  type: ApprovalType;
  action: 'APPROVED' | 'REJECTED';
  actor: string;
  at: string;
  note?: string;
  reason?: string;
  summary: string;
}

interface UnifiedApprovalItem {
  id: string;
  type: ApprovalType;
  employeeId: string;
  employeeName: string;
  branchId?: string | null;
  status: string;
  submittedAt: string | null;
  ageingDays: number;
  summary: string;
  raw: PendingLeave | PendingNomination;
}

@Component({
  standalone: true,
  selector: 'app-client-unified-approvals',
  imports: [BranchFilterComponent,
    CommonModule,
    FormsModule,
    PageHeaderComponent,
    ActionButtonComponent,
    StatusBadgeComponent,
    LoadingSpinnerComponent,
    EmptyStateComponent,
  ],
  template: `
    <div class="page-wrap">
      <ui-page-header
        eyebrow="CLIENT WORKSPACE"
        title="Approvals Workbench"
        subtitle="Unified queue for leave and nomination approvals with comparison and decision timeline."
        [badge]="!loading && !loadErrors.length ? allCount + ' Pending' : ''"
        [badgeTone]="ageingCount8Plus > 0 ? 'amber' : 'default'">
        <ui-button variant="secondary" size="sm" icon="refresh" [loading]="loading" (clicked)="load()">Refresh</ui-button>
      </ui-page-header>

      <section class="workspace-card mb-4">
        <div class="tabs">
          <button [class.active]="activeTab === 'ALL'" (click)="setTab('ALL')">
            All ({{ loading ? 'Loading' : loadErrors.length ? 'Unavailable' : allCount }})
          </button>
          <button [class.active]="activeTab === 'LEAVE'" (click)="setTab('LEAVE')">
            Leave ({{ loading ? 'Loading' : loadErrors.length ? 'Unavailable' : leaveCount }})
          </button>
          <button [class.active]="activeTab === 'NOMINATION'" (click)="setTab('NOMINATION')">
            Nomination ({{ loading ? 'Loading' : loadErrors.length ? 'Unavailable' : nominationCount }})
          </button>
        </div>
        <div class="filter-row aligned-filter-controls">
          <label>
            <span>Search</span>
            <input autocomplete="off" id="cua-search-text" name="searchText"
              type="text"
              [(ngModel)]="searchText"
              (ngModelChange)="applyFilters()"
              placeholder="Employee name, type, summary" />
          </label>
          <label>
            <span>Ageing</span>
            <select id="cua-ageing-filter" name="ageingFilter" [(ngModel)]="ageingFilter" (ngModelChange)="applyFilters()">
              <option value="ALL">All</option>
              <option value="0_3">0-3 days</option>
              <option value="4_7">4-7 days</option>
              <option value="8_PLUS">8+ days</option>
            </select>
          </label>
          <ui-branch-filter inputId="cua-branch-filter" [(value)]="branchFilter" (optionsLoaded)="branchOptions = $event" />
          <div class="field-action-group">
          <label class="action-field">
            <span>Sort</span>
            <select id="cua-sort-order" name="sortOrder" [(ngModel)]="sortOrder" (ngModelChange)="applyFilters()">
              <option value="AGE_DESC">Ageing high to low</option>
              <option value="AGE_ASC">Ageing low to high</option>
              <option value="NEWEST">Newest submitted</option>
              <option value="OLDEST">Oldest submitted</option>
            </select>
          </label>
          <div class="filter-actions attached-actions">
            <ui-button size="sm" variant="secondary" [disabled]="loading" (clicked)="load()" icon="search">
              Apply
            </ui-button>
            <ui-button size="sm" variant="ghost" [disabled]="loading" (clicked)="clearFilters()" icon="undo">
              Reset
            </ui-button>
          </div>
          </div>
        </div>
        <div class="ageing-cards">
          <div class="age-card">
            <div class="k">0-3d</div>
            <div class="v">{{ loading ? 'Loading' : loadErrors.length ? 'Unavailable' : ageingCount0to3 }}</div>
          </div>
          <div class="age-card">
            <div class="k">4-7d</div>
            <div class="v">{{ loading ? 'Loading' : loadErrors.length ? 'Unavailable' : ageingCount4to7 }}</div>
          </div>
          <div class="age-card danger">
            <div class="k">8+d</div>
            <div class="v">{{ loading ? 'Loading' : loadErrors.length ? 'Unavailable' : ageingCount8Plus }}</div>
          </div>
        </div>
      </section>

      @if (loading) {
<ui-loading-spinner text="Loading approvals..." size="lg"></ui-loading-spinner>
}

      @if (!loading) {
<section class="grid-layout">
        <article class="workspace-card">
          <div class="section-head">
            <h3>Approval Queue</h3>
            <span class="muted">{{ filteredQueue.length }} {{ loadErrors.length ? 'loaded item(s); totals unavailable' : 'item(s)' }}</span>
          </div>

          @if (loadErrors.length) {
            <div class="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 mb-3 flex items-start justify-between gap-3" role="alert">
              <div class="space-y-1">
                @for (e of loadErrors; track e) { <div>{{ e }}</div> }
              </div>
              <button type="button" class="standard-action inline-flex items-center px-3 py-1.5 rounded-lg bg-white border border-red-200 text-red-700 text-xs font-semibold hover:bg-red-50 shrink-0" (click)="load()">Retry</button>
            </div>
          }
          @if (!filteredQueue.length && !loadErrors.length) {
<ui-empty-state
           
            title="No pending approvals"
            description="No leave or nomination approvals match the current filters.">
          </ui-empty-state>
}

          @if (filteredQueue.length) {
<div class="queue-list">
            @for (item of filteredQueue; track trackById($index, item)) {
<button
              class="queue-row"
             
              [class.selected]="selected?.id === item.id && selected?.type === item.type"
              (click)="select(item)">
              <div class="row-top">
                <span class="type-chip" [class.nom]="item.type === 'NOMINATION'">{{ item.type }}</span>
                <span class="emp">{{ item.employeeName || 'Employee name unavailable' }}</span>
                <span class="ageing" [class.ageing-high]="item.ageingDays >= 8">{{ item.ageingDays }}d</span>
              </div>
              <div class="row-meta">
                <span>{{ item.summary }}</span>
                @if (item.branchId) {
<span>Branch: {{ branchLabel(item.branchId) }}</span>
}
                <span>{{ item.submittedAt | date:'dd MMM yyyy' }}</span>
              </div>
            </button>
}
          </div>
}
        </article>

        @if (selected) {
<article class="workspace-card">
          <div class="section-head">
            <h3>Approval Detail</h3>
            <ui-status-badge [status]="selected.status || 'PENDING'"></ui-status-badge>
          </div>

          <div class="detail-head">
            <div>
              <div class="label">Employee</div>
              <div class="value">{{ selected.employeeName || 'Employee name unavailable' }}</div>
            </div>
            <div>
              <div class="label">Type</div>
              <div class="value">{{ selected.type }}</div>
            </div>
            <div>
              <div class="label">Ageing</div>
              <div class="value">{{ selected.ageingDays }} day(s)</div>
            </div>
            <div>
              <div class="label">Branch</div>
              <div class="value">{{ branchLabel(selected.branchId) }}</div>
            </div>
          </div>

          <div class="compare-grid">
            <section class="compare-card full">
              <h4>Before / After Compare</h4>
              <div class="compare-table-head">
                <span>Field</span>
                <span>Before</span>
                <span>After</span>
              </div>
              @for (row of compareRows(selected); track trackByCompareField($index, row)) {
<div class="compare-table-row">
                <span class="f">{{ row.field }}</span>
                <span>{{ row.before }}</span>
                <span [class.pending-after]="row.after === 'Pending decision'">{{ row.after }}</span>
              </div>
}
            </section>
          </div>

          <label class="field">
            <span>Decision Notes</span>
            <textarea autocomplete="off" id="cua-decision-notes" name="decisionNotes"
              rows="2"
              [(ngModel)]="decisionNotes"
              (ngModelChange)="refreshTimeline()"
              placeholder="Optional notes for approval history">
            </textarea>
          </label>

          @if (decisionType === 'REJECT') {
<label class="field">
            <span>Rejection Reason <em>*</em></span>
            <textarea autocomplete="off" id="cua-rejection-reason" name="rejectionReason"
              rows="2"
              [(ngModel)]="rejectionReason"
              (ngModelChange)="refreshTimeline()"
              placeholder="Reason required for rejection">
            </textarea>
          </label>
}

          <div class="inline-actions">
            <ui-button
              variant="primary"
              [disabled]="actionBusy"
              [loading]="actionBusy && decisionType === 'APPROVE'"
              (clicked)="approveSelected()" icon="check-circle" [iconOnly]="true" label="Approve">
              Approve
            </ui-button>
            <ui-button
              variant="danger"
              [disabled]="actionBusy"
              [loading]="actionBusy && decisionType === 'REJECT'"
              (clicked)="rejectSelected()" icon="x-circle" [iconOnly]="true" label="Reject">
              Reject
            </ui-button>
          </div>

          <section class="timeline">
            <h4>Decision Timeline</h4>
            @for (ev of timelineEvents; track trackByLabel($index, ev)) {
<article class="timeline-row">
              <div class="dot"></div>
              <div>
                <div class="event">{{ ev.label }}</div>
                <div class="time">{{ ev.timeLabel }}</div>
                @if (ev.note) {
<div class="note">{{ ev.note }}</div>
}
              </div>
            </article>
}
          </section>

          <section class="timeline mt-2">
            <h4>Audit Trail (Current Session)</h4>
            @for (ev of selectedAuditTrail; track trackByAudit($index, ev)) {
<article
              class="timeline-row"
             
              [class.audit-row]="true">
              <div class="dot" [class.reject-dot]="ev.action === 'REJECTED'"></div>
              <div>
                <div class="event">{{ ev.action }} by {{ ev.actor }}</div>
                <div class="time">{{ formatDate(ev.at) }}</div>
                @if (ev.reason) {
<div class="note">Reason: {{ ev.reason }}</div>
}
                @if (ev.note) {
<div class="note">Note: {{ ev.note }}</div>
}
              </div>
            </article>
}
            @if (!selectedAuditTrail.length) {
<div class="muted">
              No session decisions recorded for this item yet.
            </div>
}
          </section>
        </article>
} @else {

        <article class="workspace-card">
          <ui-empty-state
            title="Select an approval item"
            description="Choose any queue item to review details and take action.">
          </ui-empty-state>
        </article>
      
}
      </section>
}

      
    </div>
  `,
  styles: [`
    .page-wrap { max-width: 1280px; margin: 0 auto; padding: 1rem; }
    .workspace-card { background: #fff; border: 1px solid #e5e7eb; border-radius: 14px; padding: 1rem; box-shadow: 0 6px 20px rgba(15, 23, 42, .04); }
    .grid-layout { display: grid; grid-template-columns: 1fr 1.25fr; gap: 1rem; }
    .tabs { display: flex; gap: .5rem; flex-wrap: wrap; margin-bottom: .7rem; }
    .tabs button { border: 1px solid #d1d5db; background: #fff; border-radius: 999px; padding: .3rem .7rem; font-size: .78rem; font-weight: 700; color: #374151; }
    .tabs button.active { background: #0A1F44; color: #fff; border-color: #0A1F44; }
    .filter-row { display: grid; align-items: end; grid-template-columns: minmax(0, 1fr) 140px minmax(0, 1fr) minmax(280px, 1.4fr); gap: .65rem; }
    .filter-actions { display: flex; align-items: end; gap: .45rem; }
    label { display: flex; flex-direction: column; gap: .35rem; }
    label > span { color: #4b5563; font-size: .78rem; font-weight: 600; }
    input, select, textarea { width: 100%; border: 1px solid #d1d5db; border-radius: 10px; padding: .5rem .6rem; font-size: .84rem; }
    .ageing-cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: .55rem; margin-top: .65rem; }
    .age-card { border: 1px solid #e5e7eb; border-radius: 10px; padding: .45rem .55rem; background: #f8fafc; }
    .age-card .k { color: #5b6472; font-size: .72rem; font-weight: 700; text-transform: uppercase; }
    .age-card .v { color: #111827; font-size: 1.1rem; font-weight: 700; line-height: 1.1; margin-top: .2rem; }
    .age-card.danger { border-color: #fecaca; background: #fef2f2; }
    .age-card.danger .v { color: #991b1b; }
    .section-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: .65rem; gap: .5rem; }
    .section-head h3 { margin: 0; font-size: 1rem; font-weight: 700; color: #111827; }
    .muted { color: #5b6472; font-size: .75rem; }
    .queue-list { display: flex; flex-direction: column; gap: .55rem; max-height: 68vh; overflow: auto; }
    .queue-row { text-align: left; border: 1px solid #e5e7eb; border-radius: 12px; background: #fff; padding: .65rem; }
    .queue-row.selected { border-color: #93c5fd; background: #eff6ff; }
    .row-top { display: flex; align-items: center; gap: .45rem; }
    .row-meta { display: flex; justify-content: space-between; gap: .45rem; margin-top: .3rem; color: #5b6472; font-size: .74rem; }
    .type-chip { border: 1px solid #bfdbfe; background: #eff6ff; color: #1d4ed8; font-size: .68rem; font-weight: 700; border-radius: 999px; padding: .1rem .45rem; }
    .type-chip.nom { border-color: #fbcfe8; background: #fdf2f8; color: #be185d; }
    .emp { font-weight: 600; color: #111827; font-size: .82rem; flex: 1; }
    .ageing { font-size: .72rem; font-weight: 700; color: #374151; border: 1px solid #e5e7eb; border-radius: 999px; padding: .05rem .45rem; }
    .ageing-high { color: #b91c1c; border-color: #fecaca; background: #fef2f2; }
    .detail-head { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: .55rem; margin-bottom: .7rem; }
    .label { color: #5b6472; font-size: .73rem; }
    .value { color: #111827; font-size: .83rem; font-weight: 600; }
    .compare-grid { display: grid; grid-template-columns: 1fr; gap: .65rem; margin-bottom: .75rem; }
    .compare-card { border: 1px solid #e5e7eb; border-radius: 10px; padding: .6rem; }
    .compare-card.full { width: 100%; }
    .compare-card h4 { margin: 0 0 .45rem; font-size: .82rem; color: #111827; }
    .item-line { font-size: .78rem; color: #1f2937; margin-bottom: .22rem; }
    .compare-table-head,
    .compare-table-row { display: grid; grid-template-columns: 180px 1fr 1fr; gap: .55rem; align-items: center; }
    .compare-table-head { color: #5b6472; font-size: .72rem; font-weight: 700; text-transform: uppercase; margin-bottom: .3rem; }
    .compare-table-row { border-top: 1px solid #f1f5f9; padding: .32rem 0; font-size: .78rem; color: #1f2937; }
    .compare-table-row .f { color: #4b5563; font-weight: 600; }
    .pending-after { color: #5b6472; font-style: italic; }
    .field { margin-bottom: .6rem; }
    .field em { color: #dc2626; font-style: normal; }
    .inline-actions { display: flex; gap: .45rem; margin-bottom: .75rem; flex-wrap: wrap; }
    .timeline h4 { margin: 0 0 .45rem; font-size: .82rem; color: #111827; }
    .timeline-row { display: flex; gap: .45rem; margin-bottom: .4rem; }
    .dot { width: .58rem; height: .58rem; border-radius: 999px; background: #2563eb; margin-top: .3rem; flex-shrink: 0; }
    .reject-dot { background: #dc2626; }
    .event { font-size: .79rem; color: #111827; font-weight: 600; }
    .time { font-size: .72rem; color: #5b6472; }
    .note { font-size: .75rem; color: #374151; margin-top: .1rem; }
    .mt-2 { margin-top: .6rem; }
    @media (max-width: 980px) {
      .grid-layout, .filter-row, .compare-grid, .detail-head { grid-template-columns: 1fr; }
      .compare-table-head,
      .compare-table-row { grid-template-columns: 1fr; }
      .ageing-cards { grid-template-columns: 1fr; }
    }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ClientUnifiedApprovalsComponent implements OnInit, OnDestroy {
  private readonly destroy$ = new Subject<void>();
  private destroyed = false;
  private loadVersion = 0;
  private readonly completedAtLoad = new Map<string, number>();

  loading = false;
  actionBusy = false;

  activeTab: QueueTab = 'ALL';
  ageingFilter: AgeingFilter = 'ALL';
  searchText = '';
  branchFilter = '';
  branchOptions: BranchLabelOption[] = [];
  branchLabel(id?: string | null): string { return id ? this.branchOptions.find(b => b.id === id)?.label || 'Branch name unavailable' : 'All branches'; }

  sortOrder: SortOrder = 'AGE_DESC';

  queue: UnifiedApprovalItem[] = [];
  filteredQueue: UnifiedApprovalItem[] = [];
  selected: UnifiedApprovalItem | null = null;

  timelineEvents: TimelineEvent[] = [];
  decisionType: 'APPROVE' | 'REJECT' | '' = '';
  decisionNotes = '';
  rejectionReason = '';

  allCount = 0;
  leaveCount = 0;
  nominationCount = 0;
  /** Failed loads, shown — they used to read as "No pending approvals". */
  loadErrors: string[] = [];
  ageingCount0to3 = 0;
  ageingCount4to7 = 0;
  ageingCount8Plus = 0;

  private auditTrail: DecisionAuditEntry[] = [];

  constructor(
    private readonly approvalsApi: BranchApprovalsApiService,
    private readonly toast: ToastService,
    private readonly cdr: ChangeDetectorRef,
  ) {}

  ngOnInit(): void {
    this.load();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.destroy$.next();
    this.destroy$.complete();
  }

  load(): void {
    if (this.destroyed) return;
    const version = ++this.loadVersion;
    const current = () => !this.destroyed && version === this.loadVersion;
    const errors: string[] = [];
    this.loading = true;
    this.loadErrors = [];
    const branchId = this.branchFilter.trim() || undefined;
    forkJoin({
      leaves: this.approvalsApi
        .listPendingLeaves(branchId)
        .pipe(
          catchError((e) => {
            errors.push('Could not load leave approvals: ' + describeApiError(e, 'Please try again.'));
            return of([] as PendingLeave[]);
          }),
        ),
      nominations: this.approvalsApi
        .listPendingNominations(branchId)
        .pipe(
          catchError((e) => {
            errors.push('Could not load nomination approvals: ' + describeApiError(e, 'Please try again.'));
            return of([] as PendingNomination[]);
          }),
        ),
    })
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          if (!current()) return;
          this.loading = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: ({ leaves, nominations }) => {
          if (!current()) return;
          this.loadErrors = errors;
          this.queue = [
            ...leaves.map((lv) => this.mapLeave(lv)),
            ...nominations.map((nom) => this.mapNomination(nom)),
          ].filter(item => (this.completedAtLoad.get(this.itemKey(item)) ?? -1) < version);

          this.allCount = this.queue.length;
          this.leaveCount = this.queue.filter((x) => x.type === 'LEAVE').length;
          this.nominationCount = this.queue.filter((x) => x.type === 'NOMINATION').length;

          this.applyFilters();
          if (!this.selected && this.filteredQueue.length) {
            this.select(this.filteredQueue[0]);
          } else if (this.selected) {
            const found = this.filteredQueue.find(
              (x) => x.id === this.selected?.id && x.type === this.selected?.type,
            );
            this.selected = found || null;
            if (this.selected) {
              this.buildTimeline(this.selected);
            } else {
              this.timelineEvents = [];
            }
          }
        },
        error: () => {
          if (!current()) return;
          this.toast.error('Could not load approvals queue.');
          this.queue = [];
          this.filteredQueue = [];
          this.selected = null;
          this.timelineEvents = [];
        },
      });
  }

  setTab(tab: QueueTab): void {
    this.activeTab = tab;
    this.applyFilters();
  }

  applyFilters(): void {
    const text = this.searchText.trim().toLowerCase();
    this.filteredQueue = this.queue.filter((item) => {
      if (this.activeTab !== 'ALL' && item.type !== this.activeTab) return false;
      if (!this.matchesAgeing(item.ageingDays, this.ageingFilter)) return false;
      if (this.branchFilter.trim()) {
        const branch = String(item.branchId || '').toLowerCase();
        if (!branch.includes(this.branchFilter.trim().toLowerCase())) return false;
      }
      if (!text) return true;
      return (
        item.employeeName.toLowerCase().includes(text) ||
        item.employeeId.toLowerCase().includes(text) ||
        item.type.toLowerCase().includes(text) ||
        item.summary.toLowerCase().includes(text) ||
        item.id.toLowerCase().includes(text)
      );
    });
    this.filteredQueue = this.sortQueue(this.filteredQueue, this.sortOrder);
    this.updateAgeingCounts();
  }

  clearFilters(): void {
    this.searchText = '';
    this.ageingFilter = 'ALL';
    this.sortOrder = 'AGE_DESC';
    this.branchFilter = '';
    this.load();
  }

  select(item: UnifiedApprovalItem): void {
    this.selected = item;
    this.decisionType = '';
    this.decisionNotes = '';
    this.rejectionReason = '';
    this.buildTimeline(item);
  }

  approveSelected(): void {
    if (!this.canDecideSelected()) return;
    const item = this.selected!;
    const notes = this.decisionNotes;
    this.decisionType = 'APPROVE';
    this.buildTimeline(item);
    this.actionBusy = true;
    const req =
      item.type === 'LEAVE'
        ? this.approvalsApi.approveLeave(item.id)
        : this.approvalsApi.approveNomination(item.id);

    req.pipe(
      takeUntil(this.destroy$),
      finalize(() => {
        this.actionBusy = false;
        if (!this.destroyed) this.cdr.markForCheck();
      }),
    ).subscribe({
      next: () => {
        this.toast.success(`${item.type} request approved.`);
        this.pushAudit('APPROVED', item, notes);
        this.completeDecision(item);
      },
      error: () => {
        this.toast.error('Could not approve this request.');
      },
    });
  }

  rejectSelected(): void {
    if (!this.canDecideSelected()) return;
    this.decisionType = 'REJECT';
    this.buildTimeline(this.selected!);
    if (!this.rejectionReason.trim()) {
      this.toast.info('Enter rejection reason before rejecting.');
      return;
    }
    this.actionBusy = true;
    const reason = this.rejectionReason.trim();
    const item = this.selected!;
    const notes = this.decisionNotes;
    const req =
      item.type === 'LEAVE'
        ? this.approvalsApi.rejectLeave(item.id, reason)
        : this.approvalsApi.rejectNomination(item.id, reason);

    req.pipe(
      takeUntil(this.destroy$),
      finalize(() => {
        this.actionBusy = false;
        if (!this.destroyed) this.cdr.markForCheck();
      }),
    ).subscribe({
      next: () => {
        this.toast.success(`${item.type} request rejected.`);
        this.pushAudit('REJECTED', item, notes, reason);
        this.completeDecision(item);
      },
      error: () => {
        this.toast.error('Could not reject this request.');
      },
    });
  }

  beforeLines(item: UnifiedApprovalItem): string[] {
    if (item.type === 'LEAVE') {
      const raw = item.raw as PendingLeave;
      return [
        `Type: ${raw.leaveTypeCode}`,
        `Period: ${raw.fromDate} to ${raw.toDate}`,
        `Days: ${raw.numberOfDays}`,
        `Reason: ${raw.reason || '-'}`,
      ];
    }

    const raw = item.raw as PendingNomination;
    const members = raw.members?.length || 0;
    return [
      `Nomination Type: ${raw.nominationType}`,
      `Members: ${members}`,
      `Witness: ${raw.witnessName || '-'}`,
      `Declaration: ${raw.declarationDate || '-'}`,
    ];
  }

  trackById(_index: number, row: UnifiedApprovalItem): string {
    return `${row.type}-${row.id}`;
  }

  trackByLabel(_index: number, row: TimelineEvent): string {
    return `${row.label}-${row.timeLabel}-${_index}`;
  }

  trackByCompareField(_index: number, row: CompareRow): string {
    return row.field;
  }

  trackByAudit(_index: number, row: DecisionAuditEntry): string {
    return `${row.id}-${row.action}-${row.at}`;
  }

  get selectedAuditTrail(): DecisionAuditEntry[] {
    if (!this.selected) return [];
    return this.auditTrail.filter(
      (ev) => ev.id === this.selected?.id && ev.type === this.selected?.type,
    );
  }

  refreshTimeline(): void {
    if (!this.selected) return;
    this.buildTimeline(this.selected);
  }

  private mapLeave(lv: PendingLeave): UnifiedApprovalItem {
    const submittedAt = lv.appliedAt || null;
    return {
      id: lv.id,
      type: 'LEAVE',
      employeeId: String(lv.employeeId || ''),
      employeeName: String(lv.employeeName || lv.employeeCode || 'Employee name unavailable'),
      branchId: (String((lv as any)?.branchId || '') || null),
      status: String(lv.status || 'PENDING'),
      submittedAt,
      ageingDays: this.ageingDays(submittedAt || lv.fromDate),
      summary: `${lv.leaveTypeCode} - ${lv.fromDate} to ${lv.toDate} - ${lv.numberOfDays} day(s)`,
      raw: lv,
    };
  }

  private mapNomination(nom: PendingNomination): UnifiedApprovalItem {
    const submittedAt = nom.submittedAt || null;
    const memberCount = nom.members?.length || 0;
    return {
      id: nom.id,
      type: 'NOMINATION',
      employeeId: String(nom.employeeId || ''),
      employeeName: String(nom.employeeName || nom.employeeCode || 'Employee name unavailable'),
      branchId: (String((nom as any)?.branchId || '') || null),
      status: String(nom.status || 'PENDING'),
      submittedAt,
      ageingDays: this.ageingDays(submittedAt || nom.declarationDate || null),
      summary: `${nom.nominationType} - ${memberCount} nominee(s)`,
      raw: nom,
    };
  }

  private buildTimeline(item: UnifiedApprovalItem): void {
    const events: TimelineEvent[] = [];
    events.push({
      label: 'Submitted',
      timeLabel: item.submittedAt ? this.formatDate(item.submittedAt) : '-',
      note: item.summary,
    });
    events.push({
      label: 'Pending Review',
      timeLabel: `Ageing ${item.ageingDays} day(s)`,
    });
    if (this.decisionType === 'APPROVE') {
      events.push({
        label: 'Approval Selected',
        timeLabel: 'Current draft decision',
        note: this.decisionNotes || undefined,
      });
    }
    if (this.decisionType === 'REJECT') {
      events.push({
        label: 'Rejection Selected',
        timeLabel: 'Current draft decision',
        note: this.rejectionReason || this.decisionNotes || undefined,
      });
    }
    this.timelineEvents = events;
  }

  private updateAgeingCounts(): void {
    const branch = this.branchFilter.trim().toLowerCase();
    const items = this.queue.filter((x) => {
      if (this.activeTab !== 'ALL' && x.type !== this.activeTab) return false;
      if (branch) {
        const bid = String(x.branchId || '').toLowerCase();
        if (!bid.includes(branch)) return false;
      }
      return true;
    });
    this.ageingCount0to3 = items.filter((x) => x.ageingDays <= 3).length;
    this.ageingCount4to7 = items.filter((x) => x.ageingDays >= 4 && x.ageingDays <= 7).length;
    this.ageingCount8Plus = items.filter((x) => x.ageingDays >= 8).length;
  }

  private sortQueue(items: UnifiedApprovalItem[], sort: SortOrder): UnifiedApprovalItem[] {
    const sorted = [...items];
    if (sort === 'AGE_ASC') {
      sorted.sort((a, b) => a.ageingDays - b.ageingDays);
      return sorted;
    }
    if (sort === 'NEWEST') {
      sorted.sort((a, b) => this.sortByDateDesc(a.submittedAt, b.submittedAt));
      return sorted;
    }
    if (sort === 'OLDEST') {
      sorted.sort((a, b) => this.sortByDateAsc(a.submittedAt, b.submittedAt));
      return sorted;
    }
    sorted.sort((a, b) => b.ageingDays - a.ageingDays);
    return sorted;
  }

  private sortByDateDesc(a?: string | null, b?: string | null): number {
    const ta = a ? new Date(a).getTime() : 0;
    const tb = b ? new Date(b).getTime() : 0;
    return tb - ta;
  }

  private sortByDateAsc(a?: string | null, b?: string | null): number {
    const ta = a ? new Date(a).getTime() : 0;
    const tb = b ? new Date(b).getTime() : 0;
    return ta - tb;
  }

  private canDecideSelected(): boolean {
    return !this.destroyed && !this.loading && !this.actionBusy && !!this.selected
      && this.filteredQueue.some(item => this.itemKey(item) === this.itemKey(this.selected!));
  }

  private itemKey(item: UnifiedApprovalItem): string { return `${item.type}:${item.id}`; }

  private completeDecision(item: UnifiedApprovalItem): void {
    const key = this.itemKey(item);
    // Only an older read is stale; a fresh read may contain a resubmission.
    this.completedAtLoad.set(key, this.loadVersion);
    this.queue = this.queue.filter(row => this.itemKey(row) !== key);
    this.allCount = this.queue.length;
    this.leaveCount = this.queue.filter(row => row.type === 'LEAVE').length;
    this.nominationCount = this.queue.filter(row => row.type === 'NOMINATION').length;
    this.applyFilters();
    if (this.selected && this.itemKey(this.selected) === key) {
      this.selected = null;
      this.timelineEvents = [];
      this.decisionType = '';
      this.decisionNotes = '';
      this.rejectionReason = '';
      if (this.filteredQueue.length) this.select(this.filteredQueue[0]);
    }
  }

  private pushAudit(action: 'APPROVED' | 'REJECTED', item: UnifiedApprovalItem, notes: string, reason?: string): void {
    this.auditTrail.unshift({
      id: item.id,
      type: item.type,
      action,
      actor: 'You',
      at: new Date().toISOString(),
      note: notes || undefined,
      reason,
      summary: item.summary,
    });
  }

  compareRows(item: UnifiedApprovalItem): CompareRow[] {
    const rows: CompareRow[] = [];
    const statusAfter =
      this.decisionType === 'APPROVE'
        ? 'APPROVED'
        : this.decisionType === 'REJECT'
          ? 'REJECTED'
          : 'Pending decision';

    rows.push({ field: 'Status', before: item.status || 'PENDING', after: statusAfter });
    rows.push({
      field: 'Decision Notes',
      before: '-',
      after: this.decisionNotes.trim() ? this.decisionNotes.trim() : 'Pending decision',
    });

    if (item.type === 'LEAVE') {
      const raw = item.raw as PendingLeave;
      rows.push({ field: 'Leave Type', before: raw.leaveTypeCode, after: raw.leaveTypeCode });
      rows.push({
        field: 'Period',
        before: `${raw.fromDate} to ${raw.toDate}`,
        after: `${raw.fromDate} to ${raw.toDate}`,
      });
      rows.push({ field: 'Days', before: String(raw.numberOfDays), after: String(raw.numberOfDays) });
      rows.push({ field: 'Reason', before: raw.reason || '-', after: raw.reason || '-' });
      if (this.decisionType === 'REJECT') {
        rows.push({
          field: 'Rejection Reason',
          before: '-',
          after: this.rejectionReason.trim() || 'Pending decision',
        });
      }
      return rows;
    }

    const raw = item.raw as PendingNomination;
    const memberCount = raw.members?.length || 0;
    rows.push({
      field: 'Nomination Type',
      before: raw.nominationType || '-',
      after: raw.nominationType || '-',
    });
    rows.push({ field: 'Members', before: String(memberCount), after: String(memberCount) });
    rows.push({ field: 'Witness', before: raw.witnessName || '-', after: raw.witnessName || '-' });
    rows.push({
      field: 'Declaration',
      before: raw.declarationDate || '-',
      after: raw.declarationDate || '-',
    });
    if (this.decisionType === 'REJECT') {
      rows.push({
        field: 'Rejection Reason',
        before: '-',
        after: this.rejectionReason.trim() || 'Pending decision',
      });
    }
    return rows;
  }

  private matchesAgeing(days: number, filter: AgeingFilter): boolean {
    if (filter === 'ALL') return true;
    if (filter === '0_3') return days <= 3;
    if (filter === '4_7') return days >= 4 && days <= 7;
    return days >= 8;
  }

  private ageingDays(rawDate: string | null): number {
    if (!rawDate) return 0;
    const t = new Date(rawDate).getTime();
    if (Number.isNaN(t)) return 0;
    const now = Date.now();
    const diff = Math.floor((now - t) / (1000 * 60 * 60 * 24));
    return diff < 0 ? 0 : diff;
  }

  formatDate(rawDate: string): string {
    const d = new Date(rawDate);
    if (Number.isNaN(d.getTime())) return rawDate;
    return d.toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
}
