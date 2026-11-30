import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, ActivatedRoute } from '@angular/router';
import { Subject } from 'rxjs';
import { finalize, takeUntil } from 'rxjs/operators';
import { ClientEmployeesService, Employee, EmployeeNomination } from '../../client/employees/client-employees.service';
import { describeApiError } from '../../../shared/utils/api-error.util';
import {
  ActionButtonComponent,
  StatusBadgeComponent,
  LoadingSpinnerComponent,
  ModalComponent,
  FormInputComponent,
  FormSelectComponent,
} from '../../../shared/ui';
import { ToastService } from '../../../shared/toast/toast.service';
import { ConfirmDialogService } from '../../../shared/ui/confirm-dialog/confirm-dialog.service';

@Component({
  selector: 'app-branch-employee-detail',
  standalone: true,
  imports: [IconComponent,
    CommonModule,
    FormsModule,
    ActionButtonComponent,
    StatusBadgeComponent,
    LoadingSpinnerComponent,
    ModalComponent,
    FormInputComponent,
    FormSelectComponent,
  ],
  template: `
    <div class="page">
      <!-- Back Button -->
      <button (click)="goBack()"
        class="standard-action flex items-center gap-1 text-sm text-gray-500 hover:text-brand-800 mb-4 transition-colors">
        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 19l-7-7 7-7"/>
        </svg>
        Back to Employees
      </button>

      @if (loading) {
<ui-loading-spinner text="Loading employee..." size="lg"></ui-loading-spinner>
}

      <!-- Error -->
      @if (error && !loading) {
<div
           class="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl mb-6 flex items-center justify-between">
        <span>{{ error }}</span>
        <button (click)="goBack()" class="standard-action text-red-800 font-semibold hover:underline ml-4">Go Back</button>
      </div>
}

      @if (emp && !loading) {

        <!-- Header Card -->
        <div class="header-card">
          <div class="header-top">
            <div class="header-info">
              <div class="header-name">
                {{ emp.name }}
                <ui-status-badge [status]="emp.isActive ? 'ACTIVE' : 'INACTIVE'" class="ml-2"></ui-status-badge>
                @if (emp.approvalStatus === 'PENDING') {
<span class="ml-2 inline-flex px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">Pending Approval</span>
}
                @if (emp.approvalStatus === 'REJECTED') {
<span class="ml-2 inline-flex px-2 py-0.5 rounded-full text-xs font-semibold bg-red-100 text-red-700">Rejected</span>
}
              </div>
              <div class="header-meta">{{ emp.employeeCode }}</div>
              @if (emp.designation || emp.department) {
<div class="header-meta">
                {{ emp.designation || '' }}@if (emp.designation && emp.department) {
<span> &middot; </span>
}{{ emp.department || '' }}
              </div>
}
            </div>
            <div class="header-actions">
              <ui-button variant="primary" (clicked)="editEmployee()" icon="pencil" [iconOnly]="true" label="Edit">Edit</ui-button>
              <ui-button variant="outline" [disabled]="downloadingLetter" (clicked)="downloadAppointmentLetter()" icon="document" [iconOnly]="true" label="Appointment Letter (PDF)">
                {{ downloadingLetter ? 'Downloading...' : 'Appointment Letter (PDF)' }}
              </ui-button>
              <ui-button variant="outline" [disabled]="downloadingDocx" (clicked)="downloadAppointmentLetterDocx()" icon="document" [iconOnly]="true" label="Appointment Letter (Word)">
                {{ downloadingDocx ? 'Downloading...' : 'Appointment Letter (Word)' }}
              </ui-button>
              @if (emp.isActive && emp.approvalStatus !== 'PENDING') {
<ui-button variant="secondary" [disabled]="provisioningEss || !hasValidEmail()" (clicked)="provisionEssLogin()"
                [title]="hasValidEmail() ? 'Create ESS login for this employee' : 'Add a valid employee email first to create ESS login'" icon="plus" [iconOnly]="true" label="Create ESS Login">
                {{ provisioningEss ? 'Creating...' : 'Create ESS Login' }}
              </ui-button>
}
              @if (emp.isActive) {
<ui-button variant="danger" (clicked)="confirmDeactivate()" icon="user-minus" [iconOnly]="true" label="Mark Exit">Mark Exit</ui-button>
}
            </div>
          </div>
        </div>

        <!-- ESS Credentials Card -->
        @if (essResult?.generatedPassword) {
<div class="ess-credentials-card">
          <div class="ess-cred-header">
            <div class="flex items-center gap-2">
              <svg class="w-5 h-5 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/>
              </svg>
              <h4 class="text-sm font-semibold text-green-800">ESS Login Created Successfully</h4>
            </div>
            <button (click)="essResult = null" class="text-gray-400 hover:text-gray-600 p-1">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/>
              </svg>
            </button>
          </div>
          <p class="text-xs text-amber-700 mb-3">
            <svg class="w-3.5 h-3.5 inline -mt-0.5 mr-1" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>
            </svg>
            Copy these credentials now. The password will not be shown again.
          </p>
          <div class="ess-cred-fields">
            <div class="ess-cred-row">
              <span class="ess-cred-label">Email</span>
              <span class="ess-cred-value">{{ essResult.email }}</span>
              <button class="compact-action ess-copy-btn" (click)="copyCredential(essResult.email)" title="Copy email" aria-label="Copy email" data-action-label="Copy email" data-action-icon="clipboard"><ui-icon name="clipboard" [size]="20" /></button>
            </div>
            <div class="ess-cred-row">
              <span class="ess-cred-label">Password</span>
              <span class="ess-cred-value font-mono">{{ essResult.generatedPassword }}</span>
              <button class="compact-action ess-copy-btn" (click)="copyCredential(essResult.generatedPassword)" title="Copy password" aria-label="Copy password" data-action-label="Copy password" data-action-icon="clipboard"><ui-icon name="clipboard" [size]="20" /></button>
            </div>
          </div>
        </div>
}

        <!-- Profile -->
        <div class="info-grid">
          <div class="info-section">
            <h4 class="info-section-title">Personal Information</h4>
            <div class="info-rows">
              <div class="info-row"><span class="info-label">Name as per Aadhaar</span><span class="info-value">{{ emp.name }}</span></div>
              <div class="info-row"><span class="info-label">Gender</span><span class="info-value">{{ emp.gender || '-' }}</span></div>
              <div class="info-row"><span class="info-label">Date of Birth (as per Aadhaar)</span><span class="info-value">{{ emp.dateOfBirth || '-' }}</span></div>
              <div class="info-row"><span class="info-label">Father's Name</span><span class="info-value">{{ emp.fatherName || '-' }}</span></div>
            </div>
          </div>

          <div class="info-section">
            <h4 class="info-section-title">Contact</h4>
            <div class="info-rows">
              <div class="info-row"><span class="info-label">Phone</span><span class="info-value">{{ emp.phone || '-' }}</span></div>
              <div class="info-row"><span class="info-label">Email</span><span class="info-value">{{ emp.email || '-' }}</span></div>
            </div>
          </div>

          <div class="info-section">
            <h4 class="info-section-title">Identity Documents</h4>
            <div class="info-rows">
              <div class="info-row"><span class="info-label">Aadhaar</span><span class="info-value">{{ emp.aadhaar || '-' }}</span></div>
              <div class="info-row"><span class="info-label">PAN</span><span class="info-value">{{ emp.pan || '-' }}</span></div>
              <div class="info-row"><span class="info-label">UAN</span><span class="info-value">{{ emp.uan || '-' }}</span></div>
              <div class="info-row"><span class="info-label">ESIC IP Number</span><span class="info-value">{{ emp.esic || '-' }}</span></div>
            </div>
          </div>

          <div class="info-section">
            <h4 class="info-section-title">Employment</h4>
            <div class="info-rows">
              <div class="info-row"><span class="info-label">Employee Code</span><span class="info-value font-mono">{{ emp.employeeCode }}</span></div>
              <div class="info-row"><span class="info-label">Payroll Category</span><span class="info-value">{{ emp.payrollCategory === 'INTERN' ? 'Intern' : 'Regular' }}</span></div>
              <div class="info-row"><span class="info-label">{{ emp.payrollCategory === 'INTERN' ? 'Monthly Stipend' : 'Monthly Gross' }}</span><span class="info-value">{{ emp.monthlyGross !== null && emp.monthlyGross !== undefined ? (emp.monthlyGross | number:'1.2-2') : '-' }}</span></div>
              <div class="info-row"><span class="info-label">Designation</span><span class="info-value">{{ emp.designation || '-' }}</span></div>
              <div class="info-row"><span class="info-label">Department</span><span class="info-value">{{ emp.department || '-' }}</span></div>
              <div class="info-row"><span class="info-label">Date of Joining</span><span class="info-value">{{ emp.dateOfJoining ? (emp.dateOfJoining | date:'dd/MM/yyyy') : '-' }}</span></div>
              @if (emp.dateOfExit) {
<div class="info-row"><span class="info-label">Date of Exit</span><span class="info-value text-red-600">{{ emp.dateOfExit }}</span></div>
}
              @if (emp.exitReason) {
<div class="info-row"><span class="info-label">Exit Reason</span><span class="info-value text-red-600">{{ emp.exitReason }}</span></div>
}
              <div class="info-row"><span class="info-label">State</span><span class="info-value">{{ emp.stateCode || '-' }}</span></div>
            </div>
          </div>

          <div class="info-section">
            <h4 class="info-section-title">Bank Details</h4>
            <div class="info-rows">
              <div class="info-row"><span class="info-label">Bank Name</span><span class="info-value">{{ emp.bankName || '-' }}</span></div>
              <div class="info-row"><span class="info-label">Account Number</span><span class="info-value font-mono">{{ emp.bankAccount || '-' }}</span></div>
              <div class="info-row"><span class="info-label">IFSC</span><span class="info-value font-mono">{{ emp.ifsc || '-' }}</span></div>
            </div>
          </div>
        </div>

        <!-- Nominations -->
        <div class="nom-section">
          <div class="nom-section-header">
            <h4 class="info-section-title" style="margin:0">Nominations</h4>
            @if (!loadingNoms && nominations.length) {
<span class="text-xs text-gray-500">{{ nominations.length }} record(s)</span>
}
            <ui-button variant="primary" size="sm" class="ml-auto" (clicked)="openNomForm()" icon="plus" [iconOnly]="true" label="Add Nomination">
              + Add Nomination
            </ui-button>
          </div>
          @if (loadingNoms) {
<ui-loading-spinner text="Loading nominations..."></ui-loading-spinner>
}
          @if (!loadingNoms && nomsError) {
<div class="text-sm text-red-600" role="alert">Could not load nominations: {{ nomsError }}</div>
}
          @if (!loadingNoms && !nomsError && nominations.length === 0) {
<div class="text-sm text-gray-500">
            No nominations recorded for this employee yet.
          </div>
}
          @if (!loadingNoms && nominations.length) {
<div class="nom-list">
            @for (nom of nominations; track nom) {
<div class="nom-row">
              <div class="nom-row-info">
                <ui-status-badge [status]="nom.nominationType"></ui-status-badge>
                @if (nom.declarationDate) {
<span class="text-xs text-gray-500">Declared: {{ nom.declarationDate }}</span>
}
                <span class="text-xs text-gray-500">{{ nom.members.length || 0 }} nominee(s)</span>
              </div>
              <ui-button variant="outline" size="sm"
                         [disabled]="printingNomination === nom.nominationType"
                         (clicked)="printNomination(nom.nominationType)" icon="printer" [iconOnly]="true" label="Print / Download PDF">
                {{ printingNomination === nom.nominationType ? 'Preparing...' : 'Print / Download PDF' }}
              </ui-button>
            </div>
}
          </div>
}

          <!-- Entering a nomination on the employee's behalf. The branch desk
               can only reach employees of its own branch; the server records
               the entering user and holds it to that branch. -->
          @if (showNomModal) {
<ui-modal title="Add Nomination" size="full" (closed)="showNomModal = false">
            <div class="nom-form-grid">
              <ui-form-select label="Nomination Type *" [options]="nomTypeOptions"
                              [(ngModel)]="nomForm.nominationType"></ui-form-select>
              <div class="form-field">
                <label class="form-label" for="bed-declaration-date">Declaration Date</label>
                <input autocomplete="off" id="bed-declaration-date" name="declarationDate" type="date"
                       class="form-date-input" [(ngModel)]="nomForm.declarationDate" />
              </div>
              <ui-form-input label="Witness Name" [(ngModel)]="nomForm.witnessName"></ui-form-input>
              <ui-form-input label="Witness Address" [(ngModel)]="nomForm.witnessAddress"></ui-form-input>
            </div>

            <div class="mt-4">
              <div class="flex justify-between items-center mb-2">
                <h4 class="text-sm font-semibold text-gray-700">Nominee Members</h4>
                <button class="compact-action text-xs text-brand-600 hover:underline" (click)="addNomMember()" title="Add Member" aria-label="Add Member" data-action-label="Add Member" data-action-icon="plus"><ui-icon name="plus" [size]="20" /></button>
              </div>
              @for (m of nomForm.members; track m; let i = $index) {
<div class="member-row">
                <ui-form-input label="Name *" [(ngModel)]="m.memberName"></ui-form-input>
                <ui-form-input label="Relationship" [(ngModel)]="m.relationship"></ui-form-input>
                <div class="form-field">
                  <label class="form-label" [attr.for]="'bed-nom-dob-' + i">Date of Birth</label>
                  <input autocomplete="off" [id]="'bed-nom-dob-' + i" [name]="'nomDob' + i" type="date"
                         class="form-date-input" [(ngModel)]="m.dateOfBirth" />
                </div>
                <ui-form-input label="Share %" type="number" [(ngModel)]="m.sharePct"></ui-form-input>
                <ui-form-input class="full" label="Address" [(ngModel)]="m.address"></ui-form-input>
                <div class="member-actions">
                  <label class="flex items-center gap-1 text-xs">
                    <input autocomplete="off" [id]="'bed-is-minor-' + i" [name]="'isMinor' + i"
                           type="checkbox" [(ngModel)]="m.isMinor"> Minor (under 18)
                  </label>
                  @if (nomForm.members.length > 1) {
<button class="compact-action text-xs text-red-600 hover:underline ml-auto" (click)="removeNomMember(i)" title="Remove" aria-label="Remove" data-action-label="Remove" data-action-icon="trash"><ui-icon name="trash" [size]="20" /></button>
}
                </div>
                @if (m.isMinor) {
<div class="guardian-block">
                  <ui-form-input label="Guardian Name" [(ngModel)]="m.guardianName"></ui-form-input>
                  <ui-form-input label="Guardian Relationship" [(ngModel)]="m.guardianRelationship"></ui-form-input>
                  <ui-form-input class="full" label="Guardian Address" [(ngModel)]="m.guardianAddress"></ui-form-input>
                </div>
}
              </div>
}
            </div>

            @if (nomFormError) {
<div class="form-error mt-2" role="alert">{{ nomFormError }}</div>
}

            <div class="form-actions">
              <ui-button variant="secondary" (clicked)="showNomModal = false">Cancel</ui-button>
              <ui-button variant="primary" [disabled]="savingNom" [loading]="savingNom"
                         (clicked)="saveNomination()">Save Nomination</ui-button>
            </div>
          </ui-modal>
}
        </div>

}
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [`
    .page { max-width: 1280px; margin: 0 auto; padding: 1.5rem 1rem; }

    /* Nomination entry form — matches the client portal's. */
    .nom-form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0.75rem; }
    .member-row {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 0.5rem;
      padding: 0.75rem;
      background: #f9fafb;
      border: 1px solid #e5e7eb;
      border-radius: 0.375rem;
      margin-bottom: 0.75rem;
    }
    .member-row .full { grid-column: 1 / -1; }
    .member-row .member-actions {
      grid-column: 1 / -1;
      display: flex;
      align-items: center;
      gap: 1rem;
      padding-top: 0.25rem;
      border-top: 1px dashed #e5e7eb;
    }
    .member-row .guardian-block {
      grid-column: 1 / -1;
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 0.5rem;
      padding: 0.5rem;
      margin-top: 0.25rem;
      background: #ffffff;
      border: 1px dashed #d1d5db;
      border-radius: 0.375rem;
    }
    .member-row .guardian-block .full { grid-column: 1 / -1; }
    .form-field { display: flex; flex-direction: column; gap: 0.25rem; }
    .form-label { font-size: 0.875rem; font-weight: 500; color: #374151; }
    .form-date-input {
      padding: 0.5rem 0.75rem;
      border: 1px solid #d1d5db;
      border-radius: 0.5rem;
      font-size: 0.875rem;
      color: #111827;
      background: white;
      height: 38px;
    }
    .form-date-input:focus { outline: none; border-color: #6366f1; box-shadow: 0 0 0 3px rgba(99,102,241,0.1); }
    .form-error { color: #dc2626; font-size: 0.85rem; }
    .form-actions { display: flex; gap: 0.75rem; justify-content: flex-end; margin-top: 1rem; }

    .header-card {
      background: white;
      border: 1px solid #e5e7eb;
      border-radius: 0.75rem;
      padding: 1.25rem 1.5rem;
      margin-bottom: 1.25rem;
    }
    .header-top { display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 1rem; }
    .header-name { font-size: 1.25rem; font-weight: 700; color: #111827; display: flex; align-items: center; }
    .header-meta { font-size: 0.85rem; color: #5b6472; margin-top: 0.15rem; }
    .header-actions { display: flex; gap: 0.5rem; }

    .info-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 1.25rem; }
    .info-section {
      background: white;
      border: 1px solid #e5e7eb;
      border-radius: 0.5rem;
      padding: 1rem 1.25rem;
    }
    .info-section-title { font-size: 0.8rem; font-weight: 600; color: #5b6472; text-transform: uppercase; letter-spacing: 0.05em; margin: 0 0 0.75rem; }
    .info-rows { display: flex; flex-direction: column; gap: 0.5rem; }
    .info-row { display: flex; justify-content: space-between; font-size: 0.875rem; padding: 0.25rem 0; border-bottom: 1px solid #f9fafb; }
    .info-label { color: #5b6472; }
    .info-value { color: #111827; font-weight: 500; text-align: right; }

    @media (max-width: 640px) {
      .info-grid { grid-template-columns: 1fr; }
      .header-top { flex-direction: column; }
    }

    .ess-credentials-card {
      background: linear-gradient(135deg, #ecfdf5, #f0fdf4);
      border: 1px solid #86efac;
      border-radius: 0.75rem;
      padding: 1rem 1.25rem;
      margin-bottom: 1rem;
    }
    .ess-cred-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 0.5rem;
    }
    .ess-cred-fields {
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
    }
    .ess-cred-row {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      background: white;
      border: 1px solid #d1fae5;
      border-radius: 0.5rem;
      padding: 0.5rem 0.75rem;
    }
    .ess-cred-label {
      font-size: 0.75rem;
      font-weight: 600;
      color: #5b6472;
      min-width: 64px;
    }
    .ess-cred-value {
      flex: 1;
      font-size: 0.875rem;
      font-weight: 500;
      color: #111827;
      word-break: break-all;
    }
    .ess-copy-btn {
      background: none;
      border: 1px solid #d1d5db;
      border-radius: 0.375rem;
      padding: 0.25rem;
      cursor: pointer;
      color: #5b6472;
      transition: color 0.15s, border-color 0.15s;
    }
    .ess-copy-btn:hover {
      color: #4f46e5;
      border-color: #4f46e5;
    }

    .nom-section {
      background: white;
      border: 1px solid #e5e7eb;
      border-radius: 0.5rem;
      padding: 1rem 1.25rem;
      margin-top: 1.25rem;
    }
    .nom-section-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem; }
    .nom-list { display: flex; flex-direction: column; gap: 0.5rem; }
    .nom-row {
      display: flex; justify-content: space-between; align-items: center;
      padding: 0.625rem 0.875rem; border: 1px solid #f1f5f9; border-radius: 0.5rem;
      background: #f9fafb;
    }
    .nom-row-info { display: flex; align-items: center; gap: 0.75rem; flex-wrap: wrap; }
  `],
})
export class BranchEmployeeDetailComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();
  employeeId = '';
  emp: Employee | null = null;
  loading = false;
  error = '';
  downloadingLetter = false;
  downloadingDocx = false;
  provisioningEss = false;
  essResult: any = null;
  nominations: EmployeeNomination[] = [];
  /** A failed load, shown as such — it used to read as "No nominations recorded". */
  nomsError = '';
  loadingNoms = false;
  printingNomination = '';

  showNomModal = false;
  nomForm: any = {};
  nomFormError = '';
  savingNom = false;
  nomTypeOptions = [
    { label: 'Select type', value: '' },
    { label: 'PF Nomination', value: 'PF' },
    { label: 'ESI Nomination', value: 'ESI' },
    { label: 'Gratuity', value: 'GRATUITY' },
    { label: 'Insurance', value: 'INSURANCE' },
    { label: 'Salary', value: 'SALARY' },
  ];

  constructor(
    private svc: ClientEmployeesService,
    private router: Router,
    private route: ActivatedRoute,
    private cdr: ChangeDetectorRef,
    private toast: ToastService,
    private dialog: ConfirmDialogService,
  ) {}

  ngOnInit(): void {
    this.employeeId = this.route.snapshot.paramMap.get('id') || '';
    this.loadEmployee();
    this.loadNominations();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  loadEmployee(): void {
    this.loading = true;
    this.error = '';
    this.svc
      .getById(this.employeeId)
      .pipe(takeUntil(this.destroy$), finalize(() => { this.loading = false; this.cdr.detectChanges(); }))
      .subscribe({
        next: (emp) => { this.emp = emp; },
        error: () => { this.error = 'Employee not found or access denied.'; },
      });
  }

  editEmployee(): void {
    this.router.navigate(['/branch/employees', this.employeeId, 'edit']);
  }

  downloadAppointmentLetter(): void {
    if (this.downloadingLetter) return;
    this.downloadingLetter = true;
    this.svc.downloadAppointmentLetter(this.employeeId).pipe(
      finalize(() => { this.downloadingLetter = false; this.cdr.detectChanges(); }),
      takeUntil(this.destroy$),
    ).subscribe({
      next: (blob) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Appointment_Letter_${this.emp?.employeeCode || 'employee'}.pdf`;
        a.click();
        URL.revokeObjectURL(url);
      },
      error: (e) => this.toast.error(e?.error?.message || 'Failed to generate appointment letter'),
    });
  }

  downloadAppointmentLetterDocx(): void {
    if (this.downloadingDocx) return;
    this.downloadingDocx = true;
    this.svc.downloadAppointmentLetter(this.employeeId, 'docx').pipe(
      finalize(() => { this.downloadingDocx = false; this.cdr.detectChanges(); }),
      takeUntil(this.destroy$),
    ).subscribe({
      next: (blob) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Appointment_Letter_${this.emp?.employeeCode || 'employee'}.docx`;
        a.click();
        URL.revokeObjectURL(url);
      },
      error: (e) => this.toast.error(e?.error?.message || 'Failed to generate appointment letter'),
    });
  }

  async confirmDeactivate(): Promise<void> {
    if (!this.emp) return;
    const dateResult = await this.dialog.prompt('Mark Employee Exit', `Enter exit date for ${this.emp.name}:`, {
      placeholder: 'YYYY-MM-DD',
      defaultValue: this.todayIsoDate(),
      confirmText: 'Next',
    });
    if (!dateResult.confirmed) return;
    const dateOfExit = (dateResult.value || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOfExit)) {
      this.toast.error('Exit date must be in YYYY-MM-DD format');
      return;
    }

    const reasonResult = await this.dialog.prompt('Exit Reason', `Enter reason for exiting ${this.emp.name}:`, {
      placeholder: 'e.g. Resignation, Termination, Contract End',
      confirmText: 'Confirm Exit',
    });
    if (!reasonResult.confirmed || !reasonResult.value?.trim()) {
      if (reasonResult.confirmed) this.toast.error('Exit reason is required');
      return;
    }

    this.svc.markExit(this.employeeId, { dateOfExit, exitReason: reasonResult.value.trim() }).pipe(takeUntil(this.destroy$)).subscribe({
      next: () => { this.toast.success('Employee exit marked'); this.loadEmployee(); },
      error: (e) => this.toast.error(e?.error?.message || 'Failed to mark exit'),
    });
  }

  private todayIsoDate(): string {
    const now = new Date();
    const tzOffsetMs = now.getTimezoneOffset() * 60000;
    return new Date(now.getTime() - tzOffsetMs).toISOString().slice(0, 10);
  }

  hasValidEmail(): boolean {
    const e = (this.emp?.email || '').trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
  }

  async provisionEssLogin(): Promise<void> {
    if (!this.emp || !this.hasValidEmail()) {
      this.toast.error('Please add a valid email address for this employee first');
      return;
    }
    const ok = await this.dialog.confirm(
      'Create ESS Login',
      `Create ESS login for ${this.emp.name}?\nEmail: ${this.emp.email}`,
      { confirmText: 'Create' },
    );
    if (!ok) return;
    this.provisioningEss = true;
    this.essResult = null;
    this.cdr.detectChanges();

    this.svc.provisionEss(this.employeeId).pipe(
      takeUntil(this.destroy$),
      finalize(() => { this.provisioningEss = false; this.cdr.detectChanges(); }),
    ).subscribe({
      next: (res) => {
        this.provisioningEss = false;
        this.essResult = res;
        if (res.generatedPassword) {
          this.toast.success('ESS login created — see credentials below');
        } else {
          this.toast.success(`ESS login created for ${res.email}`);
        }
        this.cdr.detectChanges();
      },
      error: (e) => {
        this.provisioningEss = false;
        this.toast.error(e?.error?.message || 'Failed to create ESS login');
      },
    });
  }

  copyCredential(value: string): void {
    navigator.clipboard.writeText(value).then(
      () => this.toast.success('Copied to clipboard'),
      () => this.toast.error('Failed to copy'),
    );
  }

  goBack(): void {
    this.router.navigate(['/branch/employees']);
  }

  loadNominations(): void {
    if (!this.employeeId) return;
    this.loadingNoms = true;
    this.svc.listNominations(this.employeeId).pipe(
      takeUntil(this.destroy$),
      finalize(() => { this.loadingNoms = false; this.cdr.detectChanges(); }),
    ).subscribe({
      next: (list) => { this.nomsError = ''; this.nominations = list || []; },
      error: (e) => {
        this.nominations = [];
        this.nomsError = describeApiError(e, 'Please try again.');
      },
    });
  }

  printNomination(formType: string): void {
    if (this.printingNomination) return;
    this.printingNomination = formType;
    this.svc.printNominationForm(this.employeeId, formType).pipe(
      takeUntil(this.destroy$),
      finalize(() => { this.printingNomination = ''; this.cdr.detectChanges(); }),
    ).subscribe({
      next: (blob) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${formType}_Nomination_${this.emp?.employeeCode || 'employee'}.pdf`;
        a.click();
        URL.revokeObjectURL(url);
      },
      error: (e) => this.toast.error(e?.error?.message || 'Failed to download nomination form'),
    });
  }

  // ── Entering a nomination for the employee ──────────────────
  openNomForm(): void {
    this.nomFormError = '';
    this.nomForm = {
      nominationType: '',
      declarationDate: '',
      witnessName: '',
      witnessAddress: '',
      members: [this.blankNomMember(100)],
    };
    this.showNomModal = true;
  }

  addNomMember(): void {
    this.nomForm.members.push(this.blankNomMember(0));
  }

  private blankNomMember(sharePct: number): any {
    return {
      memberName: '',
      relationship: '',
      dateOfBirth: '',
      sharePct,
      address: '',
      isMinor: false,
      guardianName: '',
      guardianRelationship: '',
      guardianAddress: '',
    };
  }

  removeNomMember(i: number): void {
    this.nomForm.members.splice(i, 1);
  }

  saveNomination(): void {
    if (!this.nomForm.nominationType) {
      this.nomFormError = 'Nomination type is required';
      return;
    }
    // A nomination with no nominee is the bug that made these records
    // invisible everywhere; the server rejects it too.
    const validMembers = this.nomForm.members.filter((m: any) => m.memberName?.trim());
    if (validMembers.length === 0) {
      this.nomFormError = 'At least one nominee member is required';
      return;
    }
    this.savingNom = true;
    this.nomFormError = '';
    this.svc
      .createNomination(this.employeeId, { ...this.nomForm, members: validMembers })
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.savingNom = false;
          this.cdr.detectChanges();
        }),
      )
      .subscribe({
        next: () => {
          this.showNomModal = false;
          this.toast.success('Nomination saved');
          this.loadNominations();
        },
        error: (e) => {
          this.nomFormError = describeApiError(e, 'Failed to save nomination');
        },
      });
  }
}
