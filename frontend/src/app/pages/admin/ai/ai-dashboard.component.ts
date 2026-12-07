import {
  Component,
  OnInit,
  OnDestroy,
  ChangeDetectorRef,
  ChangeDetectionStrategy,
} from '@angular/core';
import { CommonModule, DecimalPipe } from '@angular/common';
import { RouterModule, Router } from '@angular/router';
import { Subject, forkJoin, of } from 'rxjs';
import { takeUntil, finalize, timeout, catchError, switchMap } from 'rxjs/operators';

import {
  AiApiService,
  PlatformRiskSummary,
  AiInsight,
  HighRiskClient,
  AiStatus,
} from '../../../core/ai-api.service';
import { ToastService } from '../../../shared/toast/toast.service';
import { AuditCopilotService, CopilotStats } from '../../../core/audit-copilot.service';
import {
  PageHeaderComponent,
  KpiTileComponent,
  ChartCardComponent,
  ChartCardDataset,
  LoadingSpinnerComponent,
  EmptyStateComponent,
  ActionButtonComponent,
  DataTableComponent,
  TableCellDirective,
  TableColumn,
  StatusBadgeComponent,
} from '../../../shared/ui';

@Component({
  selector: 'app-ai-dashboard',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CommonModule,
    RouterModule,
    DecimalPipe,
    PageHeaderComponent,
    KpiTileComponent,
    ChartCardComponent,
    LoadingSpinnerComponent,
    EmptyStateComponent,
    ActionButtonComponent,
    DataTableComponent,
    TableCellDirective,
    StatusBadgeComponent,
  ],
  template: `
    <div class="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      <ui-page-header
        title="AI Intelligence Hub"
        subtitle="Predictive compliance risk scoring, AI-assisted audit observations, and payroll anomaly detection">
        <div slot="actions" class="flex flex-wrap items-center gap-2">
          <ui-button variant="secondary" size="sm" [disabled]="loading" (clicked)="reload()">Refresh</ui-button>
          <ui-button variant="primary" size="sm" (clicked)="navigateTo('ai-config')">AI Config</ui-button>
        </div>
      </ui-page-header>

      @if (loading) {
        <div class="py-16 flex justify-center">
          <ui-loading-spinner size="lg" text="Loading AI intelligence hub..."></ui-loading-spinner>
        </div>
      }

      @if (!loading && fatalError) {
        <div role="alert" class="bg-white rounded-2xl border border-red-200 p-8 text-center shadow-sm">
          <ui-empty-state title="AI dashboard unavailable" [description]="fatalError"></ui-empty-state>
          <div class="mt-4">
            <ui-button variant="primary" size="sm" (clicked)="reload()">Retry</ui-button>
          </div>
        </div>
      }

      @if (!loading && partialWarning && !fatalError) {
        <div role="status" class="rounded-xl bg-amber-50 border border-amber-200 text-amber-900 px-4 py-3 flex items-center justify-between gap-3">
          <span class="text-sm">{{ partialWarning }}</span>
          <ui-button variant="secondary" size="sm" (clicked)="reload()">Retry</ui-button>
        </div>
      }

      @if (!loading && !fatalError) {
        <!-- AI Engine Status Banner -->
        @if (status) {
          <div
            class="rounded-2xl p-4 border flex items-center justify-between gap-4"
            [ngClass]="status.aiEnabled ? 'bg-emerald-50 border-emerald-200' : 'bg-amber-50 border-amber-200'">
            <div class="flex items-center gap-3 min-w-0">
              <div
                class="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                [ngClass]="status.aiEnabled ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'">
                <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z"/>
                </svg>
              </div>
              <div class="min-w-0">
                <p class="font-semibold text-sm" [ngClass]="status.aiEnabled ? 'text-emerald-900' : 'text-amber-900'">
                  {{ status.aiEnabled ? 'AI Engine Active' : 'Rule-Based Mode Active' }}
                </p>
                <p class="text-xs mt-0.5" [ngClass]="status.aiEnabled ? 'text-emerald-700' : 'text-amber-700'">
                  {{ status.message }}
                </p>
              </div>
            </div>
            <ui-button variant="secondary" size="sm" (clicked)="navigateTo('ai-config')">Configure</ui-button>
          </div>
        }

        <!-- KPI Tiles -->
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <ui-kpi-tile
            label="Total Assessed"
            [value]="summary ? summary.total_assessed : '—'"
            color="blue"
            detail="Active clients scored"
            (tileClick)="navigateTo('ai-risk')">
            <svg slot="icon" width="22" height="22" fill="none" stroke="#3b82f6" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"/>
            </svg>
          </ui-kpi-tile>

          <ui-kpi-tile
            label="Critical Risk"
            [value]="summary ? criticalCount : '—'"
            color="red"
            [valueColor]="criticalCount > 0 ? 'red' : ''"
            detail="Immediate review needed"
            (tileClick)="navigateTo('ai-risk')">
            <svg slot="icon" width="22" height="22" fill="none" stroke="#ef4444" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/>
            </svg>
          </ui-kpi-tile>

          <ui-kpi-tile
            label="High Risk"
            [value]="summary ? highCount : '—'"
            color="amber"
            [valueColor]="highCount > 0 ? 'amber' : ''"
            detail="Elevated exposure"
            (tileClick)="navigateTo('ai-risk')">
            <svg slot="icon" width="22" height="22" fill="none" stroke="#f59e0b" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>
            </svg>
          </ui-kpi-tile>

          <ui-kpi-tile
            label="Avg Risk Score"
            [value]="avgScoreDisplay"
            color="violet"
            detail="Scale 0–100">
            <svg slot="icon" width="22" height="22" fill="none" stroke="#8b5cf6" stroke-width="2" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"/>
            </svg>
          </ui-kpi-tile>
        </div>

        <!-- Quick Navigation Workbenches -->
        <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
          <button
            type="button"
            (click)="navigateTo('ai-risk')"
            class="bg-white rounded-2xl shadow-sm border border-slate-200 p-5 hover:border-brand-400 hover:shadow-md transition-all text-left flex items-center gap-4">
            <div class="w-11 h-11 rounded-xl bg-brand-50 text-brand-700 flex items-center justify-center shrink-0">
              <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"/>
              </svg>
            </div>
            <div>
              <h3 class="font-semibold text-slate-900 text-sm">Risk Assessments</h3>
              <p class="text-xs text-slate-500 mt-0.5">Run and inspect client risk scores</p>
            </div>
          </button>

          <button
            type="button"
            (click)="navigateTo('ai-audit')"
            class="bg-white rounded-2xl shadow-sm border border-slate-200 p-5 hover:border-violet-400 hover:shadow-md transition-all text-left flex items-center gap-4">
            <div class="w-11 h-11 rounded-xl bg-violet-50 text-violet-700 flex items-center justify-center shrink-0">
              <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"/>
              </svg>
            </div>
            <div>
              <h3 class="font-semibold text-slate-900 text-sm">Audit Observations</h3>
              <p class="text-xs text-slate-500 mt-0.5">AI-generated DTSS audit drafts</p>
            </div>
          </button>

          <button
            type="button"
            (click)="navigateTo('ai-payroll')"
            class="bg-white rounded-2xl shadow-sm border border-slate-200 p-5 hover:border-amber-400 hover:shadow-md transition-all text-left flex items-center gap-4">
            <div class="w-11 h-11 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center shrink-0">
              <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>
              </svg>
            </div>
            <div>
              <h3 class="font-semibold text-slate-900 text-sm">Payroll Anomalies</h3>
              <p class="text-xs text-slate-500 mt-0.5">Detect salary and statutory outliers</p>
            </div>
          </button>
        </div>

        <!-- Exposure & Risk Distribution Row -->
        @if (summary) {
          <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div class="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 flex flex-col justify-between">
              <div>
                <h2 class="text-base font-semibold text-slate-900">Platform Penalty Exposure</h2>
                <p class="text-xs text-slate-500 mt-0.5">Estimated statutory penalty range across assessed clients</p>
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 my-6">
                <div class="rounded-xl bg-red-50/60 border border-red-100 p-4">
                  <p class="text-xs font-medium text-red-700">Minimum Exposure</p>
                  <p class="text-2xl font-bold text-red-700 mt-1">
                    ₹{{ (summary.total_exposure_min || 0) | number:'1.0-0' }}
                  </p>
                </div>
                <div class="rounded-xl bg-red-50 border border-red-200 p-4">
                  <p class="text-xs font-medium text-red-800">Maximum Exposure</p>
                  <p class="text-2xl font-bold text-red-800 mt-1">
                    ₹{{ (summary.total_exposure_max || 0) | number:'1.0-0' }}
                  </p>
                </div>
              </div>
              <div class="flex flex-wrap gap-2">
                <span class="px-2.5 py-1 bg-red-100 text-red-700 rounded-full text-xs font-semibold">
                  {{ summary.critical || 0 }} Critical
                </span>
                <span class="px-2.5 py-1 bg-orange-100 text-orange-700 rounded-full text-xs font-semibold">
                  {{ summary.high || 0 }} High
                </span>
                <span class="px-2.5 py-1 bg-amber-100 text-amber-800 rounded-full text-xs font-semibold">
                  {{ summary.medium || 0 }} Medium
                </span>
                <span class="px-2.5 py-1 bg-emerald-100 text-emerald-700 rounded-full text-xs font-semibold">
                  {{ summary.low || 0 }} Low
                </span>
              </div>
            </div>

            <ui-chart-card
              title="Risk Tier Distribution"
              subtitle="Assessed active clients by risk tier"
              type="doughnut"
              [labels]="riskChartLabels"
              [datasets]="riskChartDatasets"
              [height]="220"
              emptyMessage="No assessed clients yet">
            </ui-chart-card>
          </div>
        }

        <!-- Auditor AI Co-Pilot Acceptance -->
        @if (copilot) {
          <div class="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
            <h2 class="text-base font-semibold text-slate-900">Auditor Co-Pilot Acceptance</h2>
            <p class="text-xs text-slate-500 mt-0.5 mb-4">
              Last {{ copilot.days }} days, real audits only. Accepted includes accepted with edits.
            </p>
            <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
              <div class="rounded-xl bg-emerald-50 border border-emerald-100 p-3.5">
                <div class="text-xs text-emerald-700 font-medium">Acceptance Rate</div>
                <div class="text-xl font-bold text-emerald-800 mt-1">
                  {{ copilot.overall.acceptanceRate !== null ? copilot.overall.acceptanceRate + '%' : '—' }}
                </div>
              </div>
              <div class="rounded-xl bg-brand-50 border border-brand-100 p-3.5">
                <div class="text-xs text-brand-700 font-medium">Accepted Unchanged</div>
                <div class="text-xl font-bold text-brand-800 mt-1">
                  {{ copilot.overall.acceptedUnchangedRate !== null ? copilot.overall.acceptedUnchangedRate + '%' : '—' }}
                </div>
              </div>
              <div class="rounded-xl bg-slate-50 border border-slate-200 p-3.5">
                <div class="text-xs text-slate-600 font-medium">Decided Suggestions</div>
                <div class="text-xl font-bold text-slate-900 mt-1">{{ copilot.overall.decided }}</div>
              </div>
              <div class="rounded-xl bg-amber-50 border border-amber-100 p-3.5">
                <div class="text-xs text-amber-800 font-medium">Awaiting Decision</div>
                <div class="text-xl font-bold text-amber-900 mt-1">{{ copilot.overall.pending }}</div>
              </div>
            </div>

            <div class="overflow-x-auto">
              <table class="min-w-full text-sm">
                <thead>
                  <tr class="text-left text-xs uppercase tracking-wider text-slate-500 border-b border-slate-100">
                    <th class="py-2 pr-4">Category / Model</th>
                    <th class="py-2 pr-4">Accepted</th>
                    <th class="py-2 pr-4">Edited</th>
                    <th class="py-2 pr-4">Rejected</th>
                    <th class="py-2 pr-4">Rate</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  @for (row of copilot.byKind; track row.kind) {
                    <tr>
                      <td class="py-2 pr-4 font-medium text-slate-800">{{ copilotKindLabel(row.kind) }}</td>
                      <td class="py-2 pr-4">{{ row.accepted }}</td>
                      <td class="py-2 pr-4">{{ row.edited }}</td>
                      <td class="py-2 pr-4">{{ row.rejected }}</td>
                      <td class="py-2 pr-4 font-semibold">{{ row.acceptanceRate !== null ? row.acceptanceRate + '%' : '—' }}</td>
                    </tr>
                  }
                  @for (row of copilot.byModel; track row.model) {
                    <tr class="text-slate-600">
                      <td class="py-2 pr-4">Model: {{ row.model }}</td>
                      <td class="py-2 pr-4">{{ row.accepted }}</td>
                      <td class="py-2 pr-4">{{ row.edited }}</td>
                      <td class="py-2 pr-4">{{ row.rejected }}</td>
                      <td class="py-2 pr-4 font-semibold">{{ row.acceptanceRate !== null ? row.acceptanceRate + '%' : '—' }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          </div>
        }

        <!-- High Risk Clients Table -->
        <div class="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
          <div class="flex items-center justify-between px-6 py-4 border-b border-slate-100">
            <div>
              <h2 class="text-base font-semibold text-slate-900">High Risk Clients</h2>
              <p class="text-xs text-slate-500">Top active clients flagged HIGH or CRITICAL</p>
            </div>
            <ui-button variant="secondary" size="sm" (clicked)="navigateTo('ai-risk')">View All</ui-button>
          </div>

          @if (highRiskClients.length > 0) {
            <ui-data-table [columns]="riskColumns" [data]="highRiskClients" [pageSize]="10">
              <ng-template uiTableCell="risk_score" let-row>
                <span class="font-bold text-base" [ngClass]="{
                  'text-red-600': row.risk_score >= 80,
                  'text-orange-600': row.risk_score >= 60 && row.risk_score < 80,
                  'text-amber-600': row.risk_score >= 40 && row.risk_score < 60,
                  'text-emerald-600': row.risk_score < 40
                }">{{ row.risk_score }}</span>
              </ng-template>
              <ng-template uiTableCell="risk_level" let-row>
                <ui-status-badge [status]="row.risk_level"></ui-status-badge>
              </ng-template>
              <ng-template uiTableCell="penalty_exposure_max" let-row>
                <span class="text-red-600 font-semibold">₹{{ (row.penalty_exposure_max || 0) | number:'1.0-0' }}</span>
              </ng-template>
              <ng-template uiTableCell="actions" let-row>
                <ui-button variant="ghost" size="sm" (clicked)="navigateTo('ai-risk', row.client_id)">Details →</ui-button>
              </ng-template>
            </ui-data-table>
          } @else {
            <div class="p-6">
              <ui-empty-state
                title="No High Risk Clients"
                description="Run risk assessments from the Risk Assessments page to see high-risk clients here.">
              </ui-empty-state>
            </div>
          }
        </div>

        <!-- Active Insights -->
        <div class="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
          <div class="flex items-center justify-between mb-4">
            <div>
              <h2 class="text-base font-semibold text-slate-900">Active Insights</h2>
              <p class="text-xs text-slate-500">Actionable anomalies and compliance recommendations</p>
            </div>
            @if (insights.length > 0) {
              <span class="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700">
                {{ insights.length }} open
              </span>
            }
          </div>

          @if (insights.length === 0) {
            <ui-empty-state
              title="No Active Insights"
              description="AI insights will appear here after running risk assessments.">
            </ui-empty-state>
          } @else {
            <div class="space-y-3">
              @for (insight of insights; track trackInsight($index, insight)) {
                <div
                  class="border rounded-xl p-4 flex items-start justify-between gap-4"
                  [ngClass]="{
                    'border-red-200 bg-red-50/60': insight.severity === 'CRITICAL',
                    'border-orange-200 bg-orange-50/60': insight.severity === 'HIGH',
                    'border-amber-200 bg-amber-50/60': insight.severity === 'MEDIUM',
                    'border-brand-200 bg-brand-50/60': insight.severity === 'LOW'
                  }">
                  <div class="flex-1 min-w-0">
                    <div class="flex flex-wrap items-center gap-2 mb-1">
                      <span class="font-semibold text-slate-900 text-sm">{{ insight.title }}</span>
                      <ui-status-badge [status]="insight.severity"></ui-status-badge>
                    </div>
                    <p class="text-sm text-slate-600">{{ insight.description }}</p>
                  </div>
                  <ui-button
                    variant="ghost"
                    size="sm"
                    [disabled]="dismissingIds.has(insight.id)"
                    (clicked)="dismiss(insight)">
                    {{ dismissingIds.has(insight.id) ? 'Dismissing...' : 'Dismiss' }}
                  </ui-button>
                </div>
              }
            </div>
          }
        </div>
      }
    </div>
  `,
})
export class AiDashboardComponent implements OnInit, OnDestroy {
  private readonly destroy$ = new Subject<void>();
  private readonly reload$ = new Subject<number>();
  private loadSeq = 0;

