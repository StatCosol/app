import { Component, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { finalize } from 'rxjs/operators';
import { AuthService } from '../../../core/auth.service';
import { ClientComplianceService } from '../../../core/client-compliance.service';
import { ReturnsService } from '../../../core/returns.service';
import { EmptyStateComponent, LoadingSpinnerComponent, PageHeaderComponent } from '../../../shared/ui';

type RenewalTab = 'ALL' | 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'OVERDUE';

@Component({
  standalone: true,
  selector: 'app-client-renewals-page',
  imports: [CommonModule, FormsModule, PageHeaderComponent, LoadingSpinnerComponent, EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="max-w-7xl mx-auto px-4 sm:px-6 py-6">
      <ui-page-header
        title="Renewal Tasks"
        subtitle="Registration and licence renewals by branch and status">
      </ui-page-header>

      <div class="flex flex-wrap gap-2 mb-4">
        @for (tab of tabs; track tab) {
          <button (click)="activeTab = tab; applyFilter()"
            [class]="activeTab === tab
              ? 'px-3 py-1 rounded-full text-sm font-medium bg-brand-600 text-white'
              : 'px-3 py-1 rounded-full text-sm font-medium bg-gray-100 text-gray-700 hover:bg-gray-200'">
            {{ tab === 'IN_PROGRESS' ? 'IN PROGRESS' : tab === 'PENDING' ? 'OPEN' : tab }}
          </button>
        }
      </div>

      <div class="mb-4 flex gap-3 items-center flex-wrap">
        <select [(ngModel)]="branchId" (ngModelChange)="load()" class="border border-gray-300 rounded-lg px-3 py-2 text-sm">
          <option value="">All Branches</option>
          @for (branch of branches; track branch.id) {
            <option [value]="branch.id">{{ branch.name || branch.branchName || branch.code }}</option>
          }
        </select>
        <input type="text" [(ngModel)]="searchTerm" (ngModelChange)="applyFilter()"
          placeholder="Search renewals..." class="workspace-search border border-gray-300 rounded-lg px-3 py-2 text-sm w-56" />
      </div>

      @if (loading) {
        <ui-loading-spinner text="Loading renewals..."></ui-loading-spinner>
      }

      @if (!loading && loadError) {
        <p role="alert" class="text-sm text-red-700">Renewals could not be loaded. <button type="button" class="underline" (click)="load()">Retry</button></p>
      }

      @if (!loading && !loadError && filtered.length === 0) {
        <ui-empty-state title="No renewals found" description="Try another branch, status tab, or search term."></ui-empty-state>
      }

      @if (!loading && filtered.length > 0) {
        <div class="table-wrap rounded-lg border border-gray-200 bg-white">
          <table class="min-w-full divide-y divide-gray-200 text-sm">
            <thead class="bg-gray-50">
              <tr>
                <th class="px-4 py-3 text-left font-medium text-gray-600">Registration Name</th>
                <th class="px-4 py-3 text-left font-medium text-gray-600">Branch</th>
                <th class="px-4 py-3 text-left font-medium text-gray-600">Expiry Date</th>
                <th class="px-4 py-3 text-left font-medium text-gray-600">Days Before Expiry</th>
                <th class="px-4 py-3 text-left font-medium text-gray-600">Renewal Date</th>
                <th class="px-4 py-3 text-left font-medium text-gray-600">Status</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-100">
              @for (r of filtered; track r) {
                <tr class="hover:bg-gray-50">
                  <td class="px-4 py-3">{{ r.registration_name }}</td>
                  <td class="px-4 py-3">{{ r.branch_name || '—' }}</td>
                  <td class="px-4 py-3">{{ r.expiry_date | date:'mediumDate' }}</td>
                  <td class="px-4 py-3">{{ r.days_before_expiry }}</td>
                  <td class="px-4 py-3">{{ r.renewal_date ? (r.renewal_date | date:'mediumDate') : '—' }}</td>
                  <td class="px-4 py-3">
                    <span [class]="statusBadge(r.status)" class="px-2 py-0.5 rounded-full text-xs font-medium">
                      {{ r.status }}
                    </span>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
    </div>
  `,
})
export class ClientRenewalsPageComponent implements OnInit {
  tabs: RenewalTab[] = ['ALL', 'PENDING', 'IN_PROGRESS', 'COMPLETED', 'OVERDUE'];
  activeTab: RenewalTab = 'ALL';
  branchId = '';
  searchTerm = '';
  loading = false;
  loadError = false;
  branches: Array<{ id: string; name?: string; branchName?: string; code?: string }> = [];

  rows: any[] = [];
  filtered: any[] = [];
  private clientId = '';

  constructor(
    private readonly route: ActivatedRoute,
    private readonly returnsService: ReturnsService,
    private readonly auth: AuthService,
    private readonly complianceSvc: ClientComplianceService,
  ) {}

  ngOnInit(): void {
    this.clientId =
      this.route.parent?.snapshot.params['clientId'] || this.auth.getUser()?.clientId || '';
    this.loadBranches();
    this.load();
  }

  loadBranches(): void {
    this.complianceSvc.getBranches().subscribe({
      next: (res: any) => {
        this.branches = res?.data || res || [];
      },
      error: () => {
        this.branches = [];
      },
    });
  }

  load(): void {
    if (!this.clientId) return;
    this.loading = true;
    this.loadError = false;
    this.returnsService
      .getClientExpiryTasks(this.clientId, this.branchId || undefined)
      .pipe(finalize(() => (this.loading = false)))
      .subscribe({
        next: (data) => { this.rows = data || []; this.applyFilter(); },
        error: () => { this.rows = []; this.filtered = []; this.loadError = true; },
      });
  }

  applyFilter(): void {
    let list = this.rows;
    if (this.activeTab !== 'ALL') {
      list = list.filter((r) => (r.status || '').toUpperCase() === this.activeTab);
    }
    if (this.searchTerm) {
      const q = this.searchTerm.toLowerCase();
      list = list.filter((r) =>
        (r.registration_name || '').toLowerCase().includes(q) ||
        (r.branch_name || '').toLowerCase().includes(q)
      );
    }
    this.filtered = list;
  }

  statusBadge(status: string): string {
    const map: Record<string, string> = {
      PENDING: 'bg-yellow-100 text-yellow-800',
      IN_PROGRESS: 'bg-brand-100 text-brand-800',
      COMPLETED: 'bg-green-100 text-green-800',
      OVERDUE: 'bg-red-200 text-red-900',
    };
    return map[(status || '').toUpperCase()] || 'bg-gray-100 text-gray-700';
  }
}
