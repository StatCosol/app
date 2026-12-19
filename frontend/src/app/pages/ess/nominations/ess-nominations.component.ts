import { I18N_PIPES } from '../../../core/i18n/i18n.pipes';
import { injectI18n } from '../../../core/i18n/i18n.service';
import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject } from 'rxjs';
import { finalize, takeUntil } from 'rxjs/operators';
import { EssApiService, EssNomination } from '../ess-api.service';
import { ConfirmDialogService } from '../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { ToastService } from '../../../shared/toast/toast.service';
import { PageHeaderComponent } from '../../../shared/ui';

@Component({
  selector: 'app-ess-nominations',
  standalone: true,
  imports: [...I18N_PIPES, IconComponent, CommonModule, FormsModule, PageHeaderComponent],
  template: `
    <div class="max-w-5xl mx-auto space-y-6">
      <ui-page-header [title]="'Nominations' | t" [subtitle]="'Statutory nominees for PF, ESI, and gratuity' | t">
        <button (click)="openForm()" class="compact-action btn-primary" [title]="'Add Nomination' | t" [attr.aria-label]="'Add Nomination' | t" data-action-label="Add Nomination" data-action-icon="plus"><ui-icon name="plus" [size]="20" /></button>
      </ui-page-header>

      @if (loading) {
<div class="text-gray-500 text-sm">{{ 'Loading...' | t }}</div>
}

      @if (!loading && !nominations.length) {
<div class="bg-white border border-gray-200 rounded-xl p-8 text-center text-gray-500">
        {{ 'No nominations yet. Add PF, ESI, Gratuity, Insurance, or Salary nominations.' | t }}
      </div>
}

      @for (nom of nominations; track nom) {
<div class="nom-card">
        <div class="flex items-center gap-3 mb-3">
          <span class="nom-type">{{ nom.nominationType }}</span>
          <span class="nom-status" [ngClass]="statusClass(nom.status)">{{ nom.status }}</span>
          @if (nom.declarationDate) {
<span class="text-xs text-gray-500">{{ 'Declared: {date}' | t: { date: nom.declarationDate } }}</span>
}
        </div>

        @if (nom.members.length) {
<div class="mb-2">
          <div class="member-header">
            <span>{{ 'Name' | t }}</span><span>{{ 'Relationship' | t }}</span><span>{{ 'Share %' | t }}</span><span>{{ 'DOB' | t }}</span><span>{{ 'Minor' | t }}</span>
          </div>
          @for (m of nom.members; track m) {
<div class="member-row">
            <span>{{ m.memberName }}</span>
            <span>{{ m.relationship || '-' }}</span>
            <span>{{ m.sharePct }}%</span>
            <span>{{ m.dateOfBirth || '-' }}</span>
            <span>{{ m.isMinor ? 'Yes' : 'No' }}</span>
          </div>
}
          @for (m of nom.members; track m) {
<div class="member-address-row">
            @if (m.address) {

              <span class="text-xs text-gray-500"><strong>{{ m.memberName }}</strong> {{ 'address: {address}' | t: { address: m.address } }}</span>

}
            @if (m.isMinor && m.guardianName) {

              <span class="text-xs text-brand-700 ml-4">{{ 'Guardian: {name}' | t: { name: m.guardianName } }}@if (m.guardianRelationship) {
 ({{ m.guardianRelationship }})
}</span>

}
          </div>
}
        </div>
}

        @if (nom.witnessName) {
<div class="text-xs text-gray-500">
          {{ 'Witness: {name}' | t: { name: nom.witnessName } }} @if (nom.witnessAddress) {
<span>({{ nom.witnessAddress }})</span>
}
        </div>
}
        @if (nom.rejectionReason) {
<div class="text-xs text-red-600 mt-1">
          {{ 'Rejection: {reason}' | t: { reason: nom.rejectionReason } }}
        </div>
}

        <!-- Workflow action buttons -->
        <div class="flex gap-2 mt-3">
          @if (nom.status === 'DRAFT') {
<button (click)="submitNomination(nom)" [disabled]="actionPending"
                  class="compact-action action-btn submit-btn" [title]="'Submit for Approval' | t" [attr.aria-label]="'Submit for Approval' | t" data-action-label="Submit for Approval" data-action-icon="send"><ui-icon name="send" [size]="20" /></button>
}
          @if (nom.status === 'DRAFT') {
<button (click)="openEditForm(nom)" [disabled]="actionPending"
                  class="compact-action action-btn edit-btn" [title]="'Edit' | t" [attr.aria-label]="'Edit' | t" data-action-label="Edit" data-action-icon="pencil"><ui-icon name="pencil" [size]="20" /></button>
}
          @if (nom.status === 'APPROVED') {
<button (click)="openEditForm(nom)"
                  class="compact-action action-btn edit-btn" [title]="'Edit / Update' | t" [attr.aria-label]="'Edit / Update' | t" data-action-label="Edit / Update" data-action-icon="pencil"><ui-icon name="pencil" [size]="20" /></button>
}
          @if (nom.status === 'REJECTED') {
<button (click)="openResubmitForm(nom)" class="compact-action action-btn resubmit-btn" [title]="'Edit & Resubmit' | t" [attr.aria-label]="'Edit & Resubmit' | t" data-action-label="Edit &amp; Resubmit" data-action-icon="pencil"><ui-icon name="pencil" [size]="20" /></button>
}
        </div>
      </div>
}

      <!-- Form modal -->
      @if (showForm) {
<div class="modal-overlay" (click)="closeForm()">
        <div class="modal-panel" (click)="$event.stopPropagation()">
          <div class="modal-header">
            <h2 class="text-lg font-semibold">{{ editId ? 'Edit Nomination' : resubmitId ? 'Edit &amp; Resubmit' : 'Add Nomination' }}</h2>
            <button (click)="closeForm()" class="compact-action text-gray-400 hover:text-gray-600" type="button" [title]="'Close' | t" [attr.aria-label]="'Close' | t" data-action-label="Close" data-action-icon="x-mark"><ui-icon name="x-mark" [size]="20" /></button>
          </div>
          <div class="modal-body space-y-4">
            <div class="grid grid-cols-2 gap-4">
              <div>
                <label class="field-label" for="nom-type">{{ 'Nomination Type *' | t }}</label>
                <select id="nom-type" name="nominationType" [(ngModel)]="form.nominationType" class="field-input">
                  <option value="">{{ 'Select type' | t }}</option>
                  <option value="PF">PF</option>
                  <option value="ESI">ESI</option>
                  <option value="GRATUITY">{{ 'Gratuity' | t }}</option>
                  <option value="INSURANCE">{{ 'Insurance' | t }}</option>
                  <option value="SALARY">{{ 'Salary' | t }}</option>
                </select>
              </div>
              <div>
                <label class="field-label" for="nom-declaration-date">{{ 'Declaration Date' | t }}</label>
                <input autocomplete="off" id="nom-declaration-date" name="declarationDate" type="date" [(ngModel)]="form.declarationDate" class="field-input" />
              </div>
              <div>
                <label class="field-label" for="nom-witness-name">{{ 'Witness Name' | t }}</label>
                <input autocomplete="off" id="nom-witness-name" name="witnessName" type="text" [(ngModel)]="form.witnessName" class="field-input" />
              </div>
              <div>
                <label class="field-label" for="nom-witness-address">{{ 'Witness Address' | t }}</label>
                <input autocomplete="off" id="nom-witness-address" name="witnessAddress" type="text" [(ngModel)]="form.witnessAddress" class="field-input" />
              </div>
            </div>

            <div>
              <div class="flex justify-between items-center mb-2">
                <span class="field-label">{{ 'Nominee Members' | t }}</span>
                <button class="compact-action text-xs text-brand-600 hover:underline" (click)="addMember()" [title]="'Add Member' | t" [attr.aria-label]="'Add Member' | t" data-action-label="Add Member" data-action-icon="plus"><ui-icon name="plus" [size]="20" /></button>
              </div>
              @for (m of form.members; track m; let i = $index) {
<div class="member-form-block">
                <div class="member-form-block-header">
                  <span class="text-sm font-semibold text-gray-700">{{ 'Nominee {n}' | t: { n: i + 1 } }}</span>
                  @if (form.members.length > 1) {
<button (click)="form.members.splice(i, 1)"
                          class="compact-action text-xs text-red-600 hover:underline" [title]="'Remove' | t" [attr.aria-label]="'Remove' | t" data-action-label="Remove" data-action-icon="trash"><ui-icon name="trash" [size]="20" /></button>
}
                </div>
                <div class="grid grid-cols-2 gap-3">
                  <div>
                    <label class="field-label" [attr.for]="'member-name-' + i">{{ 'Nominee Name *' | t }}</label>
                    <input autocomplete="off" [id]="'member-name-' + i" [name]="'memberName-' + i" type="text" [(ngModel)]="m.memberName" [placeholder]="'Full name' | t" class="field-input" />
                  </div>
                  <div>
                    <label class="field-label" [attr.for]="'member-rel-' + i">{{ 'Relationship *' | t }}</label>
                    <select [id]="'member-rel-' + i" [name]="'relationship-' + i" [(ngModel)]="m.relationship" (ngModelChange)="onRelationshipChange(m)" class="field-input">
                      <option value="">{{ 'Select relationship' | t }}</option>
                      <option value="Father">{{ 'Father' | t }}</option>
                      <option value="Mother">{{ 'Mother' | t }}</option>
                      <option value="Spouse">{{ 'Spouse' | t }}</option>
                      <option value="Son">{{ 'Son' | t }}</option>
                      <option value="Daughter">{{ 'Daughter' | t }}</option>
                      <option value="Dependent Brother (Minor)">{{ 'Dependent Brother (Minor)' | t }}</option>
                      <option value="Dependent Sister (Minor)">{{ 'Dependent Sister (Minor)' | t }}</option>
                      <option value="Dependent Brother (Person with Disability)">{{ 'Dependent Brother (Person with Disability)' | t }}</option>
                      <option value="Dependent Sister (Person with Disability)">{{ 'Dependent Sister (Person with Disability)' | t }}</option>
                    </select>
                  </div>
                  <div>
                    <label class="field-label" [attr.for]="'member-dob-' + i">{{ 'Date of Birth *' | t }}</label>
                    <input autocomplete="off" [id]="'member-dob-' + i" [name]="'dateOfBirth-' + i" type="date" [(ngModel)]="m.dateOfBirth" class="field-input" />
                  </div>
                  <div>
                    <label class="field-label" [attr.for]="'member-share-' + i">{{ 'Share % *' | t }}</label>
                    <input autocomplete="off" [id]="'member-share-' + i" [name]="'sharePct-' + i" type="number" [(ngModel)]="m.sharePct" min="1" max="100" class="field-input" />
                  </div>
                  <div class="col-span-2">
                    <label class="field-label" [attr.for]="'member-addr-' + i">{{ 'Nominee Address *' | t }}</label>
                    <textarea [id]="'member-addr-' + i" [name]="'address-' + i" [(ngModel)]="m.address" rows="2" [placeholder]="'Full address' | t" class="field-input"></textarea>
                  </div>
                </div>
                <!-- Guardian section: shown only when isMinor -->
                @if (m.isMinor) {
<div class="guardian-section mt-3 p-3 bg-brand-50 border border-brand-200 rounded-lg">
                  <p class="text-xs font-semibold text-brand-700 mb-2">{{ 'Guardian Details (required for Dependent nominee)' | t }}</p>
                  <div class="grid grid-cols-2 gap-3">
                    <div>
                      <label class="field-label" [attr.for]="'guardian-name-' + i">{{ 'Guardian Name *' | t }}</label>
                      <input autocomplete="off" [id]="'guardian-name-' + i" [name]="'guardianName-' + i" type="text" [(ngModel)]="m.guardianName" [placeholder]="'Guardian full name' | t" class="field-input" />
                    </div>
                    <div>
                      <label class="field-label" [attr.for]="'guardian-rel-' + i">{{ 'Guardian Relationship' | t }}</label>
                      <input autocomplete="off" [id]="'guardian-rel-' + i" [name]="'guardianRelationship-' + i" type="text" [(ngModel)]="m.guardianRelationship" [placeholder]="'e.g. Father, Mother' | t" class="field-input" />
                    </div>
                    <div class="col-span-2">
                      <label class="field-label" [attr.for]="'guardian-addr-' + i">{{ 'Guardian Address *' | t }}</label>
                      <textarea [id]="'guardian-addr-' + i" [name]="'guardianAddress-' + i" [(ngModel)]="m.guardianAddress" rows="2" [placeholder]="'Guardian’s full address' | t" class="field-input"></textarea>
                    </div>
                  </div>
                </div>
}
              </div>
}
            </div>

            @if (formError) {
<div class="text-red-600 text-sm">{{ formError }}</div>
}
          </div>
          <div class="modal-footer">
            <button (click)="closeForm()" class="standard-action btn-secondary">{{ 'Cancel' | t }}</button>
            @if (!resubmitId && !editId) {
<button (click)="save(true)" [disabled]="saving" class="standard-action btn-secondary">
              {{ saving ? 'Saving...' : 'Save as Draft' }}
            </button>
}
            @if (!resubmitId && !editId) {
<button (click)="save(false)" [disabled]="saving" class="standard-action btn-primary">
              {{ saving ? 'Saving...' : 'Save & Submit' }}
            </button>
}
            @if (editId) {
<button (click)="saveEdit(true)" [disabled]="saving" class="standard-action btn-secondary">
              {{ saving ? 'Saving...' : 'Save as Draft' }}
            </button>
}
            @if (editId) {
<button (click)="saveEdit(false)" [disabled]="saving" class="standard-action btn-primary">
              {{ saving ? 'Saving...' : 'Save & Submit' }}
            </button>
}
            @if (resubmitId) {
<button (click)="doResubmit()" [disabled]="saving" class="btn-primary">
              {{ saving ? 'Resubmitting...' : 'Resubmit' }}
            </button>
}
          </div>
        </div>
      </div>
}
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [`
    .btn-primary {
      background: #0f2547;
      color: #fff;
      padding: 8px 16px;
      border-radius: 8px;
      font-size: 14px;
      font-weight: 600;
      border: none;
      cursor: pointer;
      transition: opacity 0.15s;
    }
    .btn-primary:hover { opacity: 0.9; }
    .btn-primary:disabled { opacity: 0.5; cursor: not-allowed; }
    .btn-secondary {
      background: #f3f4f6;
      color: #374151;
      padding: 8px 16px;
      border-radius: 8px;
      font-size: 14px;
      font-weight: 500;
      border: 1px solid #d1d5db;
      cursor: pointer;
    }

    .nom-card {
      background: white;
      border: 1px solid #e5e7eb;
      border-radius: 12px;
      padding: 16px 20px;
    }
    .nom-type {
      font-size: 12px;
      font-weight: 700;
      text-transform: uppercase;
      background: #e0ecff;
      color: #1d4ed8;
      padding: 4px 10px;
      border-radius: 999px;
    }
    .nom-status {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      padding: 3px 8px;
      border-radius: 999px;
    }
    .status-DRAFT { background: #f3f4f6; color: #5b6472; }
    .status-SUBMITTED { background: #fef3c7; color: #b45309; }
    .status-APPROVED { background: #dcfce7; color: #15803d; }
    .status-REJECTED { background: #fee2e2; color: #b91c1c; }

    .action-btn {
      padding: 5px 14px;
      border-radius: 8px;
      font-size: 12px;
      font-weight: 600;
      border: none;
      cursor: pointer;
      transition: opacity 0.15s;
    }
    .action-btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .submit-btn { background: #059669; color: white; }
    .submit-btn:hover { opacity: 0.9; }
    .resubmit-btn { background: #d97706; color: white; }
    .resubmit-btn:hover { opacity: 0.9; }
    .edit-btn { background: #4f46e5; color: white; }
    .edit-btn:hover { opacity: 0.9; }

    .member-header, .member-row {
      display: grid;
      grid-template-columns: 2fr 2fr 0.8fr 1.2fr 0.8fr;
      gap: 8px;
      padding: 5px 0;
      font-size: 13px;
      border-bottom: 1px solid #f3f4f6;
    }
    .member-header {
      font-weight: 600;
      color: #374151;
      border-bottom-color: #d1d5db;
    }
    .member-address-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      padding: 4px 0;
    }

    .member-form-block {
      border: 1px solid #e5e7eb;
      border-radius: 8px;
      padding: 12px;
      margin-bottom: 10px;
      background: #fafafa;
    }
    .member-form-block-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 10px;
    }
    .guardian-section {}

    .modal-overlay {
      position: fixed;
      inset: 0;
      background: rgba(15, 23, 42, 0.5);
      z-index: 50;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .modal-panel {
      background: white;
      border-radius: 16px;
      width: 95%;
      max-width: 780px;
      max-height: 90vh;
      overflow-y: auto;
      box-shadow: 0 20px 60px rgba(0,0,0,0.2);
    }
    .modal-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 16px 20px;
      border-bottom: 1px solid #e5e7eb;
    }
    .modal-body { padding: 16px 20px; }
    .modal-footer {
      display: flex;
      justify-content: flex-end;
      gap: 10px;
      padding: 12px 20px;
      border-top: 1px solid #e5e7eb;
    }

    .field-label {
      display: block;
      font-size: 13px;
      font-weight: 500;
      color: #374151;
      margin-bottom: 4px;
    }
    .field-input {
      width: 100%;
      padding: 8px 10px;
      border: 1px solid #d1d5db;
      border-radius: 8px;
      font-size: 14px;
      color: #111827;
      background: white;
    }
    .field-input:focus { outline: none; border-color: #6366f1; box-shadow: 0 0 0 3px rgba(99,102,241,0.1); }
  `],
})
export class EssNominationsComponent implements OnInit, OnDestroy {
  protected readonly i18n = injectI18n();
  nominations: EssNomination[] = [];
  loading = false;
  showForm = false;
  saving = false;
  formError = '';
  form: any = {};
  actionPending = false;
  resubmitId: string | null = null;
  editId: string | null = null;
  private readonly destroy$ = new Subject<void>();

  constructor(private api: EssApiService, private cdr: ChangeDetectorRef, private dialog: ConfirmDialogService, private toast: ToastService) {}

  ngOnInit(): void {
    this.loadNominations();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  loadNominations(): void {
    if (this.loading && this.nominations.length) return; // prevent double-load
    this.loading = true;
    this.api.listNominations()
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => { this.loading = false; this.cdr.detectChanges(); }),
      )
      .subscribe({
        next: (list) => { this.loading = false; this.nominations = list; },
        error: () => { this.loading = false; this.nominations = []; },
      });
  }

  statusClass(status: string): string {
    return `status-${status}`;
  }

  closeForm(): void {
    this.showForm = false;
    this.editId = null;
    this.resubmitId = null;
    this.formError = '';
  }

  openForm(): void {
    this.formError = '';
    this.resubmitId = null;
    this.editId = null;
    this.form = {
      nominationType: '',
      declarationDate: '',
      witnessName: '',
      witnessAddress: '',
      members: [{ memberName: '', relationship: '', sharePct: 100, isMinor: false, dateOfBirth: '', address: '', guardianName: '', guardianRelationship: '', guardianAddress: '' }],
    };
    this.showForm = true;
  }

  addMember(): void {
    this.form.members.push({ memberName: '', relationship: '', sharePct: 0, isMinor: false, dateOfBirth: '', address: '', guardianName: '', guardianRelationship: '', guardianAddress: '' });
  }

  onRelationshipChange(m: any): void {
    m.isMinor = m.relationship?.startsWith('Dependent') ?? false;
  }

  save(asDraft: boolean): void {
    if (!this.form.nominationType) {
      this.formError = this.i18n.t('Nomination type is required');
      return;
    }
    const validMembers = this.form.members.filter((m: any) => m.memberName?.trim());
    if (!validMembers.length) {
      this.formError = this.i18n.t('At least one nominee member is required');
      return;
    }
    for (const m of validMembers) {
      if (!m.dateOfBirth) { this.formError = this.i18n.t('Date of birth is required for {memberName}', { memberName: m.memberName || this.i18n.t('nominee') }); return; }
      if (!m.address?.trim()) { this.formError = this.i18n.t('Address is required for {memberName}', { memberName: m.memberName || this.i18n.t('nominee') }); return; }
      if (m.isMinor && !m.guardianName?.trim()) { this.formError = this.i18n.t('Guardian name is required for dependent nominee {memberName}', { memberName: m.memberName || '' }); return; }
      if (m.isMinor && !m.guardianAddress?.trim()) { this.formError = this.i18n.t('Guardian address is required for dependent nominee {memberName}', { memberName: m.memberName || '' }); return; }
    }
    this.saving = true;
    this.formError = '';
    this.api.createNomination({ ...this.form, members: validMembers, asDraft })
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => { this.saving = false; this.cdr.detectChanges(); }),
      )
      .subscribe({
        next: () => {
          this.saving = false;
          this.showForm = false;
          this.loadNominations();
        },
        error: (e) => {
          this.saving = false;
          this.formError = e?.error?.message || this.i18n.t('Failed to save nomination');
        },
      });
  }

  async submitNomination(nom: EssNomination): Promise<void> {
    if (!(await this.dialog.confirm(this.i18n.t('Submit Nomination'), this.i18n.t('Submit this nomination for approval? You will not be able to edit it afterwards.')))) return;
    this.actionPending = true;
    this.api.submitNomination(nom.id)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => { this.actionPending = false; this.cdr.detectChanges(); }),
      )
      .subscribe({
        next: () => { this.actionPending = false; this.loadNominations(); },
        error: (e) => { this.actionPending = false; this.toast.error(e?.error?.message || this.i18n.t('Failed to submit')); },
      });
  }

  openResubmitForm(nom: EssNomination): void {
    this.formError = '';
    this.resubmitId = nom.id;
    this.editId = null;
    this.form = {
      nominationType: nom.nominationType,
      declarationDate: nom.declarationDate || '',
      witnessName: nom.witnessName || '',
      witnessAddress: nom.witnessAddress || '',
      members: nom.members.length
        ? nom.members.map(m => ({ ...m, dateOfBirth: m.dateOfBirth || '', address: m.address || '', guardianName: m.guardianName || '', guardianRelationship: m.guardianRelationship || '', guardianAddress: m.guardianAddress || '' }))
        : [{ memberName: '', relationship: '', sharePct: 100, isMinor: false, dateOfBirth: '', address: '', guardianName: '', guardianRelationship: '', guardianAddress: '' }],
    };
    this.showForm = true;
  }

  openEditForm(nom: EssNomination): void {
    this.formError = '';
    this.resubmitId = null;
    this.editId = nom.id;
    this.form = {
      nominationType: nom.nominationType,
      declarationDate: nom.declarationDate || '',
      witnessName: nom.witnessName || '',
      witnessAddress: nom.witnessAddress || '',
      members: nom.members.length
        ? nom.members.map(m => ({ ...m, dateOfBirth: m.dateOfBirth || '', address: m.address || '', guardianName: m.guardianName || '', guardianRelationship: m.guardianRelationship || '', guardianAddress: m.guardianAddress || '' }))
        : [{ memberName: '', relationship: '', sharePct: 100, isMinor: false, dateOfBirth: '', address: '', guardianName: '', guardianRelationship: '', guardianAddress: '' }],
    };
    this.showForm = true;
  }

  saveEdit(asDraft: boolean): void {
    const validMembers = this.form.members.filter((m: any) => m.memberName?.trim());
    if (!validMembers.length) {
      this.formError = this.i18n.t('At least one nominee member is required');
      return;
    }
    for (const m of validMembers) {
      if (!m.dateOfBirth) { this.formError = this.i18n.t('Date of birth is required for {memberName}', { memberName: m.memberName || this.i18n.t('nominee') }); return; }
      if (!m.address?.trim()) { this.formError = this.i18n.t('Address is required for {memberName}', { memberName: m.memberName || this.i18n.t('nominee') }); return; }
      if (m.isMinor && !m.guardianName?.trim()) { this.formError = this.i18n.t('Guardian name is required for dependent nominee {memberName}', { memberName: m.memberName || '' }); return; }
      if (m.isMinor && !m.guardianAddress?.trim()) { this.formError = this.i18n.t('Guardian address is required for dependent nominee {memberName}', { memberName: m.memberName || '' }); return; }
    }
    this.saving = true;
    this.formError = '';
    this.api.updateNomination(this.editId!, { ...this.form, members: validMembers, asDraft })
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => { this.saving = false; this.cdr.detectChanges(); }),
      )
      .subscribe({
        next: () => {
          this.saving = false;
          this.showForm = false;
          this.editId = null;
          this.loadNominations();
        },
        error: (e) => {
          this.saving = false;
          this.formError = e?.error?.message || this.i18n.t('Failed to update nomination');
        },
      });
  }

  doResubmit(): void {
    const validMembers = this.form.members.filter((m: any) => m.memberName?.trim());
    if (!validMembers.length) {
      this.formError = this.i18n.t('At least one nominee member is required');
      return;
    }
    for (const m of validMembers) {
      if (!m.dateOfBirth) { this.formError = this.i18n.t('Date of birth is required for {memberName}', { memberName: m.memberName || this.i18n.t('nominee') }); return; }
      if (!m.address?.trim()) { this.formError = this.i18n.t('Address is required for {memberName}', { memberName: m.memberName || this.i18n.t('nominee') }); return; }
      if (m.isMinor && !m.guardianName?.trim()) { this.formError = this.i18n.t('Guardian name is required for dependent nominee {memberName}', { memberName: m.memberName || '' }); return; }
      if (m.isMinor && !m.guardianAddress?.trim()) { this.formError = this.i18n.t('Guardian address is required for dependent nominee {memberName}', { memberName: m.memberName || '' }); return; }
    }
    this.saving = true;
    this.formError = '';
    this.api.resubmitNomination(this.resubmitId!, { ...this.form, members: validMembers })
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => { this.saving = false; this.cdr.detectChanges(); }),
      )
      .subscribe({
        next: () => {
          this.saving = false;
          this.showForm = false;
          this.resubmitId = null;
          this.loadNominations();
        },
        error: (e) => {
          this.saving = false;
          this.formError = e?.error?.message || this.i18n.t('Failed to resubmit');
        },
      });
  }
}
