import { Component, OnInit, ChangeDetectionStrategy } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { AccountsBillingService } from '../services/accounts-billing.service';
import { INDIAN_STATES } from '../models/billing.models';

@Component({
  selector: 'app-billing-settings',
  standalone: true,
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="p-6 space-y-6">
      <div class="flex items-center justify-between">
        <div>
          <h1 class="text-2xl font-bold text-slate-800">Billing Settings</h1>
          <p class="text-sm text-slate-500 mt-1">
            Company profile, bank details, invoice numbering
          </p>
        </div>
      </div>

      @if (settings) {
<div class="bg-white rounded-xl border p-6 space-y-6">
        <!-- Company Info -->
        <div>
          <h2 class="text-lg font-semibold text-slate-700 mb-4">Company Information</h2>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">Legal Name</label>
              <input
                [(ngModel)]="settings.legalName"
                class="w-full px-3 py-2 border rounded-lg text-sm"
              />
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">Trade Name</label>
              <input
                [(ngModel)]="settings.tradeName"
                class="w-full px-3 py-2 border rounded-lg text-sm"
              />
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">GSTIN</label>
              <input
                [(ngModel)]="settings.gstin"
                class="w-full px-3 py-2 border rounded-lg text-sm"
                maxlength="15"
              />
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">PAN</label>
              <input
                [(ngModel)]="settings.pan"
                class="w-full px-3 py-2 border rounded-lg text-sm"
                maxlength="10"
              />
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">State</label>
              <select
                [(ngModel)]="settings.stateCode"
                (change)="onStateChange()"
                class="w-full px-3 py-2 border rounded-lg text-sm"
              >
                @for (s of states; track s) {
<option [value]="s.code">
                  {{ s.name }} ({{ s.code }})
                </option>
}
              </select>
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">Email</label>
              <input
                [(ngModel)]="settings.email"
                type="email"
                class="w-full px-3 py-2 border rounded-lg text-sm"
              />
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">Phone</label>
              <input
                [(ngModel)]="settings.phone"
                class="w-full px-3 py-2 border rounded-lg text-sm"
              />
            </div>
          </div>
          <div class="mt-4">
            <label class="block text-xs font-medium text-slate-600 mb-1">Address</label>
            <textarea
              [(ngModel)]="settings.address"
              rows="2"
              class="w-full px-3 py-2 border rounded-lg text-sm"
            ></textarea>
          </div>
        </div>

        <!-- Bank Details -->
        <div>
          <h2 class="text-lg font-semibold text-slate-700 mb-4">Bank Details</h2>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">Account Name</label>
              <input
                [(ngModel)]="settings.bankAccountName"
                class="w-full px-3 py-2 border rounded-lg text-sm"
              />
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">Bank Name</label>
              <input
                [(ngModel)]="settings.bankName"
                class="w-full px-3 py-2 border rounded-lg text-sm"
              />
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">Account Number</label>
              <input
                [(ngModel)]="settings.accountNumber"
                class="w-full px-3 py-2 border rounded-lg text-sm"
              />
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">IFSC Code</label>
              <input
                [(ngModel)]="settings.ifscCode"
                class="w-full px-3 py-2 border rounded-lg text-sm"
              />
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">Branch</label>
              <input
                [(ngModel)]="settings.branchName"
                class="w-full px-3 py-2 border rounded-lg text-sm"
              />
            </div>
          </div>
        </div>

        <!-- Invoice Numbering -->
        <div>
          <h2 class="text-lg font-semibold text-slate-700 mb-4">Invoice Numbering & Defaults</h2>
          <p class="text-xs text-slate-500 mb-3">
            Generated invoice numbers are limited to 16 characters.
          </p>
          <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">Invoice Prefix</label>
              <input
                [(ngModel)]="settings.invoicePrefix"
                maxlength="12"
                class="w-full px-3 py-2 border rounded-lg text-sm"
              />
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">Proforma Prefix</label>
              <input
                [(ngModel)]="settings.proformaPrefix"
                maxlength="12"
                class="w-full px-3 py-2 border rounded-lg text-sm"
              />
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1"
                >Credit Note Prefix</label
              >
              <input
                [(ngModel)]="settings.creditNotePrefix"
                maxlength="12"
                class="w-full px-3 py-2 border rounded-lg text-sm"
              />
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1"
                >Default GST Rate (%)</label
              >
              <input
                [(ngModel)]="settings.defaultGstRate"
                type="number"
                class="w-full px-3 py-2 border rounded-lg text-sm"
              />
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1"
                >Default Payment Terms (days)</label
              >
              <input
                [(ngModel)]="settings.defaultPaymentTermsDays"
                type="number"
                class="w-full px-3 py-2 border rounded-lg text-sm"
              />
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">Default SAC Code</label>
              <input
                [(ngModel)]="settings.defaultSacCode"
                class="w-full px-3 py-2 border rounded-lg text-sm"
              />
            </div>
          </div>
        </div>

        <!-- Signatory & Terms -->
        <div>
          <h2 class="text-lg font-semibold text-slate-700 mb-4">Signatory & Terms</h2>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1"
                >Authorized Signatory Name</label
              >
              <input
                [(ngModel)]="settings.authorizedSignatoryName"
                class="w-full px-3 py-2 border rounded-lg text-sm"
              />
            </div>
            <div>
              <label class="block text-xs font-medium text-slate-600 mb-1">Designation</label>
              <input
                [(ngModel)]="settings.authorizedSignatoryDesignation"
                class="w-full px-3 py-2 border rounded-lg text-sm"
              />
            </div>
          </div>
          <div class="mt-4">
            <label class="block text-xs font-medium text-slate-600 mb-1">Terms & Conditions</label>
            <textarea
              [(ngModel)]="settings.termsAndConditions"
              rows="3"
              class="w-full px-3 py-2 border rounded-lg text-sm"
            ></textarea>
          </div>
          <div class="mt-4">
            <label class="block text-xs font-medium text-slate-600 mb-1">Notes / Footer Text</label>
            <textarea
              [(ngModel)]="settings.notesFooter"
              rows="2"
              class="w-full px-3 py-2 border rounded-lg text-sm"
            ></textarea>
          </div>
        </div>

        <div class="flex justify-end">
          @if (errorMessage) {
<p class="mr-4 self-center text-sm text-red-600">
            {{ errorMessage }}
          </p>
}
          <button
            (click)="save()"
            [disabled]="saving"
            class="standard-action px-6 py-2.5 bg-brand-600 text-white rounded-lg text-sm hover:bg-brand-700 disabled:opacity-50"
          >
            {{ saving ? 'Saving...' : 'Save Settings' }}
          </button>
        </div>
      </div>
}
    </div>
  `,
})
export class BillingSettingsComponent implements OnInit {
  // Initialise with empty defaults so the form always renders, even before the
  // API response arrives or when no settings row exists yet.
  settings: any = {
    legalName: '',
    tradeName: '',
    gstin: '',
    pan: '',
    address: '',
    stateCode: '36',
    stateName: 'Telangana',
    email: '',
    phone: '',
    bankAccountName: '',
    bankName: '',
    accountNumber: '',
    ifscCode: '',
    branchName: '',
    invoicePrefix: 'STS/INV',
    proformaPrefix: 'STS/PI',
    creditNotePrefix: 'STS/CN',
    defaultGstRate: 18,
    defaultPaymentTermsDays: 30,
    defaultSacCode: '',
    authorizedSignatoryName: '',
    authorizedSignatoryDesignation: '',
    termsAndConditions: '',
    notesFooter: '',
  };
  states = INDIAN_STATES;
  saving = false;
  errorMessage = '';

  constructor(private svc: AccountsBillingService) {}

  ngOnInit(): void {
    this.svc.getSettings().subscribe({
      next: (s) => {
        if (s) this.settings = s;
      },
      error: () => {
        /* keep defaults so form still renders */
      },
    });
  }

  onStateChange(): void {
    const st = this.states.find((s) => s.code === this.settings.stateCode);
    if (st) this.settings.stateName = st.name;
  }

  save(): void {
    this.errorMessage = '';
    this.saving = true;
    this.svc.updateSettings(this.settings).subscribe({
      next: (s) => {
        this.settings = s;
        this.saving = false;
      },
      error: (err) => {
        this.errorMessage = err?.error?.message || 'Unable to save billing settings';
        this.saving = false;
      },
    });
  }
}
