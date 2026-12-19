import {
  Component,
  OnInit,
  OnDestroy,
  ChangeDetectionStrategy,
  signal,
  computed,
} from '@angular/core';
import { Router, RouterModule } from '@angular/router';
import { Subscription } from 'rxjs';
import { AccountsBillingService } from '../services/accounts-billing.service';
import { DashboardStats } from '../models/billing.models';
import {
  DashboardHeroComponent,
  HeroMetric,
  KpiTileComponent,
  ActionButtonComponent,
  IconComponent,
  ChartCardComponent,
  ChartCardDataset,
} from '../../../shared/ui';

@Component({
  selector: 'app-billing-dashboard',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterModule,
    DashboardHeroComponent,
    KpiTileComponent,
    ActionButtonComponent,
    IconComponent,
    ChartCardComponent,
  ],
  template: `
    <div class="p-6 space-y-6">
      <ui-dashboard-hero
        eyebrow="ACCOUNTS & BILLING"
        title="Accounts & Billing"
        subtitle="Receivables, invoice lifecycle, and collection performance"
        [liveDot]="true"
        [dotTone]="stats().overdueCount > 0 ? 'amber' : 'emerald'"
        [ringValue]="collectionRatePct()"
        ringLabel="Collected"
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
            (click)="goTo('/accounts/invoices/new')">
            <ui-icon name="plus" [size]="15" />
            <span>New Invoice</span>
          </button>
        </div>
      </ui-dashboard-hero>

      @if (loading()) {
        <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
          @for (i of [1, 2, 3, 4, 5]; track i) {
            <div class="skeleton-card"></div>
          }
        </div>
        <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
          @for (i of [1, 2, 3]; track i) {
            <div class="skeleton-card"></div>
          }
        </div>
      } @else {
        @if (error()) {
          <div class="flex items-center justify-between bg-red-50 border border-red-200 rounded-xl px-4 py-3">
            <p class="text-sm text-red-700">{{ error() }}</p>
            <ui-button size="sm" variant="secondary" (clicked)="reload()" icon="refresh">Retry</ui-button>
          </div>
        }

        <!-- Invoice status KPIs -->
        <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
          <ui-kpi-tile
            label="Total Invoices"
            [value]="stats().totalInvoices"
            color="gray"
            (tileClick)="goTo('/accounts/invoices')">
            <ui-icon slot="icon" name="document" class="text-slate-500" />
          </ui-kpi-tile>
          <ui-kpi-tile
            label="Draft"
            [value]="stats().draftCount"
            color="amber"
            valueColor="amber"
            (tileClick)="goTo('/accounts/invoices', { status: 'DRAFT' })">
            <ui-icon slot="icon" name="clipboard" class="text-amber-600" />
          </ui-kpi-tile>
          <ui-kpi-tile
            label="Pending Payment"
            [value]="stats().pendingPaymentCount"
            color="amber"
            (tileClick)="goTo('/accounts/invoices', { paymentStatus: 'PENDING' })">
            <ui-icon slot="icon" name="clock" class="text-orange-600" />
          </ui-kpi-tile>
          <ui-kpi-tile
            label="Paid"
            [value]="stats().paidCount"
            color="green"
            valueColor="green"
            (tileClick)="goTo('/accounts/invoices', { paymentStatus: 'PAID' })">
            <ui-icon slot="icon" name="check-circle" class="text-green-600" />
          </ui-kpi-tile>
          <ui-kpi-tile
            label="Overdue"
            [value]="stats().overdueCount"
            color="red"
            valueColor="red"
            (tileClick)="goTo('/accounts/invoices', { overdue: 'true' })">
            <ui-icon slot="icon" name="exclamation-triangle" class="text-red-600" />
          </ui-kpi-tile>
        </div>

        <!-- Revenue Cards -->
        <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div class="bg-gradient-to-br from-[#0A1F44] to-[#15386E] rounded-2xl p-5 text-white shadow-sm border border-slate-200/10">
            <p class="text-xs font-semibold uppercase tracking-wider text-slate-300">Total Billed</p>
            <p class="text-3xl font-bold mt-1.5 tracking-tight">₹{{ formatNum(stats().totalBilled) }}</p>
            <p class="text-xs text-slate-300 mt-1">Issued tax invoices</p>
          </div>
          <div class="bg-gradient-to-br from-emerald-700 to-emerald-800 rounded-2xl p-5 text-white shadow-sm">
            <p class="text-xs font-semibold uppercase tracking-wider text-emerald-100">Total Received</p>
            <p class="text-3xl font-bold mt-1.5 tracking-tight">₹{{ formatNum(stats().totalReceived) }}</p>
            <p class="text-xs text-emerald-100 mt-1">
              {{ collectionRatePct() !== null ? collectionRatePct() + '% collection ratio' : 'No billed invoices yet' }}
            </p>
          </div>
          <div class="bg-gradient-to-br from-amber-700 to-orange-800 rounded-2xl p-5 text-white shadow-sm">
            <p class="text-xs font-semibold uppercase tracking-wider text-amber-100">Outstanding</p>
            <p class="text-3xl font-bold mt-1.5 tracking-tight">₹{{ formatNum(stats().totalOutstanding) }}</p>
            <p class="text-xs text-amber-100 mt-1">{{ stats().overdueCount }} overdue invoice(s)</p>
          </div>
        </div>

        <!-- Charts -->
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <ui-chart-card
            title="Invoices by Status"
            subtitle="Mutually exclusive lifecycle breakdown"
            type="doughnut"
            [labels]="['Draft', 'Pending (Current)', 'Overdue', 'Paid']"
            [datasets]="statusDatasets()"
            emptyMessage="No invoices yet" />
          <ui-chart-card
            title="Revenue Overview"
            subtitle="Billed vs received vs outstanding (₹)"
            type="bar"
            [showLegend]="false"
            [labels]="['Billed', 'Received', 'Outstanding']"
            [datasets]="revenueDatasets()"
            emptyMessage="No revenue recorded yet" />
        </div>

        <!-- Quick Links -->
        <div class="grid grid-cols-2 md:grid-cols-4 gap-4">
          @for (link of quickLinks; track link.route) {
            <a
              [routerLink]="link.route"
              class="bg-white rounded-xl border border-slate-200/80 p-4 hover:shadow-md hover:border-slate-300 transition flex items-center gap-3">
              <div class="w-10 h-10 rounded-lg flex items-center justify-center" [class]="link.bg">
                <ui-icon [name]="link.icon" [class]="link.fg" />
              </div>
              <div>
                <p class="text-sm font-semibold text-slate-800">{{ link.title }}</p>
                <p class="text-xs text-slate-500">{{ link.sub }}</p>
              </div>
            </a>
          }
        </div>
      }
    </div>
  `,
})
export class BillingDashboardComponent implements OnInit, OnDestroy {
  loading = signal(true);
  error = signal<string | null>(null);
  private loadSub?: Subscription;
  private loadSeq = 0;

