import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { WageApplicationsComponent } from './wage-applications.component';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
  ViewChild,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject } from 'rxjs';
import { finalize, takeUntil } from 'rxjs/operators';
import * as XLSX from 'xlsx';
import {
  ActionButtonComponent,
  DataTableComponent,
  LoadingSpinnerComponent,
  PageHeaderComponent,
  TableCellDirective,
  TableColumn,
} from '../../../shared/ui';
import { ToastService } from '../../../shared/toast/toast.service';
import { AuthService } from '../../../core/auth.service';
import { ConfirmDialogService } from '../../../shared/ui/confirm-dialog/confirm-dialog.service';
import {
  CrmMinimumWagesService,
  MinimumWageRow,
  MinimumWageSkill,
  UpsertWagePayload,
} from '../../../core/crm-minimum-wages.service';

const SKILL_OPTIONS: MinimumWageSkill[] = [
  'UNSKILLED',
  'SEMI_SKILLED',
  'SKILLED',
  'HIGHLY_SKILLED',
  'NOTIFIED_CATEGORY',
];

interface FormState extends UpsertWagePayload {
  id?: string | null;
}

@Component({
  standalone: true,
  selector: 'app-crm-minimum-wages',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent, WageApplicationsComponent,
    CommonModule,
    FormsModule,
    PageHeaderComponent,
    LoadingSpinnerComponent,
    ActionButtonComponent,
    DataTableComponent,
    TableCellDirective,
  ],
  template: `
    <ui-page-header
      title="Minimum Wages"
      subtitle="Only Admin prepares and publishes shared rates. CRM applies published rates to assigned clients and branches."
    ></ui-page-header>
    <app-wage-applications />

    <!-- Filters -->
    <div class="card mb-4 p-4">
      <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 aligned-filter-controls">
        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1">State Code</label>
          <input type="text" name="fState" [(ngModel)]="filters.stateCode"
            placeholder="e.g. KA" maxlength="8"
            class="w-full rounded-lg border-gray-300 focus:border-accent-500 focus:ring-accent-500 uppercase" />
        </div>
        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1">Skill</label>
          <select name="fSkill" [(ngModel)]="filters.skillCategory"
            class="w-full rounded-lg border-gray-300">
            <option value="">All</option>
            @for (s of skills; track s) {
<option [value]="s">{{ s }}</option>
}
          </select>
        </div>
        <div class="field-action-group md:col-span-2">
        <div class="action-field">
          <label class="block text-sm font-medium text-gray-700 mb-1">Schedule of Employment</label>
          <input type="text" name="fSched" [(ngModel)]="filters.scheduledEmployment"
            placeholder="exact match"
            class="w-full rounded-lg border-gray-300" />
        </div>
        <div class="attached-actions">
          <ui-button variant="primary" (clicked)="load()" icon="search" [iconOnly]="true" label="Apply">Apply</ui-button>
          <ui-button variant="secondary" (clicked)="resetFilters()" icon="undo" [iconOnly]="true" label="Reset">Reset</ui-button>
        </div>
        </div>
      </div>
    </div>

    <!-- Toolbar -->
    <div class="flex flex-wrap items-center gap-2 mb-3">
      <ui-button variant="secondary" (clicked)="exportRates()" icon="download" label="Export Rates" [disabled]="loading || !rows.length">Export Rates</ui-button>
      @if (canManageRates) {
      <ui-button variant="primary" (clicked)="openAdd()" icon="plus" [iconOnly]="true" label="Add Wage">+ Add Wage</ui-button>
      <ui-button variant="secondary" (clicked)="downloadTemplate()" icon="download" [iconOnly]="true" label="Download Template">Download Template</ui-button>
      <label class="inline-flex items-center px-4 py-2 bg-gray-200 hover:bg-gray-300 text-gray-800 text-sm font-medium rounded cursor-pointer">
        Bulk Upload (Excel)
        <input type="file" accept=".xlsx,.xls,.csv" (change)="onBulkFile($event)" hidden />
      </label>
      }
      <span class="text-xs text-gray-500 ml-auto">{{ rows.length }} row(s)</span>
    </div>

    @if (loading) {
<ui-loading-spinner size="md" color="primary"></ui-loading-spinner>
}

    @if (!loading) {
<ui-data-table

      [columns]="visibleColumns"
      [data]="rows"
      emptyMessage="No minimum-wage rows found.">
      <ng-template uiTableCell="monthlyWage" let-row>₹{{ row.monthlyWage | number:'1.2-2' }}</ng-template>
      <ng-template uiTableCell="dailyWage" let-row>{{ row.dailyWage !== null && row.dailyWage !== undefined ? '₹' + (row.dailyWage | number:'1.2-2') : '—' }}</ng-template>
      <ng-template uiTableCell="effectiveTo" let-row>{{ row.effectiveTo || '—' }}</ng-template>
      <ng-template uiTableCell="scheduledEmployment" let-row>{{ row.scheduledEmployment || 'Default' }}</ng-template>
      <ng-template uiTableCell="classification" let-row>{{ row.zone || 'Zone unverified' }} · {{ row.occupation || 'Occupation unverified' }} · {{ row.rateType || 'UNSPECIFIED' }}<span class="block text-xs">{{ row.publicationRequired === false ? 'Legacy automatic rate' : 'Prepared rate — publication and CRM application required' }}</span></ng-template>
      <ng-template uiTableCell="actions" let-row>
        <div class="flex gap-2">
          <button class="compact-action text-brand-600 text-sm" (click)="publish(row)" [disabled]="publishing || !canPublish(row)" title="Verify total rate, zone and occupation before publishing" aria-label="Publish rate">Publish</button>
          <button class="compact-action text-brand-600 hover:underline text-sm" (click)="openEdit(row)" title="Edit" aria-label="Edit" data-action-label="Edit" data-action-icon="pencil"><ui-icon name="pencil" [size]="20" /></button>
          <button class="compact-action text-red-600 hover:underline text-sm" (click)="remove(row)" title="Delete" aria-label="Delete" data-action-label="Delete" data-action-icon="trash"><ui-icon name="trash" [size]="20" /></button>
        </div>
      </ng-template>
    </ui-data-table>
}

    <!-- Add/Edit Modal -->
    @if (canManageRates && showForm) {
<div
      class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      (click)="cancelForm()">
      <div class="bg-white rounded-lg shadow-xl max-w-2xl w-full p-6 max-h-[90vh] overflow-y-auto"
        (click)="$event.stopPropagation()">
        <h3 class="text-lg font-semibold mb-4">{{ form.id ? 'Edit' : 'Add' }} Minimum Wage</h3>
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">State Code *</label>
            <input type="text" maxlength="8" [(ngModel)]="form.stateCode"
              class="w-full rounded-lg border-gray-300 uppercase" />
          </div>
          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">Skill Category *</label>
            <select [(ngModel)]="form.skillCategory" class="w-full rounded-lg border-gray-300">
              @for (s of skills; track s) {
<option [value]="s">{{ s }}</option>
}
            </select>
          </div>
          <div class="md:col-span-2">
            <label class="block text-sm font-medium text-gray-700 mb-1">Schedule of Employment</label>
            <input type="text" [(ngModel)]="form.scheduledEmployment"
              placeholder="leave blank for default / wildcard"
              class="w-full rounded-lg border-gray-300" />
          </div>
          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">Zone</label>
            <input type="text" maxlength="80" aria-label="Wage zone" [(ngModel)]="form.zone" class="w-full rounded-lg border-gray-300" />
          </div>
          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">Occupation / category</label>
            <input type="text" maxlength="160" aria-label="Wage occupation" [(ngModel)]="form.occupation" class="w-full rounded-lg border-gray-300" />
          </div>
          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">Rate basis</label>
            <select aria-label="Wage rate basis" [(ngModel)]="form.rateType" class="w-full rounded-lg border-gray-300">
              <option value="UNSPECIFIED">Unverified</option><option value="BASIC_ONLY">Basic only</option><option value="TOTAL">Total minimum wage including applicable VDA</option>
            </select>
          </div>
          <p class="text-sm md:col-span-2">Publishing requires a verified total, zone and occupation. For notified grades, enter the exact schedule, zone and occupation. ALL is only available for generic skills where explicitly notified.</p>
          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">Monthly Wage *</label>
            <input type="number" min="0" step="0.01" [(ngModel)]="form.monthlyWage"
              class="w-full rounded-lg border-gray-300" />
          </div>
          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">Daily Wage</label>
            <input type="number" min="0" step="0.01" [(ngModel)]="form.dailyWage"
              class="w-full rounded-lg border-gray-300" />
          </div>
          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">Effective From *</label>
            <input type="date" [(ngModel)]="form.effectiveFrom"
              class="w-full rounded-lg border-gray-300" />
          </div>
          <div>
            <label class="block text-sm font-medium text-gray-700 mb-1">Effective To</label>
            <input type="date" [(ngModel)]="form.effectiveTo"
              class="w-full rounded-lg border-gray-300" />
          </div>
          <div class="md:col-span-2">
            <label class="block text-sm font-medium text-gray-700 mb-1">Source</label>
            <input type="text" [(ngModel)]="form.source"
              placeholder="e.g. Govt notification dated 01-Apr-2026"
              class="w-full rounded-lg border-gray-300" />
          </div>
          <div class="md:col-span-2">
            <label class="block text-sm font-medium text-gray-700 mb-1">Notes</label>
            <textarea rows="2" [(ngModel)]="form.notes" class="w-full rounded-lg border-gray-300"></textarea>
          </div>
        </div>
        <div class="flex gap-2 mt-4 justify-end">
          <ui-button variant="secondary" (clicked)="cancelForm()">Cancel</ui-button>
          <ui-button variant="primary" (clicked)="save()" [disabled]="saving">
            {{ saving ? 'Saving...' : 'Save' }}
          </ui-button>
        </div>
      </div>
    </div>
}
  `,
})
export class CrmMinimumWagesComponent implements OnInit, OnDestroy {
  @ViewChild(WageApplicationsComponent) applications?: WageApplicationsComponent;
  publishing = false;
  private destroy$ = new Subject<void>();
  readonly skills = SKILL_OPTIONS;

