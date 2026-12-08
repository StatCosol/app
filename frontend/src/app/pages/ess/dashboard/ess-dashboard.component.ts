import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { DashboardHeroComponent, HeroMetric } from '../../../shared/ui';
import { Component, OnInit, OnDestroy, ChangeDetectorRef , ChangeDetectionStrategy} from '@angular/core';

import { RouterModule } from '@angular/router';
import { I18N_PIPES } from '../../../core/i18n/i18n.pipes';
import { I18nService, injectI18n, markT } from '../../../core/i18n/i18n.service';

/** Status words shown in Recent Activity (translated at runtime from the API value). */
export const ESS_STATUS_WORDS = [markT('approved'), markT('rejected'), markT('pending'), markT('submitted'), markT('cancelled'), markT('draft')];
import { finalize, takeUntil } from 'rxjs/operators';
import { forkJoin, Subject, Subscription } from 'rxjs';
import {
  EssApiService,
  EssProfile,
  LeaveBalance,
  EssNomination,
  Payslip,
  StatutoryDetails,
  ContributionRow,
  LeaveApplication,
} from '../ess-api.service';

interface TimelineEntry {
  icon: string;
  color: string;
  label: string;
  meta: string;
}

@Component({
  selector: 'app-ess-dashboard',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent, DashboardHeroComponent, RouterModule, ...I18N_PIPES],
  template: `
    <div class="dash">
      <!-- ===== MODERN ENTERPRISE SAAS HERO ===== -->
      <ui-dashboard-hero
        [eyebrow]="'Employee Self-Service' | t"
        [title]="'Welcome back, {name}' | t: { name: profile?.name || ('Employee' | t) }"
        [subtitle]="'Here’s your snapshot for {date}' | t: { date: todayLabel }"
        [liveDot]="true"
        dotTone="emerald"
        [metrics]="heroMetrics">
        <div slot="actions" class="flex flex-wrap items-center gap-2">
          <a routerLink="/ess/payslips" class="ess-hero-btn ess-hero-btn--primary">
            <ui-icon name="download" [size]="16" />
            <span>{{ 'Download Payslip' | t }}</span>
          </a>
          <a routerLink="/ess/leave" class="ess-hero-btn">
            <ui-icon name="calendar" [size]="16" />
            <span>{{ 'Apply Leave' | t }}</span>
          </a>
        </div>
      </ui-dashboard-hero>

      <!-- ===== SKELETON ===== -->
      @if (loading) {
<div class="kpi-row">
        @for (_ of [1,2,3,4]; track _) {
<div class="kpi skeleton">
          <div class="sk-pill"></div>
          <div class="sk-val"></div>
          <div class="sk-sub"></div>
        </div>
}
      </div>
}

      <!-- ===== ERROR STATE ===== -->
      @if (errorMsg) {
<div class="err-banner">
        <p>{{ errorMsg }}</p>
        <button (click)="reload()" class="compact-action" [title]="'Retry' | t" [attr.aria-label]="'Retry' | t" data-action-label="Retry" data-action-icon="refresh"><ui-icon name="refresh" [size]="20" /></button>
      </div>
}

      <!-- ===== KPI CARDS ===== -->
      @if (!loading && !errorMsg) {
<div class="kpi-row">
        <!-- Latest Payslip -->
        <a routerLink="/ess/payslips" class="kpi kpi-indigo">
          <div class="kpi-head">
            <div class="kpi-badge"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path stroke-linecap="round" stroke-linejoin="round" d="M2.25 18.75a60.07 60.07 0 0115.797 2.101c.727.198 1.453-.342 1.453-1.096V18.75M3.75 4.5v.75A.75.75 0 013 6h-.75m0 0v-.375c0-.621.504-1.125 1.125-1.125H20.25M2.25 6v9m18-10.5v.75c0 .414.336.75.75.75h.75m-1.5-1.5h.375c.621 0 1.125.504 1.125 1.125v9.75c0 .621-.504 1.125-1.125 1.125h-.375m1.5-1.5H21a.75.75 0 00-.75.75v.75m0 0H3.75m0 0h-.375a1.125 1.125 0 01-1.125-1.125V15m1.5 1.5v-.75A.75.75 0 003 15h-.75M15 10.5a3 3 0 11-6 0 3 3 0 016 0zm3 0h.008v.008H18V10.5zm-12 0h.008v.008H6V10.5z"/></svg></div>
            <span class="kpi-tag">{{ 'Latest payslip' | t }}</span>
          </div>
          <div class="kpi-val">{{ netPay }}</div>
          <div class="kpi-sub">{{ payslipMonth }}</div>
        </a>

        <!-- PF -->
        <a routerLink="/ess/pf" class="kpi kpi-blue">
          <div class="kpi-head">
            <div class="kpi-badge"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path stroke-linecap="round" stroke-linejoin="round" d="M12 21v-8.25M15.75 21v-8.25M8.25 21v-8.25M3 9l9-6 9 6m-1.5 12V10.332A48.36 48.36 0 0012 9.75c-2.551 0-5.056.2-7.5.582V21M3 21h18M12 6.75h.008v.008H12V6.75z"/></svg></div>
            <span class="kpi-tag">PF / UAN</span>
          </div>
          <div class="kpi-val">{{ statutory?.pf?.uan || ('N/A' | t) }}</div>
          <div class="kpi-sub">{{ lastPfContrib }}</div>
        </a>

        <!-- ESI -->
        <a routerLink="/ess/esi" class="kpi kpi-emerald">
          <div class="kpi-head">
            <div class="kpi-badge"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path stroke-linecap="round" stroke-linejoin="round" d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z"/></svg></div>
            <span class="kpi-tag">ESI / IP</span>
          </div>
          <div class="kpi-val">{{ statutory?.esi?.ipNumber || ('N/A' | t) }}</div>
          <div class="kpi-sub">{{ lastEsiContrib }}</div>
        </a>

        <!-- Leave Balance -->
        <a routerLink="/ess/leave" class="kpi kpi-amber">
          <div class="kpi-head">
            <div class="kpi-badge"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path stroke-linecap="round" stroke-linejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 012.25-2.25h13.5A2.25 2.25 0 0121 7.5v11.25m-18 0A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75m-18 0v-7.5A2.25 2.25 0 015.25 9h13.5A2.25 2.25 0 0121 11.25v7.5"/></svg></div>
            <span class="kpi-tag">{{ 'Leave' | t }}</span>
          </div>
          <div class="kpi-val">{{ totalLeaveAvailable | lnum }} <small>{{ 'days' | t }}</small></div>
          <div class="kpi-sub">{{ leaveSummary }}</div>
        </a>
      </div>
}

      <!-- ===== QUICK ACTIONS ===== -->
      @if (!loading && !errorMsg) {
<div class="section">
        <h2 class="sec-title">{{ 'Quick Actions' | t }}</h2>
        <div class="qa-row">
          <a routerLink="/ess/payslips" class="qa">
            <div class="qa-icon qa-indigo"><ui-icon name="download" [size]="20" /></div>
            <span>{{ 'Download Payslip' | t }}</span>
          </a>
          <a routerLink="/ess/leave" class="qa">
            <div class="qa-icon qa-emerald"><ui-icon name="calendar" [size]="20" /></div>
            <span>{{ 'Apply Leave' | t }}</span>
          </a>
          <a routerLink="/ess/nominations" class="qa">
            <div class="qa-icon qa-purple"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path stroke-linecap="round" stroke-linejoin="round" d="M18 18.72a9.094 9.094 0 003.741-.479 3 3 0 00-4.682-2.72m.94 3.198l.001.031c0 .225-.012.447-.037.666A11.944 11.944 0 0112 21c-2.17 0-4.207-.576-5.963-1.584A6.062 6.062 0 016 18.719m12 0a5.971 5.971 0 00-.941-3.197m0 0A5.995 5.995 0 0012 12.75a5.995 5.995 0 00-5.058 2.772m0 0a3 3 0 00-4.681 2.72 8.986 8.986 0 003.74.477m.94-3.197a5.971 5.971 0 00-.94 3.197M15 6.75a3 3 0 11-6 0 3 3 0 016 0zm6 3a2.25 2.25 0 11-4.5 0 2.25 2.25 0 014.5 0zm-13.5 0a2.25 2.25 0 11-4.5 0 2.25 2.25 0 014.5 0z"/></svg></div>
            <span>{{ 'Nominations' | t }}</span>
          </a>
          <a routerLink="/ess/profile" class="qa">
            <div class="qa-icon qa-blue"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path stroke-linecap="round" stroke-linejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z"/></svg></div>
            <span>{{ 'My Profile' | t }}</span>
          </a>
        </div>
      </div>
}

      <!-- ===== RECENT ACTIVITY ===== -->
      @if (!loading && !errorMsg && timeline.length) {
<div class="section">
        <h2 class="sec-title">{{ 'Recent Activity' | t }}</h2>
        <div class="timeline-card">
          @for (e of timeline; track e; let last = $last) {
<div class="tl-entry" [class.tl-last]="last">
            <div class="tl-dot" [style.background]="e.color"></div>
            <div class="tl-body">
              <span class="tl-label">{{ e.icon }} {{ e.label }}</span>
              <span class="tl-meta">{{ e.meta }}</span>
            </div>
          </div>
}
          @if (!timeline.length) {
<div class="tl-empty">{{ 'No recent activity to show.' | t }}</div>
}
        </div>
      </div>
}

      <!-- ===== LEAVE TABLE ===== -->
      @if (!loading && !errorMsg && leaveBalances.length) {
<div class="section">
        <h2 class="sec-title">{{ 'Leave Balances ({year})' | t: { year: currentYear } }}</h2>
        <div class="table-card">
          <div class="table-wrap"><table>
            <thead>
              <tr>
                <th class="txt-l">{{ 'Type' | t }}</th>
                <th>{{ 'Opening' | t }}</th>
                <th>{{ 'Accrued' | t }}</th>
                <th>{{ 'Used' | t }}</th>
                <th>{{ 'Available' | t }}</th>
              </tr>
            </thead>
            <tbody>
              @for (b of leaveBalances; track b) {
<tr>
                <td class="txt-l fw-500">{{ b.leaveType }}</td>
                <td>{{ b.opening }}</td>
                <td>{{ b.accrued }}</td>
                <td>{{ b.used }}</td>
                <td [class.clr-green]="+(b.available) > 0" [class.clr-red]="+(b.available) <= 0" class="fw-600">{{ b.available }}</td>
              </tr>
}
            </tbody>
          </table></div>
        </div>
      </div>
}
    </div>
  `,
  styles: [`
    :host { font-family: 'Inter', system-ui, -apple-system, sans-serif; }

    .dash { max-width: 1280px; margin: 0 auto; padding: 0 1rem; display: flex; flex-direction: column; gap: 24px; }

    /* hero action buttons */
    .ess-hero-btn {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 8px 14px; border-radius: 10px;
      font-size: 13px; font-weight: 600; color: #f8fafc;
      text-decoration: none;
      background: rgba(255,255,255,.12); border: 1px solid rgba(255,255,255,.22);
      transition: background .15s, transform .15s;
    }
    .ess-hero-btn:hover { background: rgba(255,255,255,.2); transform: translateY(-1px); }
    .ess-hero-btn--primary { background: rgba(56,189,248,.22); border-color: rgba(125,211,252,.45); }

    /* KPI ROW */
    .kpi-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; }
    @media (max-width: 1024px) { .kpi-row { grid-template-columns: repeat(2, 1fr); } }
    @media (max-width: 540px) { .kpi-row { grid-template-columns: 1fr; } }

    .kpi {
      background: #fff; border-radius: 16px; padding: 20px;
      text-decoration: none; color: inherit;
      border: 1px solid #e5e7eb;
      transition: box-shadow .2s, transform .15s;
      cursor: pointer;
    }
    .kpi:hover { box-shadow: 0 6px 20px rgba(0,0,0,.06); transform: translateY(-2px); }

    .kpi-head { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; }
    .kpi-badge {
      width: 38px; height: 38px; border-radius: 10px;
      display: grid; place-items: center;
    }
    .kpi-badge svg { width: 20px; height: 20px; }
    .kpi-tag { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .6px; }
    .kpi-val { font-size: 22px; font-weight: 800; color: #0f172a; letter-spacing: -.3px; }
    .kpi-val small { font-size: 13px; font-weight: 600; color: #5b6472; }
    .kpi-sub { font-size: 13px; color: #5b6472; margin-top: 2px; }

    /* color accents */
    .kpi-indigo .kpi-badge { background: #eef2ff; color: #4f46e5; }
    .kpi-indigo .kpi-tag { color: #4f46e5; }
    .kpi-blue .kpi-badge { background: #eff6ff; color: #2563eb; }
    .kpi-blue .kpi-tag { color: #2563eb; }
    .kpi-emerald .kpi-badge { background: #ecfdf5; color: #047857; }
    .kpi-emerald .kpi-tag { color: #047857; }
    .kpi-amber .kpi-badge { background: #fffbeb; color: #b45309; }
    .kpi-amber .kpi-tag { color: #b45309; }

    /* Skeleton */
    .skeleton { pointer-events: none; }
    .sk-pill { width: 80px; height: 12px; border-radius: 6px; background: #e5e7eb; margin-bottom: 14px; animation: pulse 1.2s ease-in-out infinite alternate; }
    .sk-val  { width: 120px; height: 20px; border-radius: 6px; background: #e5e7eb; margin-bottom: 8px;  animation: pulse 1.2s ease-in-out infinite alternate; }
    .sk-sub  { width: 90px; height: 10px; border-radius: 6px; background: #f3f4f6; animation: pulse 1.2s ease-in-out infinite alternate; }
    @keyframes pulse { from { opacity: 1; } to { opacity: .45; } }

    /* SECTIONS */
    .section {}
    .sec-title { font-size: 16px; font-weight: 700; color: #0f172a; margin-bottom: 12px; }

    /* QUICK ACTIONS */
    .qa-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; }
    @media (max-width: 700px) { .qa-row { grid-template-columns: repeat(2, 1fr); } }
    .qa {
      display: flex; align-items: center; gap: 12px;
      background: #fff; border: 1px solid #e5e7eb;
      border-radius: 12px; padding: 14px 16px;
      text-decoration: none; color: #0f172a;
      font-size: 14px; font-weight: 600;
      transition: box-shadow .15s, transform .12s;
    }
    .qa:hover { box-shadow: 0 4px 14px rgba(0,0,0,.05); transform: translateY(-1px); }
    .qa-icon {
      width: 38px; height: 38px; flex-shrink: 0;
      border-radius: 10px; display: grid; place-items: center;
    }
    .qa-icon svg { width: 20px; height: 20px; }
    .qa-indigo { background: #eef2ff; color: #4f46e5; }
    .qa-emerald { background: #ecfdf5; color: #047857; }
    .qa-purple { background: #f5f3ff; color: #7c3aed; }
    .qa-blue { background: #eff6ff; color: #2563eb; }

    /* TIMELINE */
    .timeline-card {
      background: #fff; border: 1px solid #e5e7eb;
      border-radius: 14px; padding: 20px 22px;
    }
    .tl-entry {
      display: flex; align-items: flex-start; gap: 14px;
      padding-bottom: 16px; margin-bottom: 16px;
      border-bottom: 1px solid #f3f4f6;
      position: relative;
    }
    .tl-entry.tl-last { border-bottom: none; padding-bottom: 0; margin-bottom: 0; }
    .tl-dot {
      width: 10px; height: 10px; border-radius: 50%;
      flex-shrink: 0; margin-top: 5px;
    }
    .tl-body { display: flex; flex-direction: column; gap: 2px; }
    .tl-label { font-size: 14px; color: #1e293b; }
    .tl-meta { font-size: 12px; color: #636b78; }
    .tl-empty { font-size: 14px; color: #636b78; text-align: center; padding: 12px; }

    /* TABLE */
    .table-card {
      background: #fff; border: 1px solid #e5e7eb;
      border-radius: 14px; padding: 4px; overflow-x: auto;
    }
    table { width: 100%; border-collapse: collapse; font-size: 14px; }
    th { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: .4px; color: #5b6472; padding: 10px 14px; text-align: right; border-bottom: 1px solid #e5e7eb; }
    td { padding: 10px 14px; text-align: right; border-bottom: 1px solid #f3f4f6; color: #334155; }
    .txt-l { text-align: left; }
    .fw-500 { font-weight: 500; }
    .fw-600 { font-weight: 600; }
    .clr-green { color: #047857; }
    .clr-red { color: #dc2626; }

    /* Error banner */
    .err-banner {
      background: #fef2f2; border: 1px solid #fecaca;
      border-radius: 12px; padding: 16px; margin-bottom: 16px;
    }
    .err-banner p { font-size: 14px; color: #991b1b; margin: 0 0 8px; }
    .err-banner button {
      font-size: 13px; font-weight: 600; color: #dc2626;
      background: none; border: none; cursor: pointer; text-decoration: underline;
    }
    .err-banner button:hover { color: #b91c1c; }
  `],
})
export class EssDashboardComponent implements OnInit, OnDestroy {
  loading = false;
  errorMsg = '';
  private readonly destroy$ = new Subject<void>();
  private loadSub?: Subscription;
  private loadSeq = 0;
  profile: EssProfile | null = null;
  statutory: StatutoryDetails | null = null;
  contributions: ContributionRow[] = [];
  leaveBalances: LeaveBalance[] = [];
  leaveApps: LeaveApplication[] = [];
  nominations: EssNomination[] = [];
  payslips: Payslip[] = [];
  timeline: TimelineEntry[] = [];
  currentYear = new Date().getFullYear();

