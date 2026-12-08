import { forkJoin, Subscription } from 'rxjs';
import {
  Component,
  OnInit,
  OnDestroy,
  ChangeDetectionStrategy,
  signal,
  computed,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, RouterModule } from '@angular/router';
import { Lead, SalesService } from '../../modules/sales/sales.service';
import {
  DashboardHeroComponent,
  HeroMetric,
  KpiTileComponent,
  DataTableComponent,
  TableCellDirective,
  TableColumn,
  ActionButtonComponent,
  EmptyStateComponent,
  IconComponent,
  ChartCardComponent,
  ChartCardDataset,
} from '../../shared/ui';

@Component({
  selector: 'app-sales-dashboard',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CommonModule,
    RouterModule,
    DashboardHeroComponent,
    KpiTileComponent,
    DataTableComponent,
    TableCellDirective,
    ActionButtonComponent,
    EmptyStateComponent,
    IconComponent,
    ChartCardComponent,
  ],
  template: `
    <div class="space-y-6">
      <ui-dashboard-hero
        eyebrow="SALES PIPELINE"
        title="My Pipeline"
        subtitle="Open opportunities, deal progression, and overdue follow-ups"
        [liveDot]="true"
        [dotTone]="followups().length > 0 ? 'amber' : 'emerald'"
        [ringValue]="engagedPct()"
        ringLabel="Engaged"
        ringTone="auto"
        [metrics]="heroMetrics()">
        <div slot="actions" class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-white bg-white/10 hover:bg-white/20 border border-white/20 transition disabled:opacity-50"
            [disabled]="loading()"
            (click)="reload()">
            <ui-icon name="refresh" [size]="14" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            class="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold text-slate-900 bg-white hover:bg-slate-100 shadow-sm transition"
            (click)="goTo('/sales/leads/new')">
            <ui-icon name="plus" [size]="15" />
            <span>New Lead</span>
          </button>
        </div>
      </ui-dashboard-hero>

      <!-- Loading skeleton -->
      @if (loading()) {
        <div class="grid grid-cols-2 md:grid-cols-4 gap-4">
          @for (i of [1, 2, 3, 4]; track i) {
            <div class="skeleton-card"></div>
          }
        </div>
        <div class="skeleton-table"></div>
      } @else if (error()) {
        <ui-empty-state title="Unable to Load Pipeline" [description]="error()!">
          <ui-button slot="action" variant="secondary" (clicked)="reload()" icon="refresh">Retry</ui-button>
        </ui-empty-state>
      } @else {
        <!-- KPI tiles -->
        <div class="grid grid-cols-2 md:grid-cols-4 gap-4">
          <ui-kpi-tile
            label="Open Leads"
            [value]="openLeadCount()"
            color="emerald"
            (tileClick)="goTo('/sales/leads', { bucket: 'open' })">
            <ui-icon slot="icon" name="funnel" class="text-emerald-600" />
          </ui-kpi-tile>
          <ui-kpi-tile
            label="Pipeline Value"
            [value]="pipelineValue()"
            color="blue"
            (tileClick)="goTo('/sales/leads', { bucket: 'open' })">
            <ui-icon slot="icon" name="currency-rupee" class="text-brand-600" />
          </ui-kpi-tile>
          <ui-kpi-tile
            label="In Negotiation"
            [value]="inNegotiation()"
            color="amber"
            (tileClick)="goTo('/sales/leads', { bucket: 'open', stages: 'PROPOSAL_SENT,NEGOTIATION,AGREEMENT_SENT' })">
            <ui-icon slot="icon" name="briefcase" class="text-amber-600" />
          </ui-kpi-tile>
          <ui-kpi-tile
            label="New (Untouched)"
            [value]="newLeads()"
            color="violet"
            (tileClick)="goTo('/sales/leads', { bucket: 'open', stage: 'NEW' })">
            <ui-icon slot="icon" name="user-plus" class="text-violet-600" />
          </ui-kpi-tile>
        </div>

        <!-- Pipeline breakdown -->
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <ui-chart-card
            title="Pipeline by Stage"
            subtitle="Open leads per stage"
            type="bar"
            [horizontal]="true"
            [showLegend]="false"
            [labels]="stageLabels()"
            [datasets]="stageDatasets()"
            emptyMessage="No open leads yet" />
          <ui-chart-card
            title="Pipeline Value by Stage"
            subtitle="Estimated value (₹) per stage"
            type="doughnut"
            [labels]="stageLabels()"
            [datasets]="stageValueDatasets()"
            emptyMessage="No pipeline value yet" />
        </div>

        <!-- Overdue follow-ups -->
        <div>
          <div class="flex items-center justify-between mb-3">
            <h3 class="text-lg font-semibold text-gray-900">Overdue Follow-ups</h3>
            <a routerLink="/sales/followups" class="inline-flex items-center gap-1.5 text-sm font-medium text-emerald-700 hover:underline">
              <span>View all</span>
              <ui-icon name="chevron-right" [size]="14" />
            </a>
          </div>
          <ui-data-table
            [columns]="followupColumns"
            [data]="followups()"
            exportFileName="overdue-followups"
            [clickable]="true"
            (rowClick)="openLead($event.row)"
            emptyMessage="No overdue follow-ups. You're all caught up.">
            <ng-template uiTableCell="companyName" let-row>
              <div class="font-medium text-gray-900">{{ row.companyName }}</div>
            </ng-template>
            <ng-template uiTableCell="stage" let-row>
              <span class="text-xs px-2 py-0.5 rounded bg-emerald-50 text-emerald-700">
                {{ row.stage }}
              </span>
            </ng-template>
            <ng-template uiTableCell="nextFollowupAt" let-row>
              <span class="text-sm text-red-600">{{ row.nextFollowupAt | date: 'medium' }}</span>
            </ng-template>
            <ng-template uiTableCell="estimatedValue" let-row>
              <span class="text-sm text-gray-700">₹ {{ row.estimatedValue | number: '1.0-0' }}</span>
            </ng-template>
            <ng-template uiTableCell="actions" let-row>
              <div (click)="$event.stopPropagation()">
                <ui-button size="sm" variant="secondary" (clicked)="openLead(row)" icon="eye">Open</ui-button>
              </div>
            </ng-template>
          </ui-data-table>
        </div>
      }
    </div>
  `,
})
export class SalesDashboardComponent implements OnInit, OnDestroy {
  loading = signal(true);
  error = signal<string | null>(null);
  followups = signal<Lead[]>([]);
  summaryStages = signal<{ stage: string; count: number; value: string }[]>([]);
  private loadSub?: Subscription;
  private loadSeq = 0;

