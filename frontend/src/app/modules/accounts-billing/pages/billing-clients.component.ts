import { ChangeDetectorRef, Component, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AccountsBillingService } from '../services/accounts-billing.service';
import { BillingClient, BILLING_FREQUENCIES, INDIAN_STATES } from '../models/billing.models';
import {
  IconComponent,
  PageHeaderComponent,
  FilterBarComponent,
  DrawerComponent,
  EmptyStateComponent,
} from '../../../shared/ui';

@Component({
  selector: 'app-billing-clients',
  standalone: true,
  imports: [
    IconComponent,
    FormsModule,
    PageHeaderComponent,
    FilterBarComponent,
    DrawerComponent,
    EmptyStateComponent,
  ],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="p-6 space-y-5">
      <ui-page-header
        eyebrow="ACCOUNTS & BILLING"
        title="Billing Clients"
        subtitle="Manage client legal profiles, GSTIN tax settings, and default payment terms"
        [badge]="total ? total + ' clients' : ''"
        badgeTone="sky"
        [breadcrumbs]="[{ label: 'Dashboard', route: '/accounts/dashboard' }, { label: 'Billing Clients' }]">
        <button
          type="button"
          (click)="loadClients()"
          [disabled]="loading"
          class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 shadow-xs transition disabled:opacity-50">
          <ui-icon name="refresh" [size]="14" />
          <span>Refresh</span>
        </button>
        <button
          type="button"
          (click)="showForm = true; editClient = null; saveError = ''; resetForm()"
          class="inline-flex items-center gap-1.5 px-4 py-2 bg-brand-600 text-white rounded-xl hover:bg-brand-700 shadow-sm transition text-xs font-semibold"
          aria-label="Add Client">
          <ui-icon name="plus" [size]="15" />
          <span>Add Client</span>
        </button>
      </ui-page-header>

      @if (loadError) {
        <div role="alert" class="flex items-center justify-between gap-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{{ loadError }}</span>
          <button type="button" (click)="loadClients()" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-red-200 text-red-700 hover:bg-red-100 transition">
            Retry
          </button>
        </div>
      }

      <!-- Search & Filter Bar -->
      <ui-filter-bar
        ariaLabel="Billing client filters"
        [activeCount]="activeFilterCount"
        (cleared)="clearFilters()">
        <div class="flex-1 min-w-[14rem]">
          <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">Search</label>
          <input name="bc-search" [(ngModel)]="search" (keyup.enter)="onFiltersChanged()" placeholder="Search by legal name, code, GSTIN, or email..."
                 class="workspace-search w-full px-3 py-2 border border-slate-200 rounded-xl text-sm bg-slate-50/50 focus:bg-white focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none transition">
        </div>
        <div>
          <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">Status</label>
          <select name="bc-status-filter" [(ngModel)]="statusFilter" (change)="onFiltersChanged()"
                  class="px-3 py-2 border border-slate-200 rounded-xl text-sm bg-white focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none">
            <option value="">All Status</option>
            <option value="ACTIVE">Active</option>
            <option value="INACTIVE">Inactive</option>
          </select>
        </div>
      </ui-filter-bar>

      <!-- Table -->
      <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
        @if (loading) {
          <div role="status" class="p-6 space-y-3">
            @for (i of [1, 2, 3, 4, 5]; track i) {
              <div class="h-10 rounded-xl bg-slate-100 animate-pulse"></div>
            }
          </div>
        } @else {
          <div class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead class="bg-slate-50/90 text-slate-500 uppercase text-[11px] tracking-wider border-b border-slate-200/80">
                <tr>
                  <th class="px-4 py-3 text-left font-semibold">Code</th>
                  <th class="px-4 py-3 text-left font-semibold">Legal Name</th>
                  <th class="px-4 py-3 text-left font-semibold">Email</th>
                  <th class="px-4 py-3 text-left font-semibold">State</th>
                  <th class="px-4 py-3 text-left font-semibold">GSTIN</th>
                  <th class="px-4 py-3 text-center font-semibold">Status</th>
                  <th class="px-4 py-3 text-right font-semibold">Action</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                @for (c of clients; track c.id) {
                  <tr class="hover:bg-slate-50/80 transition-colors">
                    <td class="px-4 py-3 font-mono text-xs font-semibold text-slate-700">{{ c.billingCode }}</td>
                    <td class="px-4 py-3 font-medium text-slate-900">{{ c.legalName }}</td>
                    <td class="px-4 py-3 text-slate-600">{{ c.billingEmail }}</td>
                    <td class="px-4 py-3 text-slate-600">{{ c.stateName }}</td>
                    <td class="px-4 py-3 font-mono text-xs text-slate-600">{{ c.gstin || '—' }}</td>
                    <td class="px-4 py-3 text-center">
                      <span [class]="c.status === 'ACTIVE' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/80' : 'bg-red-50 text-red-700 border border-red-200/80'"
                            class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold">{{ c.status }}</span>
                    </td>
                    <td class="px-4 py-3 text-right">
                      <button type="button" (click)="onEdit(c)"
                              class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold text-brand-700 bg-brand-50 hover:bg-brand-100 transition"
                              aria-label="Edit">
                        <ui-icon name="pencil" [size]="13" />
                        <span>Edit</span>
                      </button>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
          @if (!loadError && !clients.length) {
            <ui-empty-state
              title="No billing clients found"
              description="Try adjusting your search or add a new billing client.">
              @if (activeFilterCount > 0) {
                <button slot="action" type="button" (click)="clearFilters()"
                        class="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 transition">
                  Clear filters
                </button>
              }
            </ui-empty-state>
          }
        }
      </div>

      <!-- Pagination -->
      @if (totalPages > 1) {
        <div class="flex items-center justify-between text-xs text-slate-600 bg-white rounded-xl border border-slate-200/80 px-4 py-3">
          <span>Page <strong>{{ page }}</strong> of <strong>{{ totalPages }}</strong> ({{ total }} records)</span>
          <div class="flex gap-2">
            <button type="button" (click)="page = page - 1; loadClients()" [disabled]="page <= 1"
                    class="standard-action px-3 py-1.5 border border-slate-200 rounded-lg font-semibold hover:bg-slate-50 disabled:opacity-40 transition">Prev</button>
            <button type="button" (click)="page = page + 1; loadClients()" [disabled]="page >= totalPages"
                    class="standard-action px-3 py-1.5 border border-slate-200 rounded-lg font-semibold hover:bg-slate-50 disabled:opacity-40 transition">Next</button>
          </div>
        </div>
      }

      <!-- Add/Edit Slide-Over Drawer -->
      <ui-drawer
        [isOpen]="showForm"
        eyebrow="CLIENT DIRECTORY"
        [title]="(editClient ? 'Edit' : 'Add') + ' Billing Client'"
        subtitle="Configure legal billing identity, tax identifiers, and default payment terms"
        size="lg"
        (closed)="showForm = false">
        <div class="space-y-4">
          @if (saveError) {
            <div class="bg-red-50 border border-red-200 text-red-700 text-sm p-3 rounded-xl">
              {{ saveError }}
            </div>
          }
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label class="block text-xs font-semibold text-slate-600 mb-1">Legal Name *</label>
              <input name="bc-legal-name" [(ngModel)]="form.legalName" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none">
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-600 mb-1">Trade Name</label>
              <input name="bc-trade-name" [(ngModel)]="form.tradeName" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none">
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-600 mb-1">Contact Person</label>
              <input name="bc-contact-person" [(ngModel)]="form.contactPerson" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none">
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-600 mb-1">Mobile</label>
              <input name="bc-mobile" [(ngModel)]="form.mobile" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none">
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-600 mb-1">Billing Email *</label>
              <input name="bc-billing-email" [(ngModel)]="form.billingEmail" type="email" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none">
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-600 mb-1">CC Email</label>
              <input name="bc-cc-email" [(ngModel)]="form.ccEmail" placeholder="a@x.com,b@y.com" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none">
            </div>
            <div class="sm:col-span-2">
              <label class="block text-xs font-semibold text-slate-600 mb-1">BCC Email</label>
              <input name="bc-bcc-email" [(ngModel)]="form.bccEmail" placeholder="a@x.com,b@y.com" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none">
              <p class="mt-1 text-[11px] text-slate-500">Hidden from the client. CC recipients are visible to each other.</p>
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-600 mb-1">GSTIN</label>
              <input name="bc-gstin" [(ngModel)]="form.gstin" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm font-mono focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none" maxlength="15">
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-600 mb-1">PAN</label>
              <input name="bc-pan" [(ngModel)]="form.pan" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm font-mono focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none" maxlength="10">
            </div>
            <div class="sm:col-span-2">
              <label class="block text-xs font-semibold text-slate-600 mb-1">State *</label>
              <select name="bc-state-code" [(ngModel)]="form.stateCode" (change)="onStateChange()" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm bg-white focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none">
                <option value="">Select State</option>
                @for (s of states; track s.code) {
                  <option [value]="s.code">{{ s.name }} ({{ s.code }})</option>
                }
              </select>
            </div>
            <div class="sm:col-span-2">
              <label class="block text-xs font-semibold text-slate-600 mb-1">Billing Address *</label>
              <textarea name="bc-billing-address" [(ngModel)]="form.billingAddress" rows="2" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none"></textarea>
            </div>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-slate-100">
            <div>
              <label class="block text-xs font-semibold text-slate-600 mb-1">Default GST Rate %</label>
              <input name="bc-gst-rate" [(ngModel)]="form.defaultGstRate" type="number" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none">
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-600 mb-1">Payment Terms (days)</label>
              <input name="bc-payment-terms" [(ngModel)]="form.paymentTermsDays" type="number" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none">
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-600 mb-1">Billing Frequency</label>
              <select name="bc-billing-frequency" [(ngModel)]="form.billingFrequency" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm bg-white focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none">
                @for (f of frequencies; track f.value) {
                  <option [value]="f.value">{{ f.label }}</option>
                }
              </select>
            </div>
          </div>
        </div>
        <div slot="footer" class="flex items-center gap-2.5">
          <button type="button" (click)="showForm = false" class="standard-action px-4 py-2 border border-slate-200 bg-white text-slate-700 rounded-xl text-xs font-semibold hover:bg-slate-50 transition">Cancel</button>
          <button type="button" (click)="onSave()" class="standard-action px-4 py-2 bg-brand-600 text-white rounded-xl text-xs font-semibold hover:bg-brand-700 shadow-sm transition disabled:opacity-50"
                  [disabled]="saving">{{ saving ? 'Saving...' : 'Save Client' }}</button>
        </div>
      </ui-drawer>
    </div>
  `,
})
export class BillingClientsComponent implements OnInit {
  clients: BillingClient[] = [];
  search = '';
  statusFilter = '';
  page = 1;
  loadError = '';
  loading = false;
  private loadGeneration = 0;
  total = 0;
  totalPages = 0;
  showForm = false;
  saving = false;
  saveError = '';
  editClient: BillingClient | null = null;

  states = INDIAN_STATES;
  frequencies = BILLING_FREQUENCIES;

  form: any = {};

  constructor(private svc: AccountsBillingService, private cdr: ChangeDetectorRef) {}

  ngOnInit(): void {
    this.loadClients();
  }

  get activeFilterCount(): number {
    return [this.search.trim(), this.statusFilter].filter(Boolean).length;
  }

  onFiltersChanged(): void {
    this.page = 1;
    this.loadClients();
  }

  clearFilters(): void {
    this.search = '';
    this.statusFilter = '';
    this.onFiltersChanged();
  }

  loadClients(): void {
    const generation = ++this.loadGeneration;
    this.loading = true;
    this.loadError = '';
    this.clients = [];
    const params: Record<string, string> = { page: String(this.page) };
    if (this.search) params['search'] = this.search;
    if (this.statusFilter) params['status'] = this.statusFilter;
    this.svc.getClients(params).subscribe({
      next: (r) => {
        if (generation !== this.loadGeneration) return;
        this.loading = false;
        this.cdr.markForCheck();
        this.clients = (r && r.data) || [];
        this.total = (r && r.total) || 0;
        this.totalPages = (r && r.totalPages) || 0;
      },
      error: () => { if (generation !== this.loadGeneration) return; this.loading = false; this.loadError = 'Unable to load clients. Please retry.'; this.clients = []; this.total = 0; this.totalPages = 0; this.cdr.markForCheck(); },
    });
  }

  resetForm(): void {
    this.form = {
      legalName: '', tradeName: '', billingEmail: '', contactPerson: '', mobile: '',
      ccEmail: '', bccEmail: '', gstin: '', pan: '', stateCode: '', stateName: '',
      defaultGstRate: 18, paymentTermsDays: 30, billingFrequency: 'MONTHLY',
      billingAddress: '',
    };
  }

  onEdit(c: BillingClient): void {
    this.editClient = c;
    this.form = {
      legalName: c.legalName,
      tradeName: c.tradeName,
      billingEmail: c.billingEmail,
      contactPerson: c.contactPerson,
      mobile: c.mobile,
      ccEmail: c.ccEmail,
      bccEmail: c.bccEmail,
      gstin: c.gstin,
      pan: c.pan,
      stateCode: c.stateCode,
      stateName: c.stateName,
      defaultGstRate: c.defaultGstRate,
      paymentTermsDays: c.paymentTermsDays,
      billingFrequency: c.billingFrequency,
      billingAddress: c.billingAddress,
      status: c.status,
      placeOfSupply: c.placeOfSupply,
    };
    this.showForm = true;
  }

  onStateChange(): void {
    const st = this.states.find((s) => s.code === this.form.stateCode);
    if (st) this.form.stateName = st.name;
  }

  onSave(): void {
    this.saveError = '';
    // Client-side required-field check (matches backend DTO @IsNotEmpty validators)
    const missing: string[] = [];
    if (!this.form.legalName) missing.push('Legal Name');
    if (!this.form.billingEmail) missing.push('Billing Email');
    if (!this.form.stateCode) missing.push('State');
    if (!this.form.billingAddress) missing.push('Billing Address');
    if (missing.length) {
      this.saveError = 'Please fill required field(s): ' + missing.join(', ');
      return;
    }
    this.saving = true;
    const obs = this.editClient
      ? this.svc.updateClient(this.editClient.id, this.form)
      : this.svc.createClient(this.form);
    obs.subscribe({
      next: () => {
        this.showForm = false;
        this.saving = false;
        this.loadClients();
      },
      error: (e) => {
        this.saving = false;
        const msg = e?.error?.message;
        this.saveError = Array.isArray(msg) ? msg.join(', ') : (msg || e?.message || 'Failed to save client');
        console.error('[billing] save client failed', e);
      },
    });
  }
}
