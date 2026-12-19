import { I18N_PIPES } from '../../../core/i18n/i18n.pipes';
import { injectI18n } from '../../../core/i18n/i18n.service';
import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject } from 'rxjs';
import { finalize, takeUntil } from 'rxjs/operators';
import { EssApiService, EssProfile } from '../ess-api.service';
import { PageHeaderComponent } from '../../../shared/ui';

@Component({
  selector: 'app-ess-profile',
  standalone: true,
  imports: [...I18N_PIPES, IconComponent, CommonModule, FormsModule, PageHeaderComponent],
  template: `
    <div class="max-w-4xl mx-auto space-y-6">
      <ui-page-header [title]="'My Profile' | t" [subtitle]="'Personal, employment, and bank details' | t">
        @if (emp && !editing) {
          <button (click)="startEdit()"
            class="compact-action px-4 py-2 text-sm font-medium text-white bg-brand-600 rounded-lg hover:bg-brand-700 transition" [title]="'Edit Profile' | t" [attr.aria-label]="'Edit Profile' | t" data-action-label="Edit Profile" data-action-icon="pencil"><ui-icon name="pencil" [size]="20" /></button>
        }
        @if (emp && editing) {
          <button (click)="cancelEdit()"
            class="standard-action px-4 py-2 text-sm font-medium text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200 transition">
            {{ 'Cancel' | t }}
          </button>
          <button (click)="saveEdit()" [disabled]="saving"
            class="standard-action px-4 py-2 text-sm font-medium text-white bg-green-700 rounded-lg hover:bg-green-800 transition disabled:opacity-50">
            {{ saving ? 'Saving...' : 'Save Changes' }}
          </button>
        }
      </ui-page-header>

      @if (loading) {
<div class="text-gray-500 text-sm">{{ 'Loading...' | t }}</div>
}
      @if (error) {
<div class="bg-red-50 text-red-700 p-3 rounded-lg text-sm">{{ error }}</div>
}
      @if (saveSuccess) {
<div class="bg-green-50 text-green-700 p-3 rounded-lg text-sm">{{ 'Profile updated successfully.' | t }}</div>
}

      @if (emp && !loading) {

        <!-- Personal -->
        <div class="info-card">
          <h2 class="card-title">{{ 'Personal Information' | t }}</h2>
          <div class="info-grid">
            <div class="info-row"><span class="label">{{ 'Name as per Aadhaar' | t }}</span><span class="value">{{ emp.name }}</span></div>
            <div class="info-row"><span class="label">{{ 'Employee Code' | t }}</span><span class="value font-mono">{{ emp.employeeCode }}</span></div>
            <div class="info-row"><span class="label">{{ 'Gender' | t }}</span><span class="value">{{ emp.gender || '-' }}</span></div>
            <div class="info-row"><span class="label">{{ 'Date of Birth (as per Aadhaar)' | t }}</span><span class="value">{{ emp.dateOfBirth || '-' }}</span></div>
            <div class="info-row"><span class="label">{{ 'Father’s Name' | t }}</span><span class="value">{{ emp.fatherName || '-' }}</span></div>
            <div class="info-row">
              <span class="label">{{ 'Marital Status' | t }}</span>
              @if (!editing) {
<span class="value">{{ emp.maritalStatus || '-' }}</span>
}
              @if (editing) {
<div class="edit-field">
                <select id="ess-marital" name="maritalStatus" [(ngModel)]="editForm.maritalStatus" class="edit-input">
                  <option value="">{{ '- Select -' | t }}</option>
                  <option value="MARRIED">{{ 'Married' | t }}</option>
                  <option value="UNMARRIED">{{ 'Unmarried' | t }}</option>
                  <option value="WIDOW">{{ 'Widow' | t }}</option>
                  <option value="WIDOWER">{{ 'Widower' | t }}</option>
                </select>
              </div>
}
            </div>
            <div class="info-row">
              <span class="label">{{ 'Phone' | t }}</span>
              @if (!editing) {
<span class="value">{{ emp.phone || '-' }}</span>
}
              @if (editing) {
<div class="edit-field">
                <input id="ess-phone" name="phone" autocomplete="tel" [(ngModel)]="editForm.phone" class="edit-input" [class.border-red-500]="phoneError" placeholder="e.g. +919876543210" />
                @if (phoneError) {
<p class="text-xs text-red-600 bg-red-50 px-2 py-0.5 rounded mt-1">{{ phoneError }}</p>
}
              </div>
}
            </div>
            <div class="info-row">
              <span class="label">{{ 'Email' | t }}</span>
              @if (!editing) {
<span class="value">{{ emp.email || '-' }}</span>
}
              @if (editing) {
<div class="edit-field">
                <input id="ess-email" name="email" autocomplete="email" [(ngModel)]="editForm.email" class="edit-input" [class.border-red-500]="editEmailError" [placeholder]="'Email' | t" />
                @if (editEmailError) {
<p class="text-xs text-red-600 bg-red-50 px-2 py-0.5 rounded mt-1">{{ editEmailError }}</p>
}
              </div>
}
            </div>
          </div>
        </div>

        <!-- Employment -->
        <div class="info-card">
          <h2 class="card-title">{{ 'Employment Details' | t }}</h2>
          <div class="info-grid">
            <div class="info-row"><span class="label">{{ 'Designation' | t }}</span><span class="value">{{ emp.designation || '-' }}</span></div>
            <div class="info-row"><span class="label">{{ 'Department' | t }}</span><span class="value">{{ emp.department || '-' }}</span></div>
            <div class="info-row"><span class="label">{{ 'Date of Joining' | t }}</span><span class="value">{{ emp.dateOfJoining ? (emp.dateOfJoining | date:'dd/MM/yyyy') : '-' }}</span></div>
            @if (emp.dateOfExit) {
<div class="info-row"><span class="label">{{ 'Date of Exit' | t }}</span><span class="value text-red-600">{{ emp.dateOfExit }}</span></div>
}
            <div class="info-row"><span class="label">{{ 'State' | t }}</span><span class="value">{{ emp.stateCode || '-' }}</span></div>
            <div class="info-row"><span class="label">{{ 'Status' | t }}</span>
              <span class="value" [class.text-green-600]="emp.isActive" [class.text-red-600]="!emp.isActive">
                {{ emp.isActive ? 'Active' : 'Inactive' }}
              </span>
            </div>
          </div>
        </div>

        <!-- Identity -->
        <div class="info-card">
          <h2 class="card-title">{{ 'Identity & Statutory' | t }}</h2>
          <div class="info-grid">
            <div class="info-row"><span class="label">{{ 'Aadhaar' | t }}</span><span class="value font-mono">{{ emp.aadhaar || '-' }}</span></div>
            <div class="info-row"><span class="label">{{ 'PAN' | t }}</span><span class="value font-mono">{{ emp.pan || '-' }}</span></div>
            <div class="info-row"><span class="label">UAN</span><span class="value font-mono">{{ emp.uan || '-' }}</span></div>
            <div class="info-row"><span class="label">{{ 'ESIC IP Number' | t }}</span><span class="value font-mono">{{ emp.esic || '-' }}</span></div>
            <div class="info-row"><span class="label">{{ 'PF Applicable' | t }}</span><span class="value">{{ emp.pfApplicable ? 'Yes' : 'No' }}</span></div>
            <div class="info-row"><span class="label">{{ 'PF Registered' | t }}</span><span class="value">{{ emp.pfRegistered ? 'Yes' : 'No' }}</span></div>
            @if (emp.pfServiceStartDate) {
<div class="info-row"><span class="label">{{ 'PF Service Start Date' | t }}</span><span class="value font-mono">{{ emp.pfServiceStartDate | date:'dd/MM/yyyy' }}</span></div>
}
            @if (emp.basicAtPfStart !== null && emp.basicAtPfStart !== undefined) {
<div class="info-row"><span class="label">{{ 'Basic Salary at PF Start' | t }}</span><span class="value">₹{{ emp.basicAtPfStart | number:'1.2-2' }}</span></div>
}
            <div class="info-row"><span class="label">{{ 'ESI Applicable' | t }}</span><span class="value">{{ emp.esiApplicable ? 'Yes' : 'No' }}</span></div>
            <div class="info-row"><span class="label">{{ 'ESI Registered' | t }}</span><span class="value">{{ emp.esiRegistered ? 'Yes' : 'No' }}</span></div>
          </div>
        </div>

        <!-- Bank -->
        <div class="info-card">
          <h2 class="card-title">{{ 'Bank Details' | t }}</h2>
          <div class="info-grid">
            <div class="info-row">
              <span class="label">{{ 'Bank Name' | t }}</span>
              @if (!editing) {
<span class="value">{{ emp.bankName || '-' }}</span>
}
              @if (editing) {
<input autocomplete="off" id="ess-bank-name" name="bankName" [(ngModel)]="editForm.bankName" class="edit-input" [placeholder]="'Bank Name' | t" />
}
            </div>
            <div class="info-row">
              <span class="label">{{ 'Account Number' | t }}</span>
              @if (!editing || emp.bankAccount) {
<span class="value font-mono">{{ emp.bankAccount || '-' }}</span>
}
              @if (editing && !emp.bankAccount) {
<input autocomplete="off" id="ess-bank-account" name="bankAccount" [(ngModel)]="editForm.bankAccount" class="edit-input" [placeholder]="'Account Number' | t" />
}
            </div>
            <div class="info-row">
              <span class="label">{{ 'IFSC' | t }}</span>
              @if (!editing || emp.ifsc) {
<span class="value font-mono">{{ emp.ifsc || '-' }}</span>
}
              @if (editing && !emp.ifsc) {
<input autocomplete="off" id="ess-ifsc" name="ifsc" [(ngModel)]="editForm.ifsc" class="edit-input" [placeholder]="'IFSC Code' | t" />
}
            </div>
          </div>
          @if (editing && (emp.bankAccount || emp.ifsc)) {
            <p class="text-xs text-gray-500 mt-2">{{ 'Existing bank account / IFSC details can only be updated by HR or Payroll.' | t }}</p>
          }
        </div>

}
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [`
    .info-card {
      background: white;
      border: 1px solid #e5e7eb;
      border-radius: 12px;
      padding: 20px 24px;
    }
    .card-title {
      font-size: 14px;
      font-weight: 600;
      color: #5b6472;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      margin-bottom: 16px;
    }
    .info-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
    }
    .info-row {
      display: flex;
      justify-content: space-between;
      padding: 6px 0;
      border-bottom: 1px solid #f9fafb;
      font-size: 14px;
    }
    .label { color: #5b6472; }
    .value { color: #111827; font-weight: 500; text-align: right; }
    @media (max-width: 640px) {
      .info-grid { grid-template-columns: 1fr; }
    }
    .edit-input {
      border: 1px solid #d1d5db;
      border-radius: 6px;
      padding: 4px 10px;
      font-size: 14px;
      text-align: right;
      width: 200px;
      color: #111827;
    }
    .edit-input:focus {
      border-color: #3b82f6;
      outline: none;
      box-shadow: 0 0 0 2px rgba(59, 130, 246, 0.2);
    }
  `],
})
export class EssProfileComponent implements OnInit, OnDestroy {
  protected readonly i18n = injectI18n();
  emp: EssProfile | null = null;
  loading = false;
  error = '';
  editing = false;
  saving = false;
  saveSuccess = false;
  editForm: any = {};
  private readonly destroy$ = new Subject<void>();

  constructor(private api: EssApiService, private cdr: ChangeDetectorRef) {}

  ngOnInit(): void {
    this.loading = true;
    this.api.getProfile()
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => { this.loading = false; this.cdr.detectChanges(); }),
      )
      .subscribe({
        next: (p) => { this.loading = false; this.emp = p; },
        error: () => { this.loading = false; this.error = this.i18n.t('Failed to load profile'); },
      });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  startEdit(): void {
    if (!this.emp) return;
    this.editing = true;
    this.saveSuccess = false;
    this.editForm = {
      phone: this.emp.phone || '',
      email: this.emp.email || '',
      bankName: this.emp.bankName || '',
      bankAccount: this.emp.bankAccount || '',
      ifsc: this.emp.ifsc || '',
      maritalStatus: this.emp.maritalStatus || '',
    };
  }

  cancelEdit(): void {
    this.editing = false;
    this.editForm = {};
  }

  get phoneError(): string {
    const v = (this.editForm.phone || '').trim();
    if (!v) return '';
    const cleaned = v.replace(/[\s-]/g, '');
    if (!/^\+\d{1,3}[6-9]\d{9}$/.test(cleaned)) return 'Phone must include country code + 10 digits (e.g. +919876543210)';
    return '';
  }

  get editEmailError(): string {
    const v = (this.editForm.email || '').trim();
    if (!v) return '';
    if (!v.includes('@')) return 'Email must include @ symbol';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return 'Please enter a valid email address';
    return '';
  }

  saveEdit(): void {
    if (!this.emp) return;
    if (this.phoneError) {
      this.error = this.phoneError;
      return;
    }
    if (this.editEmailError) {
      this.error = this.editEmailError;
      return;
    }
    this.saving = true;
    this.saveSuccess = false;
    // Merge edits into profile for optimistic UI, then persist
    const payload: Record<string, unknown> = { ...this.editForm };
    if (this.emp.bankAccount) delete payload['bankAccount'];
    if (this.emp.ifsc) delete payload['ifsc'];
    this.api.updateProfile(payload)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => { this.saving = false; this.cdr.detectChanges(); }),
      )
      .subscribe({
        next: () => {
          // Apply edits locally
          Object.assign(this.emp!, this.editForm);
          this.editing = false;
          this.saveSuccess = true;
          setTimeout(() => { this.saveSuccess = false; this.cdr.detectChanges(); }, 3000);
        },
        error: () => {
          this.error = this.i18n.t('Failed to save profile changes.');
        },
      });
  }
}