  get todayLabel(): string {
    return this.i18n.formatDate(new Date(), 'EEEE, d MMM y');
  }

  private monthYear(month: number | undefined, year: number | undefined): string {
    return this.i18n.formatDate(new Date(year || this.currentYear, (month || 1) - 1, 1), 'MMM y');
  }

  get netPay(): string {
    if (!this.payslips.length) return '--';
    const p = this.payslips[0];
    return this.monthYear(p.periodMonth, p.periodYear);
  }

  get payslipMonth(): string {
    if (!this.payslips.length) return this.i18n.t('No payslips yet');
    return this.i18n.t('Tap to view & download');
  }

  private get latestContribution(): ContributionRow | null {
    if (!this.contributions.length) return null;
    return this.contributions.reduce((latest, row) => {
      const latestKey = (latest.periodYear || 0) * 100 + (latest.periodMonth || 0);
      const rowKey = (row.periodYear || 0) * 100 + (row.periodMonth || 0);
      return rowKey > latestKey ? row : latest;
    }, this.contributions[0]);
  }

  get heroMetrics(): HeroMetric[] {
    return [
      { label: this.i18n.t('Latest payslip'), value: this.netPay },
      { label: this.i18n.t('Leave'), value: `${this.totalLeaveAvailable} ${this.i18n.t('days')}`, tone: this.totalLeaveAvailable > 0 ? 'emerald' : 'amber' },
      { label: 'PF / UAN', value: this.statutory?.pf?.uan ? 'Active' : 'Pending', tone: this.statutory?.pf?.uan ? 'emerald' : 'amber' },
      { label: 'ESI / IP', value: this.statutory?.esi?.ipNumber ? 'Active' : 'N/A' },
    ];
  }

