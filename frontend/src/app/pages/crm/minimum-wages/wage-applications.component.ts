import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { forkJoin, Subject, takeUntil } from 'rxjs';
import { CrmMinimumWagesService } from '../../../core/crm-minimum-wages.service';
import { ActionButtonComponent } from '../../../shared/ui';

@Component({
  standalone: true,
  selector: 'app-wage-applications',
  imports: [CommonModule, FormsModule, ActionButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [':host{display:block;min-width:0} label,select{min-width:0;max-width:100%}'],
  template: `
    <section class="card p-4 mb-5">
      <h2 class="text-lg font-semibold">Apply published wages</h2>
      <p class="text-sm text-gray-600 mb-4">Choose an Admin-published rate for your assigned client or branch.
        It applies only to matching state, skill, schedule, zone and occupation from the selected date. Existing payroll and balances are not recalculated.</p>
      @if (error) { <p role="alert" class="text-red-700 mb-3">{{ error }}</p>
        <ui-button variant="secondary" (clicked)="reload()" [disabled]="busy">Retry</ui-button> }
      @if (message) { <p role="status" class="text-green-800 mb-3">{{ message }}</p> }
      <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        <label>Client
          <select class="w-full rounded-lg border-gray-300" aria-label="Wage client" [(ngModel)]="clientId"
            (ngModelChange)="changeClient()" [disabled]="busy || loading">
            <option value="">Select assigned client</option>
            @for (client of clients; track client.id) { <option [value]="client.id">{{ client.clientName }}</option> }
          </select>
        </label>
        <label>Branch
          <select class="w-full rounded-lg border-gray-300" aria-label="Wage branch" [(ngModel)]="branchId"
            [disabled]="busy || loading || !clientId" (ngModelChange)="publicationId = ''; message = ''">
            <option value="">All matching branches of this client</option>
            @for (branch of branches; track branch.id) { <option [value]="branch.id">{{ branch.branchName }} · {{ branch.stateCode || 'State missing' }}</option> }
          </select>
        </label>
        <label>Published rate
          <select class="w-full rounded-lg border-gray-300" aria-label="Published wage" [(ngModel)]="publicationId"
            [disabled]="busy || loading || !clientId">
            <option value="">Select published rate</option>
            @for (rate of availableRates; track rate.id) {
              <option [value]="rate.id">{{ rate.snapshot.state_code }} · {{ rate.snapshot.skill_category }} · {{ rate.snapshot.scheduled_employment || 'Default schedule' }} · {{ rate.snapshot.zone || 'Zone unverified' }} · {{ rate.snapshot.occupation || 'Occupation unverified' }} · ₹{{ rate.snapshot.monthly_wage }} · from {{ rate.snapshot.effective_from }}</option>
            }
          </select>
        </label>
        <label>Apply from
          <input class="w-full rounded-lg border-gray-300" type="date" aria-label="Apply wage from" [(ngModel)]="effectiveFrom" [disabled]="busy" />
        </label>
        <label class="md:col-span-2">Reason / applicability
          <textarea class="w-full rounded-lg border-gray-300" aria-label="Wage application reason" [(ngModel)]="reason" rows="2" maxlength="1000" [disabled]="busy"
            placeholder="Record the applicable notification and work classification"></textarea>
        </label>
      </div>
      @if (selectedRate) {
        <p class="text-sm mt-3 break-words"><strong>{{ selectedRate.snapshot.state_code }} · {{ selectedRate.snapshot.skill_category }} · {{ selectedRate.snapshot.scheduled_employment || 'Default schedule' }}</strong> · Monthly ₹{{ selectedRate.snapshot.monthly_wage | number:'1.2-2' }} · Effective from {{ selectedRate.snapshot.effective_from }}</p>
        <p class="text-sm mt-3 break-words">Source: {{ selectedRate.snapshot.source }} · Zone: {{ selectedRate.snapshot.zone }} · Occupation: {{ selectedRate.snapshot.occupation }} · Basis: {{ selectedRate.snapshot.rate_type }} · Valid through {{ selectedRate.snapshot.effective_to || 'Until revised' }}</p>
      }
      @if (selectedRate && (selectedRate.snapshot.zone !== 'ALL' || selectedRate.snapshot.occupation !== 'ALL')) { <p class="text-sm mt-3">This rate requires an explicit matching zone and occupation. Payroll without that classification will not use it automatically.</p> }
      @if (clientId && !loading && !error && !availableRates.length) { <p class="text-sm mt-3">No fully classified published rates match this branch state. Ask Admin to verify and publish the applicable rate.</p> }
      <div class="mt-4">
        <ui-button variant="primary" (clicked)="apply()" [disabled]="busy || loading || !!error || !clientId || !publicationId || !effectiveFrom || reason.trim().length < 8">
          {{ busy ? 'Applying…' : 'Apply published rate' }}
        </ui-button>
      </div>
      <h3 class="font-semibold mt-5 mb-2">Application history</h3>
      @if (loading) { <p>Loading assigned scope…</p> }
      @else if (clientId && !history.length && !error) { <p class="text-sm text-gray-600">No published rates have been applied to this client.</p> }
      <div class="overflow-x-auto">
        @for (item of history; track item.id) {
          <div class="border-t py-3 text-sm break-words">
            <strong>{{ item.branch_name || 'All matching branches' }}</strong> · {{ item.snapshot.state_code }} · {{ item.snapshot.skill_category }} · {{ item.snapshot.scheduled_employment || 'Default schedule' }}
            · ₹{{ item.snapshot.monthly_wage }} · {{ item.snapshot.zone || 'Legacy zone unverified' }} · {{ item.snapshot.occupation || 'Legacy occupation unverified' }} · Applies from {{ item.effective_from | date:'dd MMM yyyy' }}
            <p>{{ item.reason }}</p>
          </div>
        }
      </div>
    </section>
  `,
})
export class WageApplicationsComponent implements OnInit, OnDestroy {
  private readonly destroyed = new Subject<void>();
  private generation = 0;
  clients: {id: string; clientName: string}[] = [];
  branches: {id: string; branchName: string; stateCode?: string}[] = [];
  publications: any[] = [];
  history: any[] = [];
  clientId = ''; branchId = ''; publicationId = ''; effectiveFrom = ''; reason = '';
  loading = false; busy = false; error = ''; message = '';
  constructor(private api: CrmMinimumWagesService, private cdr: ChangeDetectorRef) {}
  get availableRates() {
    const states = this.branches.filter(b => !this.branchId || b.id === this.branchId).map(b => b.stateCode?.toUpperCase());
    return this.publications.filter(p => p.snapshot.rate_type === 'TOTAL' && p.snapshot.zone?.trim() && p.snapshot.occupation?.trim() && states.includes(p.snapshot.state_code?.toUpperCase()));
  }
  get selectedRate() { return this.availableRates.find(p => p.id === this.publicationId); }
  ngOnInit() { this.reload(); }
  ngOnDestroy() { this.generation++; this.destroyed.next(); this.destroyed.complete(); }
  reload() {
    if (this.busy) return;
    const version = ++this.generation;
    this.loading = true; this.error = ''; this.publications = [];
    forkJoin({clients: this.api.clients(), publications: this.api.publications()}).pipe(takeUntil(this.destroyed)).subscribe({
      next: result => {
        if (version !== this.generation) return;
        this.clients = result.clients; this.publications = result.publications; this.loading = false;
        if (!this.clients.some(c => c.id === this.clientId)) this.clientId = '';
        this.changeClient();
      },
      error: () => { if (version === this.generation) { this.loading = false; this.error = 'Could not load assigned clients and published wages. Retry.'; this.cdr.markForCheck(); } },
    });
  }
  changeClient() {
    const version = ++this.generation;
    this.branchId = ''; this.publicationId = ''; this.branches = []; this.history = []; this.reason = '';
    this.error = ''; this.message = ''; this.loading = !!this.clientId;
    if (!this.clientId) { this.cdr.markForCheck(); return; }
    forkJoin({branches: this.api.branches(this.clientId), history: this.api.applications(this.clientId)}).pipe(takeUntil(this.destroyed)).subscribe({
      next: result => { if (version === this.generation) { this.branches = result.branches; this.history = result.history; this.loading = false; this.cdr.markForCheck(); } },
      error: () => { if (version === this.generation) { this.loading = false; this.error = 'Could not load this client’s branches and wage history. Retry.'; this.cdr.markForCheck(); } },
    });
  }
  apply() {
    if (this.busy || this.loading || this.error || !this.clientId || !this.selectedRate || !this.effectiveFrom || this.reason.trim().length < 8) return;
    const version = this.generation;
    this.busy = true; this.message = '';
    this.api.applyPublication({clientId: this.clientId, branchId: this.branchId || undefined, publicationId: this.publicationId, effectiveFrom: this.effectiveFrom, reason: this.reason.trim()})
      .pipe(takeUntil(this.destroyed)).subscribe({
        next: () => {
          this.busy = false;
          if (version !== this.generation) return;
          this.message = 'Published rate applied. Existing payroll and balances were not recalculated.';
          this.api.applications(this.clientId).pipe(takeUntil(this.destroyed)).subscribe({
            next: rows => { if (version === this.generation) { this.history = rows; this.cdr.markForCheck(); } },
            error: () => { if (version === this.generation) { this.error = 'Rate applied, but history could not refresh. Retry to verify it.'; this.cdr.markForCheck(); } },
          });
          this.cdr.markForCheck();
        },
        error: err => { this.busy = false; if (version === this.generation) { this.error = err?.error?.message || 'Could not apply this published rate.'; this.cdr.markForCheck(); } },
      });
  }
}
