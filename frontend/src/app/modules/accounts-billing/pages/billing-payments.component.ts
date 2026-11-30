import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { Component, OnInit, ChangeDetectionStrategy } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { AccountsBillingService } from '../services/accounts-billing.service';
import { InvoicePayment } from '../models/billing.models';

@Component({
  selector: 'app-billing-payments',
  standalone: true,
  imports: [IconComponent, FormsModule, RouterModule],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="p-6 space-y-6">
      <h1 class="text-2xl font-bold text-slate-800">Payment Receipts</h1>

      @if (loadError) { <div role="alert">Payments could not be loaded. <button type="button" (click)="load()" class="compact-action" title="Retry" aria-label="Retry" data-action-label="Retry" data-action-icon="refresh"><ui-icon name="refresh" [size]="20" /></button></div> }
      @if (!loadError && !loading) {
      <div class="bg-white rounded-xl border shadow-sm overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="bg-slate-50 text-slate-500 uppercase text-xs">
            <tr>
              <th class="px-4 py-3 text-left">Receipt #</th>
              <th class="px-4 py-3 text-left">Invoice #</th>
              <th class="px-4 py-3 text-left">Date</th>
              <th class="px-4 py-3 text-right">Amount</th>
              <th class="px-4 py-3 text-right">TDS</th>
              <th class="px-4 py-3 text-right">Net Received</th>
              <th class="px-4 py-3 text-left">Mode</th>
              <th class="px-4 py-3 text-left">Reference</th>
            </tr>
          </thead>
          <tbody class="divide-y">
            @for (p of payments; track p) {
<tr class="hover:bg-slate-50">
              <td class="px-4 py-3 font-mono text-xs">{{ p.receiptNumber }}</td>
              <td class="px-4 py-3">
                @if (p.invoice) {
<a [routerLink]="['/accounts/invoices', p.invoice.id]"
                   class="text-brand-600 hover:underline text-xs font-mono">{{ p.invoice.invoiceNumber }}</a>
}
              </td>
              <td class="px-4 py-3">{{ p.paymentDate }}</td>
              <td class="px-4 py-3 text-right">₹{{ fmt(p.amountReceived) }}</td>
              <td class="px-4 py-3 text-right">₹{{ fmt(p.tdsAmount) }}</td>
              <td class="px-4 py-3 text-right font-medium text-green-600">₹{{ fmt(p.netReceived) }}</td>
              <td class="px-4 py-3 text-xs">{{ p.paymentMode }}</td>
              <td class="px-4 py-3 text-xs">{{ p.referenceNumber || '—' }}</td>
            </tr>
}
            @if (!payments.length) {
<tr>
              <td colspan="8" class="px-4 py-8 text-center text-slate-400">No payments found</td>
            </tr>
}
          </tbody>
        </table>
      </div>

      @if (totalPages > 1) {
<div class="flex items-center justify-between text-sm text-slate-500">
        <span>Page {{ page }} of {{ totalPages }}</span>
        <div class="flex gap-2">
          <button (click)="page = page - 1; load()" [disabled]="page <= 1" class="standard-action px-3 py-1 border rounded disabled:opacity-50">Prev</button>
          <button (click)="page = page + 1; load()" [disabled]="page >= totalPages" class="standard-action px-3 py-1 border rounded disabled:opacity-50">Next</button>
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
