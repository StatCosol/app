import {
  Component,
  OnInit,
  OnDestroy,
  ChangeDetectorRef,
  ChangeDetectionStrategy,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Subject, Subscription } from 'rxjs';
import { finalize, takeUntil, timeout } from 'rxjs/operators';
import { PayrollApiService, PayrollClient } from './payroll-api.service';
import {
  PageHeaderComponent,
  FilterBarComponent,
  DataTableComponent,
  TableColumn,
  TableCellDirective,
  EmptyStateComponent,
  StatusBadgeComponent,
  IconComponent,
} from '../../shared/ui';

@Component({
  selector: 'app-payroll-clients',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    PageHeaderComponent,
    FilterBarComponent,
    DataTableComponent,
    TableCellDirective,
    EmptyStateComponent,
    StatusBadgeComponent,
    IconComponent,
  ],
  template: `
    <div class="page space-y-5">
      <ui-page-header
        eyebrow="PAYROLL WORKSPACE"
        [title]="selectionTitle"
        description="Choose an assigned client to continue. Your client access remains unchanged."
        [badge]="clients.length ? clients.length + ' assigned' : ''"
        badgeTone="sky"
        [breadcrumbs]="[{ label: 'Payroll Dashboard', route: '/payroll/dashboard' }, { label: 'Clients' }]">
        <button
          type="button"
          (click)="loadClients()"
          [disabled]="loading"
          class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 shadow-xs transition disabled:opacity-50">
          <ui-icon name="refresh" [size]="14" />
          <span>Refresh</span>
        </button>
      </ui-page-header>

      @if (!loading && clients.length > 0) {
        <ui-filter-bar
          ariaLabel="Filter assigned payroll clients"
          [activeCount]="searchTerm.trim() ? 1 : 0"
          (cleared)="searchTerm = ''">
          <div class="flex-1 min-w-[14rem]">
            <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">Search client</label>
            <input
              type="search"
              [(ngModel)]="searchTerm"
              placeholder="Filter by client name or code..."
              class="workspace-search w-full px-3 py-2 border border-slate-200 rounded-xl text-sm bg-slate-50/50 focus:bg-white focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none transition" />
          </div>
          <span slot="meta" class="text-xs font-medium text-slate-500">
            Showing {{ filteredClients.length }} of {{ clients.length }}
          </span>
        </ui-filter-bar>
      }

      @if (loading) {
        <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-6 space-y-3">
          @for (i of [1, 2, 3, 4, 5]; track i) {
            <div class="h-10 rounded-xl bg-slate-100 animate-pulse"></div>
          }
        </div>
      }

      @if (error && !loading) {
        <ui-empty-state title="Unable to Load Clients" [description]="error">
          <button slot="action" type="button" (click)="loadClients()"
                  class="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 transition">
            <ui-icon name="refresh" [size]="14" />
            <span>Retry</span>
          </button>
        </ui-empty-state>
      }

      @if (!loading && !error && clients.length === 0) {
        <ui-empty-state
          title="No Assigned Clients"
          description="No clients have been assigned to you yet."
        >
        </ui-empty-state>
      }

      @if (!loading && !error && clients.length > 0) {
        <ui-data-table
          [enableSearch]="false"
          [columns]="columns"
          [data]="filteredClients"
          [loading]="loading"
          [clickable]="true"
          (rowClick)="openClient($event)"
          emptyMessage="No matching assigned clients found."
        >
          <ng-template uiTableCell="name" let-row>
            <div class="font-semibold text-slate-900">{{ row.name }}</div>
            @if (row.clientCode) {
              <div class="text-xs font-mono text-slate-500 mt-0.5">{{ row.clientCode }}</div>
            }
          </ng-template>

          <ng-template uiTableCell="status" let-row>
            <ui-status-badge [status]="row.status || 'ACTIVE'"></ui-status-badge>
          </ng-template>
        </ui-data-table>
      }
    </div>
  `,
  styles: [
    `
      .page {
        max-width: 1280px;
        margin: 0 auto;
        padding: 1.5rem 1rem;
      }
    `,
  ],
})
export class PayrollClientsComponent implements OnInit, OnDestroy {
  get selectionTitle(): string {
    const labels: Record<string, string> = { 'rule-sets': 'Rule Sets', structures: 'Salary Structures', employees: 'Employees', runs: 'Payroll Runs', 'pf-esi': 'PF & ESI', queries: 'Payroll Queries', 'full-and-final': 'Full & Final Settlement', setup: 'Payroll Setup', registers: 'Registers & Reports' };
    const section = this.route.snapshot.queryParamMap.get('runId') ? 'runs' : this.route.snapshot.data['nextSection'];
    return section ? 'Choose client for ' + (labels[section] || 'Payroll') : 'Assigned Payroll Clients';
  }

  clients: PayrollClient[] = [];
  searchTerm = '';
  loading = false;
  error = '';
  private destroy$ = new Subject<void>();
  private loadSub?: Subscription;

  columns: TableColumn[] = [
    { key: 'name', header: 'Client', sortable: true },
    { key: 'status', header: 'Status', sortable: true, width: '150px', align: 'center' },
  ];

  constructor(
    private payrollApi: PayrollApiService,
    private cdr: ChangeDetectorRef,
    private router: Router,
    private route: ActivatedRoute,
  ) {}

  get filteredClients(): PayrollClient[] {
    const q = this.searchTerm.trim().toLowerCase();
    if (!q) return this.clients;
    return this.clients.filter(
      (c) =>
        (c.name || '').toLowerCase().includes(q) ||
        (c.clientCode || '').toLowerCase().includes(q),
    );
  }

  ngOnInit(): void {
    this.loadClients();
  }

  loadClients(): void {
    this.loadSub?.unsubscribe();
    this.loading = true;
    this.error = '';
    this.cdr.markForCheck();
    this.loadSub = this.payrollApi
      .getAssignedClients()
      .pipe(
        takeUntil(this.destroy$),
        timeout(10000),
        finalize(() => {
          this.loading = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (list) => {
          this.loading = false;
          this.clients = list || [];
          this.cdr.markForCheck();

          // If navigated with ?runId=..., auto-open the matching client
          const runId = this.route.snapshot.queryParamMap.get('runId');
          if (runId && this.clients.length >= 1) {
            const clientId = this.route.snapshot.queryParamMap.get('clientId');
            const client = this.clients.find((c) => c.id === clientId);
            if (client)
              this.openClient({ row: client, index: this.clients.indexOf(client) }, runId);
            else this.error = 'Choose the client that owns this payroll run.';
          }
        },
        error: (e) => {
          this.loading = false;
          this.error = `Unable to load clients. ${e?.error?.message || e?.message || ''}`;
          this.cdr.markForCheck();
        },
      });
  }

  openClient(event: { row: PayrollClient; index: number }, runId?: string): void {
    const client = event.row;
    const id = client.id || (client as any).clientId;
    if (id) {
      const extras: any = {};
      if (runId) {
        extras.queryParams = { runId };
      }
      this.router.navigate(
        [
          '/payroll/clients',
          id,
          runId ? 'runs' : this.route.snapshot.data['nextSection'] || 'runs',
        ],
        extras,
      );
    }
  }

  ngOnDestroy(): void {
    this.loadSub?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
  }
}
