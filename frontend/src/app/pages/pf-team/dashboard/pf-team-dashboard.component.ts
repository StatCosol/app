import { Component, OnInit, OnDestroy, ChangeDetectionStrategy, signal, computed } from '@angular/core';

import { Router, RouterModule } from '@angular/router';
import { Subscription } from 'rxjs';
import { PfTeamApiService, HdTicket } from '../pf-team-api.service';
import {
  DashboardHeroComponent,
  HeroMetric,
  KpiTileComponent,
  ActionButtonComponent,
  IconComponent,
  ChartCardComponent,
  ChartCardDataset,
} from '../../../shared/ui';

interface CategoryStat {
  label: string;
  count: number;
  pct: number;
  color: string;
}

interface ClientStat {
  clientId: string;
  clientName: string;
  total: number;
  open: number;
  pct: number;
}

@Component({
  selector: 'app-pf-team-dashboard',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterModule, DashboardHeroComponent, KpiTileComponent, ActionButtonComponent, IconComponent, ChartCardComponent],
  template: `
    <div class="space-y-6">
      <ui-dashboard-hero
        eyebrow="PF &amp; ESIC Support Desk"
        title="PF &amp; ESI Helpdesk Dashboard"
        subtitle="Manage employee PF, ESI, and Payslip queries with live SLA tracking"
        [liveDot]="true"
        [dotTone]="slaBreachedTickets() > 0 ? 'amber' : 'emerald'"
        [ringValue]="!loading() && !error() ? slaCompliancePct() : null"
        ringLabel="On SLA"
        [ringTone]="slaCompliancePct() >= 90 ? 'emerald' : slaCompliancePct() >= 75 ? 'amber' : 'red'"
        [metrics]="heroMetrics()">
        <div slot="actions" class="flex flex-wrap items-center gap-2">
          <button type="button" class="pf-hero-btn pf-hero-btn--primary" (click)="goToTickets()">
            <ui-icon name="clipboard" [size]="16" />
            <span>Open Queue</span>
          </button>
          <button type="button" class="pf-hero-btn" [disabled]="loading()" (click)="reload()" aria-label="Refresh">
            <ui-icon name="refresh" [size]="16" />
            <span>Refresh</span>
          </button>
        </div>
      </ui-dashboard-hero>

      @if (loading()) {
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          @for (i of [1, 2, 3, 4, 5]; track i) {
            <div class="skeleton-card"></div>
          }
        </div>
        <div class="skeleton-table"></div>
      } @else if (error()) {
        <div class="flex items-center justify-between bg-red-50 border border-red-200 rounded-xl px-4 py-3">
          <p class="text-sm text-red-700">{{ error() }}</p>
          <ui-button size="sm" variant="secondary" (clicked)="reload()" icon="refresh" [iconOnly]="true" label="Retry">Retry</ui-button>
        </div>
      } @else {
        <!-- Stats -->
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <ui-kpi-tile
            label="Total Tickets"
            [value]="totalTickets()"
            color="blue"
            (tileClick)="goToTickets()">
            <ui-icon slot="icon" name="clipboard" class="text-brand-600" />
          </ui-kpi-tile>
          <ui-kpi-tile
            label="Open"
            [value]="openTickets()"
            color="amber"
            valueColor="amber"
            (tileClick)="goToTickets({ status: 'OPEN' })">
            <ui-icon slot="icon" name="clock" class="text-amber-600" />
          </ui-kpi-tile>
          <ui-kpi-tile
            label="In Progress"
            [value]="inProgressTickets()"
            color="violet"
            valueColor="violet"
            (tileClick)="goToTickets({ status: 'IN_PROGRESS' })">
            <ui-icon slot="icon" name="bolt" class="text-brand-600" />
          </ui-kpi-tile>
          <ui-kpi-tile
            label="Awaiting Client"
            [value]="awaitingClientTickets()"
            color="blue"
            (tileClick)="goToTickets({ status: 'AWAITING_CLIENT' })">
            <ui-icon slot="icon" name="envelope" class="text-sky-600" />
          </ui-kpi-tile>
          <ui-kpi-tile
            label="SLA Breached"
            [value]="slaBreachedTickets()"
            color="red"
            valueColor="red"
            (tileClick)="goToTickets({ sla: 'BREACHED' })">
            <ui-icon slot="icon" name="exclamation-triangle" class="text-red-600" />
          </ui-kpi-tile>
        </div>

        <!-- Charts -->
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <ui-chart-card
            title="Tickets by Status"
            type="doughnut"
            [labels]="statusLabels"
            [datasets]="statusDatasets()"
            emptyMessage="No tickets yet" />
          <ui-chart-card
            title="Tickets by Category"
            type="bar"
            [showLegend]="false"
            [labels]="categoryLabels()"
            [datasets]="categoryDatasets()"
            emptyMessage="No tickets yet" />
        </div>

        <!-- Category / Client / Recent -->
        <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div class="bg-white rounded-xl border border-gray-200 p-6">
            <h2 class="text-base font-semibold text-gray-900 mb-4">By Category</h2>
            @if (categoryStats().length === 0) {
              <div class="text-sm text-gray-400 text-center py-4">No data</div>
            }
            <div class="space-y-3">
              @for (cat of categoryStats(); track cat.label) {
                <div class="flex items-center justify-between">
                  <span class="text-sm text-gray-700">{{ cat.label }}</span>
                  <div class="flex items-center gap-2">
                    <div class="w-32 bg-gray-100 rounded-full h-2">
                      <div class="h-2 rounded-full" [style.width.%]="cat.pct" [style.background]="cat.color"></div>
                    </div>
                    <span class="text-sm font-medium text-gray-900 w-8 text-right">{{ cat.count }}</span>
                  </div>
                </div>
              }
            </div>
          </div>

          <div class="bg-white rounded-xl border border-gray-200 p-6">
            <h2 class="text-base font-semibold text-gray-900 mb-4">By Client</h2>
            @if (clientStats().length === 0) {
              <div class="text-sm text-gray-400 text-center py-4">No data</div>
            }
            <div class="space-y-3 max-h-64 overflow-y-auto">
              @for (cs of clientStats(); track cs.clientId) {
                <a
                  routerLink="/pf-team/tickets"
                  [queryParams]="{ clientId: cs.clientId }"
                  class="flex items-center justify-between group cursor-pointer">
                  <span class="text-sm text-gray-700 group-hover:text-brand-700 truncate max-w-[140px]">{{ cs.clientName }}</span>
                  <div class="flex items-center gap-2">
                    <div class="w-24 bg-gray-100 rounded-full h-2">
                      <div class="h-2 rounded-full bg-brand-500" [style.width.%]="cs.pct"></div>
                    </div>
                    <span class="text-sm font-medium text-gray-900 w-8 text-right">{{ cs.total }}</span>
                    @if (cs.open > 0) {
                      <span class="text-xs text-amber-600 font-medium">({{ cs.open }} open)</span>
                    }
                  </div>
                </a>
              }
            </div>
          </div>

          <div class="bg-white rounded-xl border border-gray-200 p-6">
            <div class="flex items-center justify-between mb-4">
              <h2 class="text-base font-semibold text-gray-900">Recent Open Tickets</h2>
              <a routerLink="/pf-team/tickets" class="compact-action text-sm text-brand-600 hover:text-brand-700 font-medium" title="View All →" aria-label="View All →" data-action-label="View All →" data-action-icon="eye"><ui-icon name="eye" [size]="20" /></a>
            </div>
            @if (recentOpen().length === 0) {
              <div class="text-sm text-gray-400 py-4 text-center">No open tickets</div>
            }
            <div class="space-y-2">
              @for (t of recentOpen(); track t.id) {
                <a
                  [routerLink]="['/pf-team/tickets', t.id]"
                  class="block p-3 rounded-lg border border-gray-100 hover:border-brand-200 hover:bg-brand-50/30 transition-colors">
                  <div class="flex items-center justify-between">
                    <span class="text-sm font-medium text-gray-900 truncate">
                      {{ t.category }}@if (t.subCategory) {<span> / {{ t.subCategory }}</span>}
                    </span>
                    <span class="text-xs px-2 py-0.5 rounded-full font-medium" [class]="priorityClass(t.priority)">{{ t.priority }}</span>
                  </div>
                  <p class="text-xs text-gray-500 mt-1 truncate">{{ t.description }}</p>
                  @if (t.client?.clientName) {
                    <p class="text-xs text-brand-500 mt-0.5">{{ t.client?.clientName }}</p>
                  }
                </a>
              }
            </div>
          </div>
        </div>
      }
    </div>
  `,
  styles: [`
    .pf-hero-btn {
      display: inline-flex; align-items: center; gap: 0.4rem;
      padding: 0.5rem 0.9rem; border-radius: 0.75rem;
      font-size: 0.8125rem; font-weight: 600; color: #f8fafc;
      background: rgba(255, 255, 255, 0.12); border: 1px solid rgba(255, 255, 255, 0.22);
      cursor: pointer; transition: background 0.15s ease, transform 0.15s ease;
    }
    .pf-hero-btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.2); transform: translateY(-1px); }
    .pf-hero-btn:disabled { opacity: 0.55; cursor: default; }
    .pf-hero-btn--primary { background: rgba(56, 189, 248, 0.22); border-color: rgba(125, 211, 252, 0.45); }
  `],
})
export class PfTeamDashboardComponent implements OnInit, OnDestroy {
  loading = signal(true);
  error = signal<string | null>(null);
  totalTickets = signal(0);
  openTickets = signal(0);
  inProgressTickets = signal(0);
  awaitingClientTickets = signal(0);
  slaBreachedTickets = signal(0);
  categoryStats = signal<CategoryStat[]>([]);
  clientStats = signal<ClientStat[]>([]);
  recentOpen = signal<HdTicket[]>([]);
  statusCounts = signal<{ resolved: number; closed: number }>({ resolved: 0, closed: 0 });
  private loadSub?: Subscription;
  private loadSeq = 0;

