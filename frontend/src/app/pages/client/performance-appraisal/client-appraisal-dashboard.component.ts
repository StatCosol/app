import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { Component, OnInit, OnDestroy, ChangeDetectionStrategy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Subject } from 'rxjs';
import { takeUntil, finalize } from 'rxjs/operators';
import { PerformanceAppraisalService } from '../../../core/services/performance-appraisal.service';
import { AppraisalDashboard } from '../../../core/models/appraisal.models';
import { DashboardHeroComponent, HeroMetric, KpiTileComponent } from '../../../shared/ui';

@Component({
  selector: 'app-client-appraisal-dashboard',
  standalone: true,
  imports: [IconComponent, CommonModule, FormsModule, RouterLink, DashboardHeroComponent, KpiTileComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['../shared/client-theme.scss', './client-appraisal-theme.scss'],
  template: `
    <div class="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      <ui-dashboard-hero
        eyebrow="Talent & Performance · Company Overview"
        title="Performance Appraisals"
        subtitle="Organization-wide appraisal progress, branch benchmarks and review outcomes"
        [liveDot]="true"
        [dotTone]="completionPct >= 80 ? 'emerald' : 'amber'"
        [ringValue]="!loading && dashboard ? completionPct : null"
        ringLabel="Approved"
        [ringTone]="completionPct >= 80 ? 'emerald' : completionPct >= 50 ? 'amber' : 'red'"
        [metrics]="heroMetrics">
        <div slot="actions" class="flex flex-wrap items-center gap-2">
          <a routerLink="/client/appraisals" class="hero-btn">All Appraisals</a>
          <a routerLink="/client/appraisal-cycles" class="hero-btn hero-btn--primary" title="Manage Cycles" aria-label="Manage Cycles">
            <ui-icon name="cog" [size]="16" />
            <span>Manage Cycles</span>
          </a>
        </div>
      </ui-dashboard-hero>

      @if (loading) {
<div class="flex items-center justify-center py-20"><div class="spinner"></div></div>
}

      @if (!loading && errorMsg) {
<div role="alert" class="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 flex items-center justify-between gap-3">
  <span>{{ errorMsg }}</span>
  <button type="button" class="text-xs font-semibold underline" (click)="load()">Retry</button>
</div>
}

      @if (!loading && !errorMsg && dashboard) {

        <!-- Summary KPI Cards -->
        <div class="grid grid-cols-2 md:grid-cols-4 gap-4">
          <ui-kpi-tile label="Total Appraisals" [value]="dashboard.summary.total" color="blue" detail="In active scope"></ui-kpi-tile>
          <ui-kpi-tile label="Pending Review" [value]="dashboard.summary.pending" color="amber" [valueColor]="dashboard.summary.pending > 0 ? 'amber' : ''" detail="Awaiting action"></ui-kpi-tile>
          <ui-kpi-tile label="Client Approved" [value]="dashboard.summary.client_approved" color="emerald" [detail]="completionPct + '% completion'"></ui-kpi-tile>
          <ui-kpi-tile label="Sent Back" [value]="dashboard.summary.sent_back" color="red" [valueColor]="dashboard.summary.sent_back > 0 ? 'red' : ''" detail="Returned for revision"></ui-kpi-tile>
          <ui-kpi-tile label="Average Score" [value]="hasScore(dashboard.summary.avg_score) ? dashboard.summary.avg_score : '—'" color="blue" detail="Organization mean"></ui-kpi-tile>
          <ui-kpi-tile label="Increments" [value]="dashboard.summary.increment_recommended" color="emerald" detail="Recommended"></ui-kpi-tile>
          <ui-kpi-tile label="Promotions" [value]="dashboard.summary.promotion_recommended" color="violet" detail="Recommended"></ui-kpi-tile>
          <ui-kpi-tile label="PIP Watch" [value]="dashboard.summary.pip_count" color="red" [valueColor]="dashboard.summary.pip_count > 0 ? 'red' : ''" detail="Improvement plans"></ui-kpi-tile>
        </div>

        @if (!dashboard.summary.total && !dashboard.branchSummary.length) {
<div class="table-card text-center py-10">
  <p class="text-sm font-semibold text-slate-700">No appraisals recorded yet</p>
  <p class="text-xs text-slate-500 mt-1">Activate an appraisal cycle to generate employee reviews across branches.</p>
</div>
}

        <!-- Branch Comparison -->
        @if (dashboard.branchSummary.length) {
<div class="table-card">
          <h3 class="text-sm font-semibold text-gray-900 mb-4">Branch-wise Performance</h3>
          <div class="overflow-x-auto">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Branch</th>
                  <th>Total</th>
                  <th>Completed</th>
                  <th>Avg Score</th>
                  <th>Progress</th>
                </tr>
              </thead>
              <tbody>
                @for (b of dashboard.branchSummary; track b) {
<tr class="data-row">
                  <td class="font-medium">{{ b.branch_name || 'Unassigned' }}</td>
                  <td class="text-center">{{ b.total }}</td>
                  <td class="text-center text-emerald-600 font-medium">{{ b.completed }}</td>
                  <td class="text-center font-semibold"
                      [class.text-emerald-600]="hasScore(b.avg_score) && b.avg_score >= 3.5"
                      [class.text-amber-600]="hasScore(b.avg_score) && b.avg_score >= 2 && b.avg_score < 3.5"
                      [class.text-red-600]="hasScore(b.avg_score) && b.avg_score < 2"
                      [class.text-slate-400]="!hasScore(b.avg_score)">
                    {{ hasScore(b.avg_score) ? b.avg_score : '—' }}
                  </td>
                  <td>
                    <div class="w-full bg-gray-200 rounded-full h-2">
                      <div class="bg-brand-500 h-2 rounded-full" [style.width.%]="b.total ? (b.completed / b.total * 100) : 0"></div>
                    </div>
                    <span class="text-xs text-gray-400">{{ b.total ? (b.completed / b.total * 100 | number:'1.0-0') : 0 }}%</span>
                  </td>
                </tr>
}
              </tbody>
            </table>
          </div>
        </div>
}

        <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
          <!-- Top Performers -->
          @if (dashboard.topPerformers.length) {
<div class="table-card">
            <h3 class="text-sm font-semibold text-gray-900 mb-4">Top Performers</h3>
            <div class="space-y-2">
              @for (p of dashboard.topPerformers; track p; let i = $index) {
<div class="flex items-center justify-between text-sm border-b pb-2">
                <div>
                  <span class="text-gray-400 mr-2">#{{ i + 1 }}</span>
                  <span class="font-medium">{{ p.name }}</span>
                  <span class="text-xs text-gray-400 ml-1">({{ p.employee_code }})</span>
                  <span class="text-xs text-gray-400 ml-1">{{ p.branch_name }}</span>
                </div>
                <span class="font-semibold text-emerald-600">{{ p.total_score }}</span>
              </div>
}
            </div>
          </div>
}

          <!-- Low Performers -->
          @if (dashboard.lowPerformers.length) {
<div class="table-card">
            <h3 class="text-sm font-semibold text-gray-900 mb-4">Low Performers / PIP Watch</h3>
            <div class="space-y-2">
              @for (p of dashboard.lowPerformers; track p; let i = $index) {
<div class="flex items-center justify-between text-sm border-b pb-2">
                <div>
                  <span class="text-gray-400 mr-2">#{{ i + 1 }}</span>
                  <span class="font-medium">{{ p.name }}</span>
                  <span class="text-xs text-gray-400 ml-1">({{ p.employee_code }})</span>
                  <span class="text-xs text-gray-400 ml-1">{{ p.branch_name }}</span>
                </div>
                <span class="font-semibold text-red-600">{{ p.total_score }}</span>
              </div>
}
            </div>
          </div>
}
        </div>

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
    .spinner { width: 32px; height: 32px; border: 3px solid #e2e8f0; border-top-color: #3b82f6; border-radius: 50%; animation: spin 0.8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
  `],
})
export class ClientAppraisalDashboardComponent implements OnInit, OnDestroy {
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

  constructor(private svc: PerformanceAppraisalService, private cdr: ChangeDetectorRef) {}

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
        this.errorMsg = 'Unable to load appraisal analytics. Please try again.';
      },
    });
  }

  ngOnDestroy() { this.destroy$.next(); this.destroy$.complete(); }
}
