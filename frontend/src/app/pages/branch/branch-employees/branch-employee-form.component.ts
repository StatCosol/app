import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { Router, ActivatedRoute } from '@angular/router';
import { Subject } from 'rxjs';
import { finalize, takeUntil } from 'rxjs/operators';
import { ClientEmployeesService } from '../../client/employees/client-employees.service';
import { ClientMasterDataService } from '../../client/master-data/client-master-data.service';
import { stateSelectOptionsWithPlaceholder } from '../../../shared/utils/indian-states';
import {
  PageHeaderComponent,
  Breadcrumb,
  ActionButtonComponent,
  FormInputComponent,
  FormSelectComponent,
  LoadingSpinnerComponent,
} from '../../../shared/ui';

@Component({
  selector: 'app-branch-employee-form',
  standalone: true,
  imports: [
    FormsModule,
    PageHeaderComponent,
    ActionButtonComponent,
    FormInputComponent,
    FormSelectComponent,
    LoadingSpinnerComponent
],
  template: `
    <div class="page">
      <button (click)="goBack()"
        class="standard-action flex items-center gap-1 text-sm text-gray-500 hover:text-brand-800 mb-4 transition-colors">
        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 19l-7-7 7-7"/>
        </svg>
        {{ internMode ? 'Back to Interns' : 'Back to Employees' }}
      </button>

      <ui-page-header
        [title]="internMode ? (isEdit ? 'Edit Intern Enrollment' : 'Enroll Intern') : (isEdit ? 'Edit Employee' : 'New Employee Registration')"
        [subtitle]="isEdit ? ('Editing: ' + form.name + ' (' + form.employeeCode + ')') : 'Register an employee or intern for this branch'"
        [breadcrumbs]="breadcrumbs">
      </ui-page-header>

      @if (loadingEmployee) {
<ui-loading-spinner text="Loading Employee..." size="lg"></ui-loading-spinner>
}

      @if (loadError && !loadingEmployee) {
<div
           class="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl mb-6 flex items-center justify-between">
        <div class="flex items-center gap-2">
          <svg class="w-5 h-5 text-red-500 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                  d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>
          </svg>
          <span>{{ loadError }}</span>
        </div>
        <button (click)="goBack()" class="standard-action text-red-800 font-semibold hover:underline ml-4">Go Back</button>
      </div>
}

      @if (!loadingEmployee && !loadError) {
<form (ngSubmit)="save()" class="form-sections">

        <!-- Personal Information -->
        <div class="section-card">
          <div class="section-header">
            <svg class="w-5 h-5 text-brand-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                    d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/>
            </svg>
            <h3>Personal Information</h3>
          </div>
          <div class="section-grid">
            <ui-form-input label="Name as per Aadhaar *" [(ngModel)]="form.name" name="name"
                           placeholder="Enter full name as per Aadhaar"></ui-form-input>
            <div class="form-field">
              <label class="form-label" for="emp-address">Residential address</label>
              <textarea id="emp-address" class="form-textarea" [(ngModel)]="form.address" name="address" maxlength="2000" rows="3"></textarea>
            </div>
            <ui-form-input label="Education / qualification" [(ngModel)]="form.education" name="education"></ui-form-input>
            <ui-form-select label="Gender" [options]="genderOptions" [(ngModel)]="form.gender"
                            name="gender"></ui-form-select>
            <div class="form-field">
              <label class="form-label" for="emp-dob">Date of Birth (as per Aadhaar)</label>
              <input autocomplete="off" id="emp-dob" type="date" class="form-date-input" [(ngModel)]="form.dateOfBirth" name="dateOfBirth" (change)="onDobChange()" />
              @if (dobWarning) {
<div class="mt-1 flex items-center gap-1.5 bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2 text-xs font-medium">
                <svg class="w-4 h-4 text-amber-500 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
                {{ dobWarning }}
              </div>
}
            </div>
            <ui-form-input label="Father's / Husband's Name" [(ngModel)]="form.fatherName" name="fatherName"
                           placeholder="Enter father's name"></ui-form-input>
            <div class="form-field">
              <label class="form-label" for="bef-marital-status">Marital Status</label>
              <select id="bef-marital-status" name="maritalStatus" [(ngModel)]="form.maritalStatus" class="form-input">
                <option value="">- Select -</option>
                <option value="MARRIED">Married</option>
                <option value="UNMARRIED">Unmarried</option>
                <option value="WIDOW">Widow</option>
                <option value="WIDOWER">Widower</option>
              </select>
            </div>
          </div>
        </div>

        <!-- Contact Information -->
        <div class="section-card">
          <div class="section-header">
            <svg class="w-5 h-5 text-brand-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                    d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z"/>
            </svg>
            <h3>Contact Information</h3>
          </div>
          <div class="section-grid">
            <ui-form-input label="Phone *" type="tel" [(ngModel)]="form.phone" name="phone"
                           placeholder="e.g. +919876543210"
                           [error]="phoneError"></ui-form-input>
            <ui-form-input label="Email" type="email" [(ngModel)]="form.email" name="email"
                           placeholder="Employee@example.com"
                           [error]="emailError"></ui-form-input>
          </div>
        </div>

        <!-- Identity Documents -->
        <div class="section-card">
          <div class="section-header">
            <svg class="w-5 h-5 text-amber-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                    d="M10 6H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2V8a2 2 0 00-2-2h-5m-4 0V5a2 2 0 114 0v1m-4 0a2 2 0 104 0m-5 8a2 2 0 100-4 2 2 0 000 4zm0 0c1.306 0 2.417.835 2.83 2M9 14a3.001 3.001 0 00-2.83 2M15 11h3m-3 4h2"/>
            </svg>
            <h3>Identity Documents</h3>
          </div>
          <div class="section-grid">
            <ui-form-input label="Aadhaar Number *" [(ngModel)]="form.aadhaar" name="aadhaar"
                           placeholder="123456789012"
                           [error]="aadhaarError"></ui-form-input>
            <ui-form-input label="PAN" [(ngModel)]="form.pan" name="pan"
                           placeholder="ABCDE1234F"
                           [error]="panError"></ui-form-input>
            <ui-form-input label="UAN (Universal Account Number)" [(ngModel)]="form.uan" name="uan"
                           placeholder="PF UAN number"></ui-form-input>
            <ui-form-input label="ESIC IP Number" [(ngModel)]="form.esic" name="esic"
                           placeholder="ESI contribution number"></ui-form-input>
            <div class="form-field">
              <label class="form-label" for="emp-pf-service-start">PF Service Start Date</label>
              <input autocomplete="off" id="emp-pf-service-start" type="date" class="form-date-input"
                     [(ngModel)]="form.pfServiceStartDate" name="pfServiceStartDate" />
            </div>
            <ui-form-input label="Basic Salary at PF Start" type="number"
                           [(ngModel)]="form.basicAtPfStart" name="basicAtPfStart"
                           placeholder="e.g. 15000"></ui-form-input>
          </div>
        </div>

        <!-- Employment Details -->
        <div class="section-card">
          <div class="section-header">
            <svg class="w-5 h-5 text-green-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                    d="M21 13.255A23.931 23.931 0 0112 15c-3.183 0-6.22-.62-9-1.745M16 6V4a2 2 0 00-2-2h-4a2 2 0 00-2 2v2m4 6h.01M5 20h14a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/>
            </svg>
            <h3>Employment Details</h3>
          </div>
          <div class="section-grid">
            <div class="form-field">
              <label class="form-label">Designation</label>
              @if (!designationManualMode) {
<ui-form-select [options]="designationOptions" [(ngModel)]="form.designation"
                              name="designation" placeholder="Select designation"></ui-form-select>
}
              @if (designationManualMode) {
<input type="text" class="form-input" [(ngModel)]="form.designation"
                     name="designationManual" placeholder="Type designation" />
}
              <button type="button" class="toggle-link" (click)="designationManualMode = !designationManualMode; form.designation = ''">
                {{ designationManualMode ? 'Select from list' : 'Type manually' }}
              </button>
            </div>
            <div class="form-field">
              <label class="form-label">Department</label>
              @if (!departmentManualMode) {
<ui-form-select [options]="departmentOptions" [(ngModel)]="form.department"
                              name="department" placeholder="Select department"></ui-form-select>
}
              @if (departmentManualMode) {
<input type="text" class="form-input" [(ngModel)]="form.department"
                     name="departmentManual" placeholder="Type department" />
}
              <button type="button" class="toggle-link" (click)="departmentManualMode = !departmentManualMode; form.department = ''">
                {{ departmentManualMode ? 'Select from list' : 'Type manually' }}
              </button>
            </div>
            <div class="form-field">
              <label class="form-label" for="emp-doj">Date of Joining</label>
              <input autocomplete="off" id="emp-doj" type="date" class="form-date-input" [(ngModel)]="form.dateOfJoining" name="dateOfJoining" />
            </div>
            <ui-form-select label="State" [options]="stateOptions" [(ngModel)]="form.stateCode"
                            name="stateCode"></ui-form-select>
            <div class="form-field">
              <label class="form-label" for="bef-payroll-category">Payroll Category</label>
              <select id="bef-payroll-category" name="payrollCategory" class="form-input" [(ngModel)]="form.payrollCategory">
                <option [disabled]="internMode" value="REGULAR">Regular</option>
                <option value="INTERN">Intern</option>
              </select>
              @if (form.payrollCategory === 'INTERN') {
                <label class="block mt-3">Internship start date <input type="date" name="internshipStartDate" [(ngModel)]="form.internshipStartDate" required class="form-date-input" /></label>
                <label class="block mt-3">Internship end date <input type="date" name="internshipEndDate" [(ngModel)]="form.internshipEndDate" [min]="form.internshipStartDate" required class="form-date-input" /></label>
                <small class="text-xs text-gray-500">Included in the Intern payroll cycle. The monthly stipend is prorated using payable attendance days.</small>
              }
            </div>
            <ui-form-input label="CTC (Annual)" type="number" [(ngModel)]="form.ctc" name="ctc"
                           placeholder="e.g. 480000"></ui-form-input>
            <ui-form-input [label]="form.payrollCategory === 'INTERN' ? 'Monthly Stipend *' : 'Monthly Gross'" type="number" [(ngModel)]="form.monthlyGross" name="monthlyGross"
                           placeholder="e.g. 25000"></ui-form-input>
            <div class="form-field">
              <label class="form-label">Skill Category</label>
              <select class="form-input" [(ngModel)]="form.skillCategory" name="skillCategory">
                <option [ngValue]="undefined">Select skill category</option>
                <option value="UNSKILLED">Unskilled</option>
                <option value="SEMI_SKILLED">Semi-skilled</option>
                <option value="SKILLED">Skilled</option>
                <option value="HIGHLY_SKILLED">Highly skilled</option>
              </select>
              <small class="text-xs text-gray-500">Used to validate Monthly Gross against state-wise minimum wage.</small>
            </div>
            <div class="form-field">
              <label class="form-label">PF Applicable</label>
              <select class="form-input" [(ngModel)]="form.pfApplicable" name="pfApplicable">
                <option [ngValue]="true">Yes</option>
                <option [ngValue]="false">No</option>
              </select>
            </div>
            <div class="form-field">
              <label class="form-label">ESI Applicable</label>
              <select class="form-input" [(ngModel)]="form.esiApplicable" name="esiApplicable">
                <option [ngValue]="true">Yes</option>
                <option [ngValue]="false">No</option>
              </select>
            </div>
          </div>
        </div>

        <!-- Bank Details -->
        <div class="section-card">
          <div class="section-header">
            <svg class="w-5 h-5 text-emerald-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                    d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z"/>
            </svg>
            <h3>Bank Details</h3>
          </div>
          <div class="section-grid">
            <ui-form-input label="Bank Name" [(ngModel)]="form.bankName" name="bankName"
                           placeholder="e.g. State Bank of India"></ui-form-input>
            <ui-form-input label="Account Number" [(ngModel)]="form.bankAccount" name="bankAccount"
                           placeholder="Bank account number"></ui-form-input>
            <ui-form-input label="IFSC Code" [(ngModel)]="form.ifsc" name="ifsc"
                           placeholder="e.g. SBIN0001234"></ui-form-input>
          </div>
        </div>

        @if (formError) {
<div
             class="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl flex items-center gap-2">
          <svg class="w-5 h-5 text-red-500 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                  d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>
          </svg>
          <span>{{ formError }}</span>
        </div>
}

        @if (isMinimumWageError) {
<div
             class="override-panel">
          <label class="override-check">
            <input autocomplete="off" type="checkbox" name="minimumWageOverride" [(ngModel)]="form.minimumWageOverride" />
            <span>Override minimum-wage validation for this employee</span>
          </label>
          @if (form.minimumWageOverride) {
<label class="form-field">
            <span class="form-label">Override Reason *</span>
            <textarea class="form-textarea" name="minimumWageOverrideReason" rows="3"
                      [(ngModel)]="form.minimumWageOverrideReason"
                      placeholder="Enter approval / business reason for below minimum wage"></textarea>
          </label>
}
        </div>
}

        @if (successMsg) {
<div
             class="bg-green-50 border border-green-200 text-green-700 px-4 py-3 rounded-xl flex items-center gap-2">
          <svg class="w-5 h-5 text-green-500 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"/>
          </svg>
          <span>{{ successMsg }}</span>
        </div>
}

        <div class="action-bar">
          <ui-button variant="secondary" (clicked)="goBack()">Cancel</ui-button>
          <ui-button variant="primary" [disabled]="saving" [loading]="saving" (clicked)="save()" [icon]="isEdit ? 'check-circle' : 'user-plus'">
            {{ isEdit ? 'Update Employee' : 'Register Employee' }}
          </ui-button>
        </div>
      </form>
}
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [
    `
      .page { max-width: 900px; margin: 0 auto; padding: 1.5rem 1rem; }
      .form-sections { display: flex; flex-direction: column; gap: 1.25rem; margin-top: 1.5rem; }
      .section-card {
        background: white; border: 1px solid #e5e7eb; border-radius: 0.75rem;
        padding: 1.25rem 1.5rem; transition: box-shadow 0.2s;
      }
      .section-card:hover { box-shadow: 0 1px 3px 0 rgba(0,0,0,0.05); }
      .section-header {
        display: flex; align-items: center; gap: 0.5rem; margin-bottom: 1rem;
        padding-bottom: 0.75rem; border-bottom: 1px solid #f3f4f6;
      }
      .section-header h3 { font-size: 0.95rem; font-weight: 600; color: #111827; margin: 0; }
      .section-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0.875rem; }
      .form-field { display: flex; flex-direction: column; gap: 0.25rem; }
      .form-label { font-size: 0.875rem; font-weight: 500; color: #374151; }
      .form-input {
        padding: 0.5rem 0.75rem;
        border: 1px solid #d1d5db;
        border-radius: 0.5rem;
        font-size: 0.875rem;
        color: #111827;
        background: white;
        transition: border-color 0.2s;
        height: 38px;
      }
      .form-input:focus { outline: none; border-color: #6366f1; box-shadow: 0 0 0 3px rgba(99,102,241,0.1); }
      .toggle-link {
        background: none; border: none; color: #4f46e5; font-size: 0.75rem;
        cursor: pointer; padding: 0.15rem 0 0; text-align: left;
      }
      .toggle-link:hover { text-decoration: underline; }
      .form-date-input {
        padding: 0.5rem 0.75rem; border: 1px solid #d1d5db; border-radius: 0.5rem;
        font-size: 0.875rem; color: #111827; background: white; transition: border-color 0.2s; height: 38px;
      }
      .form-date-input:focus { outline: none; border-color: #6366f1; box-shadow: 0 0 0 3px rgba(99,102,241,0.1); }
      .form-textarea {
        min-height: 76px;
        padding: 0.6rem 0.75rem;
        border: 1px solid #d1d5db;
        border-radius: 0.5rem;
        font-size: 0.875rem;
        color: #111827;
        resize: vertical;
      }
      .form-textarea:focus { outline: none; border-color: #6366f1; box-shadow: 0 0 0 3px rgba(99,102,241,0.1); }
      .override-panel {
        border: 1px solid #f59e0b;
        background: #fffbeb;
        border-radius: 0.75rem;
        padding: 1rem;
        color: #78350f;
      }
      .override-check { display: flex; align-items: center; gap: 0.55rem; font-size: 0.875rem; font-weight: 600; }
      .override-check input { width: 16px; height: 16px; }
      .action-bar { display: flex; gap: 0.75rem; justify-content: flex-end; padding-top: 1rem; border-top: 1px solid #e5e7eb; }
      @media (max-width: 640px) { .section-grid { grid-template-columns: 1fr; } .page { padding: 1rem 0.5rem; } }
    `,
  ],
})
export class BranchEmployeeFormComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();
  isEdit = false;
  employeeId = '';
  loadingEmployee = false;
  loadError = '';
  saving = false;
  formError = '';
  successMsg = '';
  get internMode(): boolean { return !!this.route?.snapshot?.data?.['internMode']; }
  dobWarning = '';
  form: any = { payrollCategory: 'REGULAR', phone: '+91', pfApplicable: false, esiApplicable: false };
  submitted = false;

  breadcrumbs: Breadcrumb[] = [
    { label: this.internMode ? 'Interns' : 'Employees', route: this.internMode ? '/branch/interns' : '/branch/employees' },
    { label: 'New Registration' },
  ];

  genderOptions = [
    { label: 'Select gender', value: '' },
    { label: 'Male', value: 'Male' },
    { label: 'Female', value: 'Female' },
    { label: 'Other', value: 'Other' },
  ];

  designationManualMode = false;
  departmentManualMode = false;
  designationOptions: { label: string; value: string }[] = [{ label: 'Select designation', value: '' }];
  departmentOptions: { label: string; value: string }[] = [{ label: 'Select department', value: '' }];

  stateOptions = stateSelectOptionsWithPlaceholder();

  constructor(
    private svc: ClientEmployeesService,
    private masterSvc: ClientMasterDataService,
    private router: Router,
    private route: ActivatedRoute,
    private cdr: ChangeDetectorRef,
  ) {}

  ngOnInit(): void {
    if (this.internMode) {
      this.form.payrollCategory = 'INTERN';
      this.breadcrumbs = [{ label: 'Interns', route: '/branch/interns' }, { label: 'New Enrollment' }];
    }
    this.employeeId = this.route.snapshot.paramMap.get('id') || '';
    this.loadMasterData();
    if (this.employeeId) {
      this.isEdit = true;
      this.breadcrumbs = [
        { label: this.internMode ? 'Interns' : 'Employees', route: this.internMode ? '/branch/interns' : '/branch/employees' },
        { label: 'Edit Employee' },
      ];
      this.loadEmployee();
    }
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private loadMasterData(): void {
    this.masterSvc.listDesignations().pipe(takeUntil(this.destroy$)).subscribe({
      next: (list) => {
        this.designationOptions = [
          { label: 'Select designation', value: '' },
          ...list.filter((d: any) => d.isActive !== false).map((d: any) => ({ label: d.name, value: d.name })),
        ];
      },
    });
    this.masterSvc.listDepartments().pipe(takeUntil(this.destroy$)).subscribe({
      next: (list) => {
        this.departmentOptions = [
          { label: 'Select department', value: '' },
          ...list.filter((d: any) => d.isActive !== false).map((d: any) => ({ label: d.name, value: d.name })),
        ];
      },
    });
  }

  loadEmployee(): void {
    this.loadingEmployee = true;
    this.svc
      .getById(this.employeeId)
      .pipe(takeUntil(this.destroy$), finalize(() => { this.loadingEmployee = false; this.cdr.detectChanges(); }))
      .subscribe({
        next: (emp) => {
          this.loadingEmployee = false;
          if (this.internMode && emp.payrollCategory !== 'INTERN') { this.loadError = 'This record is not an intern.'; this.form = {}; return; }
          this.form = { ...emp, payrollCategory: emp.payrollCategory || 'REGULAR' };
          this.breadcrumbs = [
            { label: this.internMode ? 'Interns' : 'Employees', route: this.internMode ? '/branch/interns' : '/branch/employees' },
            { label: emp.name, route: this.internMode ? '/branch/interns' : '/branch/employees/' + emp.id },
            { label: 'Edit' },
          ];
        },
        error: () => {
          this.loadingEmployee = false;
          this.loadError = 'Employee not found or access denied.';
        },
      });
  }

  get phoneError(): string {
    const v = (this.form.phone || '').trim();
    if (!v || v === '+91') return '';
    const cleaned = v.replace(/[\s-]/g, '');
    // Auto-prepend +91 for bare 10-digit Indian numbers
    if (/^[6-9]\d{9}$/.test(cleaned)) {
      this.form.phone = '+91' + cleaned;
      return '';
    }
    if (!/^\+\d{1,3}[6-9]\d{9}$/.test(cleaned)) return 'Phone must include country code + 10 digits (e.g. +919876543210)';
    return '';
  }

  get emailError(): string {
    const v = (this.form.email || '').trim();
    if (!v) return '';
    if (!v.includes('@')) return 'Email must include @ symbol';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return 'Please enter a valid email address';
    return '';
  }

  get aadhaarError(): string {
    const v = (this.form.aadhaar || '').trim();
    if (!v) return '';
    const cleaned = v.replace(/[\s-]/g, '');
    if (!/^\d{12}$/.test(cleaned)) return 'Aadhaar number must be exactly 12 digits';
    return '';
  }

  get panError(): string {
    const v = (this.form.pan || '').trim();
    if (!v) return '';
    if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(v)) return 'PAN must be 10 characters: 5 capital letters, 4 digits, 1 capital letter (e.g. ABCDE1234F)';
    return '';
  }

  get isMinimumWageError(): boolean {
    return !!this.form.minimumWageOverride || /below the statutory minimum wage/i.test(this.formError || '');
  }

  onDobChange(): void {
    this.dobWarning = this.calcDobWarning(this.form.dateOfBirth);
  }

  private calcDobWarning(dob: string): string {
    if (!dob) return '';
    const d = new Date(dob);
    const today = new Date();
    let age = today.getFullYear() - d.getFullYear();
    const m = today.getMonth() - d.getMonth();
    if (m < 0 || (m === 0 && today.getDate() < d.getDate())) age--;
    if (age < 18) return `Warning: Employee age is ${age} years — below 18.`;
    if (age > 58) return `Warning: Employee age is ${age} years — above 58.`;
    return '';
  }

  save(): void {
    if (this.loadError) return;
    this.submitted = true;
    if (!this.form.name?.trim()) {
      this.formError = 'Name as per Aadhaar is required';
      return;
    }
    if (!this.form.phone?.trim()) {
      this.formError = 'Phone number is required';
      return;
    }
    if (this.phoneError) {
      this.formError = this.phoneError;
      return;
    }
    if (!this.form.aadhaar?.trim()) {
      this.formError = 'Aadhaar number is required';
      return;
    }
    if (this.aadhaarError) {
      this.formError = this.aadhaarError;
      return;
    }
    if (this.emailError) {
      this.formError = this.emailError;
      return;
    }
    if (this.panError) {
      this.formError = this.panError;
      return;
    }
    if (this.form.dateOfBirth) {
      this.dobWarning = this.calcDobWarning(this.form.dateOfBirth);
    }
    if (this.form.minimumWageOverride) {
      const reason = String(this.form.minimumWageOverrideReason || '').trim();
      if (reason.length < 8) {
        this.formError = 'Override reason is required for minimum-wage override.';
        return;
      }
      this.form.minimumWageOverrideReason = reason;
    }
    if (this.internMode) this.form.payrollCategory = 'INTERN';
    if (this.form.payrollCategory === 'INTERN') {
      const stipend = Number(this.form.monthlyGross);
      if (!Number.isFinite(stipend) || stipend <= 0) {
        this.formError = 'Enter a positive monthly stipend for the intern.';
        return;
      }
      if (!this.form.internshipStartDate || !this.form.internshipEndDate || this.form.internshipEndDate < this.form.internshipStartDate) {
        this.formError = 'Enter the internship start and end dates. End date must be on or after start date.';
        return;
      }
      this.form.monthlyGross = stipend;
    }
    if (this.internMode) this.form.payrollCategory = 'INTERN';
    this.saving = true;
    this.formError = '';
    this.successMsg = '';

    const obs = this.isEdit
      ? this.svc.update(this.employeeId, this.form)
      : this.svc.create(this.form);

    obs.pipe(takeUntil(this.destroy$), finalize(() => { this.saving = false; this.cdr.detectChanges(); })).subscribe({
      next: (emp) => {
        this.saving = false;
        if (this.isEdit) {
          this.successMsg = 'Employee updated successfully';
          setTimeout(() => this.router.navigate(this.internMode ? ['/branch/interns'] : ['/branch/employees', this.employeeId]), 1000);
        } else {
          this.router.navigate(this.internMode ? ['/branch/interns'] : ['/branch/employees', emp.id]);
        }
      },
      error: (e) => {
        this.saving = false;
        this.formError = e?.error?.message || e?.message || 'Save failed. Please try again.';
      },
    });
  }

  goBack(): void {
    if (this.isEdit && this.employeeId) {
      this.router.navigate(['/branch/employees', this.employeeId]);
    } else {
      this.router.navigate(this.internMode ? ['/branch/interns'] : ['/branch/employees']);
    }
  }
}