  stats = signal<DashboardStats>({
    totalInvoices: 0,
    draftCount: 0,
    approvedCount: 0,
    pendingPaymentCount: 0,
    paidCount: 0,
    overdueCount: 0,
    totalBilled: 0,
    totalReceived: 0,
    totalOutstanding: 0,
  } as DashboardStats);

  collectionRatePct = computed<number | null>(() => {
    const billed = Number(this.stats().totalBilled || 0);
    if (billed <= 0) return null;
    const received = Number(this.stats().totalReceived || 0);
    return Math.max(0, Math.min(100, Math.round((received / billed) * 100)));
  });

  heroMetrics = computed<HeroMetric[]>(() => {
    const s = this.stats();
    return [
      { label: 'Billed', value: '₹' + this.formatCompact(s.totalBilled), tone: 'sky' },
      { label: 'Received', value: '₹' + this.formatCompact(s.totalReceived), tone: 'emerald' },
      { label: 'Outstanding', value: '₹' + this.formatCompact(s.totalOutstanding), tone: Number(s.totalOutstanding) > 0 ? 'amber' : 'default' },
      { label: 'Overdue', value: Number(s.overdueCount || 0), tone: Number(s.overdueCount || 0) > 0 ? 'red' : 'emerald' },
    ];
  });

  statusDatasets = computed<ChartCardDataset[]>(() => {
    const s = this.stats();
    const draft = Number(s.draftCount || 0);
    const overdue = Number(s.overdueCount || 0);
    const currentPending = Math.max(0, Number(s.pendingPaymentCount || 0) - overdue);
    const paid = Number(s.paidCount || 0);
    return [
      {
        data: [draft, currentPending, overdue, paid],
        backgroundColor: ['#f59e0b', '#f97316', '#ef4444', '#10b981'],
      },
    ];
  });

  revenueDatasets = computed<ChartCardDataset[]>(() => {
    const s = this.stats();
    return [
      {
        label: '₹',
        data: [
          Number(s.totalBilled || 0),
          Number(s.totalReceived || 0),
          Number(s.totalOutstanding || 0),
        ],
        backgroundColor: ['#2563eb', '#10b981', '#f97316'],
      },
    ];
  });

  quickLinks = [
    { route: '/accounts/clients', icon: 'users', bg: 'bg-purple-100', fg: 'text-purple-600', title: 'Billing Clients', sub: 'Manage clients' },
    { route: '/accounts/invoices', icon: 'document', bg: 'bg-brand-100', fg: 'text-brand-600', title: 'All Invoices', sub: 'View & manage' },
    { route: '/accounts/payments', icon: 'banknotes', bg: 'bg-green-100', fg: 'text-green-600', title: 'Payments', sub: 'Track receipts' },
    { route: '/accounts/settings', icon: 'cog', bg: 'bg-slate-100', fg: 'text-slate-600', title: 'Settings', sub: 'Company profile' },
  ] as const;

  constructor(
    private svc: AccountsBillingService,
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
    this.loadSub = this.svc.getDashboardStats().subscribe({
      next: (s) => {
        if (seq !== this.loadSeq) return;
        if (s) {
          this.stats.set({
            totalInvoices: Number(s.totalInvoices || 0),
            draftCount: Number(s.draftCount || 0),
            approvedCount: Number(s.approvedCount || 0),
            pendingPaymentCount: Number(s.pendingPaymentCount || 0),
            paidCount: Number(s.paidCount || 0),
            overdueCount: Number(s.overdueCount || 0),
            totalBilled: Number(s.totalBilled || 0),
            totalReceived: Number(s.totalReceived || 0),
            totalOutstanding: Number(s.totalOutstanding || 0),
          });
        }
        this.loading.set(false);
      },
      error: () => {
        if (seq !== this.loadSeq) return;
        this.error.set('Could not load billing stats — check your connection and retry.');
        this.loading.set(false);
      },
    });
  }

  goTo(route: string, queryParams?: Record<string, string>): void {
    this.router.navigate([route], queryParams ? { queryParams } : undefined);
  }

  formatNum(n: number | string | null | undefined): string {
    return (Number(n) || 0).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  private formatCompact(n: number | string | null | undefined): string {
    const value = Number(n) || 0;
    if (value >= 10000000) return `${(value / 10000000).toFixed(2)}Cr`;
    if (value >= 100000) return `${(value / 100000).toFixed(2)}L`;
    return value.toLocaleString('en-IN', { maximumFractionDigits: 0 });
  }
}
