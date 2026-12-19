import { Component, OnInit, OnDestroy, ChangeDetectorRef , ChangeDetectionStrategy} from '@angular/core';

import { Router, RouterModule } from '@angular/router';
import { forkJoin, Subject, Subscription } from 'rxjs';
import { timeout, finalize, takeUntil } from 'rxjs/operators';
import { PayrollApiService, PayrollSummary, PayrollClient } from './payroll-api.service';
import { PayrollRunsService, PayrollRunSummary } from './payroll-runs.service';
import {
  DashboardHeroComponent,
  HeroMetric,
  EmptyStateComponent,
  DataTableComponent,
  TableCellDirective,
  TableColumn,
  StatusBadgeComponent,
  ActionButtonComponent,
  ChartCardComponent,
  ChartCardDataset,
  IconComponent,
} from '../../shared/ui';

interface PayrollKpiTile {
  label: string;
  value: number | string;
  icon: string;
  color: string;
  route: string;
  detail?: string;
}

@Component({
  selector: 'app-payroll-dashboard',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterModule,
    DashboardHeroComponent,
    EmptyStateComponent,
    DataTableComponent,
    TableCellDirective,
    StatusBadgeComponent,
    ActionButtonComponent,
    ChartCardComponent,
    IconComponent,
  ],
  templateUrl: './payroll-dashboard.component.html',
  styleUrls: ['./payroll-dashboard.component.scss'],
})
export class PayrollDashboardComponent implements OnInit, OnDestroy {
  summary: PayrollSummary | null = null;
  clients: PayrollClient[] = [];
  recentRuns: PayrollRunSummary[] = [];
  error = '';
  loading = false;
  private readonly destroy$ = new Subject<void>();
  private loadSub?: Subscription;
  private loadSeq = 0;

  runColumns: TableColumn[] = [
    { key: 'clientName', header: 'Client', sortable: true },
    { key: 'period', header: 'Period', sortable: true, width: '120px', exportValue: (r) => this.formatPeriod(r) },
    { key: 'employeeCount', header: 'Employees', sortable: true, width: '110px', align: 'center' },
    { key: 'status', header: 'Status', sortable: true, width: '130px', align: 'center' },
    { key: 'actions', header: '', sortable: false, width: '100px', align: 'center' },
  ];

  // Cached KPI tiles & hero metrics — recomputed on load to avoid getter DOM thrashing
  kpiTiles: PayrollKpiTile[] = [];
  heroMetrics: HeroMetric[] = [];
  statutoryReadinessPct: number | null = null;

  get activeRunsCount(): number {
    return this.recentRuns.filter(r => r.status === 'PROCESSING' || r.status === 'DRAFT').length;
  }

  // Chart data — precomputed when data loads so bindings keep stable references
  readonly workforceLabels = ['Active', 'Exited', 'Joiners (month)', 'Leavers (month)'];
  workforceDatasets: ChartCardDataset[] = [{ label: 'Employees', data: [0, 0, 0, 0] }];
  runStatusLabels: string[] = [];
  runStatusDatasets: ChartCardDataset[] = [{ data: [] }];

