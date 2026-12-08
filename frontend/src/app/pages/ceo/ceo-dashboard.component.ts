import {
  Component,
  OnInit,
  signal,
  computed,
  inject,
  DestroyRef,
  ChangeDetectionStrategy,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Subject, forkJoin, of } from 'rxjs';
import { timeout, finalize, catchError, switchMap } from 'rxjs/operators';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

import { AtRiskNextMonthComponent } from '../../shared/ui/at-risk-next-month/at-risk-next-month.component';
import {
  CeoDashboardService,
  CeoSummary,
  CeoClientOverviewItem,
  CeoCcoCrmPerformanceItem,
  CeoGovernanceCompliance,
  CeoEscalationItem,
  CeoComplianceTrendItem,
  CeoBranchRankingItem,
  CeoAuditClosureTrendItem,
} from './ceo-dashboard.service';
import {
  DashboardHeroComponent,
  HeroMetric,
  ActionButtonComponent,
  LoadingSpinnerComponent,
  DataTableComponent,
  TableCellDirective,
  TableColumn,
  StatusBadgeComponent,
  EmptyStateComponent,
  KpiTileComponent,
  ChartCardComponent,
  ChartCardDataset,
} from '../../shared/ui';

interface ExecutiveGuardrail {
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM';
  title: string;
  detail: string;
  route: '/ceo/approvals' | '/ceo/escalations' | '/ceo/oversight' | '/ceo/reports';
  actionLabel: string;
}

const DEFAULT_SUMMARY: CeoSummary = {
  totalClients: 0,
  totalBranches: 0,
  teamSize: 0,
  activeAudits: 0,
  overdueCompliances: 0,
  pendingApprovals: 0,
  complianceScore30d: 0,
};

const DEFAULT_GOVERNANCE: CeoGovernanceCompliance = {
  completedAudits: 0,
  pendingAudits: 0,
  criticalObservations: 0,
  compliantItems: 0,
  overdueItems: 0,
  dueSoonItems: 0,
  overallComplianceRate: 0,
  auditCompletionRate90d: 0,
};

