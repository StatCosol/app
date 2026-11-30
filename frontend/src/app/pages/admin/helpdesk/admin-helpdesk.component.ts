import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { ChangeDetectorRef, Component, OnDestroy, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { NavigationEnd, Router, RouterModule } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { Subscription, filter } from 'rxjs';
import { AdminHelpdeskApiService, HdTicket, HdStats } from './admin-helpdesk-api.service';
import { PageHeaderComponent } from '../../../shared/ui';

@Component({
  selector: 'app-admin-helpdesk',
  standalone: true,
  imports: [IconComponent, CommonModule, RouterModule, FormsModule, PageHeaderComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="space-y-6">
      <ui-page-header
        title="Helpdesk Management"
        subtitle="Monitor and manage all helpdesk tickets across clients">
        <button type="button" (click)="reload(); loadStats()"
                class="compact-action text-sm px-3 py-1.5 border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50" title="Refresh" aria-label="Refresh" data-action-label="Refresh" data-action-icon="refresh"><ui-icon name="refresh" [size]="20" /></button>
      </ui-page-header>

      <!-- Load error banner -->
      @if (loadError || statsError) {
<div role="alert" class="flex items-center justify-between gap-3 px-4 py-3 rounded-lg border border-red-200 bg-red-50 text-red-700 text-sm">
        <span>{{ loadError || statsError }}</span>
        <button type="button" (click)="loadError = ''; loadStats(); loadTickets()"
                class="compact-action text-xs px-2 py-1 border border-red-300 rounded hover:bg-red-100" title="Retry" aria-label="Retry" data-action-label="Retry" data-action-icon="refresh"><ui-icon name="refresh" [size]="20" /></button>
      </div>
}

      <!-- Stats Cards -->
      <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-3">
        <div class="bg-white rounded-xl border border-gray-200 p-4 text-center cursor-pointer hover:border-brand-300 transition-colors"
             [class.ring-2]="!filterStatus" [class.ring-brand-500]="!filterStatus"
             (click)="filterStatus = ''; reload()">
          <p class="text-2xl font-bold text-gray-900">{{ stats.total }}</p>
          <p class="text-xs text-gray-500 mt-1">Total</p>
        </div>
        <div class="bg-white rounded-xl border border-gray-200 p-4 text-center cursor-pointer hover:border-amber-300 transition-colors"
             [class.ring-2]="filterStatus === 'OPEN'" [class.ring-amber-500]="filterStatus === 'OPEN'"
             (click)="filterStatus = 'OPEN'; reload()">
          <p class="text-2xl font-bold text-amber-600">{{ stats.open }}</p>
          <p class="text-xs text-gray-500 mt-1">Open</p>
        </div>
        <div class="bg-white rounded-xl border border-gray-200 p-4 text-center cursor-pointer hover:border-brand-300 transition-colors"
             [class.ring-2]="filterStatus === 'IN_PROGRESS'" [class.ring-brand-500]="filterStatus === 'IN_PROGRESS'"
             (click)="filterStatus = 'IN_PROGRESS'; reload()">
          <p class="text-2xl font-bold text-brand-600">{{ stats.inProgress }}</p>
          <p class="text-xs text-gray-500 mt-1">In Progress</p>
        </div>
        <div class="bg-white rounded-xl border border-gray-200 p-4 text-center cursor-pointer hover:border-purple-300 transition-colors"
             [class.ring-2]="filterStatus === 'AWAITING_CLIENT'" [class.ring-purple-500]="filterStatus === 'AWAITING_CLIENT'"
             (click)="filterStatus = 'AWAITING_CLIENT'; reload()">
          <p class="text-2xl font-bold text-purple-600">{{ stats.awaitingClient }}</p>
          <p class="text-xs text-gray-500 mt-1">Awaiting</p>
        </div>
        <div class="bg-white rounded-xl border border-gray-200 p-4 text-center cursor-pointer hover:border-green-300 transition-colors"
             [class.ring-2]="filterStatus === 'RESOLVED'" [class.ring-green-500]="filterStatus === 'RESOLVED'"
             (click)="filterStatus = 'RESOLVED'; reload()">
          <p class="text-2xl font-bold text-green-600">{{ stats.resolved }}</p>
          <p class="text-xs text-gray-500 mt-1">Resolved</p>
        </div>
        <div class="bg-white rounded-xl border border-gray-200 p-4 text-center cursor-pointer hover:border-gray-400 transition-colors"
             [class.ring-2]="filterStatus === 'CLOSED'" [class.ring-gray-500]="filterStatus === 'CLOSED'"
             (click)="filterStatus = 'CLOSED'; reload()">
          <p class="text-2xl font-bold text-gray-500">{{ stats.closed }}</p>
          <p class="text-xs text-gray-500 mt-1">Closed</p>
        </div>
        <div class="bg-white rounded-xl border border-red-200 p-4 text-center">
          <p class="text-2xl font-bold text-red-600">{{ stats.slaBreached }}</p>
          <p class="text-xs text-gray-500 mt-1">SLA Breached</p>
        </div>
      </div>

      <!-- Filters & Search -->
      <div class="flex flex-wrap items-center gap-3">
        <div class="relative flex-1 min-w-[200px] max-w-md">
          <svg class="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
          <input autocomplete="off" id="ah-search-term" name="searchTerm" type="text" [(ngModel)]="searchTerm" (input)="onSearchChange()"
                 placeholder="Search tickets…"
                 class="workspace-search w-full pl-10 pr-3 py-2 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-brand-500 focus:border-brand-500" />
        </div>

        <select id="ah-filter-category" name="filterCategory" [(ngModel)]="filterCategory" (ngModelChange)="reload()"
                class="text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500">
          <option value="">All Categories</option>
          @for (c of stats.categories; track c) {
<option [value]="c.label">{{ c.label }} ({{ c.count }})</option>
}
        </select>

        <select id="ah-filter-priority" name="filterPriority" [(ngModel)]="filterPriority" (ngModelChange)="reload()"
                class="text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500">
          <option value="">All Priorities</option>
          <option value="CRITICAL">Critical</option>
          <option value="HIGH">High</option>
          <option value="NORMAL">Normal</option>
          <option value="LOW">Low</option>
        </select>

        @if (hasActiveFilters) {
<button (click)="clearFilters()"
                class="compact-action text-sm text-gray-500 hover:text-gray-700 underline" title="Clear filters" aria-label="Clear filters" data-action-label="Clear filters" data-action-icon="undo"><ui-icon name="undo" [size]="20" /></button>
}
      </div>

      <!-- Ticket Table -->
      <div class="bg-white rounded-xl border border-gray-200 overflow-hidden">
        <div class="overflow-x-auto">
          <table class="min-w-full divide-y divide-gray-200 text-sm">
            <thead class="bg-gray-50">
              <tr>
                <th class="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">Client</th>
                <th class="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">Category</th>
                <th class="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">Description</th>
                <th class="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">Created By</th>
                <th class="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">Assigned To</th>
                <th class="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">Priority</th>
                <th class="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">Status</th>
                <th class="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">SLA Due</th>
                <th class="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">Created</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-100">
              @for (t of tickets; track t) {
<tr
                  [routerLink]="['/admin/helpdesk', t.id]"
                  class="hover:bg-brand-50/40 cursor-pointer transition-colors">
                <td class="px-4 py-3 font-medium text-brand-700 whitespace-nowrap">{{ t.client?.clientName || '—' }}</td>
                <td class="px-4 py-3 font-medium text-gray-900 whitespace-nowrap">
                  {{ t.category }}@if (t.subCategory) {
<span class="text-gray-400"> / {{ t.subCategory }}</span>
}
                </td>
                <td class="px-4 py-3 text-gray-700 max-w-xs truncate">{{ t.description }}</td>
                <td class="px-4 py-3 text-gray-600 whitespace-nowrap">{{ t.creatorName || '—' }}</td>
                <td class="px-4 py-3 text-gray-600 whitespace-nowrap">{{ t.assigneeName || 'Unassigned' }}</td>
                <td class="px-4 py-3">
                  <span class="text-xs px-2 py-0.5 rounded-full font-medium" [class]="priorityClass(t.priority)">{{ t.priority }}</span>
                </td>
                <td class="px-4 py-3">
                  <span class="text-xs px-2 py-0.5 rounded-full font-medium" [class]="statusClass(t.status)">{{ t.status.replace('_', ' ') }}</span>
                </td>
                <td class="px-4 py-3 whitespace-nowrap" [class.text-red-600]="isSlaBreach(t)">
                  {{ t.slaDueAt ? (t.slaDueAt | date:'dd MMM yyyy, HH:mm') : '—' }}
                </td>
                <td class="px-4 py-3 text-gray-500 whitespace-nowrap">{{ t.createdAt | date:'dd MMM yyyy' }}</td>
              </tr>
}
              @if (tickets.length === 0 && !loading && !loadError) {
<tr>
                <td colspan="9" class="px-4 py-12 text-center text-gray-400">No tickets found</td>
              </tr>
}
            </tbody>
          </table>
        </div>

        <!-- Loading -->
        @if (loading) {
<div class="flex items-center justify-center py-8">
          <div class="w-6 h-6 border-4 border-brand-200 border-t-brand-600 rounded-full animate-spin"></div>
        </div>
}

        <!-- Pagination -->
        @if (totalTickets > pageSize) {
<div class="flex flex-wrap gap-3 items-center justify-between px-4 py-3 border-t border-gray-200 bg-gray-50">
          <p class="text-sm text-gray-600">
            Showing {{ (currentPage - 1) * pageSize + 1 }}–{{ currentPage * pageSize > totalTickets ? totalTickets : currentPage * pageSize }}
            of {{ totalTickets }}
          </p>
          <div class="flex flex-wrap gap-1">
            <button (click)="goToPage(currentPage - 1)" [disabled]="loading || currentPage <= 1"
                    class="standard-action px-3 py-1.5 text-sm border border-gray-300 rounded-lg hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed">
              ← Prev
            </button>
            @for (p of pageNumbers; track p) {
<button (click)="goToPage(p)" [disabled]="loading"
                    class="px-3 py-1.5 text-sm border rounded-lg transition-colors"
                    [class]="p === currentPage ? 'bg-brand-600 text-white border-brand-600' : 'border-gray-300 hover:bg-gray-100'">
              {{ p }}
            </button>
}
            <button (click)="goToPage(currentPage + 1)" [disabled]="loading || currentPage >= totalPages"
                    class="standard-action px-3 py-1.5 text-sm border border-gray-300 rounded-lg hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed">
              Next →
            </button>
          </div>
        </div>
}
      </div>
    </div>
  `,
})
export class AdminHelpdeskComponent implements OnInit, OnDestroy {
  stats: HdStats = { total: 0, open: 0, inProgress: 0, awaitingClient: 0, resolved: 0, closed: 0, slaBreached: 0, categories: [] };
  tickets: HdTicket[] = [];
  loading = false;
  loadError = '';
  statsError = '';

  // Filters
  searchTerm = '';
  filterStatus = '';
  filterCategory = '';
  filterPriority = '';

  // Pagination
  currentPage = 1;
  pageSize = 20;
  totalTickets = 0;
  totalPages = 1;
  pageNumbers: number[] = [];

  private searchTimeout: any;
  private routerSub?: Subscription;
  private ticketRequest?: Subscription;
  private statsRequest?: Subscription;

  constructor(
    private api: AdminHelpdeskApiService,
    private router: Router,
    private cdr: ChangeDetectorRef,
  ) {}

  ngOnInit(): void {
    this.loadStats();
    this.loadTickets();
    // Re-fetch if user clicks the same /admin/helpdesk link again (RouteReuseStrategy safety)
    this.routerSub = this.router.events
      .pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd))
      .subscribe((e) => {
        if (e.urlAfterRedirects.split('?')[0] === '/admin/helpdesk') {
          this.loadStats();
          this.loadTickets();
        }
      });
  }

  ngOnDestroy(): void {
    this.routerSub?.unsubscribe();
    this.ticketRequest?.unsubscribe();
    this.statsRequest?.unsubscribe();
    clearTimeout(this.searchTimeout);
  }

  get hasActiveFilters(): boolean {
    return !!(this.filterStatus || this.filterCategory || this.filterPriority || this.searchTerm);
  }

  clearFilters(): void {
    this.filterStatus = '';
    this.filterCategory = '';
    this.filterPriority = '';
    this.searchTerm = '';
    this.currentPage = 1;
    this.loadTickets();
  }

  onSearchChange(): void {
    clearTimeout(this.searchTimeout);
    this.searchTimeout = setTimeout(() => {
      this.currentPage = 1;
      this.loadTickets();
    }, 400);
  }

  reload(): void {
    this.currentPage = 1;
    this.loadTickets();
  }

  goToPage(page: number): void {
    if (this.loading || page < 1 || page > this.totalPages) return;
    this.currentPage = page;
    this.loadTickets();
  }

  loadStats(): void {
    this.statsRequest?.unsubscribe();
    this.statsError = '';
    this.statsRequest = this.api.getStats().subscribe({
      next: (s) => {
        this.stats = s;
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      },
      error: (err) => {
        this.statsError = this.formatError(err, 'Failed to load helpdesk stats');
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      },
    });
  }

  loadTickets(): void {
    this.ticketRequest?.unsubscribe();
    this.loading = true;
    this.loadError = '';
    this.tickets = [];
    this.ticketRequest = this.api
      .listTickets({
        page: this.currentPage,
        limit: this.pageSize,
        status: this.filterStatus || undefined,
        category: this.filterCategory || undefined,
        priority: this.filterPriority || undefined,
        search: this.searchTerm || undefined,
      })
      .subscribe({
        next: (res) => {
          this.totalTickets = res.total;
          this.totalPages = Math.ceil(res.total / this.pageSize) || 1;
          if (this.currentPage > this.totalPages) {
            this.currentPage = this.totalPages;
            this.loadTickets();
            return;
          }
          this.tickets = res.data;
          this.buildPageNumbers();
          this.loading = false;
          this.loadError = '';
          this.cdr.markForCheck();
          this.cdr.detectChanges();
        },
        error: (err) => {
          this.loading = false;
          this.totalTickets = 0;
          this.totalPages = 1;
          this.pageNumbers = [];
          this.loadError = this.formatError(err, 'Failed to load tickets');
          this.cdr.markForCheck();
          this.cdr.detectChanges();
        },
      });
  }

  private formatError(err: any, fallback: string): string {
    if (err?.status === 0) return 'Network error — unable to reach server. Check your connection and retry.';
    if (err?.status === 401 || err?.status === 403) return 'Session expired or access denied. Please refresh and sign in again.';
    const msg = err?.error?.message || err?.message;
    return msg ? `${fallback}: ${msg}` : `${fallback}.`;
  }

  private buildPageNumbers(): void {
    const pages: number[] = [];
    const start = Math.max(1, this.currentPage - 2);
    const end = Math.min(this.totalPages, this.currentPage + 2);
    for (let i = start; i <= end; i++) pages.push(i);
    this.pageNumbers = pages;
  }

  isSlaBreach(t: HdTicket): boolean {
    return !!t.slaDueAt && new Date(t.slaDueAt).getTime() < Date.now() && !['RESOLVED', 'CLOSED'].includes(t.status);
  }

  priorityClass(p: string): string {
    return { CRITICAL: 'bg-red-100 text-red-700', HIGH: 'bg-orange-100 text-orange-700', NORMAL: 'bg-brand-100 text-brand-700', LOW: 'bg-gray-100 text-gray-600' }[p] || 'bg-gray-100 text-gray-600';
  }

  statusClass(s: string): string {
    return { OPEN: 'bg-amber-100 text-amber-700', IN_PROGRESS: 'bg-brand-100 text-brand-700', AWAITING_CLIENT: 'bg-purple-100 text-purple-700', RESOLVED: 'bg-green-100 text-green-700', CLOSED: 'bg-gray-100 text-gray-600' }[s] || 'bg-gray-100 text-gray-600';
  }
}
