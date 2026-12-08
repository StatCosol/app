import { ChangeDetectorRef, Component, OnInit, Optional, ChangeDetectionStrategy } from '@angular/core';
import { IconComponent } from '../../shared/ui/icon/icon.component';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterModule } from '@angular/router';
import {
  Lead,
  LeadPriority,
  LeadStage,
  SalesService,
} from '../../modules/sales/sales.service';
import { PageHeaderComponent } from '../../shared/ui';

@Component({
  selector: 'app-sales-leads-list',
  standalone: true,
  imports: [IconComponent, CommonModule, FormsModule, RouterModule, PageHeaderComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="space-y-5">
      <ui-page-header title="Leads" subtitle="Pipeline of open, won, and archived opportunities">
        <a routerLink="/sales/leads/new"
           class="compact-action inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg" title="New Lead" aria-label="New Lead" data-action-label="New Lead" data-action-icon="plus"><ui-icon name="plus" [size]="20" /></a>
      </ui-page-header>

      <!-- Filters -->
      <div class="bg-white rounded-xl border border-gray-200 p-4 flex flex-wrap gap-3 items-end">
        <div>
          <label class="block text-xs font-medium text-gray-600 mb-1">Bucket</label>
          <select [(ngModel)]="bucket" (change)="reload()" class="border border-gray-300 rounded-lg px-3 py-1.5 text-sm">
            <option value="open">Open</option>
            <option value="won">Won</option>
            <option value="lost">Lost</option>
            <option value="archived">Archived</option>
            <option value="all">All</option>
          </select>
        </div>
        <div>
          <label class="block text-xs font-medium text-gray-600 mb-1">Stage</label>
          <select [(ngModel)]="stage" (change)="onStageChange()" class="border border-gray-300 rounded-lg px-3 py-1.5 text-sm">
            <option [ngValue]="null">All stages</option>
            @for (s of stages; track s) {
<option [value]="s">{{ s }}</option>
}
          </select>
        </div>
        @if (stagesFilter.length) {
          <button
            type="button"
            (click)="clearStagesFilter()"
            class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 transition">
            <span>Stages: {{ stagesFilterLabel }}</span>
            <span aria-hidden="true">×</span>
          </button>
        }
        <div>
          <label class="block text-xs font-medium text-gray-600 mb-1">Priority</label>
          <select [(ngModel)]="priority" (change)="reload()" class="border border-gray-300 rounded-lg px-3 py-1.5 text-sm">
            <option [ngValue]="null">All</option>
            @for (p of priorities; track p) {
<option [value]="p">{{ p }}</option>
}
          </select>
        </div>
        <div class="flex-1 min-w-[12rem]">
          <label class="block text-xs font-medium text-gray-600 mb-1">Search company</label>
          <input [(ngModel)]="search" (keyup.enter)="reload()" placeholder="Search…"
                 class="workspace-search w-full border border-gray-300 rounded-lg px-3 py-1.5 text-sm" />
        </div>
        <button (click)="reload()" class="compact-action px-3 py-1.5 text-sm font-medium text-white bg-gray-700 hover:bg-gray-800 rounded-lg" title="Apply" aria-label="Apply" data-action-label="Apply" data-action-icon="search"><ui-icon name="search" [size]="20" /></button>
      </div>

      <div class="bg-white rounded-xl border border-gray-200 overflow-hidden">
        @if (error) { <div role="alert" class="p-4 text-red-700">{{ error }} <button (click)="reload(page)">Retry</button></div> }
        @if (loading) {
<div class="p-6 text-center text-gray-500">Loading…</div>
}
        @if (!loading && !error && items.length === 0) {
<div class="p-10 text-center text-gray-500">No leads found.</div>
}
        @if (!loading && items.length > 0) {
<div class="table-wrap"><table class="w-full text-sm">
          <thead class="bg-gray-50 text-xs uppercase text-gray-500">
            <tr>
              <th class="text-left px-4 py-2.5">Lead #</th>
              <th class="text-left px-4 py-2.5">Company</th>
              <th class="text-left px-4 py-2.5">Contact</th>
              <th class="text-left px-4 py-2.5">Stage</th>
              <th class="text-left px-4 py-2.5">Priority</th>
              <th class="text-right px-4 py-2.5">Value</th>
              <th class="text-left px-4 py-2.5">Next F/U</th>
              <th class="text-left px-4 py-2.5">Last Activity</th>
            </tr>
          </thead>
          <tbody>
            @for (l of items; track l) {
<tr
                [routerLink]="['/sales/leads', l.id]"
                class="border-t border-gray-100 hover:bg-emerald-50/40 cursor-pointer">
              <td class="px-4 py-2.5 text-gray-700">{{ l.leadNo }}</td>
              <td class="px-4 py-2.5 font-medium text-gray-900">{{ l.companyName }}</td>
              <td class="px-4 py-2.5 text-gray-700">
                <div>{{ l.contactName || '—' }}</div>
                <div class="text-xs text-gray-500">{{ l.contactPhone || l.contactEmail }}</div>
              </td>
              <td class="px-4 py-2.5">
                <span class="text-xs px-2 py-0.5 rounded" [ngClass]="stageClass(l.stage)">{{ l.stage }}</span>
              </td>
              <td class="px-4 py-2.5">
                <span class="text-xs px-2 py-0.5 rounded" [ngClass]="priorityClass(l.priority)">{{ l.priority }}</span>
              </td>
              <td class="px-4 py-2.5 text-right text-gray-700">₹ {{ +l.estimatedValue | number:'1.0-0' }}</td>
              <td class="px-4 py-2.5 text-xs"
                  [class.text-red-600]="isOverdue(l.nextFollowupAt)">
                {{ l.nextFollowupAt ? (l.nextFollowupAt | date:'short') : '—' }}
              </td>
              <td class="px-4 py-2.5 text-xs text-gray-600">{{ l.lastActivityAt ? (l.lastActivityAt | date:'short') : '—' }}</td>
            </tr>
}
          </tbody>
        </table></div>
}
        @if (total > items.length) {
<div class="px-4 py-2 text-xs text-gray-500 border-t">
          Showing {{ (page - 1) * pageSize + 1 }}–{{ (page - 1) * pageSize + items.length }} of {{ total }}.
          <button (click)="reload(page - 1)" [disabled]="loading || page <= 1" class="px-3 py-2">Previous</button>
          <button (click)="reload(page + 1)" [disabled]="loading || page * pageSize >= total" class="px-3 py-2">Next</button>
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
      ON_HOLD: 'bg-gray-100 text-gray-700',
    };
    return map[stage];
  }

  priorityClass(p: LeadPriority): string {
    const map: Record<LeadPriority, string> = {
      LOW: 'bg-gray-100 text-gray-700',
      MEDIUM: 'bg-brand-50 text-brand-700',
      HIGH: 'bg-orange-50 text-orange-700',
      CRITICAL: 'bg-rose-100 text-rose-800',
    };
    return map[p];
  }
}