  readonly statusLabels = ['Open', 'In Progress', 'Awaiting Client', 'Resolved', 'Closed'];
  slaCompliancePct = computed(() => {
    const active = this.openTickets() + this.inProgressTickets() + this.awaitingClientTickets();
    if (!active) return 100;
    const withinSla = Math.max(0, active - this.slaBreachedTickets());
    return Math.round((withinSla / active) * 100);
  });
  heroMetrics = computed<HeroMetric[]>(() => [
    { label: 'Total Tickets', value: this.totalTickets() },
    { label: 'Active Queue', value: this.openTickets() + this.inProgressTickets(), tone: this.openTickets() > 0 ? 'amber' : 'emerald' },
    { label: 'Awaiting Client', value: this.awaitingClientTickets(), tone: 'sky' },
    { label: 'SLA Breached', value: this.slaBreachedTickets(), tone: this.slaBreachedTickets() > 0 ? 'red' : 'emerald' },
  ]);
  statusDatasets = computed<ChartCardDataset[]>(() => [
    {
      data: [
        this.openTickets(),
        this.inProgressTickets(),
        this.awaitingClientTickets(),
        this.statusCounts().resolved,
        this.statusCounts().closed,
      ],
      backgroundColor: ['#f59e0b', '#6366f1', '#0ea5e9', '#10b981', '#64748b'],
    },
  ]);
  categoryLabels = computed(() => this.categoryStats().map((c) => c.label));
  categoryDatasets = computed<ChartCardDataset[]>(() => [
    {
      label: 'Tickets',
      data: this.categoryStats().map((c) => c.count),
      backgroundColor: this.categoryStats().map((c) => c.color),
    },
  ]);

