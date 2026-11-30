import { ChangeDetectorRef, Component, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { IconComponent } from '../../../shared/ui/icon/icon.component';

import { FormsModule } from '@angular/forms';
import { AccountsBillingService } from '../services/accounts-billing.service';
import { BillingClient, BILLING_FREQUENCIES, INDIAN_STATES } from '../models/billing.models';

@Component({
  selector: 'app-billing-clients',
  standalone: true,
  imports: [IconComponent, FormsModule],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    @if (loadError) { <div role="alert" class="p-4 text-red-700">{{ loadError }} <button (click)="loadClients()">Retry</button></div> }
    @if (loading) { <div role="status" class="p-4">Loading…</div> }
    <div class="p-6 space-y-6">
      <div class="flex items-center justify-between">
        <h1 class="text-2xl font-bold text-slate-800">Billing Clients</h1>
        <button (click)="showForm = true; editClient = null; saveError = ''; resetForm()"
                class="compact-action px-4 py-2 bg-brand-600 text-white rounded-lg hover:bg-brand-700 transition text-sm font-medium" title="Add Client" aria-label="Add Client" data-action-label="Add Client" data-action-icon="plus"><ui-icon name="plus" [size]="20" /></button>
      </div>

      <!-- Search -->
      <div class="flex gap-3">
        <input name="bc-search" [(ngModel)]="search" (keyup.enter)="loadClients()" placeholder="Search clients..."
               class="workspace-search flex-1 px-3 py-2 border rounded-lg text-sm focus:ring-2 focus:ring-brand-500 outline-none">
        <select name="bc-status-filter" [(ngModel)]="statusFilter" (change)="loadClients()"
                class="px-3 py-2 border rounded-lg text-sm">
          <option value="">All Status</option>
          <option value="ACTIVE">Active</option>
          <option value="INACTIVE">Inactive</option>
        </select>
      </div>

      <!-- Table -->
      <div class="bg-white rounded-xl border shadow-sm overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="bg-slate-50 text-slate-500 uppercase text-xs">
            <tr>
              <th class="px-4 py-3 text-left">Code</th>
              <th class="px-4 py-3 text-left">Legal Name</th>
              <th class="px-4 py-3 text-left">Email</th>
              <th class="px-4 py-3 text-left">State</th>
              <th class="px-4 py-3 text-left">GSTIN</th>
              <th class="px-4 py-3 text-center">Status</th>
              <th class="px-4 py-3 text-center">Actions</th>
            </tr>
          </thead>
          <tbody class="divide-y">
            @for (c of clients; track c) {
<tr class="hover:bg-slate-50">
              <td class="px-4 py-3 font-mono text-xs">{{ c.billingCode }}</td>
              <td class="px-4 py-3 font-medium">{{ c.legalName }}</td>
              <td class="px-4 py-3">{{ c.billingEmail }}</td>
              <td class="px-4 py-3">{{ c.stateName }}</td>
              <td class="px-4 py-3 font-mono text-xs">{{ c.gstin || '—' }}</td>
              <td class="px-4 py-3 text-center">
                <span [class]="c.status === 'ACTIVE' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'"
                      class="px-2 py-0.5 rounded-full text-xs font-medium">{{ c.status }}</span>
              </td>
              <td class="px-4 py-3 text-center">
                <button (click)="onEdit(c)" class="compact-action text-brand-600 hover:underline text-xs mr-2" title="Edit" aria-label="Edit" data-action-label="Edit" data-action-icon="pencil"><ui-icon name="pencil" [size]="20" /></button>
              </td>
            </tr>
}
            @if (!loading && !loadError && !clients.length) {
<tr>
              <td colspan="7" class="px-4 py-8 text-center text-slate-400">No billing clients found</td>
            </tr>
}
          </tbody>
        </table>
      </div>

      <!-- Pagination -->
      @if (totalPages > 1) {
<div class="flex items-center justify-between text-sm text-slate-500">
        <span>Page {{ page }} of {{ totalPages }} ({{ total }} records)</span>
        <div class="flex gap-2">
          <button (click)="page = page - 1; loadClients()" [disabled]="page <= 1"
                  class="standard-action px-3 py-1 border rounded disabled:opacity-50">Prev</button>
          <button (click)="page = page + 1; loadClients()" [disabled]="page >= totalPages"
                  class="standard-action px-3 py-1 border rounded disabled:opacity-50">Next</button>
        </div>
      </div>
}

      <!-- Add/Edit Modal -->
      @if (showForm) {
<div class="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
        <div class="bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto">
          <div class="p-6 border-b flex items-center justify-between">
            <h2 class="text-lg font-bold">{{ editClient ? 'Edit' : 'Add' }} Billing Client</h2>
            <button (click)="showForm = false" class="compact-action text-slate-400 hover:text-slate-600" type="button" title="Close" aria-label="Close" data-action-label="Close" data-action-icon="x-mark"><ui-icon name="x-mark" [size]="20" /></button>
          </div>
          <div class="p-6 space-y-4">
            @if (saveError) {
<div class="bg-red-50 border border-red-200 text-red-700 text-sm p-3 rounded-lg">
              {{ saveError }}
            </div>
}
            <div class="grid grid-cols-2 gap-4">
              <div>
                <label class="block text-xs font-medium text-slate-600 mb-1">Legal Name *</label>
                <input name="bc-legal-name" [(ngModel)]="form.legalName" class="w-full px-3 py-2 border rounded-lg text-sm">
              </div>
              <div>
                <label class="block text-xs font-medium text-slate-600 mb-1">Trade Name</label>
                <input name="bc-trade-name" [(ngModel)]="form.tradeName" class="w-full px-3 py-2 border rounded-lg text-sm">
              </div>
              <div>
                <label class="block text-xs font-medium text-slate-600 mb-1">Contact Person</label>
                <input name="bc-contact-person" [(ngModel)]="form.contactPerson" class="w-full px-3 py-2 border rounded-lg text-sm">
              </div>
              <div>
                <label class="block text-xs font-medium text-slate-600 mb-1">Mobile</label>
                <input name="bc-mobile" [(ngModel)]="form.mobile" class="w-full px-3 py-2 border rounded-lg text-sm">
              </div>
              <div>
                <label class="block text-xs font-medium text-slate-600 mb-1">Billing Email *</label>
                <input name="bc-billing-email" [(ngModel)]="form.billingEmail" type="email" class="w-full px-3 py-2 border rounded-lg text-sm">
              </div>
              <div>
                <label class="block text-xs font-medium text-slate-600 mb-1">CC Email</label>
                <input name="bc-cc-email" [(ngModel)]="form.ccEmail" placeholder="a@x.com,b@y.com" class="w-full px-3 py-2 border rounded-lg text-sm">
              </div>
              <div class="col-span-2">
                <label class="block text-xs font-medium text-slate-600 mb-1">BCC Email</label>
                <input name="bc-bcc-email" [(ngModel)]="form.bccEmail" placeholder="a@x.com,b@y.com" class="w-full px-3 py-2 border rounded-lg text-sm">
                <p class="mt-1 text-[11px] text-slate-500">Hidden from the client. CC recipients are visible to each other.</p>
              </div>
              <div>
                <label class="block text-xs font-medium text-slate-600 mb-1">GSTIN</label>
                <input name="bc-gstin" [(ngModel)]="form.gstin" class="w-full px-3 py-2 border rounded-lg text-sm" maxlength="15">
              </div>
              <div>
                <label class="block text-xs font-medium text-slate-600 mb-1">PAN</label>
                <input name="bc-pan" [(ngModel)]="form.pan" class="w-full px-3 py-2 border rounded-lg text-sm" maxlength="10">
              </div>
              <div class="col-span-2">
                <label class="block text-xs font-medium text-slate-600 mb-1">State *</label>
                <select name="bc-state-code" [(ngModel)]="form.stateCode" (change)="onStateChange()" class="w-full px-3 py-2 border rounded-lg text-sm">
                  <option value="">Select State</option>
                  @for (s of states; track s) {
<option [value]="s.code">{{ s.name }} ({{ s.code }})</option>
}
                </select>
              </div>
              <div class="col-span-2">
                <label class="block text-xs font-medium text-slate-600 mb-1">Billing Address *</label>
                <textarea name="bc-billing-address" [(ngModel)]="form.billingAddress" rows="2" class="w-full px-3 py-2 border rounded-lg text-sm"></textarea>
              </div>
            </div>
            <div class="grid grid-cols-3 gap-4">
              <div>
                <label class="block text-xs font-medium text-slate-600 mb-1">Default GST Rate %</label>
                <input name="bc-gst-rate" [(ngModel)]="form.defaultGstRate" type="number" class="w-full px-3 py-2 border rounded-lg text-sm">
              </div>
              <div>
                <label class="block text-xs font-medium text-slate-600 mb-1">Payment Terms (days)</label>
                <input name="bc-payment-terms" [(ngModel)]="form.paymentTermsDays" type="number" class="w-full px-3 py-2 border rounded-lg text-sm">
              </div>
              <div>
                <label class="block text-xs font-medium text-slate-600 mb-1">Billing Frequency</label>
                <select name="bc-billing-frequency" [(ngModel)]="form.billingFrequency" class="w-full px-3 py-2 border rounded-lg text-sm">
                  @for (f of frequencies; track f) {
<option [value]="f.value">{{ f.label }}</option>
}
                </select>
              </div>
            </div>
          </div>
          <div class="sticky bottom-0 bg-white p-6 border-t flex justify-end gap-3">
            <button (click)="showForm = false" class="standard-action px-4 py-2 border rounded-lg text-sm">Cancel</button>
            <button (click)="onSave()" class="standard-action px-4 py-2 bg-brand-600 text-white rounded-lg text-sm hover:bg-brand-700"
                    [disabled]="saving">{{ saving ? 'Saving...' : 'Save' }}</button>
          </div>
        </div>
      </div>
}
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