  get lastPfContrib(): string {
    const c = this.latestContribution;
    if (!c) return this.i18n.t('No contributions');
    return this.i18n.t('Last: {month}', { month: this.monthYear(c.periodMonth, c.periodYear) });
  }

  get lastEsiContrib(): string {
    const c = this.latestContribution;
    if (!c) return this.i18n.t('No contributions');
    return this.i18n.t('Last: {month}', { month: this.monthYear(c.periodMonth, c.periodYear) });
  }

  get totalLeaveAvailable(): number {
    return this.leaveBalances.reduce((sum, b) => sum + parseFloat(b.available || '0'), 0);
  }

  get leaveSummary(): string {
    if (!this.leaveBalances.length) return this.i18n.t('No leave data');
    const types = this.leaveBalances.map(b => `${b.leaveType} ${b.available}`).slice(0, 3).join(' · ');
    return types;
  }

  constructor(private api: EssApiService, private cdr: ChangeDetectorRef, private i18n: I18nService = injectI18n()) {}

  ngOnInit(): void {
    this.loadData();
  }

  private loadData(): void {
    this.loadSub?.unsubscribe();
    const seq = ++this.loadSeq;
    this.loading = true;
    this.cdr.markForCheck();
    this.loadSub = forkJoin({
      profile: this.api.getProfile(),
      statutory: this.api.getStatutory(),
      contributions: this.api.getContributions(),
      balances: this.api.getLeaveBalances(),
      leaveApps: this.api.listLeaveApplications(),
      nominations: this.api.listNominations(),
      payslips: this.api.listPayslips(),
    })
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          if (seq !== this.loadSeq) return;
          this.loading = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (res) => {
          if (seq !== this.loadSeq) return;
          this.profile = res.profile;
          this.statutory = res.statutory;
          this.contributions = res.contributions ?? [];
          this.leaveBalances = res.balances ?? [];
          this.leaveApps = res.leaveApps ?? [];
          this.nominations = res.nominations ?? [];
          this.payslips = res.payslips ?? [];
          this.buildTimeline();
          this.cdr.markForCheck();
        },
        error: () => {
          if (seq !== this.loadSeq) return;
          this.errorMsg = this.i18n.t('Could not load your data. Please try again.');
          this.profile = null;
          this.statutory = null;
          this.cdr.markForCheck();
        },
      });
  }

  reload(): void {
    this.errorMsg = '';
    this.loadData();
  }

  ngOnDestroy(): void {
    this.loadSub?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
  }

  private buildTimeline(): void {
    const entries: TimelineEntry[] = [];

    // Recent payslips
    for (const p of this.payslips.slice(0, 2)) {
      entries.push({
        icon: '📄',
        color: '#6366f1',
        label: this.i18n.t('Payslip generated for {month}', { month: this.monthYear(p.periodMonth, p.periodYear) }),
        meta: this.i18n.formatDate(p.generatedAt),
      });
    }

    // Recent leave updates (accurate icons for approved, pending/submitted, cancelled, rejected)
    for (const la of this.leaveApps.slice(0, 3)) {
      const status = String(la.status || '').toUpperCase();
      const icon =
        status === 'APPROVED'
          ? '✅'
          : status === 'REJECTED'
            ? '❌'
            : status === 'CANCELLED'
              ? '⊘'
              : '⏳';
      const color =
        status === 'APPROVED'
          ? '#059669'
          : status === 'REJECTED'
            ? '#dc2626'
            : status === 'CANCELLED'
              ? '#64748b'
              : '#d97706';
      entries.push({
        icon,
        color,
        label: this.i18n.t('Leave {status} — {type} ({days} days)', { status: this.i18n.t(status.toLowerCase()), type: la.leaveType, days: la.totalDays }),
        meta: la.actionedAt ? this.i18n.formatDate(la.actionedAt) : la.fromDate || '',
      });
    }

    // Nominations
    for (const n of this.nominations.filter(n => n.status !== 'DRAFT').slice(0, 2)) {
      const col = n.status === 'APPROVED' ? '#059669' : n.status === 'REJECTED' ? '#dc2626' : '#d97706';
      entries.push({
        icon: '👥',
        color: col,
        label: this.i18n.t('{type} nomination {status}', { type: n.nominationType, status: this.i18n.t(n.status.toLowerCase()) }),
        meta: this.i18n.formatDate(n.submittedAt),
      });
    }

    // Sort by date (most recent first) — best effort
    this.timeline = entries.slice(0, 6);
  }
}