  loading = true;
  saving = false;
  showForm = false;
  rows: MinimumWageRow[] = [];

  filters = {
    stateCode: '',
    skillCategory: '' as MinimumWageSkill | '',
    scheduledEmployment: '',
  };

  form: FormState = this.emptyForm();

  readonly cols: TableColumn[] = [
    { key: 'stateCode', header: 'State', width: '8%' },
    { key: 'skillCategory', header: 'Skill', width: '14%' },
    { key: 'scheduledEmployment', header: 'Schedule', width: '20%' },
    { key: 'classification', header: 'Zone / Occupation / Basis' },
    { key: 'monthlyWage', header: 'Monthly', width: '12%' },
    { key: 'dailyWage', header: 'Daily', width: '10%' },
    { key: 'effectiveFrom', header: 'From', width: '10%' },
    { key: 'effectiveTo', header: 'To', width: '10%' },
    { key: 'source', header: 'Source', width: '10%' },
    { key: 'actions', header: 'Actions', width: '10%' },
  ];

  constructor(
    private api: CrmMinimumWagesService,
    private toast: ToastService,
    private dialog: ConfirmDialogService,
    private cdr: ChangeDetectorRef,
    private auth: AuthService,
  ) {}

  get canManageRates(): boolean {
    return this.auth.getRoleCode() === 'ADMIN';
  }

