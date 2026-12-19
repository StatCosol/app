
import { ChangeDetectorRef, Component, OnInit, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { ActivatedRoute, RouterModule } from '@angular/router';
import { Subject, Subscription } from 'rxjs';
import { finalize, takeUntil, timeout } from 'rxjs/operators';
import {
  PageHeaderComponent,
  ClientContextStripComponent,
  IconComponent,
} from '../../../shared/ui';
import { CrmService } from '../../../core/crm.service';
import { ClientContextService } from '../../../core/client-context.service';

interface ClientTab {
  label: string;
  route: string;
  icon: string;
}

@Component({
  standalone: true,
  selector: 'app-crm-client-overview',
  imports: [RouterModule, PageHeaderComponent, ClientContextStripComponent, IconComponent],
  styles: [`
    .tab-nav { scrollbar-width: none; -ms-overflow-style: none; }
    .tab-nav::-webkit-scrollbar { display: none; }
  `],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <main class="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-5">
      <ui-page-header
        eyebrow="CLIENT WORKSPACE"
        [title]="clientName || 'Client Workspace'"
        description="Manage branches, contractors, compliance, documents, and payroll for this client"
        [badge]="clientStatus || ''"
        [badgeTone]="clientStatus === 'ACTIVE' ? 'emerald' : 'default'"
        [breadcrumbs]="[{ label: 'CRM Dashboard', route: '/crm/dashboard' }, { label: 'My Clients', route: '/crm/clients' }, { label: clientName || 'Workspace' }]">
        <ui-client-context-strip [inline]="true"></ui-client-context-strip>
      </ui-page-header>

      @if (loading) {
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          @for (i of [1, 2, 3, 4, 5, 6]; track i) {
            <div class="h-32 rounded-2xl bg-slate-100 animate-pulse"></div>
          }
        </div>
      }

      @if (!loading && loadError) {
        <div role="alert" class="bg-white rounded-2xl border border-red-200 p-6 flex items-center justify-between gap-4">
          <span class="text-sm font-medium text-red-700">{{ loadError }}</span>
          <button type="button" (click)="loadClient()"
                  class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 transition">
            <ui-icon name="refresh" [size]="14" />
            <span>Retry</span>
          </button>
        </div>
      }

      @if (!loading && accessDenied) {
        <div role="alert" class="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm">
          Access denied for this client.
        </div>
      }

      @if (!loading && !accessDenied && !loadError) {
        @if (clientCode || clientIndustry || clientState || clientContact) {
          <div class="bg-white rounded-2xl border border-slate-200/80 shadow-xs px-5 py-3.5 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-slate-600">
            @if (clientCode) {
              <span><strong class="text-slate-400 uppercase tracking-wider mr-1.5">Code</strong> <span class="font-mono font-semibold text-slate-800">{{ clientCode }}</span></span>
            }
            @if (clientIndustry) {
              <span><strong class="text-slate-400 uppercase tracking-wider mr-1.5">Industry</strong> {{ clientIndustry }}</span>
            }
            @if (clientState) {
              <span><strong class="text-slate-400 uppercase tracking-wider mr-1.5">State</strong> {{ clientState }}</span>
            }
            @if (clientContact) {
              <span><strong class="text-slate-400 uppercase tracking-wider mr-1.5">Contact</strong> {{ clientContact }}@if (clientEmail) { · {{ clientEmail }} }</span>
            }
          </div>
        }

        <!-- Tab Navigation -->
        <nav class="tab-nav flex gap-1.5 bg-slate-100/90 border border-slate-200/80 rounded-2xl p-1.5 overflow-x-auto">
          @for (tab of tabs; track tab.route) {
            <a
              [routerLink]="['/crm/clients', clientId, tab.route]"
              routerLinkActive="bg-white text-brand-700 shadow-xs"
              [routerLinkActiveOptions]="{ exact: true }"
              class="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-600
                     hover:text-slate-900 hover:bg-white/60 transition-colors whitespace-nowrap">
              <span>{{ tab.icon }}</span>
              <span>{{ tab.label }}</span>
            </a>
          }
        </nav>

        <!-- Quick Actions Grid -->
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          @for (tab of tabs; track tab.route) {
            <a
              [routerLink]="['/crm/clients', clientId, tab.route]"
              class="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs hover:shadow-md hover:border-brand-300
                     transition-all group cursor-pointer flex flex-col justify-between">
              <div>
                <div class="flex items-center justify-between mb-3">
                  <span class="w-10 h-10 rounded-xl bg-slate-50 border border-slate-200/70 flex items-center justify-center text-xl">{{ tab.icon }}</span>
                  <ui-icon name="chevron-right" [size]="16" class="text-slate-300 group-hover:text-brand-600 group-hover:translate-x-0.5 transition-all" />
                </div>
                <h4 class="text-base font-bold text-slate-900 group-hover:text-brand-700 transition-colors">{{ tab.label }}</h4>
                <p class="text-xs text-slate-500 mt-1 leading-relaxed">{{ tab.description }}</p>
              </div>
            </a>
          }
        </div>
      }
    </main>
  `,
})
export class CrmClientOverviewComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();
  private loadSub?: Subscription;
  clientId = '';
  clientName = '';
  clientCode = '';
  clientStatus = '';
  clientIndustry = '';
  clientState = '';
  clientContact = '';
  clientEmail = '';
  clientMobile = '';
  loading = true;
  accessDenied = false;
  loadError = '';

  tabs: (ClientTab & { description: string })[] = [
    { label: 'Branches', route: 'branches', icon: '🏢', description: 'Manage branch offices and locations' },
    { label: 'Contractors', route: 'contractors', icon: '👷', description: 'View and manage linked contractors' },
    { label: 'CLRA', route: 'clra', icon: '⚖️', description: 'PE establishments, CLRA contractors and assignments' },
    { label: 'Submission Review', route: 'compliance-tracker', icon: '✅', description: 'Review contractor documents, monthly submissions and compliance tasks' },
    { label: 'Registrations', route: 'registrations', icon: '📋', description: 'Manage branch registrations & licences' },
    { label: 'Unit Documents', route: 'unit-documents', icon: '📂', description: 'Registrations, licences, renewals and reports shared with branch and client users' },
    { label: 'Safety', route: 'safety', icon: '🛡️', description: 'View factory/establishment safety documents' },
    { label: 'Payroll', route: 'payroll-status', icon: '💰', description: 'Monitor payroll processing status' },
  ];

  constructor(
    private readonly route: ActivatedRoute,
    private readonly crmService: CrmService,
    private readonly clientCtx: ClientContextService,
    private readonly cdr: ChangeDetectorRef,
  ) {}

  ngOnInit(): void {
    this.route.paramMap.pipe(takeUntil(this.destroy$)).subscribe((params) => {
      this.clientId = params.get('clientId') ?? '';
      this.loadClient();
    });
  }

  loadClient() {
    if (!this.clientId) return;
    this.loadSub?.unsubscribe();
    this.loading = true;
    this.accessDenied = false;
    this.loadError = '';

    this.loadSub = this.crmService.getAssignedClientsCached().pipe(
      takeUntil(this.destroy$),
      timeout(10000),
      finalize(() => { this.loading = false; this.cdr.markForCheck(); }),
    ).subscribe({
      next: (clients) => {
        this.loading = false;
        const match = (clients || []).find(
          (c: any) => c?.id === this.clientId || c?.clientId === this.clientId,
        );
        if (match) {
          this.clientName = match.clientName || match.name || '';
          this.clientCode = match.clientCode || '';
          this.clientStatus = match.status || '';
          this.clientIndustry = match.industry || '';
          this.clientState = match.state || '';
          this.clientContact = match.primaryContactName || '';
          this.clientEmail = match.primaryContactEmail || '';
          this.clientMobile = match.primaryContactMobile || '';
          this.clientCtx.set({ id: this.clientId, clientName: this.clientName, clientCode: this.clientCode });
        } else {
          this.accessDenied = true;
        }
        this.cdr.markForCheck();
      },
      error: () => {
        this.loading = false;
        this.loadError = 'Could not load client workspace details. Please retry.';
        this.cdr.markForCheck();
      },
    });
  }

  ngOnDestroy(): void {
    this.loadSub?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
  }
}
