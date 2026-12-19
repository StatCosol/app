import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { Subject } from 'rxjs';
import { finalize, takeUntil } from 'rxjs/operators';
import { BranchApprovalsApiService, PendingNomination } from './branch-approvals-api.service';
import { ToastService } from '../../../shared/toast/toast.service';
import { describeApiError } from '../../../shared/utils/api-error.util';
import { PageHeaderComponent } from '../../../shared/ui';

@Component({
  selector: 'app-nomination-approvals',
  standalone: true,
  imports: [IconComponent, FormsModule, PageHeaderComponent],
  template: `
    <div class="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      <ui-page-header
        title="Nomination Approvals"
        subtitle="Review pending statutory nominations"
        [breadcrumbs]="[{ label: 'Approvals Centre', route: '/client/approvals' }, { label: 'Nomination Approvals' }]">
      </ui-page-header>

      @if (loading) {
<div class="text-gray-500 text-sm">Loading pending nominations...</div>
}

      @if (!loading && loadError) {
        <div class="text-sm text-red-600" role="alert">Could not load nomination approvals: {{ loadError }}
          <button type="button" class="standard-action btn-secondary" (click)="load()">Retry</button>
        </div>
      }
      @if (!loading && !loadError && !nominations.length) {
<div
           class="bg-white border rounded-xl p-8 text-center text-gray-500">
        No pending nominations to review.
      </div>
}

      @for (nom of nominations; track nom) {
<div class="approval-card">
        <div class="flex items-start justify-between gap-4">
          <div class="flex-1">
            <div class="flex items-center gap-3 mb-2">
              <span class="type-badge">{{ nom.nominationType }}</span>
              <span class="text-sm font-medium text-gray-700">{{ nom.employeeName || nom.employeeCode || 'Employee name unavailable' }}</span>
              @if (nom.submittedAt) {
<span class="text-xs text-gray-400">Submitted {{ nom.submittedAt }}</span>
}
            </div>

            @if (nom.members?.length) {
<div class="mb-2">
              <div class="member-grid header">
                <span>Nominee</span><span>Relationship</span><span>Share %</span>
              </div>
              @for (m of nom.members; track m) {
<div class="member-grid">
                <span>{{ m.memberName }}</span>
                <span>{{ m.relationship || '-' }}</span>
                <span>{{ m.sharePct }}%</span>
              </div>
}
            </div>
}

            @if (nom.witnessName) {
<div class="text-xs text-gray-500">
              Witness: {{ nom.witnessName }}
            </div>
}
          </div>

          <div class="flex flex-col gap-2 min-w-[160px]">
            <button (click)="approve(nom)" class="compact-action btn-approve" [disabled]="loading || !!loadError || processing.has(nom.id)" title="Approve" aria-label="Approve" data-action-label="Approve" data-action-icon="check-circle"><ui-icon name="check-circle" [size]="20" /></button>
            <button (click)="startReject(nom)" class="compact-action btn-reject" [disabled]="loading || !!loadError || processing.has(nom.id)" title="Reject" aria-label="Reject" data-action-label="Reject" data-action-icon="x-circle"><ui-icon name="x-circle" [size]="20" /></button>
          </div>
        </div>

        <!-- Reject reason input -->
        @if (rejectId === nom.id) {
<div class="reject-reason">
          <label class="text-xs font-medium text-gray-600" for="na-reject-reason">Reason for rejection:</label>
          <textarea autocomplete="off" id="na-reject-reason" name="rejectReason" [(ngModel)]="rejectReason" rows="2" class="field-input mt-1"></textarea>
          <div class="flex gap-2 mt-2">
            <button (click)="confirmReject(nom)" class="standard-action btn-reject" [disabled]="loading || !!loadError || !rejectReason.trim() || processing.has(nom.id)">
              Confirm Reject
            </button>
            <button (click)="rejectId = ''" class="standard-action btn-secondary">Cancel</button>
          </div>
        </div>
}
      </div>
}
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [`
    .approval-card {
      background: white;
      border: 1px solid #e5e7eb;
      border-radius: 12px;
      padding: 16px 20px;
    }
    .type-badge {
      font-size: 12px;
      font-weight: 700;
      text-transform: uppercase;
      background: #e0ecff;
      color: #1d4ed8;
      padding: 4px 10px;
      border-radius: 999px;
    }
    .member-grid {
      display: grid;
      grid-template-columns: 2fr 1.5fr 1fr;
      gap: 8px;
      font-size: 13px;
      padding: 4px 0;
      border-bottom: 1px solid #f3f4f6;
    }
    .member-grid.header {
      font-weight: 600;
      color: #374151;
      border-bottom-color: #d1d5db;
    }
    .btn-approve {
      background: #059669;
      color: white;
      padding: 8px 16px;
      border-radius: 8px;
      font-size: 13px;
      font-weight: 600;
      border: none;
      cursor: pointer;
    }
    .btn-approve:hover { opacity: 0.9; }
    .btn-approve:disabled { opacity: 0.5; cursor: not-allowed; }
    .btn-reject {
      background: #dc2626;
      color: white;
      padding: 8px 16px;
      border-radius: 8px;
      font-size: 13px;
      font-weight: 600;
      border: none;
      cursor: pointer;
    }
    .btn-reject:hover { opacity: 0.9; }
    .btn-reject:disabled { opacity: 0.5; cursor: not-allowed; }
    .btn-secondary {
      background: #f3f4f6;
      color: #374151;
      padding: 8px 16px;
      border-radius: 8px;
      font-size: 13px;
      font-weight: 500;
      border: 1px solid #d1d5db;
      cursor: pointer;
    }
    .reject-reason {
      margin-top: 12px;
      padding-top: 12px;
      border-top: 1px solid #e5e7eb;
    }
    .field-input {
      width: 100%;
      padding: 8px 10px;
      border: 1px solid #d1d5db;
      border-radius: 8px;
      font-size: 14px;
    }
    .field-input:focus { outline: none; border-color: #6366f1; box-shadow: 0 0 0 3px rgba(99,102,241,0.1); }
  `],
})
export class NominationApprovalsComponent implements OnInit, OnDestroy {
  nominations: PendingNomination[] = [];
  /** A failed load, shown — it used to read as an empty queue. */
  loadError = '';
  loading = true;
  processing = new Set<string>();
  rejectId = '';
  rejectReason = '';
  private readonly destroy$ = new Subject<void>();
  private destroyed = false;
  private loadVersion = 0;
  private readonly completedAtLoad = new Map<string, number>();

  constructor(private api: BranchApprovalsApiService, private cdr: ChangeDetectorRef, private toast: ToastService) {}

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
    this.loading = true;
    this.loadError = '';
    this.api.listPendingNominations()
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => { if (current()) { this.loading = false; this.cdr.detectChanges(); } }),
      )
      .subscribe({
        next: (list) => { if (current()) this.nominations = list.filter(row => (this.completedAtLoad.get(row.id) ?? -1) < version); },
        error: (e) => {
          if (!current()) return;
          this.nominations = [];
          this.loadError = describeApiError(e, 'Please try again.');
        },
      });
  }

  approve(nom: PendingNomination): void {
    if (!this.canDecide(nom.id)) return;
    this.processing.add(nom.id);
    this.api.approveNomination(nom.id)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => { this.processing.delete(nom.id); if (!this.destroyed) this.cdr.detectChanges(); }),
      )
      .subscribe({
        next: () => this.completeDecision(nom.id),
        error: () => { this.processing.delete(nom.id); this.toast.error('Failed to approve nomination.'); },
      });
  }

  startReject(nom: PendingNomination): void {
    if (!this.canDecide(nom.id)) return;
    this.rejectId = nom.id;
    this.rejectReason = '';
  }

  confirmReject(nom: PendingNomination): void {
    const reason = this.rejectReason.trim();
    if (this.rejectId !== nom.id || !reason || !this.canDecide(nom.id)) return;
    this.processing.add(nom.id);
    this.api.rejectNomination(nom.id, reason)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => { this.processing.delete(nom.id); if (!this.destroyed) this.cdr.detectChanges(); }),
      )
      .subscribe({
        next: () => this.completeDecision(nom.id),
        error: () => { this.toast.error('Failed to reject nomination.'); },
      });
  }

  private canDecide(id: string): boolean {
    return !this.destroyed && !this.loading && !this.loadError && !this.processing.has(id)
      && this.nominations.some(row => row.id === id);
  }

  private completeDecision(id: string): void {
    // A later server read may contain a corrected resubmission of this ID.
    this.completedAtLoad.set(id, this.loadVersion);
    this.nominations = this.nominations.filter(row => row.id !== id);
    if (this.rejectId === id) { this.rejectId = ''; this.rejectReason = ''; }
  }
}