  loading = true;
  fatalError = '';
  partialWarning = '';
  status: AiStatus | null = null;
  summary: PlatformRiskSummary | null = null;
  highRiskClients: HighRiskClient[] = [];
  insights: AiInsight[] = [];
  copilot: CopilotStats | null = null;
  readonly dismissingIds = new Set<string>();

  riskChartLabels = ['Critical', 'High', 'Medium', 'Low'];
  riskChartDatasets: ChartCardDataset[] = [];

  riskColumns: TableColumn[] = [
    { key: 'client_name', header: 'Client', sortable: true },
    { key: 'client_code', header: 'Code', sortable: true, width: '100px' },
    { key: 'risk_score', header: 'Score', sortable: true, width: '90px', align: 'center' },
    { key: 'risk_level', header: 'Level', sortable: true, width: '110px', align: 'center' },
    { key: 'penalty_exposure_max', header: 'Max Exposure', sortable: true, width: '140px', align: 'right' },
    { key: 'actions', header: '', sortable: false, width: '110px', align: 'right' },
  ];

  constructor(
    private ai: AiApiService,
    private cdr: ChangeDetectorRef,
    private router: Router,
    private toast: ToastService,
    private copilotApi: AuditCopilotService,
  ) {}

  get criticalCount(): number {
    return Number(this.summary?.critical) || 0;
  }