  canPublish(row: MinimumWageRow): boolean {
    if (row.skillCategory === 'NOTIFIED_CATEGORY' && (!row.source?.trim() ||
      ![row.scheduledEmployment, row.zone, row.occupation].every(v => v?.trim() && v.trim().toUpperCase() !== 'ALL'))) return false;
    return row.rateType === 'TOTAL' && !!row.zone?.trim() && !!row.occupation?.trim();
  }

  publish(row: MinimumWageRow): void {
    if (!this.canManageRates || this.publishing || !this.canPublish(row)) return;
    this.publishing = true;
    this.api.publish(row.id).pipe(takeUntil(this.destroy$), finalize(() => {
      this.publishing = false; this.cdr.markForCheck();
    })).subscribe({
      next: () => { this.toast.success('Rate published for CRM application'); this.applications?.reload(); },
      error: err => this.toast.error(err?.error?.message || 'Publication failed'),
    });
  }

  get visibleColumns(): TableColumn[] {
    return this.canManageRates ? this.cols : this.cols.filter(c => c.key !== 'actions');
  }

  exportRates(): void {
    if (this.loading || !this.rows.length) return;
    const sheet = XLSX.utils.json_to_sheet(this.rows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, 'MinimumWages');
    XLSX.writeFile(workbook, 'minimum-wages.xlsx');
  }

