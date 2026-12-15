import { ActivatedRoute } from '@angular/router';
import { BranchPickerComponent, openingBranch } from '../../../shared/branch-picker/branch-picker.component';
import { IconComponent } from '../../../shared/ui/icon/icon.component';
import {
  Component, OnInit, OnDestroy, ChangeDetectionStrategy, ChangeDetectorRef
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject } from 'rxjs';
import { finalize, takeUntil } from 'rxjs/operators';
import { DashboardService } from '../../../core/dashboard.service';
import { AuthService } from '../../../core/auth.service';
import {
  ContractorEmployeeDeleteRequest,
  ContractorEmployeesApiService,
} from '../../../core/contractor-employees-api.service';
import { ToastService } from '../../../shared/toast/toast.service';
import { ConfirmDialogService } from '../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { PageHeaderComponent, FilterBarComponent, ActionButtonComponent } from '../../../shared/ui';

@Component({
  selector: 'app-branch-contractors',
  standalone: true,
  imports: [IconComponent, CommonModule, FormsModule, PageHeaderComponent, FilterBarComponent, ActionButtonComponent, BranchPickerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page-container">
      <ui-page-header
        eyebrow="BRANCH COMPLIANCE"
        title="Contractors"
        description="Contractor-wise document upload status & compliance"
        icon="user-group"
        [badge]="contractors.length ? contractors.length + (contractors.length === 1 ? ' Contractor' : ' Contractors') : ''"
        badgeTone="default">
        <ui-button variant="secondary" size="sm" icon="refresh" [loading]="loading" (clicked)="loadData()">Refresh</ui-button>
      </ui-page-header>

      <app-branch-picker [branchId]="branchId" [disabled]="loading" (branchIdChange)="branchId = $event; contractors = []; overallPercent = 0; loadData()"></app-branch-picker>

      <ui-filter-bar ariaLabel="Contractor compliance filters" [showClear]="false">
        <label class="flex flex-col gap-1 text-xs text-gray-600" for="contractor-month">
          <span class="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Compliance Month</span>
          <input autocomplete="off" id="contractor-month" name="currentMonth" type="month" [(ngModel)]="currentMonth" (change)="loadData()" class="month-picker" />
        </label>
        <span slot="meta" class="text-xs font-medium text-gray-500">
          Overall upload: {{ overallPercent | number:'1.0-0' }}%
        </span>
      </ui-filter-bar>

      <!-- Overall upload % card -->
      <div class="overall-card">
        <div class="flex items-center gap-4">
          <div class="w-14 h-14 rounded-full flex items-center justify-center" [style.background]="getUploadBg()">
            <span class="text-xl font-bold" [style.color]="getUploadColor()">{{ overallPercent | number:'1.0-0' }}%</span>
          </div>
          <div>
            <p class="text-sm font-semibold text-slate-800">Overall Document Upload Compliance</p>
            <p class="text-xs text-slate-500 mt-0.5">Across all contractors for this branch</p>
          </div>
        </div>
      </div>

      @if (loading) {
<div class="flex items-center justify-center py-16">
        <div class="spinner"></div>
      </div>
}

      <!-- Contractor Table -->
      @if (!loading) {
<div class="table-card">
        <div class="overflow-x-auto">
          <table class="data-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Contractor Name</th>
                <th>Upload %</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              @for (c of contractors; track c; let i = $index) {
<tr class="data-row">
                <td class="text-slate-400">{{ i + 1 }}</td>
                <td class="font-medium text-slate-800">{{ c.name || c.contractorName || '-' }}</td>
                <td>
                  <div class="flex items-center gap-2">
                    <div class="progress-bar-sm">
                      <div class="progress-fill-sm" [style.width.%]="c.percent || 0" [style.background]="getBarColor(c.percent)"></div>
                    </div>
                    <span class="text-xs font-semibold" [style.color]="getBarColor(c.percent)">{{ c.percent | number:'1.0-0' }}%</span>
                  </div>
                </td>
                <td>
                  <span class="badge"
                    [class.bg-emerald-100]="c.percent >= 80" [class.text-emerald-700]="c.percent >= 80"
                    [class.bg-amber-100]="c.percent >= 50 && c.percent < 80" [class.text-amber-700]="c.percent >= 50 && c.percent < 80"
                    [class.bg-red-100]="c.percent < 50" [class.text-red-700]="c.percent < 50">
                    {{ c.percent >= 80 ? 'Compliant' : c.percent >= 50 ? 'Partial' : 'Non-Compliant' }}
                  </span>
                </td>
              </tr>
}
              <!-- Say WHICH data is missing, and for when.
                   This table is monthly compliance upload progress, not the
                   vendor roster. "No contractor data available" next to a
                   dashboard reporting 40 contractors reads as though the
                   records have been lost, and was reported as a bug on exactly
                   that basis. The contractors still exist; nothing has been
                   uploaded for the selected month. -->
              @if (contractors.length === 0) {
<tr>
                <td colspan="4" class="text-center py-12">
                  <div class="text-slate-500 font-medium">No contractor uploads for {{ currentMonth }}</div>
                  <div class="text-slate-400 text-xs mt-1">This page tracks monthly compliance upload progress. Contractors on this branch are unaffected — pick another month, or upload documents to see progress here.</div>
                </td>
              </tr>
}
            </tbody>
          </table>
        </div>
      </div>
}

      <div class="approval-card">
        <div class="approval-header">
          <div>
            <h2 class="approval-title">Contractor Employee Registration Delete Requests</h2>
            <p class="approval-subtitle">Approve or reject worker records submitted for deletion from the Contractor Portal.</p>
          </div>
          <button
            type="button"
            class="inline-flex items-center gap-1.5 refresh-btn"
            (click)="loadDeleteRequests()"
            [disabled]="loadingDeleteRequests" aria-label="Refresh">
            <ui-icon name="refresh" [size]="14" />
            <span>Refresh</span>
          </button>
        </div>

        @if (loadingDeleteRequests) {
<div class="flex items-center justify-center py-10">
          <div class="spinner"></div>
        </div>
}

        @if (!loadingDeleteRequests && deleteRequests.length === 0) {
<div class="empty-approvals">
          No contractor employee registration delete requests pending.
        </div>
}

        @if (!loadingDeleteRequests && deleteRequests.length > 0) {
<div class="overflow-x-auto">
          <table class="data-table">
            <thead>
              <tr>
                <th>Employee</th>
                <th>Contractor</th>
                <th>Reason</th>
                <th>Requested</th>
                <th class="text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              @for (req of deleteRequests; track req) {
<tr class="data-row">
                <td class="font-medium text-slate-800">{{ req.contractorEmployeeName }}</td>
                <td class="text-slate-600">{{ req.contractorName || '-' }}</td>
                <td class="text-slate-600">{{ req.reason || '-' }}</td>
                <td class="text-slate-500">{{ req.createdAt | date:'medium' }}</td>
                <td class="text-right whitespace-nowrap">
                  <div class="inline-flex items-center gap-2">
                    <button type="button" class="inline-flex items-center gap-1 approve-btn" (click)="approveDeleteRequest(req)" aria-label="Approve Delete"><ui-icon name="check-circle" [size]="15" /><span>Approve</span></button>
                    <button type="button" class="inline-flex items-center gap-1 reject-btn" (click)="rejectDeleteRequest(req)" aria-label="Reject"><ui-icon name="x-circle" [size]="15" /><span>Reject</span></button>
                  </div>
                </td>
              </tr>
}
            </tbody>
          </table>
        </div>
}
      </div>
    </div>
  `,
  styles: [`
    .page-container { max-width: 1280px; margin: 0 auto; }
    .page-header { display: flex; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; gap: 1rem; margin-bottom: 1.25rem; }
    .page-title { font-size: 1.25rem; font-weight: 700; color: #1e293b; }
    .page-subtitle { font-size: 0.8125rem; color: #5b6472; margin-top: 0.25rem; }
    .month-picker { padding: 0.375rem 0.75rem; border: 1px solid #e2e8f0; border-radius: 0.5rem; font-size: 0.8125rem; color: #334155; background: white; cursor: pointer; }
    .overall-card { background: white; border-radius: 1rem; padding: 1.25rem; border: 1px solid #f1f5f9; box-shadow: 0 1px 4px rgba(0,0,0,0.04); margin-bottom: 1.25rem; }
    .table-card { background: white; border-radius: 1rem; border: 1px solid #f1f5f9; box-shadow: 0 1px 4px rgba(0,0,0,0.04); overflow: hidden; }
    .approval-card { background: white; border-radius: 1rem; border: 1px solid #f1f5f9; box-shadow: 0 1px 4px rgba(0,0,0,0.04); overflow: hidden; margin-top: 1.25rem; }
    .approval-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; padding: 1rem; border-bottom: 1px solid #f1f5f9; background: #f8fafc; }
    .approval-title { font-size: 0.95rem; font-weight: 700; color: #1e293b; }
    .approval-subtitle { font-size: 0.75rem; color: #5b6472; margin-top: 0.25rem; }
    .refresh-btn { border: 1px solid #cbd5e1; border-radius: 0.5rem; padding: 0.375rem 0.75rem; font-size: 0.75rem; font-weight: 600; color: #334155; background: white; }
    .refresh-btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .empty-approvals { padding: 1rem; font-size: 0.8125rem; color: #5b6472; }
    .approve-btn, .reject-btn { font-size: 0.75rem; font-weight: 700; background: transparent; border: 0; cursor: pointer; }
    .approve-btn { color: #047857; margin-right: 0.75rem; }
    .reject-btn { color: #b91c1c; }
    .data-table { width: 100%; border-collapse: collapse; }
    .data-table th { text-align: left; padding: 0.75rem 1rem; font-size: 0.6875rem; font-weight: 600; color: #5b6472; text-transform: uppercase; letter-spacing: 0.04em; background: #f8fafc; border-bottom: 2px solid #f1f5f9; }
    .data-table td { padding: 0.75rem 1rem; font-size: 0.8125rem; border-bottom: 1px solid #f8fafc; }
    .data-row:hover { background: #f8fafc; }
    .badge { display: inline-flex; padding: 0.125rem 0.5rem; border-radius: 999px; font-size: 0.6875rem; font-weight: 600; }
    .progress-bar-sm { width: 80px; height: 6px; background: #f1f5f9; border-radius: 999px; overflow: hidden; }
    .progress-fill-sm { height: 100%; border-radius: 999px; transition: width 0.4s; }
    .spinner { width: 32px; height: 32px; border: 3px solid #e2e8f0; border-top-color: #3b82f6; border-radius: 50%; animation: spin 0.8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
  `]
})
export class BranchContractorsComponent implements OnInit, OnDestroy {
  loading = true;
  loadingDeleteRequests = false;
  branchId = '';
  currentMonth = '';
  overallPercent = 0;
  contractors: any[] = [];
  deleteRequests: ContractorEmployeeDeleteRequest[] = [];
  private readonly destroy$ = new Subject<void>();

  constructor(
    private cdr: ChangeDetectorRef,
    private dashboardService: DashboardService,
    private authService: AuthService,
    private contractorEmployees: ContractorEmployeesApiService,
    private toast: ToastService,
    private dialog: ConfirmDialogService,
    private route: ActivatedRoute,
  ) {
    const now = new Date();
    this.currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  }

  ngOnInit(): void {
    this.branchId = openingBranch(this.authService, this.route);
    this.loadData();
    this.loadDeleteRequests();
  }

  loadData(): void {
    this.loading = true;
    this.cdr.markForCheck();

    this.dashboardService.getClientContractorUploadSummary({
      month: this.currentMonth,
      branchId: this.branchId || undefined,
    }).pipe(takeUntil(this.destroy$)).subscribe({
      next: (resp: any) => {
        this.overallPercent = resp?.overallPercent || 0;
        this.contractors = (resp?.contractors || []).map((c: any) => ({
          ...c,
          percent: c.uploadPercent ?? c.percent ?? 0,
        }));
        this.loading = false;
        this.cdr.markForCheck();
      },
      error: () => {
        this.loading = false;
        this.cdr.markForCheck();
      }
    });
  }

  loadDeleteRequests(): void {
    this.loadingDeleteRequests = true;
    this.contractorEmployees
      .listDeleteRequests()
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.loadingDeleteRequests = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (rows) => {
          this.deleteRequests = rows || [];
        },
        error: (err) => {
          this.toast.error(err?.error?.message || 'Failed to load contractor employee delete requests');
        },
      });
  }

  async approveDeleteRequest(req: ContractorEmployeeDeleteRequest): Promise<void> {
    const ok = await this.dialog.confirm(
      'Approve Contractor Employee Registration Delete',
      `Approve deletion of ${req.contractorEmployeeName} from the registered contractor employee roster?`,
      { variant: 'danger', confirmText: 'Approve Delete' },
    );
    if (!ok) return;

    this.contractorEmployees
      .reviewDeleteRequest(req.id, 'APPROVED', 'Approved by BranchDesk')
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: () => {
          this.toast.success('Contractor employee deletion approved');
          this.loadDeleteRequests();
        },
        error: (err) => this.toast.error(err?.error?.message || 'Approval failed'),
      });
  }

  async rejectDeleteRequest(req: ContractorEmployeeDeleteRequest): Promise<void> {
    const result = await this.dialog.prompt(
      'Reject Contractor Employee Registration Delete',
      `Reject deletion request for ${req.contractorEmployeeName}?`,
      { placeholder: 'Reason', confirmText: 'Reject' },
    );
    if (!result.confirmed) return;

    this.contractorEmployees
      .reviewDeleteRequest(req.id, 'REJECTED', result.value?.trim() || 'Rejected by BranchDesk')
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: () => {
          this.toast.success('Delete request rejected');
          this.loadDeleteRequests();
        },
        error: (err) => this.toast.error(err?.error?.message || 'Rejection failed'),
      });
  }

  getUploadColor(): string {
    if (this.overallPercent >= 80) return '#047857';
    if (this.overallPercent >= 60) return '#b45309';
    return '#b91c1c';
  }

  getUploadBg(): string {
    if (this.overallPercent >= 80) return '#d1fae5';
    if (this.overallPercent >= 60) return '#fef3c7';
    return '#fee2e2';
  }

  getBarColor(pct: number): string {
    if (pct >= 80) return '#047857';
    if (pct >= 50) return '#b45309';
    return '#b91c1c';
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }
}
