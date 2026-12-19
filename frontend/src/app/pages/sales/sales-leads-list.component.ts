import { ChangeDetectorRef, Component, OnInit, Optional, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterModule } from '@angular/router';
import {
  Lead,
  LeadPriority,
  LeadStage,
  SalesService,
} from '../../modules/sales/sales.service';
import {
  IconComponent,
  PageHeaderComponent,
  FilterBarComponent,
  EmptyStateComponent,
} from '../../shared/ui';

@Component({
  selector: 'app-sales-leads-list',
  standalone: true,
  imports: [
    IconComponent,
    CommonModule,
    FormsModule,
    RouterModule,
    PageHeaderComponent,
    FilterBarComponent,
    EmptyStateComponent,
  ],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="space-y-5">
      <ui-page-header
        eyebrow="SALES PIPELINE"
        title="Leads"
        subtitle="Pipeline of open, won, lost, and archived opportunities"
        [badge]="total ? total + ' leads' : ''"
        badgeTone="emerald"
        [breadcrumbs]="[{ label: 'My Pipeline', route: '/sales/dashboard' }, { label: 'Leads' }]">
        <button
          type="button"
          (click)="reload(page)"
          [disabled]="loading"
          class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 shadow-xs transition disabled:opacity-50">
          <ui-icon name="refresh" [size]="14" />
          <span>Refresh</span>
        </button>
        <a routerLink="/sales/leads/new"
           class="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-xl shadow-sm transition"
           aria-label="New Lead">
          <ui-icon name="plus" [size]="15" />
          <span>New Lead</span>
        </a>
      </ui-page-header>

      <!-- Filters -->
      <ui-filter-bar
        ariaLabel="Lead filters"
        [activeCount]="activeFilterCount"
        (cleared)="clearAllFilters()">
        <div>
          <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">Bucket</label>
          <select [(ngModel)]="bucket" (change)="reload()" class="border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600 outline-none">
            <option value="open">Open</option>
            <option value="won">Won</option>
            <option value="lost">Lost</option>
            <option value="archived">Archived</option>
            <option value="all">All</option>
          </select>
        </div>
        <div>
          <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">Stage</label>
          <select [(ngModel)]="stage" (change)="onStageChange()" class="border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600 outline-none">
            <option [ngValue]="null">All stages</option>
            @for (s of stages; track s) {
              <option [value]="s">{{ s.replace('_', ' ') }}</option>
            }
          </select>
        </div>
        <div>
          <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">Priority</label>
          <select [(ngModel)]="priority" (change)="reload()" class="border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600 outline-none">
            <option [ngValue]="null">All priorities</option>
            @for (p of priorities; track p) {
              <option [value]="p">{{ p }}</option>
            }
          </select>
        </div>
        <div class="flex-1 min-w-[13rem]">
          <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">Search company</label>
          <input [(ngModel)]="search" (keyup.enter)="reload()" placeholder="Search by company name…"
                 class="workspace-search w-full border border-slate-200 rounded-xl px-3 py-2 text-sm bg-slate-50/50 focus:bg-white focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600 outline-none transition" />
        </div>
        <button type="button" (click)="reload()"
                class="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-xl shadow-xs transition"
                aria-label="Apply">
          <ui-icon name="search" [size]="14" />
          <span>Search</span>
        </button>

        @if (stagesFilter.length) {
          <button
            slot="chips"
            type="button"
            (click)="clearStagesFilter()"
            class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 transition">
            <span>Stages: {{ stagesFilterLabel }}</span>
            <span aria-hidden="true">×</span>
          </button>
        }
      </ui-filter-bar>

      @if (error) {
        <div role="alert" class="flex items-center justify-between gap-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{{ error }}</span>
          <button type="button" (click)="reload(page)" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-red-200 text-red-700 hover:bg-red-100 transition">
            Retry
          </button>
        </div>
      }

      <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
        @if (loading) {
          <div class="p-6 space-y-3">
            @for (i of [1, 2, 3, 4, 5]; track i) {
              <div class="h-10 rounded-xl bg-slate-100 animate-pulse"></div>
            }
          </div>
        }
        @if (!loading && !error && items.length === 0) {
          <ui-empty-state
            title="No leads match your filters"
            description="Adjust your pipeline filters or create a new opportunity.">
            @if (activeFilterCount > 0) {
              <button slot="action" type="button" (click)="clearAllFilters()"
                      class="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 transition">
                Clear filters
              </button>
            }
          </ui-empty-state>
        }
        @if (!loading && items.length > 0) {
          <div class="table-wrap overflow-x-auto"><table class="w-full text-sm">
            <thead class="bg-slate-50/90 text-[11px] uppercase tracking-wider text-slate-500 border-b border-slate-200/80">
              <tr>
                <th class="text-left px-4 py-3 font-semibold">Lead #</th>
                <th class="text-left px-4 py-3 font-semibold">Company</th>
                <th class="text-left px-4 py-3 font-semibold">Contact</th>
                <th class="text-left px-4 py-3 font-semibold">Stage</th>
                <th class="text-left px-4 py-3 font-semibold">Priority</th>
                <th class="text-right px-4 py-3 font-semibold">Value</th>
                <th class="text-left px-4 py-3 font-semibold">Next F/U</th>
                <th class="text-left px-4 py-3 font-semibold">Last Activity</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              @for (l of items; track l.id) {
                <tr
                  [routerLink]="['/sales/leads', l.id]"
                  class="hover:bg-emerald-50/40 cursor-pointer transition-colors">
                  <td class="px-4 py-3 font-mono text-xs font-semibold text-slate-600 whitespace-nowrap">{{ l.leadNo }}</td>
                  <td class="px-4 py-3 font-semibold text-slate-900">{{ l.companyName }}</td>
                  <td class="px-4 py-3 text-slate-700">
                    <div class="font-medium">{{ l.contactName || '—' }}</div>
                    <div class="text-xs text-slate-500">{{ l.contactPhone || l.contactEmail }}</div>
                  </td>
                  <td class="px-4 py-3">
                    <span class="text-[11px] font-semibold px-2.5 py-0.5 rounded-full" [ngClass]="stageClass(l.stage)">{{ l.stage }}</span>
                  </td>
                  <td class="px-4 py-3">
                    <span class="text-[11px] font-semibold px-2.5 py-0.5 rounded-full" [ngClass]="priorityClass(l.priority)">{{ l.priority }}</span>
                  </td>
                  <td class="px-4 py-3 text-right font-semibold text-slate-800 whitespace-nowrap">₹ {{ +l.estimatedValue | number:'1.0-0' }}</td>
                  <td class="px-4 py-3 text-xs whitespace-nowrap"
                      [class.text-red-600]="isOverdue(l.nextFollowupAt)"
                      [class.font-semibold]="isOverdue(l.nextFollowupAt)">
                    {{ l.nextFollowupAt ? (l.nextFollowupAt | date:'short') : '—' }}
                  </td>
                  <td class="px-4 py-3 text-xs text-slate-500 whitespace-nowrap">{{ l.lastActivityAt ? (l.lastActivityAt | date:'short') : '—' }}</td>
                </tr>
              }
            </tbody>
          </table></div>
        }
        @if (total > items.length) {
          <div class="px-4 py-3 text-xs text-slate-600 border-t border-slate-200/80 flex items-center justify-between bg-slate-50/50">
            <span>Showing <strong>{{ (page - 1) * pageSize + 1 }}–{{ (page - 1) * pageSize + items.length }}</strong> of <strong>{{ total }}</strong></span>
            <div class="flex gap-2">
              <button type="button" (click)="reload(page - 1)" [disabled]="loading || page <= 1" class="px-3 py-1.5 bg-white border border-slate-200 rounded-lg font-semibold hover:bg-slate-50 disabled:opacity-40 transition">Previous</button>
              <button type="button" (click)="reload(page + 1)" [disabled]="loading || page * pageSize >= total" class="px-3 py-1.5 bg-white border border-slate-200 rounded-lg font-semibold hover:bg-slate-50 disabled:opacity-40 transition">Next</button>
            </div>
          </div>
        }
      </div>
    </div>
  `,
})
export class SalesLeadsListComponent implements OnInit {
  bucket: 'open' | 'won' | 'lost' | 'archived' | 'all' = 'open';
  stage: LeadStage | null = null;
  stagesFilter: LeadStage[] = [];
  priority: LeadPriority | null = null;
  search = '';
  items: Lead[] = [];
  page = 1;
  readonly pageSize = 200;
  error = '';
  private loadGeneration = 0;
  total = 0;
  loading = true;

  stages: LeadStage[] = ['NEW','CONTACTED','QUALIFIED','PROPOSAL_SENT','NEGOTIATION','AGREEMENT_SENT','WON','LOST','ON_HOLD'];
  priorities: LeadPriority[] = ['LOW','MEDIUM','HIGH','CRITICAL'];

  constructor(
    private svc: SalesService,
    private cdr: ChangeDetectorRef,
    @Optional() private route?: ActivatedRoute,
  ) {}

  get activeFilterCount(): number {
    return [
      this.bucket !== 'open' ? this.bucket : '',
      this.stage || '',
      this.stagesFilter.length ? 'stages' : '',
      this.priority || '',
      this.search.trim(),
    ].filter(Boolean).length;
  }

  ngOnInit(): void {
    const qp = this.route?.snapshot?.queryParamMap;
    if (qp) {
      const bucket = qp.get('bucket');
      const stage = qp.get('stage');
      const stagesParam = qp.get('stages');
      const priority = qp.get('priority');
      const search = qp.get('search');
      if (bucket && ['open', 'won', 'lost', 'archived', 'all'].includes(bucket)) {
        this.bucket = bucket as 'open' | 'won' | 'lost' | 'archived' | 'all';
      }
      if (stage && this.stages.includes(stage as LeadStage)) {
        this.stage = stage as LeadStage;
      } else if (stagesParam) {
        const parsed = stagesParam
          .split(',')
          .map((s) => s.trim())
          .filter((s): s is LeadStage => this.stages.includes(s as LeadStage));
        if (parsed.length === 1) {
          this.stage = parsed[0];
        } else if (parsed.length > 1) {
          this.stagesFilter = parsed;
        }
      }
      if (priority && this.priorities.includes(priority as LeadPriority)) {
        this.priority = priority as LeadPriority;
      }
      if (search) {
        this.search = search;
      }
    }
    this.reload();
  }

  get stagesFilterLabel(): string {
    return this.stagesFilter.map((s) => s.replace(/_/g, ' ')).join(', ');
  }

  onStageChange(): void {
    this.stagesFilter = [];
    this.reload();
  }

  clearStagesFilter(): void {
    this.stagesFilter = [];
    this.reload();
  }

  clearAllFilters(): void {
    this.bucket = 'open';
    this.stage = null;
    this.stagesFilter = [];
    this.priority = null;
    this.search = '';
    this.reload();
  }

  reload(page = 1): void {
    const generation = ++this.loadGeneration;
    this.page = page;
    this.error = '';
    this.loading = true;
    this.svc.list({
      bucket: this.bucket,
      stage: this.stage ?? undefined,
      stages: !this.stage && this.stagesFilter.length ? this.stagesFilter : undefined,
      priority: this.priority ?? undefined,
      search: this.search || undefined,
      limit: this.pageSize,
      offset: (page - 1) * this.pageSize,
    }).subscribe({
      next: (r) => { if (generation !== this.loadGeneration) return; this.items = r.items; this.total = r.total; this.loading = false; this.cdr.markForCheck(); },
      error: () => { if (generation !== this.loadGeneration) return; this.loading = false; this.error = 'Leads could not be loaded. Please retry.'; this.items = []; this.total = 0; this.cdr.markForCheck(); },
    });
  }

  isOverdue(d: string | null): boolean {
    return !!d && new Date(d).getTime() <= Date.now();
  }

  stageClass(stage: LeadStage): string {
    const map: Record<LeadStage, string> = {
      NEW: 'bg-brand-50 text-brand-700',
      CONTACTED: 'bg-cyan-50 text-cyan-700',
      QUALIFIED: 'bg-violet-50 text-violet-700',
      PROPOSAL_SENT: 'bg-amber-50 text-amber-700',
      NEGOTIATION: 'bg-orange-50 text-orange-700',
      AGREEMENT_SENT: 'bg-yellow-50 text-yellow-700',
      WON: 'bg-emerald-100 text-emerald-800',
      LOST: 'bg-rose-50 text-rose-700',
      ON_HOLD: 'bg-slate-100 text-slate-700',
    };
    return map[stage];
  }

  priorityClass(p: LeadPriority): string {
    const map: Record<LeadPriority, string> = {
      LOW: 'bg-slate-100 text-slate-700',
      MEDIUM: 'bg-brand-50 text-brand-700',
      HIGH: 'bg-orange-50 text-orange-700',
      CRITICAL: 'bg-rose-100 text-rose-800',
    };
    return map[p];
  }
}