  private recomputeViewModels(): void {
    const s = this.summary;
    this.kpiTiles = [
      { label: 'Assigned Clients', value: s?.assignedClients ?? this.clients.length, icon: 'clients', color: 'blue', route: '/payroll/clients' },
      { label: 'Total Employees', value: s?.totalEmployees ?? 0, icon: 'employees', color: 'indigo', route: '/payroll/employees' },
      { label: 'Active Employees', value: s?.activeEmployees ?? 0, icon: 'active', color: 'green', route: '/payroll/employees' },
      { label: 'Joiners (Month)', value: s?.joinersThisMonth ?? 0, icon: 'joiners', color: 'emerald', route: '/payroll/employees' },
      { label: 'Leavers (Month)', value: s?.leaversThisMonth ?? 0, icon: 'leavers', color: 'red', route: '/payroll/employees' },
      { label: 'Exited', value: s?.exitedEmployees ?? 0, icon: 'exited', color: 'gray', route: '/payroll/employees' },
      { label: 'Active Runs', value: this.activeRunsCount, icon: 'runs', color: 'amber', route: '/payroll/runs' },
      { label: 'Pending Runs', value: s?.pendingRuns ?? 0, icon: 'pending', color: 'orange', route: '/payroll/runs' },
      { label: 'Completed', value: s?.completedThisMonth ?? 0, icon: 'completed', color: 'green', route: '/payroll/runs', detail: 'This month' },
      { label: 'PF Pending', value: s?.pfPending ?? 0, icon: 'pf', color: 'rose', route: '/payroll/pf-esi' },
      { label: 'ESI Pending', value: s?.esiPending ?? 0, icon: 'esi', color: 'pink', route: '/payroll/pf-esi' },
      { label: 'Registers', value: 'View', icon: 'registers', color: 'blue', route: '/payroll/registers' },
    ];

    const activeEmp = s?.activeEmployees ?? 0;
    const registeredStat = (s?.pfRegistered ?? 0) + (s?.esiRegistered ?? 0);
    const pendingStat = (s?.pfPending ?? 0) + (s?.esiPending ?? 0);
    const applicableStat = registeredStat + pendingStat;
    this.statutoryReadinessPct =
      applicableStat > 0
        ? Math.max(0, Math.min(100, Math.round((registeredStat / applicableStat) * 100)))
        : null;

    this.heroMetrics = [
      { label: 'Assigned Clients', value: s?.assignedClients ?? this.clients.length },
      { label: 'Active Workforce', value: activeEmp },
      { label: 'Pending Runs', value: s?.pendingRuns ?? 0, tone: (s?.pendingRuns ?? 0) > 0 ? 'amber' : 'emerald' },
      { label: 'Completed (Month)', value: s?.completedThisMonth ?? 0, tone: 'emerald' },
    ];

    this.workforceDatasets = [{
      label: 'Employees',
      data: [s?.activeEmployees ?? 0, s?.exitedEmployees ?? 0, s?.joinersThisMonth ?? 0, s?.leaversThisMonth ?? 0],
      backgroundColor: ['#10b981', '#64748b', '#3b82f6', '#ef4444'],
    }];

    const counts = new Map<string, number>();
    for (const r of this.recentRuns) {
      counts.set(r.status, (counts.get(r.status) || 0) + 1);
    }
    const buckets = [...counts.entries()];
    this.runStatusLabels = buckets.map(([status]) => status.replace(/_/g, ' '));
    this.runStatusDatasets = [{ data: buckets.map(([, n]) => n) }];
  }

  constructor(
    private payrollApi: PayrollApiService,
    private runsService: PayrollRunsService,
    private router: Router,
    private cdr: ChangeDetectorRef,
  ) {
    this.recomputeViewModels();
  }

  ngOnInit(): void {
    this.reload();
  }

  reload(): void {
    this.loadSub?.unsubscribe();
    const seq = ++this.loadSeq;
    this.loading = true;
    this.error = '';
    this.cdr.markForCheck();

    this.loadSub = forkJoin({
      summary: this.payrollApi.getSummary().pipe(timeout(10000)),
      clients: this.payrollApi.getAssignedClients().pipe(timeout(10000)),
      runs: this.runsService.listRuns({}).pipe(timeout(10000)),
    }).pipe(
      takeUntil(this.destroy$),
      finalize(() => {
        if (seq !== this.loadSeq) return;
        this.loading = false;
        this.cdr.markForCheck();
      }),
    ).subscribe({
      next: (res) => {
        if (seq !== this.loadSeq) return;
        this.summary = res.summary;
        this.clients = res.clients;
        this.recentRuns = (res.runs || []).slice(0, 10);
        this.recomputeViewModels();
        this.cdr.markForCheck();
      },
      error: (e) => {
        if (seq !== this.loadSeq) return;
        this.error = e?.status === 403
          ? 'Payroll APIs are not yet enabled for your role.'
          : `Unable to load payroll data. ${e?.error?.message || e?.message || ''}`;
        this.cdr.markForCheck();
      },
    });
  }

  formatPeriod(row: PayrollRunSummary): string {
    const m = String(row.periodMonth ?? 0).padStart(2, '0');
    return `${m}/${row.periodYear}`;
  }

  openRun(row: PayrollRunSummary): void {
    this.router.navigate(['/payroll/clients', row.clientId, 'runs'], { queryParams: { runId: row.id } });
  }

  openClient(client: PayrollClient): void {
    if (client?.id) {
      this.router.navigate(['/payroll/clients', client.id, 'overview']);
    } else {
      this.router.navigateByUrl('/payroll/clients');
    }
  }

  goTo(route: string): void {
    this.router.navigateByUrl(route);
  }

  getKpiIconColor(color: string): string {
    const map: Record<string, string> = {
      blue: '#3b82f6', indigo: '#6366f1', green: '#10b981', emerald: '#059669',
      red: '#ef4444', gray: '#64748b', amber: '#f59e0b', orange: '#f97316',
      rose: '#f43f5e', pink: '#ec4899',
    };
    return map[color] || '#64748b';
  }

  getKpiBgColor(color: string): string {
    const map: Record<string, string> = {
      blue: '#dbeafe', indigo: '#e0e7ff', green: '#d1fae5', emerald: '#d1fae5',
      red: '#fee2e2', gray: '#f1f5f9', amber: '#fef3c7', orange: '#ffedd5',
      rose: '#ffe4e6', pink: '#fce7f3',
    };
    return map[color] || '#f1f5f9';
  }

  ngOnDestroy(): void {
    this.loadSub?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
  }
}
