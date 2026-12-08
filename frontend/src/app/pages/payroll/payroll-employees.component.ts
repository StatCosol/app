import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { ActivatedRoute, Router } from '@angular/router';
import { Subject, Subscription } from 'rxjs';
import { takeUntil, finalize } from 'rxjs/operators';
import {
  PageHeaderComponent,
  FilterBarComponent,
  DataTableComponent,
  TableCellDirective,
  TableColumn,
  EmptyStateComponent,
  StatusBadgeComponent,
  IconComponent,
} from '../../shared/ui';
import { ToastService } from '../../shared/toast/toast.service';
import { ClientContextStripComponent } from '../../shared/ui/client-context-strip/client-context-strip.component';
import { environment } from '../../../environments/environment';

interface PayrollEmployee {
  id: string;
  employeeCode?: string;
  name: string;
  designation?: string;
  department?: string;
  clientName?: string;
  netPay?: number;
  status?: string;
}

@Component({
  selector: 'app-payroll-employees',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CommonModule,
    FormsModule,
    PageHeaderComponent,
    FilterBarComponent,
    DataTableComponent,
    TableCellDirective,
    EmptyStateComponent,
    StatusBadgeComponent,
    IconComponent,
    ClientContextStripComponent,
  ],
  template: `
    <div class="page space-y-5">
      <ui-page-header
        eyebrow="PAYROLL WORKSPACE"
        title="Payroll Employees"
        description="Browse and manage employees for payroll processing."
        [badge]="employees.length ? employees.length + ' employees' : ''"
        badgeTone="sky"
        [breadcrumbs]="[{ label: 'Payroll Dashboard', route: '/payroll/dashboard' }, { label: 'Employees' }]">
        <ui-client-context-strip [inline]="true" paramKey="clientId"></ui-client-context-strip>
        <button
          type="button"
          (click)="loadEmployees()"
          [disabled]="loading"
          class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 shadow-xs transition disabled:opacity-50">
          <ui-icon name="refresh" [size]="14" />
          <span>Refresh</span>
        </button>
      </ui-page-header>

      <ui-filter-bar
        ariaLabel="Filter payroll employees"
        [activeCount]="activeFilterCount"
        (cleared)="clearFilters()">
        <div class="flex-1 min-w-[14rem]">
          <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">Search employees</label>
          <input
            type="search"
            [(ngModel)]="searchTerm"
            (ngModelChange)="onSearch($event)"
            placeholder="Search by name, code, department, or designation..."
            class="workspace-search w-full px-3 py-2 border border-slate-200 rounded-xl text-sm bg-slate-50/50 focus:bg-white focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none transition" />
        </div>
        <div>
          <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">Status</label>
          <select
            [(ngModel)]="statusFilter"
            (ngModelChange)="applyFilter()"
            class="px-3 py-2 border border-slate-200 rounded-xl text-sm bg-white focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none">
            <option value="">All Status</option>
            <option value="ACTIVE">Active</option>
            <option value="INACTIVE">Inactive / Exited</option>
          </select>
        </div>
        <span slot="meta" class="text-xs font-medium text-slate-500">
          Showing {{ filteredEmployees.length }} of {{ employees.length }}
        </span>
      </ui-filter-bar>

      <!-- Loading -->
      @if (loading) {
        <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-6 space-y-3">
          @for (i of [1, 2, 3, 4, 5]; track i) {
            <div class="h-10 rounded-xl bg-slate-100 animate-pulse"></div>
          }
        </div>
      }

      <!-- Error -->
      @if (error && !loading) {
        <ui-empty-state title="Unable to Load Employees" [description]="error">
          <button slot="action" type="button" (click)="loadEmployees()"
                  class="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 transition">
            <ui-icon name="refresh" [size]="14" />
            <span>Retry</span>
          </button>
        </ui-empty-state>
      }

      <!-- Empty -->
      @if (!loading && !error && filteredEmployees.length === 0 && employees.length === 0) {
        <ui-empty-state
          title="No Employees Found"
          description="No employees have been added to payroll yet.">
        </ui-empty-state>
      }

      <!-- No search results -->
      @if (!loading && !error && employees.length > 0 && filteredEmployees.length === 0) {
        <ui-empty-state
          title="No Matching Employees"
          description="Try adjusting your search term or status filter.">
          <button slot="action" type="button" (click)="clearFilters()"
                  class="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 transition">
            Clear filters
          </button>
        </ui-empty-state>
      }

      <!-- Table -->
      @if (!loading && !error && filteredEmployees.length > 0) {
        <ui-data-table
          [enableSearch]="false"
          [columns]="columns"
          [data]="filteredEmployees"
          [loading]="loading"
          [clickable]="true"
          emptyMessage="No employees found."
          (rowClick)="onRowClick($event)">

          <ng-template uiTableCell="name" let-row>
            <div class="font-semibold text-slate-900">{{ row.name }}</div>
            @if (row.employeeCode) {
              <div class="text-xs font-mono text-slate-500 mt-0.5">{{ row.employeeCode }}</div>
            }
          </ng-template>

          <ng-template uiTableCell="netPay" let-row>
            @if (row.netPay !== null && row.netPay !== undefined) {
              <span class="font-semibold text-slate-800 tabular-nums">
                ₹{{ row.netPay | number:'1.0-0' }}
              </span>
            } @else {
              <span class="text-slate-400">&mdash;</span>
            }
          </ng-template>

          <ng-template uiTableCell="status" let-row>
            <ui-status-badge [status]="row.status || 'ACTIVE'"></ui-status-badge>
          </ng-template>
        </ui-data-table>
      }
    </div>
  `,
  styles: [`
    .page { max-width: 1280px; margin: 0 auto; padding: 1.5rem 1rem; }
  `],
})
export class PayrollEmployeesComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();
  private loadSub?: Subscription;

  employees: PayrollEmployee[] = [];
  filteredEmployees: PayrollEmployee[] = [];
  loading = false;
  error = '';
  searchTerm = '';
  statusFilter = '';

  columns: TableColumn[] = [
    { key: 'name', header: 'Employee', sortable: true },
    { key: 'designation', header: 'Designation' },
    { key: 'department', header: 'Department' },
    { key: 'clientName', header: 'Client' },
    { key: 'netPay', header: 'Net Pay', align: 'right' },
    { key: 'status', header: 'Status', align: 'center', width: '130px' },
  ];

  private clientId = '';

  constructor(
    private http: HttpClient,
    private router: Router,
    private route: ActivatedRoute,
    private toast: ToastService,
    private cdr: ChangeDetectorRef,
  ) {}

  get activeFilterCount(): number {
    return [this.searchTerm.trim(), this.statusFilter].filter(Boolean).length;
  }

  ngOnInit(): void {
    // clientId lives on the parent route segment (:clientId), traverse up to find it
    this.clientId =
      this.route.snapshot.paramMap.get('clientId') ||
      this.route.snapshot.parent?.paramMap.get('clientId') ||
      '';
    this.loadEmployees();
  }

  loadEmployees(): void {
    this.loadSub?.unsubscribe();
    this.loading = true;
    this.error = '';
    this.cdr.markForCheck();

    let url = `${environment.apiBaseUrl}/api/v1/payroll/employees`;
    if (this.clientId) {
      url += `?clientId=${encodeURIComponent(this.clientId)}`;
    }

    this.loadSub = this.http.get<any>(url).pipe(
      takeUntil(this.destroy$),
      finalize(() => { this.loading = false; this.cdr.markForCheck(); }),
    ).subscribe({
      next: (data) => {
        // Backend returns paginated { data, total, page, limit } or plain array
        const arr = Array.isArray(data) ? data : (Array.isArray(data?.data) ? data.data : []);
        this.employees = arr;
        this.applyFilter();
        this.cdr.markForCheck();
      },
      error: (err) => {
        this.error = err?.error?.message || 'Failed to load employees.';
        this.employees = [];
        this.filteredEmployees = [];
        this.toast.error('Load Failed', this.error);
        this.cdr.markForCheck();
      },
    });
  }

  onSearch(value: string): void {
    this.searchTerm = value ?? '';
    this.applyFilter();
  }

  clearFilters(): void {
    this.searchTerm = '';
    this.statusFilter = '';
    this.applyFilter();
  }

  applyFilter(): void {
    const term = this.searchTerm.toLowerCase().trim();
    this.filteredEmployees = this.employees.filter((emp) => {
      const status = (emp.status || 'ACTIVE').toUpperCase();
      if (this.statusFilter === 'ACTIVE' && status !== 'ACTIVE') return false;
      if (this.statusFilter === 'INACTIVE' && status === 'ACTIVE') return false;
      if (!term) return true;
      return (
        (emp.name || '').toLowerCase().includes(term) ||
        (emp.employeeCode || '').toLowerCase().includes(term) ||
        (emp.department || '').toLowerCase().includes(term) ||
        (emp.designation || '').toLowerCase().includes(term) ||
        (emp.clientName || '').toLowerCase().includes(term)
      );
    });
    this.cdr.markForCheck();
  }

  onRowClick(event: { row: PayrollEmployee; index: number }): void {
    if (event.row?.id) {
      if (this.clientId) {
        this.router.navigate(['/payroll/clients', this.clientId, 'employees', event.row.id]);
      } else {
        this.router.navigate(['/payroll/clients']);
      }
    }
  }

  ngOnDestroy(): void {
    this.loadSub?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
  }
}
