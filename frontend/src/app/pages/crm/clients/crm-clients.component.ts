import { CommonModule } from '@angular/common';
import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import {
  IconComponent,
  PageHeaderComponent,
  FilterBarComponent,
  EmptyStateComponent,
  StatusBadgeComponent,
} from '../../../shared/ui';
import { CrmClientsApi } from '../../../core/api/crm-clients.api';
import { catchError, finalize, of, Subject, Subscription } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import type { ClientDto } from '../../../core/api/cco-clients.api';

@Component({
  selector: 'app-crm-clients',
  standalone: true,
  imports: [
    IconComponent,
    CommonModule,
    FormsModule,
    RouterModule,
    PageHeaderComponent,
    FilterBarComponent,
    EmptyStateComponent,
    StatusBadgeComponent,
  ],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <main class="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-5">
      <ui-page-header
        eyebrow="CRM WORKSPACE"
        title="My Clients"
        description="Manage your assigned clients, branch networks, and compliance workspaces"
        [badge]="all.length ? all.length + ' assigned' : ''"
        badgeTone="sky"
        [breadcrumbs]="[{ label: 'CRM Dashboard', route: '/crm/dashboard' }, { label: 'My Clients' }]">
        <button
          type="button"
          (click)="load()"
          [disabled]="isLoading"
          class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 shadow-xs transition disabled:opacity-50">
          <ui-icon name="refresh" [size]="14" />
          <span>Refresh</span>
        </button>
      </ui-page-header>

      <ui-filter-bar
        ariaLabel="Filter assigned CRM clients"
        [activeCount]="activeFilterCount"
        (cleared)="clearFilters()">
        <div class="flex-1 min-w-[14rem]">
          <label for="cc-search" class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">Search</label>
          <input autocomplete="off" id="cc-search" name="search"
            type="text"
            [(ngModel)]="search"
            (ngModelChange)="applyFilters()"
            placeholder="Search by client name or code..."
            class="workspace-search w-full rounded-xl border border-slate-200 px-3 py-2 text-sm bg-slate-50/50 focus:bg-white focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30 outline-none transition"
          />
        </div>

        <div>
          <label for="cc-status" class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">Status</label>
          <select id="cc-status" name="status" [(ngModel)]="status" (ngModelChange)="applyFilters()"
                  class="rounded-xl border border-slate-200 px-3 py-2 text-sm bg-white focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30 outline-none">
            <option value="all">All status</option>
            <option value="ACTIVE">Active</option>
            <option value="INACTIVE">Inactive</option>
          </select>
        </div>

        <span slot="meta" class="text-xs font-medium text-slate-500">
          Showing {{ filtered.length }} of {{ all.length }}
        </span>
      </ui-filter-bar>

      @if (err) {
        <div role="alert" class="flex items-center justify-between gap-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{{ err }}</span>
          <button type="button" (click)="load()" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-red-200 text-red-700 hover:bg-red-100 transition">
            Retry
          </button>
        </div>
      }

      @if (isLoading) {
        <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-6 space-y-3">
          @for (i of [1, 2, 3, 4, 5]; track i) {
            <div class="h-10 rounded-xl bg-slate-100 animate-pulse"></div>
          }
        </div>
      }

      @if (!isLoading && filtered.length > 0) {
        <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
          <div class="table-wrap overflow-x-auto"><table class="min-w-full divide-y divide-slate-100">
            <thead class="bg-slate-50/90 border-b border-slate-200/80">
              <tr>
                <th class="px-4 py-3 text-left text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Client Code</th>
                <th class="px-4 py-3 text-left text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Client Name</th>
                <th class="px-4 py-3 text-left text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Status</th>
                <th class="px-4 py-3 text-left text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Branches</th>
                <th class="px-4 py-3 text-right text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Workspace</th>
              </tr>
            </thead>
            <tbody class="bg-white divide-y divide-slate-100">
              @for (c of filtered; track c.id) {
                <tr class="hover:bg-slate-50/80 transition-colors">
                  <td class="px-4 py-3 text-xs font-mono font-semibold text-slate-600">{{ c.clientCode }}</td>
                  <td class="px-4 py-3 text-sm font-semibold text-slate-900">{{ c.clientName }}</td>
                  <td class="px-4 py-3 text-sm">
                    <ui-status-badge [status]="c.status || 'ACTIVE'"></ui-status-badge>
                  </td>
                  <td class="px-4 py-3 text-sm">
                    <a [routerLink]="['/crm/clients', c.id, 'branches']"
                       class="inline-flex items-center gap-1 text-xs font-semibold text-slate-700 hover:text-brand-700 transition-colors"
                       aria-label="View branches">
                      <span>View branches</span>
                      <ui-icon name="chevron-right" [size]="12" />
                    </a>
                  </td>
                  <td class="px-4 py-3 text-right">
                    <a [routerLink]="['/crm/clients', c.id, 'overview']"
                       class="inline-flex items-center gap-1.5 bg-brand-50 text-brand-700 px-3 py-1.5 rounded-xl
                              text-xs font-semibold hover:bg-brand-100 transition-colors"
                       aria-label="Open Workspace">
                      <span>Open Workspace</span>
                      <ui-icon name="chevron-right" [size]="12" />
                    </a>
                  </td>
                </tr>
              }
            </tbody>
          </table></div>
        </div>
      }

      @if (!isLoading && !err && filtered.length === 0) {
        <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm">
          <ui-empty-state
            [title]="all.length ? 'No matching clients' : 'No assigned clients'"
            [description]="all.length ? 'Adjust your search term or status filter.' : 'Clients assigned to your CRM queue will appear here.'">
            @if (activeFilterCount > 0) {
              <button slot="action" type="button" (click)="clearFilters()"
                      class="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 transition">
                Clear filters
              </button>
            }
          </ui-empty-state>
        </div>
      }
    </main>
  `,
})
export class CrmClientsComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();
  private loadSub?: Subscription;
  all: ClientDto[] = [];
  filtered: ClientDto[] = [];
  isLoading = true;
  err: string | null = null;

  search = '';
  status: 'all' | 'ACTIVE' | 'INACTIVE' = 'all';

  constructor(private crmClientsApi: CrmClientsApi, private cdr: ChangeDetectorRef) {}

  get activeFilterCount(): number {
    return [this.search.trim(), this.status !== 'all' ? this.status : ''].filter(Boolean).length;
  }

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.loadSub?.unsubscribe();
    this.isLoading = true;
    this.err = null;

    this.loadSub = this.crmClientsApi.getAssignedClients()
      .pipe(
        takeUntil(this.destroy$),
        catchError((err) => {
          this.err = err?.error?.message || 'Failed to load clients';
          return of([]);
        }),
        finalize(() => {
          this.isLoading = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe((clients: any) => {
        this.isLoading = false;
        this.all = clients || [];
        this.applyFilters();
      });
  }

  clearFilters(): void {
    this.search = '';
    this.status = 'all';
    this.applyFilters();
  }

  applyFilters(): void {
    const term = this.search.trim().toLowerCase();
    this.filtered = this.all.filter((c) => {
      const matchesSearch = !term
        || c.clientName.toLowerCase().includes(term)
        || c.clientCode.toLowerCase().includes(term);
      const matchesStatus =
        this.status === 'all' ? true : c.status === this.status;
      return matchesSearch && matchesStatus;
    });
  }

  ngOnDestroy(): void {
    this.loadSub?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
  }
}
