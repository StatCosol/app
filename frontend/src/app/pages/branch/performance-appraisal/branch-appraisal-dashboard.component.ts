import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { Component, OnInit, OnDestroy, ChangeDetectionStrategy, ChangeDetectorRef } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Subject } from 'rxjs';
import { takeUntil, finalize } from 'rxjs/operators';
import { PerformanceAppraisalService } from '../../../core/services/performance-appraisal.service';
import { AppraisalDashboard } from '../../../core/models/appraisal.models';
import { DashboardHeroComponent, HeroMetric, KpiTileComponent } from '../../../shared/ui';

@Component({
  selector: 'app-branch-appraisal-dashboard',
  standalone: true,
  imports: [IconComponent, FormsModule, RouterLink, DashboardHeroComponent, KpiTileComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      <ui-dashboard-hero
        eyebrow="Talent & Performance · Branch Execution"
        title="Performance Appraisals"
        subtitle="Branch appraisal overview, review queue and employee recommendations"
        [liveDot]="true"
        [dotTone]="completionPct >= 80 ? 'emerald' : 'amber'"
        [ringValue]="!loading && dashboard ? completionPct : null"
        ringLabel="Approved"
        [ringTone]="completionPct >= 80 ? 'emerald' : completionPct >= 50 ? 'amber' : 'red'"
        [metrics]="heroMetrics">
        <div slot="actions" class="flex flex-wrap items-center gap-2">
          <a routerLink="/branch/appraisals" class="hero-btn" title="View All Appraisals" aria-label="View All Appraisals">
            <ui-icon name="eye" [size]="16" />
            <span>All Appraisals</span>
          </a>
          <a routerLink="/branch/appraisal-cycles" class="hero-btn hero-btn--primary">Cycles</a>
        </div>
      </ui-dashboard-hero>

      @if (loading) {
<div class="flex items-center justify-center py-20">
        <div class="spinner"></div>
      </div>
}

      @if (!loading && errorMsg) {
<div role="alert" class="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 flex items-center justify-between gap-3">
  <span>{{ errorMsg }}</span>
  <button type="button" class="text-xs font-semibold underline" (click)="load()">Retry</button>
</div>
}

      @if (!loading && !errorMsg && dashboard) {

        <!-- Summary KPI Cards -->
        <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
          <ui-kpi-tile label="Total" [value]="dashboard.summary.total" color="blue"></ui-kpi-tile>
          <ui-kpi-tile label="Pending" [value]="dashboard.summary.pending" color="amber" [valueColor]="dashboard.summary.pending > 0 ? 'amber' : ''"></ui-kpi-tile>
          <ui-kpi-tile label="Approved" [value]="dashboard.summary.client_approved" color="emerald"></ui-kpi-tile>
          <ui-kpi-tile label="Sent Back" [value]="dashboard.summary.sent_back" color="red" [valueColor]="dashboard.summary.sent_back > 0 ? 'red' : ''"></ui-kpi-tile>
          <ui-kpi-tile label="Avg Score" [value]="hasScore(dashboard.summary.avg_score) ? dashboard.summary.avg_score : '—'" color="blue"></ui-kpi-tile>
          <ui-kpi-tile label="PIP Watch" [value]="dashboard.summary.pip_count" color="violet"></ui-kpi-tile>
        </div>

        @if (!dashboard.summary.total) {
<div class="table-card text-center py-10">
  <p class="text-sm font-semibold text-slate-700">No branch appraisals assigned yet</p>
  <p class="text-xs text-slate-500 mt-1">Appraisals will appear here once an active cycle includes your branch.</p>
</div>
}

        <!-- Status Breakdown -->
        <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div class="table-card">
            <h3 class="text-sm font-semibold text-gray-900 mb-4">Status Breakdown</h3>
            <div class="space-y-2 text-sm">
              <div class="flex justify-between"><span class="text-gray-500">Initiated</span><span class="font-medium">{{ dashboard.summary.initiated }}</span></div>
              <div class="flex justify-between"><span class="text-gray-500">Manager Reviewed</span><span class="font-medium">{{ dashboard.summary.manager_reviewed }}</span></div>
              <div class="flex justify-between"><span class="text-gray-500">Branch Reviewed</span><span class="font-medium">{{ dashboard.summary.branch_reviewed }}</span></div>
              <div class="flex justify-between"><span class="text-gray-500">Client Approved</span><span class="font-medium">{{ dashboard.summary.client_approved }}</span></div>
              <div class="flex justify-between"><span class="text-gray-500">Sent Back</span><span class="font-medium">{{ dashboard.summary.sent_back }}</span></div>
              <div class="flex justify-between"><span class="text-gray-500">Closed/Locked</span><span class="font-medium">{{ dashboard.summary.closed }}</span></div>
            </div>
          </div>

          <div class="table-card">
            <h3 class="text-sm font-semibold text-gray-900 mb-4">Recommendations</h3>
            <div class="space-y-2 text-sm">
              <div class="flex justify-between"><span class="text-gray-500">Increment</span><span class="font-medium text-emerald-600">{{ dashboard.summary.increment_recommended }}</span></div>
              <div class="flex justify-between"><span class="text-gray-500">Promotion</span><span class="font-medium text-brand-600">{{ dashboard.summary.promotion_recommended }}</span></div>
              <div class="flex justify-between"><span class="text-gray-500">PIP</span><span class="font-medium text-red-600">{{ dashboard.summary.pip_recommended }}</span></div>
            </div>
          </div>
        </div>

        <!-- Top Performers -->
        @if (dashboard.topPerformers.length) {
<div class="table-card">
          <h3 class="text-sm font-semibold text-gray-900 mb-4">Top Performers</h3>
          <div class="overflow-x-auto">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Code</th>
                  <th>Score</th>
                  <th>Rating</th>
                </tr>
              </thead>
              <tbody>
                @for (p of dashboard.topPerformers; track p) {
<tr class="data-row">
                  <td class="font-medium">{{ p.name }}</td>
                  <td class="text-xs text-gray-500 font-mono">{{ p.employee_code }}</td>
                  <td class="font-semibold text-emerald-600">{{ p.total_score }}</td>
                  <td><span class="badge bg-emerald-100 text-emerald-700">{{ p.final_rating_label || '—' }}</span></td>
                </tr>
}
              </tbody>
            </table>
          </div>
        </div>
}

        <!-- Low Performers -->
        @if (dashboard.lowPerformers.length) {
<div class="table-card">
          <h3 class="text-sm font-semibold text-gray-900 mb-4">Low Performers / PIP Watch</h3>
          <div class="overflow-x-auto">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Code</th>
                  <th>Score</th>
                  <th>Rating</th>
                </tr>
              </thead>
              <tbody>
                @for (p of dashboard.lowPerformers; track p) {
<tr class="data-row">
                  <td class="font-medium">{{ p.name }}</td>
                  <td class="text-xs text-gray-500 font-mono">{{ p.employee_code }}</td>
                  <td class="font-semibold text-red-600">{{ p.total_score }}</td>
                  <td><span class="badge bg-red-100 text-red-700">{{ p.final_rating_label || '—' }}</span></td>
                </tr>
}
              </tbody>
            </table>
          </div>
        </div>
}

}
    </div>
  `,
  styles: [`
    .hero-btn {
      display: inline-flex; align-items: center; gap: 0.4rem; padding: 0.5rem 0.9rem;
      border-radius: 0.75rem; font-size: 0.8125rem; font-weight: 600; color: #f8fafc;
      background: rgba(255,255,255,0.12); border: 1px solid rgba(255,255,255,0.22);
      text-decoration: none; transition: all 0.15s ease;
    }
    .hero-btn:hover { background: rgba(255,255,255,0.2); transform: translateY(-1px); }
    .hero-btn--primary { background: rgba(56,189,248,0.22); border-color: rgba(125,211,252,0.45); }
    .table-card { background: white; border-radius: 1rem; border: 1px solid #e2e8f0; box-shadow: 0 2px 8px rgba(15,23,42,0.04); padding: 1.25rem; }
    .data-table { width: 100%; border-collapse: collapse; }
    .data-table th { text-align: left; padding: 0.75rem 1rem; font-size: 0.6875rem; font-weight: 600; color: #5b6472; text-transform: uppercase; letter-spacing: 0.04em; background: #f8fafc; border-bottom: 2px solid #f1f5f9; }
    .data-table td { padding: 0.75rem 1rem; font-size: 0.8125rem; border-bottom: 1px solid #f8fafc; }
    .data-row:hover { background: #f8fafc; }
    .badge { display: inline-flex; padding: 0.125rem 0.5rem; border-radius: 999px; font-size: 0.6875rem; font-weight: 600; }
    .spinner { width: 32px; height: 32px; border: 3px solid #e2e8f0; border-top-color: #3b82f6; border-radius: 50%; animation: spin 0.8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
  `],
})
export class BranchAppraisalDashboardComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();
  loading = true;
  errorMsg = '';
  dashboard: AppraisalDashboard | null = null;

  hasScore(value: number | null | undefined): value is number {
    return value !== null && value !== undefined;
  }

  get completionPct(): number {
    const total = Number(this.dashboard?.summary?.total || 0);
    const approved = Number(this.dashboard?.summary?.client_approved || 0);
    return total > 0 ? Math.round((approved / total) * 100) : 0;
  }

  get heroMetrics(): HeroMetric[] {
    if (!this.dashboard) return [];
    const s = this.dashboard.summary;
    return [
      { label: 'Total', value: s.total || 0 },
      { label: 'Pending', value: s.pending || 0, tone: (s.pending || 0) > 0 ? 'amber' : 'emerald' },
      { label: 'Approved', value: s.client_approved || 0, tone: 'emerald' },
      { label: 'Avg Score', value: s.avg_score != null ? s.avg_score : '—' },
    ];
  }

  constructor(
    private svc: PerformanceAppraisalService,
    private cdr: ChangeDetectorRef,
  ) {}

  ngOnInit() {
    this.load();
  }

  load() {
    this.loading = true;
    this.errorMsg = '';
    this.cdr.markForCheck();
    this.svc.getDashboard().pipe(
      takeUntil(this.destroy$),
      finalize(() => { this.loading = false; this.cdr.markForCheck(); }),
    ).subscribe({
      next: (d) => { this.dashboard = d; },
      error: () => {
        this.dashboard = null;
        this.errorMsg = 'Unable to load branch appraisals. Please try again.';
      },
    });
  }

  ngOnDestroy() { this.destroy$.next(); this.destroy$.complete(); }
}
