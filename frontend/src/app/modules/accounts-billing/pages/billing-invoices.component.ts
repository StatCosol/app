import { ChangeDetectorRef, Component, OnInit, Optional, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterModule } from '@angular/router';
import { AccountsBillingService } from '../services/accounts-billing.service';
import { Invoice, INVOICE_STATUSES, INVOICE_TYPES } from '../models/billing.models';
import {
  IconComponent,
  PageHeaderComponent,
  FilterBarComponent,
  EmptyStateComponent,
} from '../../../shared/ui';

@Component({
  selector: 'app-billing-invoices',
  styles: ['tr.proforma-converted > td { background-color: #ecfdf5; } tr.proforma-converted:hover > td { background-color: #d1fae5; }'],
  standalone: true,
  imports: [IconComponent, FormsModule, RouterModule, PageHeaderComponent, FilterBarComponent, EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="p-6 space-y-5">
      <ui-page-header
        eyebrow="ACCOUNTS & BILLING"
        title="Invoices"
        subtitle="Manage proformas, GST tax invoices, payment status, and linked conversions"
        [badge]="total ? total + ' records' : ''"
        badgeTone="sky"
        [breadcrumbs]="[{ label: 'Dashboard', route: '/accounts/dashboard' }, { label: 'Invoices' }]">
        <button
          type="button"
          (click)="load()"
          [disabled]="loading"
          class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 shadow-xs transition disabled:opacity-50">
          <ui-icon name="refresh" [size]="14" />
          <span>Refresh</span>
        </button>
        <a routerLink="/accounts/invoices/new"
           class="inline-flex items-center gap-1.5 px-4 py-2 bg-brand-600 text-white rounded-xl hover:bg-brand-700 shadow-sm transition text-xs font-semibold"
           aria-label="New Invoice">
          <ui-icon name="plus" [size]="15" />
          <span>New Invoice</span>
        </a>
      </ui-page-header>

      @if (loadError) {
        <div role="alert" class="flex items-center justify-between gap-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{{ loadError }}</span>
          <button type="button" (click)="load()" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-red-200 text-red-700 hover:bg-red-100 transition">
            Retry
          </button>
        </div>
      }

      <!-- Filters -->
      <ui-filter-bar
        ariaLabel="Invoice filters"
        [activeCount]="activeFilterCount"
        (cleared)="clearAllFilters()">
        <div class="flex-1 min-w-[14rem]">
          <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">Search</label>
          <input [(ngModel)]="search" (keyup.enter)="filtersChanged()" aria-label="Search invoices" placeholder="Invoice #, proforma #, or client..."
                 class="workspace-search w-full px-3 py-2 border border-slate-200 rounded-xl text-sm bg-slate-50/50 focus:bg-white focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none transition">
        </div>
        <div>
          <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">Type</label>
          <select aria-label="Invoice type" [(ngModel)]="typeFilter" (change)="invoiceTypeChanged()" class="px-3 py-2 border border-slate-200 rounded-xl text-sm bg-white focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none">
            <option value="">All Invoice Types</option>
            @for (type of invoiceTypes; track type.value) { <option [value]="type.value">{{ type.label }}</option> }
          </select>
        </div>
        <div>
          <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">Proforma Link</label>
          <select aria-label="Proforma conversion status" [(ngModel)]="conversionFilter" (change)="conversionChanged()" class="px-3 py-2 border border-slate-200 rounded-xl text-sm bg-white focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none">
            <option value="">All Conversion Statuses</option>
            <option value="CONVERTED">Tax Invoice Created</option>
            <option value="PENDING">Tax Invoice Not Created</option>
            <option value="CANCELLED">Tax Invoice Cancelled</option>
          </select>
        </div>
        <div>
          <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">Status</label>
          <select aria-label="Invoice status" [(ngModel)]="statusFilter" (change)="filtersChanged()" class="px-3 py-2 border border-slate-200 rounded-xl text-sm bg-white focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none">
            <option value="">All Status</option>
            @for (s of statuses; track s) {
              <option [value]="s">{{ s }}</option>
            }
          </select>
        </div>
        <div>
          <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">Payment</label>
          <select aria-label="Payment status" [disabled]="typeFilter === 'PROFORMA'" [(ngModel)]="paymentFilter" (change)="filtersChanged()" class="px-3 py-2 border border-slate-200 rounded-xl text-sm bg-white disabled:bg-slate-100 disabled:text-slate-400 focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none">
            <option value="">All Payments</option>
            <option value="PENDING">Pending (Unpaid / Partial)</option>
            <option value="UNPAID">Unpaid</option>
            <option value="PARTIALLY_PAID">Partial</option>
            <option value="PAID">Paid</option>
          </select>
        </div>
        <div>
          <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">From</label>
          <input [(ngModel)]="fromDate" (change)="filtersChanged()" type="date" aria-label="From date" class="px-3 py-2 border border-slate-200 rounded-xl text-sm bg-white focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none">
        </div>
        <div>
          <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1">To</label>
          <input [(ngModel)]="toDate" (change)="filtersChanged()" type="date" aria-label="To date" class="px-3 py-2 border border-slate-200 rounded-xl text-sm bg-white focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500 outline-none">
        </div>

        @if (overdueOnly) {
          <button slot="chips" type="button" (click)="clearOverdueFilter()"
                  class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-red-50 text-red-700 border border-red-200 hover:bg-red-100 transition">
            <span>Overdue Only</span>
            <span aria-hidden="true">×</span>
          </button>
        }
      </ui-filter-bar>

      <p class="text-xs text-slate-500 flex items-center gap-2">
        <span class="inline-block w-2.5 h-2.5 rounded-full bg-emerald-400"></span>
        Green proforma rows have an active tax invoice. Open the linked number to view it; its current status is shown alongside.
      </p>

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
                  <th class="px-4 py-3 text-left font-semibold">Invoice #</th>
                  <th class="px-4 py-3 text-left font-semibold">Client</th>
                  <th class="px-4 py-3 text-left font-semibold">Type</th>
                  <th class="px-4 py-3 text-left font-semibold">Tax Invoice / Proforma Link</th>
                  <th class="px-4 py-3 text-left font-semibold">Date</th>
                  <th class="px-4 py-3 text-right font-semibold">Grand Total</th>
                  <th class="px-4 py-3 text-right font-semibold">Balance</th>
                  <th class="px-4 py-3 text-center font-semibold">Status</th>
                  <th class="px-4 py-3 text-center font-semibold">Payment</th>
                  <th class="px-4 py-3 text-right font-semibold">Action</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                @for (inv of invoices; track inv.id) {
                  <tr class="hover:bg-slate-50/80 transition-colors" [class.proforma-converted]="hasActiveTaxInvoice(inv)" [attr.data-invoice-id]="inv.id">
                    <td class="px-4 py-3 font-mono text-xs font-semibold">
                      <a [routerLink]="['/accounts/invoices', inv.id]" class="text-brand-700 hover:underline">{{ inv.invoiceNumber }}</a>
                    </td>
                    <td class="px-4 py-3 font-medium text-slate-800">{{ inv.billingClient?.legalName || '—' }}</td>
                    <td class="px-4 py-3 text-xs text-slate-600">{{ inv.invoiceType.replace('_', ' ') }}</td>
                    <td class="px-4 py-3 text-xs">
                      @if (inv.invoiceType === 'PROFORMA') {
                        @if (inv.convertedInvoice; as tax) {
                          <span class="inline-block px-2 py-0.5 rounded-full font-medium" [class]="tax.invoiceStatus === 'CANCELLED' ? 'bg-amber-100 text-amber-900' : 'bg-emerald-100 text-emerald-900'">{{ tax.invoiceStatus === 'CANCELLED' ? 'Tax invoice cancelled' : 'Tax invoice created' }}</span>
                          <a class="block mt-1 text-brand-700 underline font-mono" [routerLink]="['/accounts/invoices', tax.id]">{{ tax.invoiceNumber }}</a>
                          <span class="block mt-0.5 text-slate-600">{{ tax.invoiceStatus }}</span>
                        } @else { <span class="text-slate-500">Tax invoice not created</span> }
                      } @else if (inv.proformaReferenceNumber) {
                        <span class="block text-slate-500">From proforma</span>
                        @if (inv.convertedFromProformaId) {
                          <a class="text-brand-700 underline font-mono" [routerLink]="['/accounts/invoices', inv.convertedFromProformaId]">{{ inv.proformaReferenceNumber }}</a>
                        } @else { <span>{{ inv.proformaReferenceNumber }}</span> }
                      } @else { <span class="text-slate-400">—</span> }
                    </td>
                    <td class="px-4 py-3 text-slate-600 whitespace-nowrap">{{ inv.invoiceDate }}</td>
                    <td class="px-4 py-3 text-right font-semibold text-slate-800 whitespace-nowrap">₹{{ fmt(inv.grandTotal) }}</td>
                    <td class="px-4 py-3 text-right whitespace-nowrap font-medium" [class.text-red-600]="(inv.invoiceType !== 'PROFORMA' || hasHistoricalPayment(inv)) && inv.balanceOutstanding > 0">
                      {{ inv.invoiceType === 'PROFORMA' && !hasHistoricalPayment(inv) ? '—' : '₹' + fmt(inv.balanceOutstanding) }}
                    </td>
                    <td class="px-4 py-3 text-center">
                      <span [class]="statusClass(inv.invoiceStatus)" class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold">
                        {{ inv.invoiceStatus }}
                      </span>
                    </td>
                    <td class="px-4 py-3 text-center">
                      <span [class]="paymentClass(inv)" class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold">
                        {{ paymentLabel(inv) }}
                      </span>
                    </td>
                    <td class="px-4 py-3 text-right">
                      <a [routerLink]="['/accounts/invoices', inv.id]"
                         class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold text-brand-700 bg-brand-50 hover:bg-brand-100 transition"
                         aria-label="View">
                        <span>Open</span>
                        <ui-icon name="chevron-right" [size]="12" />
                      </a>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
          @if (!loadError && !invoices.length) {
            <ui-empty-state
              title="No invoices match your filters"
              description="Adjust your search criteria or create a new proforma or tax invoice.">
              @if (activeFilterCount > 0) {
                <button slot="action" type="button" (click)="clearAllFilters()"
                        class="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 transition">
                  Clear all filters
                </button>
              }
            </ui-empty-state>
          }
        }
      </div>

      @if (totalPages > 1) {
        <div class="flex items-center justify-between text-xs text-slate-600 bg-white rounded-xl border border-slate-200/80 px-4 py-3">
          <span>Page <strong>{{ page }}</strong> of <strong>{{ totalPages }}</strong> ({{ total }} records)</span>
          <div class="flex gap-2">
            <button type="button" (click)="page = page - 1; load()" [disabled]="page <= 1"
                    class="standard-action px-3 py-1.5 border border-slate-200 rounded-lg font-semibold hover:bg-slate-50 disabled:opacity-40 transition">Prev</button>
            <button type="button" (click)="page = page + 1; load()" [disabled]="page >= totalPages"
                    class="standard-action px-3 py-1.5 border border-slate-200 rounded-lg font-semibold hover:bg-slate-50 disabled:opacity-40 transition">Next</button>
          </div>
        </div>
      }
    </div>
  `,
})
export class BillingInvoicesComponent implements OnInit {
  invoices: Invoice[] = [];
  statuses = INVOICE_STATUSES;
  invoiceTypes = INVOICE_TYPES;
  typeFilter = '';
  conversionFilter = '';
  search = '';
  statusFilter = '';
  paymentFilter = '';
  overdueOnly = false;
  fromDate = '';
  toDate = '';
  page = 1;
  loadError = '';
  loading = false;
  private loadGeneration = 0;
  total = 0;
  totalPages = 0;

  constructor(
    private svc: AccountsBillingService,
    private cdr: ChangeDetectorRef,
    @Optional() private route?: ActivatedRoute,
  ) {}

  get activeFilterCount(): number {
    return [
      this.search.trim(),
      this.typeFilter,
      this.conversionFilter,
      this.statusFilter,
      this.paymentFilter,
      this.fromDate,
      this.toDate,
      this.overdueOnly ? '1' : '',
    ].filter(Boolean).length;
  }

  ngOnInit(): void {
    const qp = this.route?.snapshot?.queryParamMap;
    if (qp) {
      const status = qp.get('status');
      const paymentStatus = qp.get('paymentStatus');
      const invoiceType = qp.get('invoiceType');
      const search = qp.get('search');
      if (status) this.statusFilter = status;
      if (paymentStatus) this.paymentFilter = paymentStatus;
      if (invoiceType) this.typeFilter = invoiceType;
      if (search) this.search = search;
      if (qp.get('overdue') === 'true') this.overdueOnly = true;
    }
    this.load();
  }

  clearOverdueFilter(): void {
    this.overdueOnly = false;
    this.filtersChanged();
  }

  clearAllFilters(): void {
    this.search = '';
    this.typeFilter = '';
    this.conversionFilter = '';
    this.statusFilter = '';
    this.paymentFilter = '';
    this.overdueOnly = false;
    this.fromDate = '';
    this.toDate = '';
    this.filtersChanged();
  }

  hasActiveTaxInvoice(invoice: Invoice): boolean {
    return invoice.invoiceType === 'PROFORMA' && !!invoice.convertedInvoice && invoice.convertedInvoice.invoiceStatus !== 'CANCELLED';
  }

  filtersChanged(): void { this.page = 1; this.load(); }

  invoiceTypeChanged(): void {
    if (this.typeFilter !== 'PROFORMA') this.conversionFilter = '';
    if (this.typeFilter === 'PROFORMA') this.paymentFilter = '';
    this.filtersChanged();
  }

  conversionChanged(): void {
    if (this.conversionFilter) { this.typeFilter = 'PROFORMA'; this.paymentFilter = ''; }
    this.filtersChanged();
  }

  load(): void {
    const generation = ++this.loadGeneration;
    this.loading = true;
    this.loadError = '';
    this.invoices = [];
    const p: Record<string, string> = { page: String(this.page) };
    if (this.typeFilter) p['invoiceType'] = this.typeFilter;
    if (this.conversionFilter) p['conversionStatus'] = this.conversionFilter;
    if (this.search) p['search'] = this.search;
    if (this.statusFilter) p['status'] = this.statusFilter;
    if (this.paymentFilter) p['paymentStatus'] = this.paymentFilter;
    if (this.overdueOnly) p['overdue'] = 'true';
    if (this.fromDate) p['fromDate'] = this.fromDate;
    if (this.toDate) p['toDate'] = this.toDate;
    this.svc.getInvoices(p).subscribe({
      next: (r) => {
        if (generation !== this.loadGeneration) return;
        this.loading = false;
        this.cdr.markForCheck();
        this.invoices = (r && r.data) || [];
        this.total = (r && r.total) || 0;
        this.totalPages = (r && r.totalPages) || 0;
      },
      error: () => { if (generation !== this.loadGeneration) return; this.loading = false; this.loadError = 'Unable to load invoices. Please retry.'; this.invoices = []; this.total = 0; this.totalPages = 0; this.cdr.markForCheck(); },
    });
  }

  fmt(n: number): string {
    return (+n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  statusClass(s: string): string {
    const m: Record<string, string> = {
      DRAFT: 'bg-slate-100 text-slate-600', APPROVED: 'bg-brand-100 text-brand-700',
      GENERATED: 'bg-brand-100 text-brand-700', EMAILED: 'bg-purple-100 text-purple-700',
      PARTIALLY_PAID: 'bg-amber-100 text-amber-700', PAID: 'bg-green-100 text-green-700',
      OVERDUE: 'bg-red-100 text-red-700', CANCELLED: 'bg-red-50 text-red-500',
    };
    return m[s] || 'bg-slate-100 text-slate-600';
  }

  paymentLabel(invoice: Invoice): string {
    return invoice.invoiceType === 'PROFORMA' && !this.hasHistoricalPayment(invoice)
      ? 'N/A'
      : invoice.paymentStatus;
  }

  paymentClass(invoice: Invoice): string {
    if (invoice.invoiceType === 'PROFORMA' && !this.hasHistoricalPayment(invoice)) {
      return 'bg-slate-100 text-slate-500';
    }
    const s = invoice.paymentStatus;
    const m: Record<string, string> = {
      UNPAID: 'bg-red-100 text-red-600', PARTIALLY_PAID: 'bg-amber-100 text-amber-600',
      PAID: 'bg-green-100 text-green-700', WRITTEN_OFF: 'bg-slate-100 text-slate-500',
    };
    return m[s] || 'bg-slate-100 text-slate-500';
  }

  hasHistoricalPayment(invoice: Invoice): boolean {
    return +invoice.amountReceived > 0 || invoice.paymentStatus !== 'UNPAID';
  }
}
