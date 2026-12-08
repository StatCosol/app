import { IconComponent } from '../../shared/ui/icon/icon.component';
import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';

import { Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { Subject } from 'rxjs';
import { finalize, takeUntil } from 'rxjs/operators';
import { environment } from '../../../environments/environment';
import { ToastService } from '../../shared/toast/toast.service';
import {
  PageHeaderComponent,
  DataTableComponent,
  TableCellDirective,
  EmptyStateComponent,
  StatusBadgeComponent,
  ActionButtonComponent,
  FilterBarComponent,
} from '../../shared/ui';
import { FormsModule } from '@angular/forms';
import type { TableColumn } from '../../shared/ui';

interface Branch {
  id: number;
  branchName: string;
  state: string;
  city: string;
  branchType: string;
  status: string;
  [key: string]: any;
}

@Component({
  selector: 'app-client-branches',
  standalone: true,
  imports: [IconComponent,
    FormsModule,
    PageHeaderComponent,
    DataTableComponent,
    TableCellDirective,
    EmptyStateComponent,
    StatusBadgeComponent,
    ActionButtonComponent,
    FilterBarComponent,
],
  template: `
    <div class="page">
      <ui-page-header
        eyebrow="CLIENT WORKSPACE"
        title="Branches"
        description="Organization structure — view and manage your registered branches"
        icon="building"
        [badge]="branches.length ? branches.length + (branches.length === 1 ? ' Branch' : ' Branches') : ''"
        badgeTone="default">
        <ui-button variant="secondary" size="sm" icon="refresh" [loading]="loading" (clicked)="load()">Refresh</ui-button>
      </ui-page-header>

      <!-- Filter Bar -->
      @if (!error && branches.length > 0) {
        <ui-filter-bar
          ariaLabel="Branch filters"
          [activeCount]="searchQuery.trim() ? 1 : 0"
          (cleared)="searchQuery = ''">
          <div class="flex flex-col gap-1 min-w-[240px] flex-1 max-w-md">
            <label for="cb-search" class="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Search</label>
            <input
              id="cb-search"
              type="text"
              autocomplete="off"
              [(ngModel)]="searchQuery"
              placeholder="Branch name, city, state, or type..."
              class="w-full px-3 py-2 text-sm bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500" />
          </div>
          <span slot="meta" class="text-xs font-medium text-gray-500">
            Showing {{ filteredBranches.length }} of {{ branches.length }}
          </span>
        </ui-filter-bar>
      }

      <!-- Loading Skeleton -->
      @if (loading) {
        <div class="bg-white border border-gray-200 rounded-2xl p-5 shadow-sm space-y-3 animate-pulse">
          <div class="h-4 bg-gray-200 rounded w-1/3"></div>
          <div class="h-10 bg-gray-100 rounded-lg"></div>
          <div class="h-10 bg-gray-100 rounded-lg"></div>
          <div class="h-10 bg-gray-100 rounded-lg"></div>
        </div>
      }

      <!-- Error -->
      @if (error && !loading) {
        <div role="alert"
             class="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl mb-6 flex items-center justify-between gap-4">
          <div class="flex items-center gap-2.5 text-sm">
            <svg class="w-5 h-5 text-red-500 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                    d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>
            </svg>
            <span>{{ error }}</span>
          </div>
          <button type="button" (click)="load()" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-red-200 text-red-700 text-xs font-semibold hover:bg-red-50 transition-colors shrink-0">
            <ui-icon name="refresh" [size]="14" />
            <span>Retry</span>
          </button>
        </div>
      }

      <!-- Empty State -->
      @if (!loading && !error && branches.length === 0) {
        <ui-empty-state
          title="No Branches"
          description="No branches have been registered for your organisation yet.">
        </ui-empty-state>
      }

      <!-- Branches Table -->
      @if (!loading && !error && branches.length > 0) {
        <ui-data-table
          [columns]="columns"
          [data]="filteredBranches"
          [loading]="loading"
          [clickable]="true"
          (rowClick)="onRowClick($event)"
          emptyMessage="No branches match your search.">

          <ng-template uiTableCell="branchName" let-row>
            <span class="font-semibold text-gray-900">{{ row.branchName }}</span>
          </ng-template>

          <ng-template uiTableCell="state" let-row>
            {{ row.state || '-' }}
          </ng-template>

          <ng-template uiTableCell="city" let-row>
            {{ row.city || '-' }}
          </ng-template>

          <ng-template uiTableCell="branchType" let-row>
            {{ row.branchType || '-' }}
          </ng-template>

          <ng-template uiTableCell="status" let-row>
            <ui-status-badge [status]="row.status"></ui-status-badge>
          </ng-template>
        </ui-data-table>
      }
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [
    `
      .page { max-width: 1280px; margin: 0 auto; padding: 1rem; }
      .total-badge { font-size: 0.8rem; color: #5b6472; margin-bottom: 0.5rem; }
    `,
  ],
})
export class ClientBranchesComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();

  branches: Branch[] = [];
  searchQuery = '';
  loading = false;
  error = '';

  get filteredBranches(): Branch[] {
    const q = this.searchQuery.trim().toLowerCase();
    if (!q) return this.branches;
    return this.branches.filter((b) =>
      `${b.branchName || ''} ${b.city || ''} ${b.state || ''} ${b.branchType || ''}`.toLowerCase().includes(q),
    );
  }

  columns: TableColumn[] = [
    { key: 'branchName', header: 'Branch Name', sortable: true },
    { key: 'state', header: 'State', sortable: true },
    { key: 'city', header: 'City', sortable: true },
    { key: 'branchType', header: 'Type', width: '140px' },
    { key: 'status', header: 'Status', width: '120px', align: 'center' },
  ];

  constructor(
    private http: HttpClient,
    private router: Router,
    private cdr: ChangeDetectorRef,
    private toast: ToastService,
  ) {}

  ngOnInit(): void {
    this.load();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  load(): void {
    this.loading = true;
    this.error = '';
    this.cdr.detectChanges();

    this.http
      .get<any>(`${environment.apiBaseUrl}/api/v1/client/branches`)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.loading = false;
          this.cdr.detectChanges();
        }),
      )
      .subscribe({
        next: (res) => {
          this.branches = Array.isArray(res) ? res : res?.data ?? [];
          this.loading = false;
          this.cdr.detectChanges();
        },
        error: (e) => {
          this.loading = false;
          this.error = e?.error?.message || e?.message || 'Failed to load branches';
          this.toast.error('Error', this.error);
          this.cdr.detectChanges();
        },
      });
  }

  onRowClick(event: { row: Branch; index: number }): void {
    this.router.navigate(['/client/branches', event.row.id]);
  }
}
