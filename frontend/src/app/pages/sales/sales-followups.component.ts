import { Component, OnDestroy, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { Subscription } from 'rxjs';
import { Lead, SalesService } from '../../modules/sales/sales.service';
import { IconComponent, PageHeaderComponent, EmptyStateComponent } from '../../shared/ui';

@Component({
  selector: 'app-sales-followups',
  standalone: true,
  imports: [IconComponent, CommonModule, RouterModule, PageHeaderComponent, EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="space-y-5">
      <ui-page-header
        eyebrow="SALES PIPELINE"
        title="My Follow-ups"
        subtitle="Open leads whose scheduled follow-up time has passed"
        [badge]="items.length ? items.length + ' overdue' : ''"
        [badgeTone]="items.length > 0 ? 'red' : 'emerald'"
        [breadcrumbs]="[{ label: 'My Pipeline', route: '/sales/dashboard' }, { label: 'Follow-ups' }]">
        <button
          type="button"
          (click)="reload()"
          [disabled]="loading"
          class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 shadow-xs transition disabled:opacity-50">
          <ui-icon name="refresh" [size]="14" />
          <span>Refresh</span>
        </button>
      </ui-page-header>

      @if (loadError) {
        <div role="alert" class="flex items-center justify-between gap-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{{ loadError }}</span>
          <button type="button" (click)="reload()" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-red-200 text-red-700 hover:bg-red-100 transition">
            Retry
          </button>
        </div>
      }

      @if (!loading && !loadError && items.length > 0) {
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div class="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
            <p class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Overdue Leads</p>
            <p class="text-2xl font-bold text-red-600 mt-1">{{ items.length }}</p>
          </div>
          <div class="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
            <p class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Pipeline Value Requiring Attention</p>
            <p class="text-2xl font-bold text-slate-900 mt-1">₹ {{ totalValue | number:'1.0-0' }}</p>
          </div>
        </div>
      }

      <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
        @if (loading) {
          <div class="p-6 space-y-3">
            @for (i of [1, 2, 3, 4]; track i) {
              <div class="h-10 rounded-xl bg-slate-100 animate-pulse"></div>
            }
          </div>
        }
        @if (!loading && !loadError && items.length === 0) {
          <ui-empty-state
            title="All caught up!"
            description="No overdue follow-ups right now. Check your pipeline to schedule upcoming touchpoints." />
        }
        @if (!loading && items.length > 0) {
          <div class="table-wrap overflow-x-auto"><table class="w-full text-sm">
            <thead class="bg-slate-50/90 text-[11px] uppercase tracking-wider text-slate-500 border-b border-slate-200/80">
              <tr>
                <th class="text-left px-4 py-3 font-semibold">Company</th>
                <th class="text-left px-4 py-3 font-semibold">Stage</th>
                <th class="text-left px-4 py-3 font-semibold">Follow-up Due</th>
                <th class="text-left px-4 py-3 font-semibold">Last Activity</th>
                <th class="text-right px-4 py-3 font-semibold">Value</th>
                <th class="text-right px-4 py-3 font-semibold">Action</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              @for (l of items; track l.id) {
                <tr class="hover:bg-emerald-50/30 transition-colors">
                  <td class="px-4 py-3 font-semibold text-slate-900">{{ l.companyName }}</td>
                  <td class="px-4 py-3">
                    <span class="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700">{{ l.stage }}</span>
                  </td>
                  <td class="px-4 py-3 text-red-600 text-xs font-semibold whitespace-nowrap">{{ l.nextFollowupAt | date:'medium' }}</td>
                  <td class="px-4 py-3 text-xs text-slate-500 whitespace-nowrap">{{ l.lastActivityAt ? (l.lastActivityAt | date:'short') : '—' }}</td>
                  <td class="px-4 py-3 text-right font-semibold text-slate-800 whitespace-nowrap">₹ {{ +l.estimatedValue | number:'1.0-0' }}</td>
                  <td class="px-4 py-3 text-right">
                    <a [routerLink]="['/sales/leads', l.id]"
                       class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 transition">
                      <span>Open</span>
                      <ui-icon name="chevron-right" [size]="12" />
                    </a>
                  </td>
                </tr>
              }
            </tbody>
          </table></div>
        }
      </div>
    </div>
  `,
})
export class SalesFollowupsComponent implements OnInit, OnDestroy {
  loading = true;
  loadError = '';
  items: Lead[] = [];
  private loadSub?: Subscription;

  constructor(private svc: SalesService) {}

  get totalValue(): number {
    return this.items.reduce((sum, l) => sum + (Number(l.estimatedValue) || 0), 0);
  }

  ngOnInit(): void {
    this.reload();
  }

  ngOnDestroy(): void {
    this.loadSub?.unsubscribe();
  }

  reload(): void {
    this.loadSub?.unsubscribe();
    this.loading = true;
    this.loadError = '';
    this.loadSub = this.svc.myFollowups().subscribe({
      next: (r) => {
        this.items = r;
        this.loading = false;
      },
      error: () => {
        this.loadError = 'Could not load overdue follow-ups. Please retry.';
        this.loading = false;
      },
    });
  }
}