function escapeCsvCell(v: unknown): string {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[\s]*[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

@Component({
  selector: 'app-ceo-dashboard',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AtRiskNextMonthComponent,
    CommonModule,
    FormsModule,
    DashboardHeroComponent,
    ActionButtonComponent,
    LoadingSpinnerComponent,
    DataTableComponent,
    TableCellDirective,
    StatusBadgeComponent,
    EmptyStateComponent,
    KpiTileComponent,
    ChartCardComponent,
  ],
  templateUrl: './ceo-dashboard.component.html',
  styleUrls: ['./ceo-dashboard.component.scss'],
})
export class CeoDashboardComponent implements OnInit {
  private readonly dashboardService = inject(CeoDashboardService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly reload$ = new Subject<number>();
  private loadSeq = 0;

  loading = signal(true);
  fatalError = signal<string | null>(null);
  partialWarning = signal<string | null>(null);

  summary = signal<CeoSummary>({ ...DEFAULT_SUMMARY });
  governance = signal<CeoGovernanceCompliance>({ ...DEFAULT_GOVERNANCE });

  searchQuery = signal('');
  clientOverview = signal<CeoClientOverviewItem[]>([]);
  topOverdueClients = computed(() =>
    [...this.clientOverview()]
      .sort((a, b) => (Number(b.overdueCount) || 0) - (Number(a.overdueCount) || 0))
      .slice(0, 10),
  );
  filteredTopOverdueClients = computed(() => {
    const q = this.searchQuery().trim().toLowerCase();
    const list = this.topOverdueClients();
    if (!q) return list;
    return list.filter((c) =>
      `${c.clientName || ''} ${c.clientCode || ''} ${c.crmName || ''}`.toLowerCase().includes(q),
    );
  });

  teamPerformance = signal<CeoCcoCrmPerformanceItem[]>([]);
  filteredTeamPerformance = computed(() => {
    const q = this.searchQuery().trim().toLowerCase();
    const list = this.teamPerformance();
    if (!q) return list;
    return list.filter((t) =>
      `${t.userName || ''} ${t.roleCode || ''}`.toLowerCase().includes(q),
    );
  });

  heroMetrics = computed<HeroMetric[]>(() => {
    const s = this.summary();
    return [
      { label: 'Portfolio Clients', value: s.totalClients, tone: 'sky' },
      { label: 'Active Branches', value: s.totalBranches, tone: 'emerald' },
      { label: 'Active Audits', value: s.activeAudits, tone: 'default' },
      {
        label: 'Overdue Items',
        value: s.overdueCompliances,
        tone: s.overdueCompliances > 0 ? 'red' : 'emerald',
      },
    ];
  });
  escalations = signal<CeoEscalationItem[]>([]);
  complianceTrend = signal<CeoComplianceTrendItem[]>([]);
  topRiskBranches = signal<CeoBranchRankingItem[]>([]);
  bottomRiskBranches = signal<CeoBranchRankingItem[]>([]);
  auditClosureTrend = signal<CeoAuditClosureTrendItem[]>([]);

  complianceChartLabels = computed(() =>
    this.complianceTrend().map((t) => this.formatMonth(t.month)),
  );
  complianceChartDatasets = computed<ChartCardDataset[]>(() => {
    const rows = this.complianceTrend();
    if (!rows.length) return [];
    return [
      {
        label: 'Compliance %',
        data: rows.map((r) => Number(r.complianceRate) || 0),
        borderColor: '#047857',
        backgroundColor: 'rgba(4, 120, 87, 0.12)',
        fill: true,
        tension: 0.3,
      },
    ];
  });

  auditClosureChartLabels = computed(() =>
    this.auditClosureTrend().map((t) => this.formatMonth(t.month)),
  );
  auditClosureChartDatasets = computed<ChartCardDataset[]>(() => {
    const rows = this.auditClosureTrend();
    if (!rows.length) return [];
    return [
      {
        label: 'Closed Audits',
        data: rows.map((r) => Number(r.completedAudits) || 0),
        backgroundColor: '#10b981',
      },
      {
        label: 'Open Audits',
        data: rows.map((r) => Number(r.openAudits) || 0),
        backgroundColor: '#f59e0b',
      },
    ];
  });

  clientOverviewColumns: TableColumn[] = [
    { key: 'clientName', header: 'Client', sortable: true },
    { key: 'clientCode', header: 'Code' },
    { key: 'branchCount', header: 'Branches', align: 'center' },
    { key: 'overdueCount', header: 'Overdue', align: 'center' },
    { key: 'activeAudits', header: 'Active Audits', align: 'center' },
    { key: 'crmName', header: 'CRM' },
  ];

  teamColumns: TableColumn[] = [
    { key: 'userName', header: 'Name', sortable: true },
    { key: 'roleCode', header: 'Role', align: 'center' },
    { key: 'clientCount', header: 'Clients', align: 'center' },
    { key: 'branchCount', header: 'Branches', align: 'center' },
    { key: 'overdueCount', header: 'Overdue', align: 'center' },
    { key: 'complianceScore', header: 'Score %', align: 'center' },
  ];

  escalationColumns: TableColumn[] = [
    { key: 'requestedByName', header: 'Requested By' },
    { key: 'requestType', header: 'Type' },
    { key: 'entityName', header: 'Entity' },
    { key: 'reason', header: 'Reason' },
    { key: 'status', header: 'Status', align: 'center' },
    { key: 'createdAt', header: 'Date' },
  ];

  branchRankingColumns: TableColumn[] = [
    { key: 'branchName', header: 'Branch' },
    { key: 'clientName', header: 'Client' },
    { key: 'complianceRate', header: 'Compliance %', align: 'center' },
    { key: 'overdueCount', header: 'Overdue', align: 'center' },
    { key: 'riskScore', header: 'Risk', align: 'center' },
  ];

  complianceTrendColumns: TableColumn[] = [
    { key: 'month', header: 'Month' },
    { key: 'audits', header: 'Audits (Closed / Total)', align: 'center' },
    { key: 'overdueItems', header: 'Overdue Items', align: 'center' },
    { key: 'complianceRate', header: 'Compliance %', align: 'center' },
  ];

  auditClosureColumns: TableColumn[] = [
    { key: 'month', header: 'Month' },
    { key: 'completedAudits', header: 'Closed', align: 'center' },
    { key: 'openAudits', header: 'Open', align: 'center' },
    { key: 'closureRate', header: 'Closure %', align: 'center' },
  ];

  ngOnInit(): void {
    this.setupReloadPipeline();
    this.loadAll();
  }

  loadAll(): void {
    const seq = ++this.loadSeq;
    this.loading.set(true);
    this.fatalError.set(null);
    this.partialWarning.set(null);
    this.reload$.next(seq);
  }

  private setupReloadPipeline(): void {
    this.reload$
      .pipe(
        switchMap((seq) => {
          let failed = 0;
          return forkJoin({
            summary: this.dashboardService.getSummary().pipe(
              timeout(15000),
              catchError(() => {
                failed++;
                return of(null as CeoSummary | null);
              }),
            ),
            governance: this.dashboardService.getGovernanceCompliance().pipe(
              timeout(15000),
              catchError(() => {
                failed++;
                return of(null as CeoGovernanceCompliance | null);
              }),
            ),
            clients: this.dashboardService.getClientOverview({ limit: 100 }).pipe(
              timeout(15000),
              catchError(() => {
                failed++;
                return of(null as { items: CeoClientOverviewItem[] } | null);
              }),
            ),
            team: this.dashboardService.getCcoCrmPerformance().pipe(
              timeout(15000),
              catchError(() => {
                failed++;
                return of(null as { items: CeoCcoCrmPerformanceItem[] } | null);
              }),
            ),
            escalations: this.dashboardService
              .getRecentEscalations({ limit: 10, status: 'PENDING' })
              .pipe(
                timeout(15000),
                catchError(() => {
                  failed++;
                  return of(null as { items: CeoEscalationItem[] } | null);
                }),
              ),
            trend: this.dashboardService.getComplianceTrend(12).pipe(
              timeout(15000),
              catchError(() => {
                failed++;
                return of(null as { items: CeoComplianceTrendItem[] } | null);
              }),
            ),
            branchRankings: this.dashboardService.getBranchRankings(undefined, 10).pipe(
              timeout(15000),
              catchError(() => {
                failed++;
                return of(
                  null as {
                    month: string | null;
                    topRisk: CeoBranchRankingItem[];
                    bottomRisk: CeoBranchRankingItem[];
                  } | null,
                );
              }),
            ),
            closureTrend: this.dashboardService.getAuditClosureTrend(12).pipe(
              timeout(15000),
              catchError(() => {
                failed++;
                return of(null as { items: CeoAuditClosureTrendItem[] } | null);
              }),
            ),
          }).pipe(
            finalize(() => {
              if (seq === this.loadSeq) {
                this.loading.set(false);
              }
            }),
            switchMap((res) => of({ ...res, failed })),
          );
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: ({
          summary,
          governance,
          clients,
          team,
          escalations,
          trend,
          branchRankings,
          closureTrend,
          failed,
        }) => {
          if (!summary && !governance) {
            this.fatalError.set('Executive dashboard data could not be loaded. Please retry.');
            return;
          }
          if (summary) this.summary.set(summary);
          if (governance) this.governance.set(governance);
          this.clientOverview.set(clients?.items || []);
          this.teamPerformance.set(team?.items || []);
          this.escalations.set(escalations?.items || []);
          this.complianceTrend.set(trend?.items || []);
          this.topRiskBranches.set(branchRankings?.topRisk || []);
          this.bottomRiskBranches.set(branchRankings?.bottomRisk || []);
          this.auditClosureTrend.set(closureTrend?.items || []);

          if (failed > 0) {
            this.partialWarning.set(
              'Some executive widgets could not be refreshed. Available metrics are shown below.',
            );
          }
        },
        error: (err: any) => {
          this.fatalError.set(err?.error?.message || 'Failed to load executive dashboard.');
        },
      });
  }

  complianceScore30dColor = computed(() => {
    const rate = Number(this.summary().complianceScore30d) || 0;
    if (rate >= 80) return '#047857';
    if (rate >= 60) return '#b45309';
    return '#b91c1c';
  });

  complianceColor = computed(() => {
    const rate = Number(this.governance().overallComplianceRate) || 0;
    if (rate >= 80) return '#047857';
    if (rate >= 60) return '#b45309';
    return '#b91c1c';
  });

  auditCompletionColor = computed(() => {
    const rate = Number(this.governance().auditCompletionRate90d) || 0;
    if (rate >= 80) return '#047857';
    if (rate >= 60) return '#b45309';
    return '#b91c1c';
  });

  goToApprovals(): void {
    this.router.navigate(['/ceo/approvals']);
  }

  goToEscalations(): void {
    this.router.navigate(['/ceo/escalations']);
  }

  goToOversight(): void {
    this.router.navigate(['/ceo/oversight']);
  }

  goToBranches(): void {
    this.router.navigate(['/ceo/branches']);
  }

  goToReports(): void {
    this.router.navigate(['/ceo/reports']);
  }

  goToSales(): void {
    this.router.navigate(['/ceo/sales']);
  }

  goToReceivables(): void {
    this.router.navigate(['/ceo/receivables']);
  }

  executiveGuardrails = computed<ExecutiveGuardrail[]>(() => {
    const alerts: ExecutiveGuardrail[] = [];
    const lowScoreTeam = this.teamPerformance().filter(
      (row) => Number(row.clientCount || 0) > 0 && Number(row.complianceScore || 0) < 70,
    ).length;
    const highRiskClients = this.topOverdueClients().filter(
      (row) => Number(row.overdueCount || 0) > 0,
    ).length;
    const openEscalations = this.escalations().filter(
      (row) => String(row.status || '').toUpperCase() !== 'RESOLVED',
    ).length;
    const latestClosures = this.auditClosureTrend().slice(-3);
    const lowClosureMonths = latestClosures.filter(
      (row) => Number(row.totalAudits || 0) > 0 && Number(row.closureRate || 0) < 70,
    ).length;

    if (Number(this.summary().pendingApprovals) > 0) {
      alerts.push({
        severity: 'CRITICAL',
        title: 'Pending approval queue building up',
        detail: `${this.summary().pendingApprovals} approvals are pending executive decision.`,
        route: '/ceo/approvals',
        actionLabel: 'Open Approvals',
      });
    }
    if (openEscalations > 0) {
      alerts.push({
        severity: 'HIGH',
        title: 'Pending executive requests',
        detail: `${openEscalations} approval requests are awaiting review.`,
        route: '/ceo/approvals',
        actionLabel: 'Review Queue',
      });
    }
    if (highRiskClients > 0) {
      alerts.push({
        severity: 'HIGH',
        title: 'Risk clients need board attention',
        detail: `${highRiskClients} clients show overdue exposure in current ranking.`,
        route: '/ceo/oversight',
        actionLabel: 'Review Oversight',
      });
    }
    if (lowScoreTeam > 0 || lowClosureMonths > 0) {
      alerts.push({
        severity: 'MEDIUM',
        title: 'Delivery quality trend below target',
        detail: `${lowScoreTeam} team members are below 70% score, ${lowClosureMonths} recent months below 70% closure.`,
        route: '/ceo/reports',
        actionLabel: 'Open Reports',
      });
    }
    return alerts;
  });

  guardrailClass(severity: ExecutiveGuardrail['severity']): string {
    if (severity === 'CRITICAL') return 'border-red-200 bg-red-50/70';
    if (severity === 'HIGH') return 'border-orange-200 bg-orange-50/70';
    return 'border-amber-200 bg-amber-50/70';
  }

  openGuardrail(route: ExecutiveGuardrail['route']): void {
    this.router.navigate([route]);
  }

  formatMonth(month: string): string {
    if (!month || !month.includes('-')) return month || '-';
    const [y, m] = month.split('-');
    const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${names[+m - 1] || m} '${y.slice(2)}`;
  }

  getTrendColor(rate: number): string {
    if (rate >= 80) return '#047857';
    if (rate >= 60) return '#b45309';
    return '#b91c1c';
  }

  getRiskColor(score: number): string {
    if (score >= 60) return '#b91c1c';
    if (score >= 30) return '#b45309';
    return '#047857';
  }

  exportCSV(): void {
    const csvRow = (cells: unknown[]) => cells.map(escapeCsvCell).join(',');
    const rows: string[] = [];
    const s = this.summary();
    const g = this.governance();
    const trend = this.complianceTrend();
    const overdue = this.topOverdueClients();
    const team = this.teamPerformance();
    const topRisk = this.topRiskBranches();
    const bottomRisk = this.bottomRiskBranches();
    const closure = this.auditClosureTrend();

    rows.push(csvRow(['Section', 'Metric', 'Value']));
    rows.push(csvRow(['Summary', 'Total Clients', Number(s.totalClients) || 0]));
    rows.push(csvRow(['Summary', 'Total Branches', Number(s.totalBranches) || 0]));
    rows.push(csvRow(['Summary', 'Team Size', Number(s.teamSize) || 0]));
    rows.push(csvRow(['Summary', 'Active Audits', Number(s.activeAudits) || 0]));
    rows.push(csvRow(['Summary', 'Overdue Compliances', Number(s.overdueCompliances) || 0]));
    rows.push(csvRow(['Summary', 'Pending Approvals', Number(s.pendingApprovals) || 0]));
    rows.push(csvRow(['Summary', 'Compliance Score (30d)', `${Number(s.complianceScore30d) || 0}%`]));

    rows.push(csvRow(['Governance', 'Overall Compliance Rate', `${Number(g.overallComplianceRate) || 0}%`]));
    rows.push(csvRow(['Governance', 'Audit Completion Rate (90d)', `${Number(g.auditCompletionRate90d) || 0}%`]));
    rows.push(csvRow(['Governance', 'Compliant Items', Number(g.compliantItems) || 0]));
    rows.push(csvRow(['Governance', 'Overdue Items', Number(g.overdueItems) || 0]));
    rows.push(csvRow(['Governance', 'Critical Observations', Number(g.criticalObservations) || 0]));

    if (trend.length) {
      rows.push('');
      rows.push(csvRow(['Month', 'Compliance Rate', 'Overdue', 'Audits', 'Audit Score']));
      for (const t of trend) {
        rows.push(csvRow([t.month, `${t.complianceRate}%`, t.overdueItems, t.totalAudits, t.avgAuditScore]));
      }
    }

    if (overdue.length) {
      rows.push('');
      rows.push(csvRow(['Client', 'Code', 'Branches', 'Overdue', 'Active Audits', 'CRM']));
      for (const c of overdue) {
        rows.push(csvRow([c.clientName, c.clientCode, c.branchCount, c.overdueCount, c.activeAudits, c.crmName || '']));
      }
    }

    if (team.length) {
      rows.push('');
      rows.push(csvRow(['Name', 'Role', 'Clients', 'Branches', 'Overdue', 'Score']));
      for (const t of team) {
        rows.push(csvRow([t.userName, t.roleCode, t.clientCount, t.branchCount, t.overdueCount, `${t.complianceScore}%`]));
      }
    }

    if (topRisk.length) {
      rows.push('');
      rows.push(csvRow(['Top Risk Branches']));
      rows.push(csvRow(['Branch', 'Client', 'Compliance %', 'Overdue', 'Risk']));
      for (const b of topRisk) {
        rows.push(csvRow([b.branchName, b.clientName, `${b.complianceRate}%`, b.overdueCount, `${b.riskScore}%`]));
      }
    }

    if (bottomRisk.length) {
      rows.push('');
      rows.push(csvRow(['Best Performing Branches']));
      rows.push(csvRow(['Branch', 'Client', 'Compliance %', 'Overdue', 'Risk']));
      for (const b of bottomRisk) {
        rows.push(csvRow([b.branchName, b.clientName, `${b.complianceRate}%`, b.overdueCount, `${b.riskScore}%`]));
      }
    }

    if (closure.length) {
      rows.push('');
      rows.push(csvRow(['Month', 'Closed Audits', 'Open Audits', 'Closure Rate']));
      for (const t of closure) {
        rows.push(csvRow([t.month, t.completedAudits, t.openAudits, `${t.closureRate}%`]));
      }
    }

    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const istDate = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    a.download = `CEO_Dashboard_${istDate}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }
}