  openLeadCount = computed(() =>
    this.summaryStages().reduce((n, s) => n + Number(s.count), 0),
  );
  pipelineValue = computed(() => {
    const sum = this.summaryStages().reduce(
      (s, l) => s + Number(l.value || 0),
      0,
    );
    return '₹ ' + sum.toLocaleString('en-IN');
  });
  inNegotiation = computed(() =>
    this.summaryStages()
      .filter((l) =>
        ['PROPOSAL_SENT', 'AGREEMENT_SENT', 'NEGOTIATION'].includes(l.stage),
      )
      .reduce((n, l) => n + Number(l.count), 0),
  );
  newLeads = computed(() =>
    Number(this.summaryStages().find((l) => l.stage === 'NEW')?.count || 0),
  );
  engagedPct = computed<number | null>(() => {
    const open = this.openLeadCount();
    if (open <= 0) return null;
    const engaged = Math.max(0, open - this.newLeads());
    return Math.max(0, Math.min(100, Math.round((engaged / open) * 100)));
  });

  heroMetrics = computed<HeroMetric[]>(() => [
    { label: 'Open Leads', value: this.openLeadCount(), tone: 'sky' },
    { label: 'Pipeline Value', value: this.pipelineValue(), tone: 'emerald' },
    { label: 'Late Stage', value: this.inNegotiation(), tone: 'amber' },
    {
      label: 'Overdue Follow-ups',
      value: this.followups().length,
      tone: this.followups().length > 0 ? 'red' : 'emerald',
    },
  ]);

  private stageBuckets = computed(() =>
    this.summaryStages()
      .map(
        (l) =>
          [l.stage, { count: Number(l.count), value: Number(l.value) }] as [
            string,
            { count: number; value: number },
          ],
      )
      .sort((a, b) => b[1].count - a[1].count),
  );

  stageLabels = computed(() =>
    this.stageBuckets().map(([stage]) => stage.replace(/_/g, ' ')),
  );
  stageDatasets = computed<ChartCardDataset[]>(() => [
    { label: 'Leads', data: this.stageBuckets().map(([, v]) => v.count) },
  ]);
  stageValueDatasets = computed<ChartCardDataset[]>(() => [
    { label: 'Value (₹)', data: this.stageBuckets().map(([, v]) => v.value) },
  ]);

  followupColumns: TableColumn[] = [
    { key: 'companyName', header: 'Company' },
    { key: 'stage', header: 'Stage' },
    { key: 'nextFollowupAt', header: 'Follow-up Due' },
    { key: 'estimatedValue', header: 'Value' },
    { key: 'actions', header: '' },
  ];

  constructor(
    private svc: SalesService,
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
    this.loadSub = forkJoin({
      summary: this.svc.summary(),
      followups: this.svc.myFollowups(),
    }).subscribe({
      next: ({ summary, followups }) => {
        if (seq !== this.loadSeq) return;
        this.summaryStages.set(summary.stages);
        this.followups.set(followups);
        this.loading.set(false);
      },
      error: () => {
        if (seq !== this.loadSeq) return;
        this.error.set('Could not refresh sales data. Please try again.');
        this.loading.set(false);
      },
    });
  }

  goTo(route: string, queryParams?: Record<string, string>): void {
    this.router.navigate([route], queryParams ? { queryParams } : undefined);
  }

  openLead(lead: Lead): void {
    this.router.navigate(['/sales/leads', lead.id]);
  }
}