  get highCount(): number {
    return Number(this.summary?.high) || 0;
  }

  get avgScoreDisplay(): string {
    if (!this.summary) return '—';
    return String(Math.round(Number(this.summary.avg_score) || 0));
  }

  copilotKindLabel(kind: string): string {
    return (
      ({
        CHECKLIST: 'Checklist answers',
        OBSERVATION: 'Observation drafts',
        SUMMARY: 'Executive summaries',
      } as Record<string, string>)[kind] || kind
    );
  }

  ngOnInit(): void {
    this.setupReloadPipeline();
    this.reload();
  }

  ngOnDestroy(): void {
    this.loadSeq++;
    this.destroy$.next();
    this.destroy$.complete();
  }

  reload(): void {
    const seq = ++this.loadSeq;
    this.loading = true;
    this.fatalError = '';
    this.partialWarning = '';
    this.cdr.markForCheck();
    this.reload$.next(seq);
  }

  dismiss(insight: AiInsight): void {
    if (this.dismissingIds.has(insight.id)) return;
    this.dismissingIds.add(insight.id);
    this.cdr.markForCheck();

    this.ai
      .dismissInsight(insight.id)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.dismissingIds.delete(insight.id);
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: () => {
          this.insights = this.insights.filter((i) => i.id !== insight.id);
          this.toast.success('Insight dismissed.');
          this.cdr.markForCheck();
        },
        error: () => this.toast.error('Failed to dismiss insight.'),
      });
  }

  navigateTo(page: string, clientId?: string): void {
    const base = '/admin/' + page;
    if (clientId) {
      this.router.navigate([base], { queryParams: { clientId } });
    } else {
      this.router.navigate([base]);
    }
  }

  trackInsight(_: number, item: AiInsight): string {
    return item.id;
  }

  private setupReloadPipeline(): void {
    this.reload$
      .pipe(
        switchMap((seq) => {
          let failed = 0;
          return forkJoin({
            status: this.ai.getStatus().pipe(
              timeout(10000),
              catchError(() => {
                failed++;
                return of(null);
              }),
            ),
            dashboard: this.ai.getAiDashboard().pipe(
              timeout(10000),
              catchError(() => {
                failed++;
                return of(null);
              }),
            ),
            highRisk: this.ai.getHighRiskClients(20).pipe(
              timeout(10000),
              catchError(() => {
                failed++;
                return of(null);
              }),
            ),
            copilot: this.copilotApi.stats(90).pipe(
              timeout(10000),
              catchError(() => {
                failed++;
                return of(null);
              }),
            ),
          }).pipe(
            finalize(() => {
              if (seq === this.loadSeq) {
                this.loading = false;
                this.cdr.markForCheck();
              }
            }),
            switchMap((res) => of({ ...res, failed })),
          );
        }),
        takeUntil(this.destroy$),
      )
      .subscribe({
        next: (res) => {
          if (res.failed === 4) {
            this.fatalError = 'Failed to load AI dashboard data. Please check connectivity and retry.';
            this.status = null;
            this.summary = null;
            this.highRiskClients = [];
            this.insights = [];
            this.copilot = null;
            this.riskChartDatasets = [];
          } else {
            this.status = res.status ?? null;
            this.summary = res.dashboard?.riskSummary ?? null;
            this.insights = res.dashboard?.recentInsights ?? [];
            this.highRiskClients = res.highRisk ?? [];
            this.copilot = res.copilot ?? null;
            this.riskChartDatasets = this.summary
              ? [
                  {
                    label: 'Clients',
                    data: [
                      Number(this.summary.critical) || 0,
                      Number(this.summary.high) || 0,
                      Number(this.summary.medium) || 0,
                      Number(this.summary.low) || 0,
                    ],
                    backgroundColor: ['#ef4444', '#f97316', '#f59e0b', '#10b981'],
                  },
                ]
              : [];
            if (res.failed > 0) {
              this.partialWarning =
                'Some AI panels could not be loaded. Available metrics are shown below.';
            }
          }
          this.loading = false;
          this.cdr.markForCheck();
        },
        error: () => {
          this.loading = false;
          this.fatalError = 'Failed to load AI dashboard data.';
          this.cdr.markForCheck();
        },
      });
  }
}