  ngOnInit(): void {
    this.load();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  load(): void {
    this.loading = true;
    this.cdr.markForCheck();
    this.api
      .list({
        stateCode: this.filters.stateCode?.trim() || undefined,
        skillCategory: this.filters.skillCategory || undefined,
        scheduledEmployment: this.filters.scheduledEmployment?.trim() || undefined,
      })
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.loading = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (res) => {
          this.rows = res?.data || [];
        },
        error: (err) => {
          this.toast.error(err?.error?.message || 'Failed to load minimum wages');
        },
      });
  }

  resetFilters(): void {
    this.filters = { stateCode: '', skillCategory: '', scheduledEmployment: '' };
    this.load();
  }

  openAdd(): void {
    if (!this.canManageRates) return;
    this.form = this.emptyForm();
    this.showForm = true;
  }

  openEdit(row: MinimumWageRow): void {
    if (!this.canManageRates) return;
    this.form = {
      id: row.id,
      stateCode: row.stateCode,
      skillCategory: row.skillCategory,
      scheduledEmployment: row.scheduledEmployment ?? '',
      zone: row.zone ?? '', occupation: row.occupation ?? '', rateType: row.rateType ?? 'UNSPECIFIED',
      monthlyWage: row.monthlyWage,
      dailyWage: row.dailyWage ?? null,
      effectiveFrom: row.effectiveFrom,
      effectiveTo: row.effectiveTo ?? '',
      source: row.source ?? '',
      notes: row.notes ?? '',
    };
    this.showForm = true;
  }

  cancelForm(): void {
    this.showForm = false;
    this.form = this.emptyForm();
  }

  save(): void {
    if (!this.canManageRates) return;
    const f = this.form;
    if (!f.stateCode?.trim() || !f.skillCategory || f.monthlyWage == null || !f.effectiveFrom) {
      this.toast.warning('State, Skill, Monthly Wage, and Effective From are required');
      return;
    }
    const payload: UpsertWagePayload = {
      stateCode: f.stateCode.trim().toUpperCase(),
      skillCategory: f.skillCategory,
      scheduledEmployment: f.scheduledEmployment?.toString().trim() || null,
      zone: f.zone?.trim() || null, occupation: f.occupation?.trim() || null, rateType: f.rateType ?? 'UNSPECIFIED',
      monthlyWage: Number(f.monthlyWage),
      dailyWage: f.dailyWage != null && f.dailyWage !== ('' as any) ? Number(f.dailyWage) : null,
      effectiveFrom: f.effectiveFrom,
      effectiveTo: f.effectiveTo?.toString().trim() || null,
      source: f.source?.toString().trim() || null,
      notes: f.notes?.toString().trim() || null,
    };
    this.saving = true;
    this.cdr.markForCheck();
    const obs = f.id
      ? this.api.update(f.id, payload)
      : this.api.create(payload);
    obs
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.saving = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: () => {
          this.toast.success(f.id ? 'Updated' : 'Added');
          this.showForm = false;
          this.load();
        },
        error: (err) => {
          this.toast.error(err?.error?.message || 'Save failed');
        },
      });
  }

  async remove(row: MinimumWageRow): Promise<void> {
    if (!this.canManageRates) return;
    const ok = await this.dialog.confirm(
      'Delete Minimum Wage',
      `Delete minimum wage row for ${row.stateCode} / ${row.skillCategory}?`,
      { variant: 'danger', confirmText: 'Delete' },
    );
    if (!ok || !this.canManageRates) return;
    this.api.remove(row.id).pipe(takeUntil(this.destroy$)).subscribe({
      next: () => {
        this.toast.success('Deleted');
        this.load();
      },
      error: (err) => this.toast.error(err?.error?.message || 'Delete failed'),
    });
  }

  // ── Bulk Excel upload ──
  downloadTemplate(): void {
    const headers = [
      'stateCode',
      'skillCategory',
      'scheduledEmployment',
      'zone', 'occupation', 'rateType',
      'monthlyWage',
      'dailyWage',
      'effectiveFrom',
      'effectiveTo',
      'source',
      'notes',
    ];
    const sample = [
      {
        stateCode: 'ZZ',
        skillCategory: 'UNSKILLED',
        scheduledEmployment: 'Shops & Establishments',
        zone: '', occupation: '', rateType: 'UNSPECIFIED',
        monthlyWage: 17500,
        dailyWage: 673,
        effectiveFrom: '2026-04-01',
        effectiveTo: '',
        source: 'EXAMPLE ONLY - replace with verified official source',
        notes: '',
      },
    ];
    const ws = XLSX.utils.json_to_sheet(sample, { header: headers });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'MinimumWages');
    XLSX.writeFile(wb, 'minimum-wages-template.xlsx');
  }

  onBulkFile(ev: Event): void {
    if (!this.canManageRates) return;
    const input = ev.target as HTMLInputElement;
    const file = input?.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = new Uint8Array(reader.result as ArrayBuffer);
        const wb = XLSX.read(data, { type: 'array', cellDates: false });
        const sheet = wb.Sheets[wb.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json<any>(sheet, { defval: '' });
        if (!rows.length) {
          this.toast.warning('Sheet is empty');
          input.value = '';
          return;
        }
        this.bulkUpload(rows);
      } catch (e: any) {
        this.toast.error(`Failed to parse file: ${e?.message || e}`);
      } finally {
        input.value = '';
      }
    };
    reader.readAsArrayBuffer(file);
  }

  private async bulkUpload(rows: any[]): Promise<void> {
    if (!this.canManageRates) return;
    const notified = rows.some(r => String(r?.skillCategory || '').trim().toUpperCase().replace(/[\s-]+/g, '_') === 'NOTIFIED_CATEGORY');
    const grades: UpsertWagePayload[] = [];
    let ok = 0;
    let failed = 0;
    const errors: string[] = [];
    this.loading = true;
    this.cdr.markForCheck();
    for (let i = 0; i < rows.length; i++) {
      if (!this.canManageRates) break;
      const r = rows[i] || {};
      const skill = String(r.skillCategory || '').toUpperCase().replace(/[\s-]+/g, '_') as MinimumWageSkill;
      if (!SKILL_OPTIONS.includes(skill)) {
        failed++;
        errors.push(`Row ${i + 2}: invalid skillCategory`);
        continue;
      }
      const payload: UpsertWagePayload = {
        stateCode: String(r.stateCode || '').trim().toUpperCase(),
        skillCategory: skill,
        scheduledEmployment: r.scheduledEmployment ? String(r.scheduledEmployment).trim() : null,
        zone: r.zone ? String(r.zone).trim() : null, occupation: r.occupation ? String(r.occupation).trim() : null,
        rateType: r.rateType ? String(r.rateType).trim().toUpperCase() as UpsertWagePayload['rateType'] : 'UNSPECIFIED',
        monthlyWage: Number(r.monthlyWage),
        dailyWage: r.dailyWage !== '' && r.dailyWage != null ? Number(r.dailyWage) : null,
        effectiveFrom: this.normaliseDate(r.effectiveFrom),
        effectiveTo: r.effectiveTo ? this.normaliseDate(r.effectiveTo) : null,
        source: r.source ? String(r.source) : null,
        notes: r.notes ? String(r.notes) : null,
      };
      if (!payload.stateCode || !payload.effectiveFrom || !Number.isFinite(payload.monthlyWage)) {
        failed++;
        errors.push(`Row ${i + 2}: missing stateCode, effectiveFrom, or monthlyWage`);
        continue;
      }
      if (notified) {
        if (skill !== 'NOTIFIED_CATEGORY' || (r.effectiveTo && !payload.effectiveTo)) {
          failed++;
          errors.push(`Row ${i + 2}: check the end date and import notified grades separately`);
        } else grades.push(payload);
        continue;
      }
      try {
        await this.api.create(payload).toPromise();
        ok++;
      } catch (err: any) {
        failed++;
        errors.push(`Row ${i + 2}: ${err?.error?.message || err?.message || 'create failed'}`);
      }
    }
    if (notified) {
      try {
        if (failed || grades.length !== rows.length) {
          this.toast.warning(errors[0] || 'Incomplete notified rate sheet');
          return;
        }
        const preview = await this.api.importNotified(grades, true).toPromise();
        if (!preview) throw new Error('No preview received');
        if (preview.errors) {
          const first = preview.results.find(r => r.outcome === 'error');
          this.toast.warning(`Nothing saved. Row ${(first?.index ?? 0) + 2} — ${first?.message || 'check notified grade'}`);
          return;
        }
        if (!preview.inserted) {
          this.toast.success('All notified rates already exist');
          return;
        }
        const confirmed = await this.dialog.confirm('Prepare notified grades',
          `${preview.inserted} new drafts and ${preview.skipped} unchanged rates. Publishing and client application are separate steps.`);
        if (!confirmed || !this.canManageRates) return;
        const saved = await this.api.importNotified(grades, false).toPromise();
        if (!saved || saved.errors) throw new Error('Check the import results');
        this.toast.success(`Prepared ${saved.inserted} notified rates. Skipped ${saved.skipped} unchanged rates.`);
        this.load();
      } catch (e: any) {
        this.toast.error(e?.error?.message || e?.message || 'Rate import failed');
      } finally {
        this.loading = false;
        this.cdr.markForCheck();
      }
      return;
    }
    this.loading = false;
    this.cdr.markForCheck();
    this.load();
    if (failed === 0) {
      this.toast.success(`Uploaded ${ok} row(s)`);
    } else {
      this.toast.warning(`Uploaded ${ok}; ${failed} failed. ${errors.slice(0, 3).join(' | ')}`);
    }
  }

  private normaliseDate(v: any): string {
    if (!v) return '';
    if (typeof v === 'number') {
      const d = XLSX.SSF.parse_date_code(v);
      return d ? [d.y, String(d.m).padStart(2, '0'), String(d.d).padStart(2, '0')].join('-') : '';
    }
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    const s = String(v).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    // dd/mm/yyyy or dd-mm-yyyy
    const m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (m) {
      const dd = m[1].padStart(2, '0');
      const mm = m[2].padStart(2, '0');
      return `${m[3]}-${mm}-${dd}`;
    }
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
  }

  private emptyForm(): FormState {
    return {
      id: null,
      stateCode: '',
      skillCategory: 'UNSKILLED',
      scheduledEmployment: '',
      zone: '', occupation: '', rateType: 'UNSPECIFIED',
      monthlyWage: 0,
      dailyWage: null,
      effectiveFrom: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }),
      effectiveTo: '',
      source: '',
      notes: '',
    };
  }
}
