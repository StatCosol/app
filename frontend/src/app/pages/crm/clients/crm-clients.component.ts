import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { CommonModule } from '@angular/common';
import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { PageHeaderComponent } from '../../../shared/ui';
import { CrmClientsApi } from '../../../core/api/crm-clients.api';
import { catchError, finalize, of, Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import type { ClientDto } from '../../../core/api/cco-clients.api';

@Component({
  selector: 'app-crm-clients',
  standalone: true,
  imports: [IconComponent, CommonModule, FormsModule, RouterModule, PageHeaderComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <main class="max-w-7xl mx-auto px-4 sm:px-6 py-6">
      <ui-page-header title="My Clients" description="Manage your assigned clients" icon="office-building"></ui-page-header>

      <div class="flex flex-wrap gap-3 mb-6">
        <input autocomplete="off" id="cc-search" name="search"
          type="text"
          [(ngModel)]="search"
          (ngModelChange)="applyFilters()"
          placeholder="Search by name or code"
          class="workspace-search rounded-lg border-gray-300 focus:border-brand-500 focus:ring-brand-500 text-sm"
        />

        <select id="cc-status" name="status" [(ngModel)]="status" (ngModelChange)="applyFilters()"
                class="rounded-lg border-gray-300 focus:border-brand-500 focus:ring-brand-500 text-sm">
          <option value="all">All status</option>
          <option value="ACTIVE">Active</option>
          <option value="INACTIVE">Inactive</option>
        </select>
      </div>

      @if (err) {
<div class="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg mb-4">{{ err }}</div>
}
      @if (isLoading) {
<div class="text-gray-500 text-sm">Loading clients...</div>
}

      @if (!isLoading && filtered.length > 0) {
<div class="bg-white rounded-lg border border-gray-200 overflow-hidden">
        <div class="table-wrap"><table class="min-w-full divide-y divide-gray-200">
          <thead class="bg-gray-50">
            <tr>
              <th class="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Client Code</th>
              <th class="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Client Name</th>
              <th class="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Status</th>
              <th class="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Branches</th>
              <th class="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Actions</th>
            </tr>
          </thead>
          <tbody class="bg-white divide-y divide-gray-200">
            @for (c of filtered; track c) {
<tr class="hover:bg-gray-50">
              <td class="px-4 py-3 text-sm font-mono text-gray-600">{{ c.clientCode }}</td>
              <td class="px-4 py-3 text-sm font-medium text-gray-900">{{ c.clientName }}</td>
              <td class="px-4 py-3 text-sm">
                <span class="px-2 py-0.5 text-xs font-medium rounded-full"
                      [ngClass]="c.status === 'ACTIVE' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'">
                  {{ c.status }}
                </span>
              </td>
              <td class="px-4 py-3 text-sm">
                <a [routerLink]="['/crm/clients', c.id, 'branches']"
                   class="compact-action text-brand-600 hover:text-brand-800 font-medium" title="View branches" aria-label="View branches" data-action-label="View branches" data-action-icon="eye"><ui-icon name="eye" [size]="20" /></a>
              </td>
              <td class="px-4 py-3 text-sm">
                <a [routerLink]="['/crm/clients', c.id, 'overview']"
                   class="compact-action inline-flex items-center gap-1 bg-brand-50 text-brand-700 px-3 py-1.5 rounded-lg
                          text-xs font-medium hover:bg-brand-100 transition-colors" title="Open Workspace →" aria-label="Open Workspace →" data-action-label="Open Workspace →" data-action-icon="eye"><ui-icon name="eye" [size]="20" /></a>
              </td>
            </tr>
}
          </tbody>
        </table></div>
      </div>
}

      @if (!isLoading && filtered.length === 0) {
<p class="text-gray-500 text-sm">No clients found.</p>
}
    </main>
  `,
})
export class CrmClientsComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();
  all: ClientDto[] = [];
  filtered: ClientDto[] = [];
  isLoading = true;
  err: string | null = null;

  search = '';
  status: 'all' | 'ACTIVE' | 'INACTIVE' = 'all';

  constructor(private crmClientsApi: CrmClientsApi, private cdr: ChangeDetectorRef) {}

  ngOnInit(): void {
    this.load();
  }

  private load(): void {
    this.isLoading = true;
    this.err = null;

    this.crmClientsApi.getAssignedClients()
      .pipe(
        takeUntil(this.destroy$),
        catchError((err) => {
          this.err = err?.error?.message || 'Failed to load clients';
          return of([]);
        }),
        finalize(() => {
          this.isLoading = false;
          this.cdr.detectChanges();
        })
      )
      .subscribe((clients: any) => {
        this.isLoading = false;
        this.all = clients || [];
        this.applyFilters();
      });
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
    this.destroy$.next();
    this.destroy$.complete();
  }
}
