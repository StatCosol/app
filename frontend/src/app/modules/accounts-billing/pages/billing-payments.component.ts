import { Component, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { AccountsBillingService } from '../services/accounts-billing.service';
import { InvoicePayment } from '../models/billing.models';
import { IconComponent, PageHeaderComponent, EmptyStateComponent } from '../../../shared/ui';

@Component({
  selector: 'app-billing-payments',
  standalone: true,
  imports: [IconComponent, FormsModule, RouterModule, PageHeaderComponent, EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="p-6 space-y-5">
      <ui-page-header
        eyebrow="ACCOUNTS & BILLING"
        title="Payment Receipts"
        subtitle="Track received settlements, TDS deductions, and payment references"
        [badge]="payments.length ? payments.length + ' on page' : ''"
        badgeTone="emerald"
        [breadcrumbs]="[{ label: 'Dashboard', route: '/accounts/dashboard' }, { label: 'Payments' }]">
        <button
          type="button"
          (click)="load()"
          [disabled]="loading"
          class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 shadow-xs transition disabled:opacity-50">
          <ui-icon name="refresh" [size]="14" />
          <span>Refresh</span>
        </button>
      </ui-page-header>

      @if (loadError) {
        <div role="alert" class="flex items-center justify-between gap-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>Payments could not be loaded. Check your connection and retry.</span>
          <button type="button" (click)="load()" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-red-200 text-red-700 hover:bg-red-100 transition" aria-label="Retry">
            Retry
          </button>
        </div>
      }

      @if (loading) {
        <div role="status" class="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-6 space-y-3">
          @for (i of [1, 2, 3, 4, 5]; track i) {
            <div class="h-10 rounded-xl bg-slate-100 animate-pulse"></div>
          }
        </div>
      }

      @if (!loadError && !loading) {
        @if (payments.length) {
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div class="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
              <p class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Page Gross Amount</p>
              <p class="text-xl font-bold text-slate-900 mt-1">₹{{ fmt(pageGrossTotal) }}</p>
            </div>
            <div class="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
              <p class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">TDS Deducted</p>
              <p class="text-xl font-bold text-amber-700 mt-1">₹{{ fmt(pageTdsTotal) }}</p>
            </div>
            <div class="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
              <p class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Net Received</p>
              <p class="text-xl font-bold text-emerald-700 mt-1">₹{{ fmt(pageNetTotal) }}</p>
            </div>
          </div>
        }

        <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
          @if (payments.length) {
            <div class="overflow-x-auto">
              <table class="w-full text-sm">
                <thead class="bg-slate-50/90 text-slate-500 uppercase text-[11px] tracking-wider border-b border-slate-200/80">
                  <tr>
                    <th class="px-4 py-3 text-left font-semibold">Receipt #</th>
                    <th class="px-4 py-3 text-left font-semibold">Invoice #</th>
                    <th class="px-4 py-3 text-left font-semibold">Date</th>
                    <th class="px-4 py-3 text-right font-semibold">Amount</th>
                    <th class="px-4 py-3 text-right font-semibold">TDS</th>
                    <th class="px-4 py-3 text-right font-semibold">Net Received</th>
                    <th class="px-4 py-3 text-left font-semibold">Mode</th>
                    <th class="px-4 py-3 text-left font-semibold">Reference</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  @for (p of payments; track p.id) {
                    <tr class="hover:bg-slate-50/80 transition-colors">
                      <td class="px-4 py-3 font-mono text-xs font-semibold text-slate-700">{{ p.receiptNumber }}</td>
                      <td class="px-4 py-3">
                        @if (p.invoice) {
                          <a [routerLink]="['/accounts/invoices', p.invoice.id]"
                             class="text-brand-700 hover:underline text-xs font-mono font-semibold">{{ p.invoice.invoiceNumber }}</a>
                        } @else {
                          <span class="text-slate-400">—</span>
                        }
                      </td>
                      <td class="px-4 py-3 text-slate-600 whitespace-nowrap">{{ p.paymentDate }}</td>
                      <td class="px-4 py-3 text-right text-slate-800 whitespace-nowrap">₹{{ fmt(p.amountReceived) }}</td>
                      <td class="px-4 py-3 text-right text-slate-600 whitespace-nowrap">₹{{ fmt(p.tdsAmount) }}</td>
                      <td class="px-4 py-3 text-right font-semibold text-emerald-700 whitespace-nowrap">₹{{ fmt(p.netReceived) }}</td>
                      <td class="px-4 py-3">
                        <span class="inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700">{{ p.paymentMode }}</span>
                      </td>
                      <td class="px-4 py-3 text-xs font-mono text-slate-600">{{ p.referenceNumber || '—' }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          } @else {
            <ui-empty-state
              title="No payment receipts recorded"
              description="Receipts will appear here once payments are recorded against issued tax invoices." />
          }
        </div>

        @if (totalPages > 1) {
          <div class="flex items-center justify-between text-xs text-slate-600 bg-white rounded-xl border border-slate-200/80 px-4 py-3">
            <span>Page <strong>{{ page }}</strong> of <strong>{{ totalPages }}</strong></span>
            <div class="flex gap-2">
              <button type="button" (click)="page = page - 1; load()" [disabled]="page <= 1" class="standard-action px-3 py-1.5 border border-slate-200 rounded-lg font-semibold hover:bg-slate-50 disabled:opacity-40 transition">Prev</button>
              <button type="button" (click)="page = page + 1; load()" [disabled]="page >= totalPages" class="standard-action px-3 py-1.5 border border-slate-200 rounded-lg font-semibold hover:bg-slate-50 disabled:opacity-40 transition">Next</button>
            </div>
          </div>
        }
      }
    </div>
  `,
})
export class BillingPaymentsComponent implements OnInit {
  payments: InvoicePayment[] = [];
  loadError = false;
  loading = false;
  page = 1;
  totalPages = 0;

  constructor(private svc: AccountsBillingService) {}

  get pageGrossTotal(): number {
    return this.payments.reduce((sum, p) => sum + (Number(p.amountReceived) || 0), 0);
  }

  get pageTdsTotal(): number {
    return this.payments.reduce((sum, p) => sum + (Number(p.tdsAmount) || 0), 0);
  }

  get pageNetTotal(): number {
    return this.payments.reduce((sum, p) => sum + (Number(p.netReceived) || 0), 0);
  }

  ngOnInit(): void { this.load(); }

  load(): void {
    this.loadError = false;
    this.loading = true;
    this.svc.getAllPayments({ page: String(this.page) }).subscribe({
      next: (r) => {
        this.loading = false;
        this.payments = (r && r.data) || [];
        this.totalPages = (r && r.totalPages) || 0;
      },
      error: () => { this.loadError = true; this.loading = false; },
    });
  }

  fmt(n: any): string {
    return (+n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
}