  private readonly catColors: Record<string, string> = {
    PF: '#6366f1',
    ESI: '#0ea5e9',
    PAYSLIP: '#f59e0b',
    OTHER: '#64748b',
  };

  constructor(
    private api: PfTeamApiService,
    private router: Router,
  ) {}

  ngOnInit(): void {
    this.reload();
  }

  ngOnDestroy(): void {
    this.loadSub?.unsubscribe();
  }

  reload(): void {
    this.loadSub?.unsubscribe();
    const seq = ++this.loadSeq;
    this.loading.set(true);
    this.error.set(null);
    this.loadSub = this.api.getStats().subscribe({
      next: (stats) => {
        if (seq !== this.loadSeq) return;
        this.totalTickets.set(stats.total ?? 0);
        this.openTickets.set(stats.open ?? 0);
        this.inProgressTickets.set(stats.inProgress ?? 0);
        this.awaitingClientTickets.set(stats.awaitingClient ?? 0);
        this.statusCounts.set({
          resolved: stats.resolved ?? 0,
          closed: stats.closed ?? 0,
        });
        this.slaBreachedTickets.set(stats.slaBreached ?? 0);

        const cats = stats.byCategory || [];
        const catMax = Math.max(...cats.map((c) => c.count), 1);
        this.categoryStats.set(
          cats.map((c) => ({
            label: c.category || 'OTHER',
            count: c.count,
            pct: (c.count / catMax) * 100,
            color: this.catColors[c.category] || '#94a3b8',
          })),
        );

        const clients = stats.byClient || [];
        const clientMax = Math.max(...clients.map((c) => c.total), 1);
        this.clientStats.set(
          clients.map((c) => ({
            ...c,
            pct: (c.total / clientMax) * 100,
          })),
        );

        this.recentOpen.set(stats.recentOpen || []);
        this.loading.set(false);
      },
      error: () => {
        if (seq !== this.loadSeq) return;
        this.error.set('Could not load helpdesk statistics. Please try again.');
        this.loading.set(false);
      },
    });
  }

  goToTickets(queryParams?: Record<string, string>): void {
    this.router.navigate(['/pf-team/tickets'], queryParams ? { queryParams } : undefined);
  }

  priorityClass(p: string): string {
    return (
      {
        CRITICAL: 'bg-red-100 text-red-700',
        HIGH: 'bg-orange-100 text-orange-700',
        NORMAL: 'bg-brand-100 text-brand-700',
        LOW: 'bg-gray-100 text-gray-600',
      }[p] || 'bg-gray-100 text-gray-600'
    );
  }
}
