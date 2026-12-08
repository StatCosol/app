import { IconComponent } from '../../../shared/ui/icon/icon.component';
import {
  Component, OnInit, OnDestroy, ChangeDetectionStrategy, ChangeDetectorRef
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { Subject } from 'rxjs';
import { takeUntil, finalize } from 'rxjs/operators';
import { ClientEmployeesService, Employee } from '../../client/employees/client-employees.service';
import { AuthService } from '../../../core/auth.service';
import { environment } from '../../../../environments/environment';
import { ConfirmDialogService } from '../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { ToastService } from '../../../shared/toast/toast.service';
import { PageHeaderComponent, FilterBarComponent, ActionButtonComponent } from '../../../shared/ui';

@Component({
  selector: 'app-branch-employees',
  standalone: true,
  imports: [IconComponent, CommonModule, FormsModule, RouterLink, PageHeaderComponent, FilterBarComponent, ActionButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page-container">
      <ui-page-header
        eyebrow="BRANCH WORKSPACE"
        title="Employees"
        description="Manage employee and intern registrations for this branch"
        icon="users"
        [badge]="total ? total + ' ' + currentListLabel : ''"
        badgeTone="default">
        <div class="flex flex-wrap items-center gap-2">
          <ui-button variant="secondary" size="sm" icon="upload" (clicked)="showImportDialog = !showImportDialog">Import Excel</ui-button>
          <ui-button variant="secondary" size="sm" icon="download" (clicked)="downloadEmployees()">Download List</ui-button>
          <ui-button variant="secondary" size="sm" icon="document" [disabled]="downloadingLetters" (clicked)="downloadAppointmentLetters()">
            {{ downloadingLetters ? 'Generating...' : 'Appointment Letters' }}
          </ui-button>
          <ui-button variant="primary" size="sm" icon="user-plus" (clicked)="registerEmployee()">Register Employee</ui-button>
        </div>
      </ui-page-header>

      <ui-filter-bar
        ariaLabel="Branch employee filters"
        [activeCount]="(searchQuery.trim() ? 1 : 0) + (employmentFilter !== 'ACTIVE' ? 1 : 0)"
        (cleared)="searchQuery = ''; employmentFilter = 'ACTIVE'; onSearch()">
        <div class="flex-1 min-w-[220px] max-w-sm">
          <label for="emp-search" class="sr-only">Search employees</label>
          <input autocomplete="off" id="emp-search" name="searchQuery" type="text" [(ngModel)]="searchQuery" (ngModelChange)="onSearch()" placeholder="Search employees by name or code..." class="workspace-search search-input w-full" />
        </div>
        <div>
          <label for="emp-status-filter" class="sr-only">Employment filter</label>
          <select id="emp-status-filter" name="employmentFilter" [(ngModel)]="employmentFilter" (ngModelChange)="onSearch()" class="filter-select">
            <option value="ACTIVE">Active</option>
            <option value="EXITED">Exited</option>
            <option value="INACTIVE">Inactive</option>
            <option value="">All</option>
          </select>
        </div>
      </ui-filter-bar>

      <!-- Bulk Import Dialog -->
      @if (showImportDialog) {
<div class="import-dialog">
        <div class="flex items-center justify-between mb-3">
          <h3 class="text-sm font-semibold text-gray-900">Bulk Import Employees from Excel</h3>
          <button (click)="showImportDialog = false" class="inline-flex items-center gap-1 text-xs font-medium text-gray-500 hover:text-gray-700" type="button" aria-label="Close"><ui-icon name="x-mark" [size]="16" /><span>Close</span></button>
        </div>
        <p class="text-xs text-gray-500 mb-3">Download the template, fill in employee details, then upload the file.</p>
        <div class="flex items-end gap-3 flex-wrap aligned-filter-controls">
          <ui-button variant="secondary" size="sm" icon="download" (clicked)="downloadTemplate()">Download Template</ui-button>
          <div>
            <label class="text-xs font-medium text-gray-600 block mb-1" for="branch-emp-file">Excel File (.xlsx, .xls, .csv)</label>
            <input id="branch-emp-file" type="file" (change)="onImportFileChange($event)" accept=".xlsx,.xls,.csv"
              class="text-xs border border-gray-300 rounded-lg p-1.5 bg-white" />
          </div>
          <ui-button variant="primary" size="sm" icon="upload" [disabled]="!importFile || importing" (clicked)="bulkImport()">
            {{ importing ? 'Importing...' : 'Upload & Import' }}
          </ui-button>
        </div>
        @if (importResult) {
<div class="mt-3 text-xs rounded-lg p-3" [class.bg-green-50]="!importHasError" [class.text-green-700]="!importHasError" [class.bg-red-50]="importHasError" [class.text-red-700]="importHasError">
          {{ importResult }}
        </div>
}
        @if (importErrors.length) {
<div class="mt-2 text-xs text-red-600 max-h-32 overflow-y-auto">
          @for (e of importErrors; track e) {
<div class="py-0.5">• {{ e }}</div>
}
        </div>
}
        @if (lastImportBatchId && lastImportNewCount > 0) {
<div class="flex items-center gap-3 mt-3 p-3 bg-amber-50 border border-amber-200 rounded-lg">
          <div class="text-xs text-amber-800 flex-1">
            Wrong upload? Revert to delete the {{ lastImportNewCount }} newly added employee(s) from this import. Updated existing employees will not be reverted.
          </div>
          <ui-button variant="danger" size="sm" icon="undo" [disabled]="reverting" (clicked)="revertLastImport()">
            {{ reverting ? 'Reverting...' : 'Revert this Import' }}
          </ui-button>
        </div>
}
      </div>
}

      <!-- Summary cards -->
      <div class="summary-strip">
        <div class="summary-card">
          <span class="summary-value text-brand-600">{{ total }}</span>
          <span class="summary-label">{{ currentListLabel }}</span>
        </div>
        <div class="summary-card">
          <span class="summary-value text-emerald-600">{{ activeCount }}</span>
          <span class="summary-label">Active</span>
        </div>
        <div class="summary-card">
          <span class="summary-value text-gray-500">{{ exitedCount }}</span>
          <span class="summary-label">Exited</span>
        </div>
      </div>

      <!-- Loading -->
      @if (loading) {
<div class="flex items-center justify-center py-20">
        <div class="spinner"></div>
      </div>
}

      <!-- Employee table -->
      @if (!loading) {
<div class="table-card">
        <div class="overflow-x-auto">
          <table class="data-table">
            <thead>
              <tr>
                <th>Code</th>
                <th>Employee Name</th>
                <th>Gender</th>
                <th>Phone</th>
                <th>Designation</th>
                <th>Date of Joining</th>
                <th>Status</th>
                <th>Approval</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              @for (emp of employees; track trackById($index, emp)) {
<tr class="data-row">
                <td class="text-slate-500 font-mono text-xs">{{ emp.employeeCode || '—' }}</td>
                <td class="font-medium text-slate-800">
                  <a [routerLink]="['/branch/employees', emp.id]" class="hover:text-brand-600 cursor-pointer">
                    {{ emp.name }}
                  </a>
                  @if (emp.payrollCategory === 'INTERN') {
                    <span class="badge bg-brand-100 text-brand-700 ml-2">Intern</span>
                  }
                </td>
                <td>
                  <span class="badge" [class.bg-brand-100]="emp.gender === 'Male'" [class.text-brand-700]="emp.gender === 'Male'"
                        [class.bg-pink-100]="emp.gender === 'Female'" [class.text-pink-700]="emp.gender === 'Female'"
                        [class.bg-gray-100]="!emp.gender" [class.text-gray-500]="!emp.gender">
                    {{ emp.gender || '—' }}
                  </span>
                </td>
                <td class="text-slate-600">{{ emp.phone || '—' }}</td>
                <td class="text-slate-600">{{ emp.designation || '—' }}</td>
                <td class="text-slate-500 text-xs">{{ emp.dateOfJoining ? (emp.dateOfJoining | date:'dd/MM/yyyy') : '—' }}</td>
                <td>
                  <span class="badge" [class.bg-emerald-100]="emp.isActive" [class.text-emerald-700]="emp.isActive"
                        [class.bg-red-100]="!emp.isActive" [class.text-red-700]="!emp.isActive">
                    {{ emp.dateOfExit ? 'Exited' : (emp.isActive ? 'Active' : 'Inactive') }}
                  </span>
                  @if (emp.dateOfExit) {
<div class="text-[10px] text-slate-400 mt-1">
                    {{ emp.dateOfExit | date:'dd/MM/yyyy' }}
                  </div>
}
                </td>
                <td>
                  <span class="badge"
                    [class.bg-amber-100]="emp.approvalStatus === 'PENDING'" [class.text-amber-800]="emp.approvalStatus === 'PENDING'"
                    [class.bg-emerald-100]="emp.approvalStatus === 'APPROVED'" [class.text-emerald-700]="emp.approvalStatus === 'APPROVED'"
                    [class.bg-red-100]="emp.approvalStatus === 'REJECTED'" [class.text-red-700]="emp.approvalStatus === 'REJECTED'">
                    {{ emp.approvalStatus || 'APPROVED' }}
                  </span>
                </td>
                <td>
                  <div class="row-actions">
                    <button (click)="editEmployee(emp.id)" class="compact-action text-brand-600 hover:text-brand-800 text-xs font-medium" title="Edit" aria-label="Edit" data-action-label="Edit" data-action-icon="pencil"><ui-icon name="pencil" [size]="20" /></button>
                    @if (emp.isActive && !emp.dateOfExit && emp.approvalStatus !== 'PENDING') {
<button

                      (click)="markExit(emp)"
                      class="compact-action text-red-600 hover:text-red-800 text-xs font-medium" title="Mark Exit" aria-label="Mark Exit" data-action-label="Mark Exit" data-action-icon="user-minus"><ui-icon name="user-minus" [size]="20" /></button>
}
                  </div>
                </td>
              </tr>
}
              @if (employees.length === 0) {
<tr>
                <td colspan="9" class="text-center text-slate-400 py-12">
                  <svg class="w-10 h-10 mx-auto mb-2 text-slate-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4"/>
                  </svg>
                  No employees found. Click "Register Employee" to add one.
                </td>
              </tr>
}
            </tbody>
          </table>
        </div>
      </div>
}

      @if (err) {
        <div role="alert" class="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 flex items-center justify-between gap-4">
          <span>{{ err }}</span>
          <button type="button" (click)="loadEmployees()" class="px-3 py-1.5 rounded-lg bg-white border border-red-200 text-red-700 text-xs font-semibold hover:bg-red-50 shrink-0">Retry</button>
        </div>
      }
    </div>
  `,
  styles: [`
    .page-container { max-width: 1280px; margin: 0 auto; }
    .page-header { display: flex; flex-direction: column; align-items: stretch; gap: 1rem; margin-bottom: 1.25rem; }
    .employee-toolbar { display: flex; align-items: center; gap: .65rem; flex-wrap: wrap; }
    .employee-toolbar .search-input, .employee-toolbar .filter-select { height: 40px; box-sizing: border-box; }
    @media (pointer: coarse) { .employee-toolbar .search-input, .employee-toolbar .filter-select { height: 44px; } }
    @media (max-width: 640px) { .employee-toolbar { width: 100%; } .employee-toolbar .search-input { width: 100%; } }
    .page-title { font-size: 1.25rem; font-weight: 700; color: #1e293b; }
    .page-subtitle { font-size: 0.8125rem; color: #5b6472; margin-top: 0.25rem; }
    .search-input {
      padding: 0.5rem 0.75rem; border: 1px solid #e2e8f0; border-radius: 0.5rem; font-size: 0.8125rem; width: 220px;
      &:focus { outline: none; border-color: #3b82f6; box-shadow: 0 0 0 2px rgba(59,130,246,0.15); }
    }
    .filter-select {
      padding: 0.5rem 0.75rem; border: 1px solid #e2e8f0; border-radius: 0.5rem; font-size: 0.8125rem; background: white; cursor: pointer;
    }
    .btn-primary {
      display: inline-flex; align-items: center; gap: 0.375rem; padding: 0.5rem 1rem;
      background: #4f46e5; color: white; border: none; border-radius: 0.5rem; font-size: 0.8125rem; font-weight: 600;
      cursor: pointer; transition: background 0.2s;
      &:hover { background: #4338ca; }
    }
    .btn-secondary {
      display: inline-flex; align-items: center; gap: 0.375rem; padding: 0.5rem 1rem;
      background: white; color: #374151; border: 1px solid #e2e8f0; border-radius: 0.5rem; font-size: 0.8125rem; font-weight: 600;
      cursor: pointer; transition: all 0.2s;
      &:hover { background: #f8fafc; border-color: #cbd5e1; }
    }
    .import-dialog {
      background: white; border: 1px solid #e2e8f0; border-radius: 0.75rem; padding: 1rem 1.25rem;
      margin-bottom: 1rem; box-shadow: 0 1px 4px rgba(0,0,0,0.06);
    }
    .summary-strip { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0.75rem; margin-bottom: 1.25rem; }
    @media (max-width: 768px) { .summary-strip { grid-template-columns: repeat(2, 1fr); } }
    .summary-card { background: white; border-radius: 0.75rem; padding: 1rem; text-align: center; border: 1px solid #f1f5f9; box-shadow: 0 1px 3px rgba(0,0,0,0.04); }
    .summary-value { display: block; font-size: 1.5rem; font-weight: 800; }
    .summary-label { display: block; font-size: 0.6875rem; font-weight: 600; color: #5b6472; text-transform: uppercase; letter-spacing: 0.04em; margin-top: 0.25rem; }
    .table-card { background: white; border-radius: 1rem; border: 1px solid #f1f5f9; box-shadow: 0 1px 4px rgba(0,0,0,0.04); overflow: hidden; }
    .data-table { width: 100%; border-collapse: collapse; }
    .data-table th { text-align: left; padding: 0.75rem 1rem; font-size: 0.6875rem; font-weight: 600; color: #5b6472; text-transform: uppercase; letter-spacing: 0.04em; background: #f8fafc; border-bottom: 2px solid #f1f5f9; }
    .data-table td { padding: 0.75rem 1rem; font-size: 0.8125rem; border-bottom: 1px solid #f8fafc; }
    .data-row:hover { background: #f8fafc; }
    .row-actions { display: flex; align-items: center; justify-content: flex-end; gap: .5rem; flex-wrap: nowrap; min-width: 88px; }
    .badge { display: inline-flex; padding: 0.125rem 0.5rem; border-radius: 999px; font-size: 0.6875rem; font-weight: 600; }
    .spinner { width: 32px; height: 32px; border: 3px solid #e2e8f0; border-top-color: #3b82f6; border-radius: 50%; animation: spin 0.8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
  `]
})
export class BranchEmployeesComponent implements OnInit, OnDestroy {
  loading = true;
  searchQuery = '';
  employmentFilter = 'ACTIVE';
  employees: Employee[] = [];
  total = 0;
  activeCount = 0;
  exitedCount = 0;
  err = '';
  showImportDialog = false;
  importFile: File | null = null;
  importing = false;
  importResult = '';
  importHasError = false;
  importErrors: string[] = [];
  lastImportBatchId: string | null = null;
  lastImportNewCount = 0;
  reverting = false;
  downloadingLetters = false;
  private readonly destroy$ = new Subject<void>();

  constructor(
    private cdr: ChangeDetectorRef,
    private empService: ClientEmployeesService,
    private authService: AuthService,
    private router: Router,
    private http: HttpClient,
    private dialog: ConfirmDialogService,
    private toast: ToastService,
  ) {}

  ngOnInit(): void {
    this.loadEmployees();
  }

  loadEmployees(): void {
    this.loading = true;
    this.err = '';
    const branchId = this.authService.getBranchIds()?.[0] || undefined;
    this.empService.list({
      branchId,
      employmentStatus: this.employmentFilter || undefined,
      search: this.searchQuery?.trim() || undefined,
      limit: 500,
    }).pipe(
      takeUntil(this.destroy$),
      finalize(() => { this.loading = false; this.cdr.markForCheck(); }),
    ).subscribe({
      next: (res) => {
        this.employees = res.data;
        this.total = res.total;
        this.activeCount = res.data.filter(e => e.isActive).length;
        this.exitedCount = res.data.filter(e => !!e.dateOfExit).length;
      },
      error: (e) => {
        this.err = e?.error?.message || 'Failed to load employees';
      },
    });
  }

  onSearch(): void {
    this.loadEmployees();
  }

  registerEmployee(): void {
    this.router.navigate(['/branch/employees/new']);
  }

  editEmployee(id: string): void {
    this.router.navigate(['/branch/employees', id, 'edit']);
  }

  async markExit(emp: Employee): Promise<void> {
    const dateResult = await this.dialog.prompt('Mark Employee Exit', `Enter exit date for ${emp.name}:`, {
      placeholder: 'YYYY-MM-DD',
      defaultValue: this.todayIsoDate(),
      confirmText: 'Next',
    });
    if (!dateResult.confirmed) return;
    const dateOfExit = (dateResult.value || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOfExit)) {
      this.toast.error('Exit date must be in YYYY-MM-DD format');
      return;
    }

    const reasonResult = await this.dialog.prompt('Exit Reason', `Enter reason for exiting ${emp.name}:`, {
      placeholder: 'e.g. Resignation, Termination, Contract End',
      confirmText: 'Confirm Exit',
    });
    if (!reasonResult.confirmed || !reasonResult.value?.trim()) {
      if (reasonResult.confirmed) this.toast.error('Exit reason is required');
      return;
    }

    this.empService.markExit(emp.id, { dateOfExit, exitReason: reasonResult.value.trim() }).pipe(takeUntil(this.destroy$)).subscribe({
      next: () => {
        this.toast.success('Employee exit marked');
        this.loadEmployees();
      },
      error: (e) => this.toast.error(e?.error?.message || 'Failed to mark exit'),
    });
  }

  private todayIsoDate(): string {
    const now = new Date();
    const tzOffsetMs = now.getTimezoneOffset() * 60000;
    return new Date(now.getTime() - tzOffsetMs).toISOString().slice(0, 10);
  }

  trackById(_: number, emp: Employee): string { return emp.id; }

  // ── Bulk Import ───────────────────────────────────────
  onImportFileChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.importFile = input.files?.[0] ?? null;
  }

  downloadTemplate(): void {
    this.http.get(`${environment.apiBaseUrl}/api/v1/client/employees/bulk-import/template`, {
      responseType: 'blob',
    }).pipe(takeUntil(this.destroy$)).subscribe({
      next: (blob) => {
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'employee_import_template.xlsx';
        a.click();
        window.URL.revokeObjectURL(url);
      },
      error: () => { this.importResult = 'Failed to download template'; this.importHasError = true; this.cdr.markForCheck(); },
    });
  }

  bulkImport(): void {
    if (!this.importFile) return;
    this.importing = true;
    this.importResult = '';
    this.importErrors = [];
    this.lastImportBatchId = null;
    this.lastImportNewCount = 0;
    const fd = new FormData();
    fd.append('file', this.importFile);
    this.http.post<any>(`${environment.apiBaseUrl}/api/v1/client/employees/bulk-import`, fd).pipe(
      takeUntil(this.destroy$),
      finalize(() => { this.importing = false; this.cdr.markForCheck(); }),
    ).subscribe({
      next: (res) => {
        const imported = res?.imported ?? 0;
        const updated = res?.updated ?? 0;
        const skipped = res?.skipped ?? 0;
        const errors = Array.isArray(res?.errors) ? res.errors : [];
        const parts: string[] = [];
        if (imported) parts.push(`${imported} new`);
        if (updated) parts.push(`${updated} updated`);
        if (skipped) parts.push(`${skipped} skipped`);
        if (errors.length) parts.push(`${errors.length} error(s)`);
        this.importResult = parts.length ? parts.join(', ') : 'No records processed';
        this.importHasError = imported === 0 && updated === 0 && errors.length > 0;
        this.importErrors = errors.map((e: any) => typeof e === 'string' ? e : (e?.message || JSON.stringify(e)));
        this.importFile = null;
        this.lastImportBatchId = res?.batchId || null;
        this.lastImportNewCount = Number(imported);
        if (res?.warnings?.length) {
          this.importErrors = [...this.importErrors, ...res.warnings];
        }
        this.loadEmployees();
      },
      error: (e) => {
        this.importResult = e?.error?.message || 'Import failed';
        this.importHasError = true;
        this.importErrors = Array.isArray(e?.error?.errors)
          ? e.error.errors.map((err: any) => typeof err === 'string' ? err : (err?.message || JSON.stringify(err)))
          : [];
      },
    });
  }

  async revertLastImport(): Promise<void> {
    if (!this.lastImportBatchId || this.reverting) return;
    const batchId = this.lastImportBatchId;
    const count = this.lastImportNewCount;
    const ok = await this.dialog.confirm(
      'Revert Import',
      `Revert this import? This will permanently delete the ${count} employee(s) newly created in the last bulk upload. Updated existing employees will NOT be reverted.`,
      { variant: 'danger', confirmText: 'Revert' },
    );
    if (!ok) return;
    this.reverting = true;
    this.cdr.markForCheck();
    this.http.delete<any>(`${environment.apiBaseUrl}/api/v1/client/employees/bulk-import/${batchId}/revert`).pipe(
      takeUntil(this.destroy$),
      finalize(() => { this.reverting = false; this.cdr.markForCheck(); }),
    ).subscribe({
      next: (res) => {
        this.importResult = `Reverted: ${res?.deleted ?? 0} employee(s) deleted.`;
        this.importHasError = false;
        this.importErrors = [];
        this.lastImportBatchId = null;
        this.lastImportNewCount = 0;
        this.loadEmployees();
      },
      error: (e) => {
        this.importResult = e?.error?.message || 'Revert failed';
        this.importHasError = true;
      },
    });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  downloadEmployees(): void {
    const params = new URLSearchParams();
    if (this.searchQuery) params.set('search', this.searchQuery);
    if (this.employmentFilter) params.set('employmentStatus', this.employmentFilter);
    const branchId = this.authService.getBranchIds()?.[0];
    if (branchId) params.set('branchId', branchId);
    const qs = params.toString();
    this.http.get(`${environment.apiBaseUrl}/api/v1/client/employees/export${qs ? '?' + qs : ''}`, {
      responseType: 'blob',
    }).pipe(takeUntil(this.destroy$)).subscribe({
      next: (blob) => {
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'employees.xlsx';
        a.click();
        window.URL.revokeObjectURL(url);
      },
      error: () => { this.importResult = 'Failed to download'; this.importHasError = true; this.cdr.markForCheck(); },
    });
  }

  downloadAppointmentLetters(): void {
    this.downloadingLetters = true;
    this.empService.downloadAppointmentLettersBulk('docx').pipe(
      takeUntil(this.destroy$),
      finalize(() => { this.downloadingLetters = false; this.cdr.markForCheck(); }),
    ).subscribe({
      next: (blob) => {
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'Appointment_Letters.zip';
        a.click();
        window.URL.revokeObjectURL(url);
      },
      error: () => { this.importResult = 'Failed to download appointment letters'; this.importHasError = true; this.cdr.markForCheck(); },
    });
  }

  get currentListLabel(): string {
    if (this.employmentFilter === 'EXITED') return 'Exited Employees';
    if (this.employmentFilter === 'INACTIVE') return 'Inactive Employees';
    if (this.employmentFilter === 'ACTIVE') return 'Active Employees';
    return 'Total Employees';
  }
}
