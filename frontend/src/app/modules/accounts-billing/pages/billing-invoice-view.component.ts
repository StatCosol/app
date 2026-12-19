import { Component, OnDestroy, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { Subject, Subscription, takeUntil } from 'rxjs';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { AccountsBillingService } from '../services/accounts-billing.service';
import { Invoice, InvoicePayment, PAYMENT_MODES } from '../models/billing.models';
import { ConfirmDialogService } from '../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { ToastService } from '../../../shared/toast/toast.service';
import { IconComponent, PageHeaderComponent } from '../../../shared/ui';

@Component({
  selector: 'app-billing-invoice-view',
  standalone: true,
  imports: [IconComponent, FormsModule, RouterModule, PageHeaderComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    @if (invoice) {
    <div class="p-4 sm:p-6 space-y-5">
      <ui-page-header
        eyebrow="INVOICE DETAIL"
        [title]="invoice.invoiceNumber"
        [subtitle]="invoice.invoiceType.replace('_', ' ') + ' · Issued ' + invoice.invoiceDate + (invoice.dueDate ? ' · Due ' + invoice.dueDate : '')"
        [badge]="invoice.invoiceStatus"
        [badgeTone]="invoice.invoiceStatus === 'PAID' ? 'emerald' : (invoice.invoiceStatus === 'OVERDUE' || invoice.invoiceStatus === 'CANCELLED' ? 'red' : 'sky')"
        [breadcrumbs]="[{ label: 'Dashboard', route: '/accounts/dashboard' }, { label: 'Invoices', route: '/accounts/invoices' }, { label: invoice.invoiceNumber }]">
        @if (invoice.invoiceStatus === 'DRAFT') {
          <button type="button" (click)="approve()" [disabled]="actionBusy"
                  class="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-700 text-white rounded-xl text-xs font-semibold hover:bg-emerald-800 shadow-xs transition disabled:opacity-50"
                  aria-label="Approve">
            <ui-icon name="check-circle" [size]="15" />
            <span>Approve</span>
          </button>
        }
        @if (isEditable() && !actionBusy) {
          <a [routerLink]="['/accounts/invoices', invoice.id, 'edit']"
             class="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white border border-slate-200 text-slate-700 rounded-xl text-xs font-semibold hover:bg-slate-50 shadow-xs transition"
             aria-label="Edit">
            <ui-icon name="pencil" [size]="14" />
            <span>Edit</span>
          </a>
        }
        @if (canConvert()) {
          <button type="button" (click)="openTaxInvoiceConversion()" [disabled]="actionBusy"
                  class="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-700 text-white rounded-xl text-xs font-semibold hover:bg-emerald-800 shadow-xs transition disabled:opacity-50"
                  [attr.aria-label]="invoice.convertedInvoice ? 'View Tax Invoice' : 'Generate Tax Invoice'">
            <ui-icon name="document-plus" [size]="15" />
            <span>{{ invoice.convertedInvoice ? 'View Tax Invoice' : 'Generate Tax Invoice' }}</span>
          </button>
        }
        <button type="button" (click)="generatePdf()" [disabled]="actionBusy"
                class="inline-flex items-center gap-1.5 px-3.5 py-2 bg-brand-600 text-white rounded-xl text-xs font-semibold hover:bg-brand-700 shadow-xs transition disabled:opacity-50"
                aria-label="Generate PDF">
          <ui-icon name="document" [size]="14" />
          <span>{{ generatingPdf ? 'Generating...' : 'PDF' }}</span>
        </button>
        <button type="button" (click)="openEmail()" [disabled]="actionBusy"
                class="inline-flex items-center gap-1.5 px-3.5 py-2 bg-purple-600 text-white rounded-xl text-xs font-semibold hover:bg-purple-700 shadow-xs transition disabled:opacity-50"
                aria-label="Send Email">
          <ui-icon name="send" [size]="14" />
          <span>Email</span>
        </button>
        @if (canCancel()) {
          <button type="button" (click)="cancel()" [disabled]="actionBusy"
                  class="standard-action inline-flex items-center gap-1.5 px-3.5 py-2 bg-red-600 text-white rounded-xl text-xs font-semibold hover:bg-red-700 shadow-xs transition disabled:opacity-50">
            Cancel
          </button>
        }
      </ui-page-header>

      @if (invoice.invoiceType === 'PROFORMA' && invoice.convertedInvoice; as tax) {
        <div class="rounded-xl border px-4 py-3 text-sm flex flex-wrap items-center gap-2" [class]="tax.invoiceStatus === 'CANCELLED' ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-emerald-50 border-emerald-200 text-emerald-900'">
          <strong>{{ tax.invoiceStatus === 'CANCELLED' ? 'Tax invoice cancelled' : 'Tax invoice created' }}</strong>
          <a class="underline font-semibold font-mono" [routerLink]="['/accounts/invoices', tax.id]">{{ tax.invoiceNumber }}</a>
          <span>({{ tax.invoiceStatus }})</span>
        </div>
      }

      <!-- Status Badges -->
      <div class="flex gap-2.5 flex-wrap items-center">
        <span class="px-3 py-1 rounded-full text-xs font-semibold bg-brand-50 text-brand-700 border border-brand-200/80">{{ invoice.invoiceStatus }}</span>
        @if (invoice.invoiceType !== 'PROFORMA' || payments.length) {
          <span class="px-3 py-1 rounded-full text-xs font-semibold border" [class]="invoice.paymentStatus === 'PAID' ? 'bg-emerald-50 text-emerald-700 border-emerald-200/80' : 'bg-amber-50 text-amber-800 border-amber-200/80'">
            {{ invoice.paymentStatus }}
          </span>
        }
        <span class="px-3 py-1 rounded-full text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200/80">Mail: {{ invoice.mailStatus }}</span>
        @if (invoice.pdfPath) {
          <button (click)="generatePdf()" type="button" [disabled]="actionBusy"
             class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-brand-50 text-brand-700 border border-brand-200/80 hover:bg-brand-100 transition"
             aria-label="View PDF">
            <ui-icon name="eye" [size]="13" />
            <span>View PDF</span>
          </button>
        }
      </div>

      @if (emailWarning) {
        <p role="alert" class="rounded-xl border border-amber-200 border-l-4 border-l-amber-500 bg-amber-50 px-4 py-3 text-sm text-amber-900">{{ emailWarning }}</p>
      }

      <!-- Client & Amount Cards -->
      <div class="grid grid-cols-1 md:grid-cols-2 gap-5">
        <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5">
          <h3 class="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-3">Client Details</h3>
          <p class="font-bold text-lg text-slate-900">{{ invoice.billingClient?.legalName }}</p>
          <p class="text-sm text-slate-500 mt-1">{{ invoice.billingClient?.billingAddress }}</p>
          <div class="mt-3 pt-3 border-t border-slate-100 space-y-1 text-sm text-slate-700">
            <p><span class="text-slate-500">GSTIN:</span> <span class="font-mono text-xs font-semibold">{{ invoice.billingClient?.gstin || 'N/A' }}</span></p>
            <p><span class="text-slate-500">State:</span> {{ invoice.billingClient?.stateName }} ({{ invoice.billingClient?.stateCode }})</p>
            @if (invoice.proformaReferenceNumber) {
              <p><span class="text-slate-500">Proforma Reference:</span> <strong class="font-mono">{{ invoice.proformaReferenceNumber }}</strong></p>
            }
            @if (invoice.purchaseOrderNumber) {
              <p><span class="text-slate-500">Client PO Number:</span> <strong>{{ invoice.purchaseOrderNumber }}</strong></p>
            }
          </div>
        </div>
        <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5">
          <h3 class="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-3">Amount Summary</h3>
          <div class="grid grid-cols-2 gap-y-2 text-sm">
            <div class="text-slate-500">Sub Total:</div><div class="text-right font-medium text-slate-800">₹{{ fmt(invoice.subTotal) }}</div>
            <div class="text-slate-500">Discount:</div><div class="text-right text-slate-700">₹{{ fmt(invoice.discountTotal) }}</div>
            <div class="text-slate-500">Taxable Value:</div><div class="text-right text-slate-700">₹{{ fmt(invoice.taxableValue) }}</div>
            @if (+invoice.cgstAmount > 0) {
              <div class="text-slate-500">CGST ({{ invoice.cgstRate }}%):</div>
              <div class="text-right text-slate-700">₹{{ fmt(invoice.cgstAmount) }}</div>
            }
            @if (+invoice.sgstAmount > 0) {
              <div class="text-slate-500">SGST ({{ invoice.sgstRate }}%):</div>
              <div class="text-right text-slate-700">₹{{ fmt(invoice.sgstAmount) }}</div>
            }
            @if (+invoice.igstAmount > 0) {
              <div class="text-slate-500">IGST ({{ invoice.igstRate }}%):</div>
              <div class="text-right text-slate-700">₹{{ fmt(invoice.igstAmount) }}</div>
            }
            <div class="text-slate-500">Round Off:</div><div class="text-right text-slate-700">₹{{ fmt(invoice.roundOff) }}</div>
            <div class="font-bold text-base border-t border-slate-200 pt-2.5 text-slate-900">Grand Total:</div>
            <div class="text-right font-bold text-base border-t border-slate-200 pt-2.5 text-brand-700">₹{{ fmt(invoice.grandTotal) }}</div>
            @if (invoice.invoiceType !== 'PROFORMA' || payments.length) {
              <div class="text-emerald-700 font-medium">Received:</div><div class="text-right text-emerald-700 font-semibold">₹{{ fmt(invoice.amountReceived) }}</div>
              <div class="text-red-600 font-semibold">Balance:</div><div class="text-right text-red-600 font-bold">₹{{ fmt(invoice.balanceOutstanding) }}</div>
            }
          </div>
        </div>
      </div>

      @if (invoice.remarks) {
        <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5">
          <h3 class="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-2">Remarks</h3>
          <p class="text-sm text-slate-700 whitespace-pre-line">{{ invoice.remarks }}</p>
        </div>
      }

      <!-- Line Items -->
      <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="bg-slate-50/90 text-slate-500 uppercase text-[11px] tracking-wider border-b border-slate-200/80">
            <tr>
              <th class="px-4 py-3 text-left font-semibold">#</th>
              <th class="px-4 py-3 text-left font-semibold">Description</th>
              <th class="px-4 py-3 text-right font-semibold">Qty</th>
              <th class="px-4 py-3 text-right font-semibold">Rate</th>
              <th class="px-4 py-3 text-right font-semibold">Amount</th>
              <th class="px-4 py-3 text-right font-semibold">Discount</th>
              <th class="px-4 py-3 text-right font-semibold">Taxable</th>
              <th class="px-4 py-3 text-right font-semibold">GST%</th>
              <th class="px-4 py-3 text-right font-semibold">GST Amt</th>
              <th class="px-4 py-3 text-right font-semibold">Total</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            @for (item of invoice.items; track item; let i = $index) {
              <tr class="hover:bg-slate-50/60">
                <td class="px-4 py-2.5 text-slate-500">{{ i + 1 }}</td>
                <td class="px-4 py-2.5 text-slate-800">
                  {{ item.serviceDescription }}
                  @if (item.isReimbursement) {
                    <span class="ml-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold uppercase tracking-wide">Govt Fee · Non-GST</span>
                  }
                  @if (item.sacCode) {
                    <br><small class="text-slate-400">SAC: {{ item.sacCode }}</small>
                  }
                </td>
                <td class="px-4 py-2.5 text-right">{{ item.quantity }}</td>
                <td class="px-4 py-2.5 text-right">₹{{ fmt(item.rate) }}</td>
                <td class="px-4 py-2.5 text-right">₹{{ fmt(item.amount) }}</td>
                <td class="px-4 py-2.5 text-right">₹{{ fmt(item.discountAmount) }}</td>
                <td class="px-4 py-2.5 text-right">₹{{ fmt(item.taxableAmount) }}</td>
                <td class="px-4 py-2.5 text-right">{{ item.gstRate }}%</td>
                <td class="px-4 py-2.5 text-right">₹{{ fmt(item.gstAmount) }}</td>
                <td class="px-4 py-2.5 text-right font-semibold text-slate-900">₹{{ fmt(item.lineTotal) }}</td>
              </tr>
            }
          </tbody>
        </table>
      </div>

      <!-- Payments Section -->
      @if (invoice.invoiceType !== 'PROFORMA' || payments.length) {
        <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5 space-y-4">
          <div class="flex items-center justify-between gap-3">
            <div>
              <h3 class="text-base font-bold text-slate-900">Payments</h3>
              <p class="text-xs text-slate-500">Recorded payment settlements against this invoice</p>
            </div>
            @if (canRecordPayment()) {
              <button type="button" [disabled]="actionBusy"
                      (click)="openPayment()"
                      class="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-700 text-white rounded-xl text-xs font-semibold hover:bg-emerald-800 shadow-xs transition disabled:opacity-50"
                      aria-label="Record Payment">
                <ui-icon name="currency-rupee" [size]="15" />
                <span>Record Payment</span>
              </button>
            }
          </div>
          @if (payments.length) {
            <div class="table-wrap overflow-x-auto"><table class="w-full text-sm">
              <thead class="bg-slate-50/90 text-[11px] text-slate-500 uppercase tracking-wider border-b border-slate-200/80">
                <tr>
                  <th class="px-4 py-2.5 text-left font-semibold">Receipt #</th>
                  <th class="px-4 py-2.5 text-left font-semibold">Date</th>
                  <th class="px-4 py-2.5 text-right font-semibold">Amount</th>
                  <th class="px-4 py-2.5 text-right font-semibold">TDS</th>
                  <th class="px-4 py-2.5 text-right font-semibold">Net</th>
                  <th class="px-4 py-2.5 text-left font-semibold">Mode</th>
                  <th class="px-4 py-2.5 text-left font-semibold">Ref</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                @for (p of payments; track p) {
                  <tr>
                    <td class="px-4 py-2.5 font-mono text-xs font-semibold">{{ p.receiptNumber }}</td>
                    <td class="px-4 py-2.5">{{ p.paymentDate }}</td>
                    <td class="px-4 py-2.5 text-right">₹{{ fmt(p.amountReceived) }}</td>
                    <td class="px-4 py-2.5 text-right">₹{{ fmt(p.tdsAmount) }}</td>
                    <td class="px-4 py-2.5 text-right font-semibold text-emerald-700">₹{{ fmt(p.netReceived) }}</td>
                    <td class="px-4 py-2.5">{{ p.paymentMode }}</td>
                    <td class="px-4 py-2.5 text-xs font-mono text-slate-600">{{ p.referenceNumber || '—' }}</td>
                  </tr>
                }
              </tbody>
            </table></div>
          }
          @if (!payments.length) {
            <p class="text-slate-400 text-sm">No payments recorded yet.</p>
          }
        </div>
      }

      <!-- Payment Modal -->
      @if (showConversionModal) {
<div class="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
        <div class="bg-white rounded-xl shadow-xl w-full max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <div class="p-6 border-b flex items-center justify-between">
            <div>
              <h2 class="text-lg font-bold">Generate Tax Invoice</h2>
              <p class="text-xs text-slate-500 mt-1">From Proforma {{ invoice.invoiceNumber }}</p>
            </div>
            <button (click)="showConversionModal = false" class="compact-action text-slate-400 hover:text-slate-600" type="button" title="Close" aria-label="Close" data-action-label="Close" data-action-icon="x-mark"><ui-icon name="x-mark" [size]="20" /></button>
          </div>
          <div class="p-6 space-y-4">
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">Proforma Invoice Reference</label>
              <input [value]="invoice.invoiceNumber" readonly
                     class="w-full px-3 py-2 border rounded-lg text-sm bg-slate-50">
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">Client PO Number *</label>
              <input [(ngModel)]="conversionForm.purchaseOrderNumber" maxlength="100"
                     class="w-full px-3 py-2 border rounded-lg text-sm"
                     placeholder="Enter PO number provided by client">
            </div>
            <div class="grid grid-cols-2 gap-4">
              <div>
                <label class="block text-xs font-medium text-slate-600 mb-1">Invoice Date *</label>
                <input [(ngModel)]="conversionForm.invoiceDate" type="date"
                       class="w-full px-3 py-2 border rounded-lg text-sm">
              </div>
              <div>
                <label class="block text-xs font-medium text-slate-600 mb-1">Due Date</label>
                <input [(ngModel)]="conversionForm.dueDate" type="date"
                       class="w-full px-3 py-2 border rounded-lg text-sm">
              </div>
            </div>
            <p class="text-xs text-slate-500">
              The Proforma remains unchanged. A separately numbered Tax Invoice will be created.
            </p>
          </div>
          <div class="p-6 border-t flex justify-end gap-3">
            <button (click)="showConversionModal = false" class="standard-action px-4 py-2 border rounded-lg text-sm">Cancel</button>
            <button (click)="submitTaxInvoiceConversion()"
                    [disabled]="actionBusy || !conversionForm.purchaseOrderNumber.trim() || !conversionForm.invoiceDate"
                    class="compact-action px-4 py-2 bg-emerald-700 text-white rounded-lg text-sm hover:bg-emerald-800 disabled:opacity-50" title="Generate Tax Invoice" aria-label="Generate Tax Invoice" data-action-label="Generate Tax Invoice" data-action-icon="document-plus"><ui-icon name="document-plus" [size]="20" /><span class="compact-action-label">
              {{ convertingProforma ? 'Generating...' : 'Generate Tax Invoice' }}
            </span></button>
          </div>
        </div>
      </div>
      }

      <!-- Payment Modal -->
      @if (showPaymentModal) {
<div class="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
        <div class="bg-white rounded-xl shadow-xl w-full max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <div class="p-6 border-b flex items-center justify-between">
            <h2 class="text-lg font-bold">Record Payment</h2>
            <button (click)="showPaymentModal = false" class="compact-action text-slate-400 hover:text-slate-600" type="button" title="Close" aria-label="Close" data-action-label="Close" data-action-icon="x-mark"><ui-icon name="x-mark" [size]="20" /></button>
          </div>
          <div class="p-6 space-y-4">
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">Payment Date *</label>
              <input [(ngModel)]="payForm.paymentDate" type="date" class="w-full px-3 py-2 border rounded-lg text-sm">
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">Amount Settled (including deductions) *</label>
              <input [(ngModel)]="payForm.amountReceived" type="number" min="0.01" step="0.01" class="w-full px-3 py-2 border rounded-lg text-sm">
            </div>
            <div class="grid grid-cols-2 gap-4">
              <div>
                <label class="block text-xs font-medium text-slate-600 mb-1">TDS Amount</label>
                <input [(ngModel)]="payForm.tdsAmount" type="number" class="w-full px-3 py-2 border rounded-lg text-sm">
              </div>
              <div>
                <label class="block text-xs font-medium text-slate-600 mb-1">Other Deduction</label>
                <input [(ngModel)]="payForm.otherDeduction" type="number" class="w-full px-3 py-2 border rounded-lg text-sm">
              </div>
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">Payment Mode *</label>
              <select [(ngModel)]="payForm.paymentMode" class="w-full px-3 py-2 border rounded-lg text-sm">
                @for (m of paymentModes; track m) {
<option [value]="m">{{ m }}</option>
}
              </select>
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">Reference Number</label>
              <input [(ngModel)]="payForm.referenceNumber" class="w-full px-3 py-2 border rounded-lg text-sm">
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">Remarks</label>
              <textarea [(ngModel)]="payForm.remarks" rows="2" class="w-full px-3 py-2 border rounded-lg text-sm"></textarea>
            </div>
          </div>
          <div class="p-6 border-t flex justify-end gap-3">
            <button (click)="showPaymentModal = false" class="standard-action px-4 py-2 border rounded-lg text-sm">Cancel</button>
            <button (click)="submitPayment()" [disabled]="actionBusy"
                    class="standard-action px-4 py-2 bg-green-700 text-white rounded-lg text-sm hover:bg-green-800">
              {{ savingPayment ? 'Saving...' : 'Save Payment' }}
            </button>
          </div>
        </div>
      </div>
}

      <!-- Email Modal -->
      @if (showEmailModal) {
<div class="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
        <div class="bg-white rounded-xl shadow-xl w-full max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <div class="p-6 border-b flex items-center justify-between">
            <h2 class="text-lg font-bold">Send Invoice Email</h2>
            <button (click)="showEmailModal = false" class="compact-action text-slate-400 hover:text-slate-600" type="button" title="Close" aria-label="Close" data-action-label="Close" data-action-icon="x-mark"><ui-icon name="x-mark" [size]="20" /></button>
          </div>
          <div class="p-6 space-y-4">
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">To Email *</label>
              <input [(ngModel)]="emailForm.toEmail" type="email" class="w-full px-3 py-2 border rounded-lg text-sm">
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">CC Email</label>
              <input [(ngModel)]="emailForm.ccEmail" placeholder="a@x.com,b@y.com" class="w-full px-3 py-2 border rounded-lg text-sm">
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">BCC Email</label>
              <input [(ngModel)]="emailForm.bccEmail" placeholder="a@x.com,b@y.com" class="w-full px-3 py-2 border rounded-lg text-sm">
              <p class="mt-1 text-[11px] text-slate-500">Hidden from the client. CC recipients are visible to each other.</p>
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">Subject</label>
              <input [(ngModel)]="emailForm.subject" class="w-full px-3 py-2 border rounded-lg text-sm">
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">Body</label>
              <textarea [(ngModel)]="emailForm.body" rows="4" class="w-full px-3 py-2 border rounded-lg text-sm"></textarea>
            </div>
          </div>
          <div class="p-6 border-t flex justify-end gap-3">
            <button (click)="showEmailModal = false" class="standard-action px-4 py-2 border rounded-lg text-sm">Cancel</button>
            <button (click)="submitEmail()" [disabled]="actionBusy"
                    class="compact-action px-4 py-2 bg-purple-600 text-white rounded-lg text-sm hover:bg-purple-700" title="Send" aria-label="Send" data-action-label="Send" data-action-icon="send"><ui-icon name="send" [size]="20" /><span class="compact-action-label">
              {{ sendingEmail ? 'Sending...' : 'Send' }}
            </span></button>
          </div>
        </div>
      </div>
}
    </div>
} @else {

      <div class="p-6 space-y-4">
        <ui-page-header
          eyebrow="INVOICE DETAIL"
          title="Invoice"
          [breadcrumbs]="[{ label: 'Dashboard', route: '/accounts/dashboard' }, { label: 'Invoices', route: '/accounts/invoices' }, { label: 'Detail' }]" />
        <div class="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-10 text-center text-slate-500">
          @if (!loadError) {
            <div class="max-w-md mx-auto space-y-3">
              <div class="h-4 rounded bg-slate-100 animate-pulse"></div>
              <div class="h-4 w-2/3 mx-auto rounded bg-slate-100 animate-pulse"></div>
              <p class="text-xs text-slate-400 pt-2">Loading invoice…</p>
            </div>
          }
          @if (loadError) {
            <p class="text-red-600 font-medium">Could not load this invoice. It may have been deleted or you may not have access.</p>
            <button type="button" (click)="loadInvoice(invoiceId)"
                    class="mt-4 inline-flex items-center gap-1.5 px-4 py-2 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 hover:bg-slate-50 shadow-xs transition"
                    aria-label="Retry invoice">
              <ui-icon name="refresh" [size]="14" />
              <span>Retry</span>
            </button>
          }
        </div>
      </div>
    
}


  `,
})
export class BillingInvoiceViewComponent implements OnInit, OnDestroy {
  invoice: Invoice | null = null;
  payments: InvoicePayment[] = [];
  paymentModes = PAYMENT_MODES;
  loadError = false;
  invoiceId = '';
  approving = false;
  cancelling = false;
  private contextVersion = 0;
  private readonly contextChanged = new Subject<void>();
  private routeSubscription?: Subscription;
  private loadSubscription?: Subscription;

  showPaymentModal = false;
  savingPayment = false;
  payForm: any = {};

  showEmailModal = false;
  sendingEmail = false;
  emailForm: any = {};
  emailWarning = '';

  generatingPdf = false;
  showConversionModal = false;
  convertingProforma = false;
  conversionForm = {
    purchaseOrderNumber: '',
    invoiceDate: '',
    dueDate: '',
  };

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private svc: AccountsBillingService,
    private dialog: ConfirmDialogService,
    private toast: ToastService,
  ) {}

  ngOnInit(): void {
    this.routeSubscription = this.route.paramMap.subscribe(params => {
      this.contextVersion++;
      this.contextChanged.next();
      this.emailWarning = '';
      this.approving = this.cancelling = this.savingPayment = false;
      this.generatingPdf = this.sendingEmail = this.convertingProforma = false;
      this.showPaymentModal = this.showEmailModal = this.showConversionModal = false;
      this.invoiceId = params.get('id') || '';
      this.loadInvoice(this.invoiceId);
    });
  }

  ngOnDestroy(): void {
    this.contextVersion++;
    this.contextChanged.next();
    this.contextChanged.complete();
    this.routeSubscription?.unsubscribe();
    this.loadSubscription?.unsubscribe();
  }

  loadInvoice(id: string): void {
    this.loadSubscription?.unsubscribe();
    this.invoice = null;
    this.payments = [];
    this.loadError = false;
    if (!id) { this.loadError = true; return; }
    this.loadSubscription = this.svc.getInvoice(id).subscribe({
      next: (inv) => {
        if (!inv) { this.loadError = true; return; }
        this.invoice = inv;
        this.payments = inv.payments || [];
        this.resetPayForm();
        this.resetEmailForm();
      },
      error: (e) => { console.error('[billing] invoice load failed', e); this.loadError = true; },
    });
  }

  approve(): void {
    if (!this.invoice || this.invoice.invoiceStatus !== 'DRAFT' || this.actionBusy) return;
    this.approving = true;
    this.svc.approveInvoice(this.invoice.id).pipe(takeUntil(this.contextChanged)).subscribe({
      next: (inv) => { this.approving = false; this.invoice = inv; },
      error: (e) => { this.approving = false; this.reportError(e, 'Could not approve invoice'); },
    });
  }

  async cancel(): Promise<void> {
    if (!this.invoice || !this.canCancel() || this.actionBusy) return;
    const id = this.invoice.id;
    const version = this.contextVersion;
    this.cancelling = true;
    let ok: boolean;
    try {
      ok = await this.dialog.confirm(
      'Cancel Invoice',
      'Cancel this invoice?',
      { confirmText: 'Cancel Invoice', variant: 'danger' },
      );
    } catch (e) {
      if (version === this.contextVersion) { this.cancelling = false; this.reportError(e, 'Could not confirm cancellation'); }
      return;
    }
    if (version !== this.contextVersion) return;
    if (!ok || !this.canCancel()) { this.cancelling = false; return; }
    this.svc.cancelInvoice(id).pipe(takeUntil(this.contextChanged)).subscribe({
      next: (inv) => { this.cancelling = false; this.invoice = inv; },
      error: (e) => { this.cancelling = false; this.reportError(e, 'Could not cancel invoice'); },
    });
  }

  generatePdf(): void {
    if (!this.invoice || this.actionBusy) return;
    const id = this.invoice.id;
    this.generatingPdf = true;
    const invNum = this.invoice.invoiceNumber;
    this.svc.generatePdf(id).pipe(takeUntil(this.contextChanged)).subscribe({
      next: (blob: Blob) => {
        this.generatingPdf = false;
        try {
          const url = URL.createObjectURL(blob);
          // Open in new tab for preview
          window.open(url, '_blank');
          // Also trigger a download with a sensible filename
          const a = document.createElement('a');
          a.href = url;
          a.download = `${(invNum || 'invoice').replace(/[/\\]/g, '-')}.pdf`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          setTimeout(() => URL.revokeObjectURL(url), 60000);
        } catch (e) {
          console.error('[billing] PDF open failed', e);
        }
        this.loadInvoice(id);
      },
      error: (e) => {
        this.generatingPdf = false;
        console.error('[billing] generate PDF failed', e);
        this.toast.error('Failed to generate PDF. ' + (e?.error?.message || e?.message || ''));
      },
    });
  }

  openTaxInvoiceConversion(): void {
    if (!this.invoice || !this.canConvert() || this.actionBusy) return;
    if (this.invoice.convertedInvoice) {
      this.router.navigate([
        '/accounts/invoices',
        this.invoice.convertedInvoice.id,
      ]);
      return;
    }

    const invoiceDate = this.localDate(new Date());
    const dueDate = new Date(`${invoiceDate}T00:00:00`);
    dueDate.setDate(
      dueDate.getDate() + (this.invoice.billingClient?.paymentTermsDays ?? 30),
    );
    this.conversionForm = {
      purchaseOrderNumber: '',
      invoiceDate,
      dueDate: this.localDate(dueDate),
    };
    this.showConversionModal = true;
  }

  submitTaxInvoiceConversion(): void {
    if (
      !this.invoice ||
      !this.canConvert() || this.actionBusy ||
      !this.conversionForm.purchaseOrderNumber.trim() ||
      !this.conversionForm.invoiceDate
    ) {
      return;
    }

    this.convertingProforma = true;
    this.svc
      .convertProformaToTaxInvoice(this.invoice.id, {
        purchaseOrderNumber:
          this.conversionForm.purchaseOrderNumber.trim(),
        invoiceDate: this.conversionForm.invoiceDate,
        dueDate: this.conversionForm.dueDate || undefined,
      })
      .pipe(takeUntil(this.contextChanged)).subscribe({
        next: (taxInvoice) => {
          this.convertingProforma = false;
          this.showConversionModal = false;
          this.toast.success(
            `Tax Invoice ${taxInvoice.invoiceNumber} generated`,
          );
          this.router.navigate(['/accounts/invoices', taxInvoice.id]);
        },
        error: (e) => {
          this.convertingProforma = false;
          this.toast.error(
            e?.error?.message ||
              e?.message ||
              'Failed to generate Tax Invoice',
          );
        },
      });
  }

  resetPayForm(): void {
    this.payForm = {
      paymentDate: this.localDate(new Date()),
      amountReceived: Number(this.invoice?.balanceOutstanding || 0),
      tdsAmount: 0, otherDeduction: 0,
      paymentMode: 'BANK_TRANSFER', referenceNumber: '', remarks: '',
    };
  }

  submitPayment(): void {
    if (!this.invoice || !this.canRecordPayment() || this.actionBusy) return;
    const amount = Number(this.payForm.amountReceived);
    const tds = Number(this.payForm.tdsAmount ?? 0);
    const deduction = Number(this.payForm.otherDeduction ?? 0);
    if (!this.payForm.paymentDate || ![amount, tds, deduction].every(value =>
      Number.isFinite(value) && value >= 0 && Math.abs(value * 100 - Math.round(value * 100)) < 0.000001,
    ) || amount <= tds + deduction || amount - Number(this.invoice.balanceOutstanding) > 0.01) {
      this.toast.error('Enter a payment date and valid amounts. Deductions must be below the settled amount, which cannot exceed the balance.');
      return;
    }
    const id = this.invoice.id;
    this.savingPayment = true;
    this.svc.recordPayment(id, { ...this.payForm, amountReceived: amount, tdsAmount: tds, otherDeduction: deduction })
      .pipe(takeUntil(this.contextChanged)).subscribe({
      next: () => {
        this.savingPayment = false;
        this.showPaymentModal = false;
        this.loadInvoice(id);
      },
      error: (e) => { this.savingPayment = false; this.reportError(e, 'Could not record payment'); },
    });
  }

  openEmail(): void {
    if (!this.invoice || this.actionBusy) return;
    this.resetEmailForm();
    this.showEmailModal = true;
  }

  resetEmailForm(): void {
    const references = [
      this.invoice?.proformaReferenceNumber
        ? `Proforma ${this.invoice.proformaReferenceNumber}`
        : '',
      this.invoice?.purchaseOrderNumber
        ? `PO ${this.invoice.purchaseOrderNumber}`
        : '',
    ].filter(Boolean);
    this.emailForm = {
      requestId: crypto.randomUUID(),
      toEmail: this.invoice?.billingClient?.billingEmail || '',
      ccEmail: this.invoice?.billingClient?.ccEmail || '',
      // Prefilled from the client so a standing blind copy is not forgotten on
      // a one-off send; still editable for this invoice only.
      bccEmail: this.invoice?.billingClient?.bccEmail || '',
      subject: this.invoice
        ? `Invoice ${this.invoice.invoiceNumber}${
            references.length ? ` | ${references.join(' | ')}` : ''
          } from StatCo Solutions`
        : '',
      body: '',
    };
  }

  submitEmail(): void {
    if (!this.invoice || this.actionBusy) return;
    this.emailForm.requestId ||= crypto.randomUUID();
    const id = this.invoice.id;
    this.sendingEmail = true;
    this.svc.sendInvoiceEmail(id, this.emailForm).pipe(takeUntil(this.contextChanged)).subscribe({
      next: (result) => {
        this.sendingEmail = false;
        if (!result?.success) {
          this.toast.error(result?.error || 'Invoice email was not sent');
          return;
        }
        this.showEmailModal = false;
        this.emailWarning = result.statusUpdatePending
          ? (result.warning || 'The mail server accepted this email, but its saved status needs reconciliation. Do not resend; contact your administrator.')
          : '';
        if (this.emailWarning) this.toast.warning('Email accepted; status update pending');
        else this.toast.success('Invoice email sent');
        this.loadInvoice(id);
      },
      error: (e) => { this.sendingEmail = false; this.reportError(e, 'Could not send invoice email'); },
    });
  }

  fmt(n: any): string {
    return (+n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  // Mirrors the backend EDITABLE_STATUSES guard in invoices.service.ts —
  // invoices with recorded payments or that are cancelled cannot be edited.
  isEditable(): boolean {
    if (!this.invoice) return false;
    const editableStatuses = ['DRAFT', 'APPROVED', 'GENERATED', 'EMAILED', 'OVERDUE'];
    return (
      editableStatuses.includes(this.invoice.invoiceStatus) &&
      this.invoice.paymentStatus === 'UNPAID'
    );
  }

  get actionBusy(): boolean {
    return this.approving || this.cancelling || this.savingPayment || this.sendingEmail || this.generatingPdf || this.convertingProforma;
  }

  canCancel(): boolean {
    return !!this.invoice && !['CANCELLED', 'PAID', 'PARTIALLY_PAID'].includes(this.invoice.invoiceStatus)
      && this.invoice.paymentStatus === 'UNPAID' && Number(this.invoice.amountReceived) === 0;
  }

  canRecordPayment(): boolean {
    return !!this.invoice && this.invoice.invoiceType !== 'PROFORMA'
      && !['DRAFT', 'CANCELLED', 'PAID'].includes(this.invoice.invoiceStatus)
      && this.invoice.paymentStatus !== 'PAID' && Number(this.invoice.balanceOutstanding) > 0;
  }

  canConvert(): boolean {
    return !!this.invoice && this.invoice.invoiceType === 'PROFORMA'
      && (!!this.invoice.convertedInvoice || (this.invoice.invoiceStatus !== 'CANCELLED' && this.invoice.paymentStatus === 'UNPAID'));
  }

  openPayment(): void {
    if (!this.canRecordPayment() || this.actionBusy) return;
    this.resetPayForm();
    this.showPaymentModal = true;
  }

  private reportError(error: any, fallback: string): void {
    const message = error?.error?.message;
    this.toast.error(Array.isArray(message) ? message.join('. ') : message || fallback);
  }

  private localDate(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
}
