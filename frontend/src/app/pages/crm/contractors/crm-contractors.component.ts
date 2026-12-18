import { IconComponent } from '../../../shared/ui/icon/icon.component';
import { DialogFocusDirective } from '../../../shared/directives/dialog-focus.directive';
import * as XLSX from 'xlsx';
import { downloadBlob } from '../../../shared/utils/download-blob';
import { ChangeDetectorRef, Component, OnInit, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject } from 'rxjs';
import { finalize, takeUntil, timeout } from 'rxjs/operators';
import { CrmContractorsService } from '../../../core/crm-contractors.service';
import { CrmService } from '../../../core/crm.service';
import { ActivatedRoute } from '@angular/router';
import { PageHeaderComponent, LoadingSpinnerComponent, ActionButtonComponent, DataTableComponent, TableCellDirective, TableColumn, ClientContextStripComponent } from '../../../shared/ui';
import { ToastService } from '../../../shared/toast/toast.service';

// The server accepts quotation uploads only as Excel; a File built in the browser has no type unless given one.
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
@Component({
  standalone: true,
  selector: 'app-crm-contractors',
  imports: [IconComponent, DialogFocusDirective, CommonModule, FormsModule, PageHeaderComponent, LoadingSpinnerComponent, ActionButtonComponent, DataTableComponent, TableCellDirective, ClientContextStripComponent],
  templateUrl: './crm-contractors.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./crm-contractors.component.scss'],
})
export class CrmContractorsComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();
  loading = true;
  contractors: any[] = [];

  readonly contractorColumns: TableColumn[] = [
    { key: 'userCode', header: 'User Code', width: '12%' },
    { key: 'name', header: 'Name', width: '16%' },
    { key: 'email', header: 'Email', width: '20%' },
    { key: 'mobile', header: 'Mobile', width: '16%' },
    { key: 'clientName', header: 'Client', width: '24%' },
    { key: 'status', header: 'Status', width: '10%' },
    { key: 'actions', header: 'Actions', width: '14%', align: 'center' },
  ];
  myClients: any[] = [];
  showForm = false;
  clientId?: string;

  form = {
    name: '',
    email: '',
    mobile: '',
    password: '',
    clientId: '',
    branchIds: [] as string[],
    scheduledEmployment: '',
  };

  registrationResult: any = null;
  quoteUploadFor: any = null;
  quoteFile: File | null = null;
  quoteEffectiveFrom = new Date().toISOString().slice(0, 10);
  quoteMode: 'excel' | 'manual' | 'vendor' = 'excel';
  vendorFile: File | null = null;
  vendorReading = false;
  vendorRead: { sheets: string[]; sheet: string; fileName: string; orientation: string } | null = null;
  vendorDrafts: any[] = [];
  quoteDesignation = '';
  quoteSkill = '';
  quoteRounding = 'RUPEE';
  quoteOvertimeRate: 'SINGLE' | 'DOUBLE' = 'SINGLE';
  quoteComponents = [this.newQuoteComponent()];

  newQuoteComponent() {
    return { code: '', label: '', category: 'EARNING', method: 'FIXED', value: 0, basis: '', ceiling: '', formula: '', billable: true, prorate: true };
  }

  onQuoteMethodChange(component: { method: string; prorate: boolean }): void {
    // Fixed amounts are monthly figures; formulas usually build on earned
    // amounts, so proration is opt-in for them.
    if (component.method !== 'FIXED') component.prorate = false;
  }

  manualQuoteFile(): File {
    if (!this.quoteDesignation.trim() || !this.quoteSkill || !this.quoteComponents.length)
      throw new Error('Enter a designation, skill category and at least one component');
    if (this.quoteOvertimeRate === 'DOUBLE' && !this.quoteComponents.some(c => c.method === 'HOURLY'))
      throw new Error('Double overtime needs an "Hourly rate" line holding the normal hourly wage');
    const codes = new Set<string>();
    const rows = this.quoteComponents.map(c => {
      const code = c.code.trim().toUpperCase();
      const formula = c.method === 'FORMULA' ? c.formula.trim() : '';
      if (!code || codes.has(code) || (c.method === 'FORMULA' ? !formula : !Number.isFinite(c.value) || c.value < 0))
        throw new Error('Each component needs a unique code and a non-negative amount, percentage or formula');
      const basis = c.basis.split(',').map(v => v.trim().toUpperCase()).filter(Boolean);
      if (c.method === 'PERCENT' && (!basis.length || basis.some(v => !codes.has(v))))
        throw new Error('Percentage components must reference codes entered in earlier rows');
      codes.add(code);
      return { overtime_rate: this.quoteOvertimeRate, skill_category: this.quoteSkill, designation: this.quoteDesignation.trim(),
        effective_from: this.quoteEffectiveFrom, divisor: '', rounding: this.quoteRounding,
        component_code: code, label: c.label.trim() || code, category: c.category, method: c.method,
        value: c.method === 'FORMULA' ? '' : c.value, basis: c.method === 'PERCENT' ? basis.join(',') : '',
        ceiling: c.ceiling, prorate: ['FIXED', 'FORMULA'].includes(c.method) && c.prorate ? 'yes' : 'no',
        formula, billable: c.category === 'EARNING' && !c.billable ? 'no' : '' };
    });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Components');
    return new File([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })], 'branch-quotation.xlsx', { type: XLSX_MIME });
  }

  onVendorFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    this.vendorFile = input.files?.[0] ?? null;
    this.vendorRead = null;
    this.vendorDrafts = [];
  }

  /** Reads the vendor's own breakup; each role found becomes a draft to confirm. */
  readVendorBreakup(sheet?: string) {
    if (!this.vendorFile || this.vendorReading) return;
    this.vendorReading = true;
    this.contractorApi.readVendorSheet(this.vendorFile, sheet, {
      clientId: this.quoteUploadFor?.clientId,
      branchId: this.quoteBranchId || undefined,
      contractorUserId: this.quoteUploadFor?.id,
    }).pipe(
      takeUntil(this.destroy$),
      finalize(() => { this.vendorReading = false; this.cdr.detectChanges(); }),
    ).subscribe({
      next: (res) => {
        this.vendorRead = { sheets: res.sheets || [], sheet: res.sheet, fileName: res.fileName, orientation: res.orientation };
        this.vendorDrafts = (res.quotations || []).map((q: any) => ({
          ...q,
          include: !q.duplicateOf,
          open: false,
          effectiveFrom: q.effectiveFrom || this.quoteEffectiveFrom,
        }));
      },
      error: (err) => {
        this.vendorRead = null;
        this.vendorDrafts = [];
        this.toast.error(err?.error?.message || 'Could not read the vendor breakup');
      },
    });
  }

  /** Recalculates a draft after CRM changes how a line is treated. */
  recheckVendorDraft(draft: any) {
    this.contractorApi.checkVendorSheet({
      components: draft.components,
      payDays: draft.payDays,
      vendorTotals: draft.vendorTotals,
      clientId: this.quoteUploadFor?.clientId,
      branchId: this.quoteBranchId || undefined,
      contractorUserId: this.quoteUploadFor?.id,
      skillCategory: draft.skillCategory || undefined,
      effectiveFrom: draft.effectiveFrom || undefined,
    }).pipe(takeUntil(this.destroy$)).subscribe({
      next: ({ compliance, ...check }) => {
        draft.check = check;
        draft.compliance = compliance || [];
        this.cdr.detectChanges();
      },
      error: (err) => this.toast.error(err?.error?.message || 'Could not recheck the quotation'),
    });
  }

  vendorDifference(draft: any, code: string) {
    return (draft.check?.differences || []).find((d: any) => d.code === code) || null;
  }

  /** The confirmed drafts, written in the component template the upload reads. */
  vendorQuoteFile(): File {
    const chosen = this.vendorDrafts.filter(d => d.include);
    if (!chosen.length) throw new Error('Tick at least one role to import');
    const seen = new Set<string>();
    for (const d of chosen) {
      const designation = String(d.designation || '').trim();
      if (!d.skillCategory || !designation)
        throw new Error(`Choose the skill category and designation for column ${d.key}`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d.effectiveFrom || ''))
        throw new Error(`Choose the effective date for column ${d.key}`);
      const id = [d.skillCategory, designation.toUpperCase(), d.effectiveFrom].join('|');
      if (seen.has(id))
        throw new Error(`Two ticked roles share ${designation} / ${d.skillCategory} from ${d.effectiveFrom}; change one designation or untick it`);
      seen.add(id);
      if (!d.check?.ok)
        throw new Error(`Column ${d.key} does not reproduce the vendor's figures yet; review its lines or untick it`);
    }
    const rows = chosen.flatMap(d => d.components.map((c: any) => ({
      skill_category: d.skillCategory, designation: String(d.designation).trim(),
      effective_from: d.effectiveFrom, effective_to: '', divisor: '', rounding: 'PAISE',
      component_code: c.code, label: c.label, category: c.category, method: c.method,
      value: c.method === 'FIXED' ? c.value : '', basis: '', ceiling: '',
      prorate: c.prorate ? 'yes' : 'no', formula: c.formula || '',
      billable: c.category === 'EARNING' && c.billable === false ? 'no' : '',
    })));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Components');
    const name = (this.vendorRead?.fileName || 'vendor-breakup').replace(/\.xlsx?$/i, '');
    return new File([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })], `${name} - quotation.xlsx`, { type: XLSX_MIME });
  }

  quoteUploading = false;
  quoteUploadResult: any = null;

  constructor(
    private contractorApi: CrmContractorsService,
    private crmApi: CrmService,
    private route: ActivatedRoute,
    private cdr: ChangeDetectorRef,
    private toast: ToastService,
  ) {}

  ngOnInit() {
    this.route.paramMap.pipe(takeUntil(this.destroy$)).subscribe((params) => {
      this.clientId = params.get('clientId') ?? undefined;
      if (this.clientId) {
        this.form.clientId = this.clientId;
      }
      this.loadMyClients();
      this.loadContractors();
    });
  }

  loadMyClients() {
    this.crmApi.getAssignedClientsCached().pipe(takeUntil(this.destroy$)).subscribe({
      next: (res: any) => {
        this.myClients = res || [];
        this.cdr.detectChanges();
      },
    });
  }

  loadContractors() {
    this.loading = true;
    this.contractorApi.listMyContractors(this.clientId).pipe(
      takeUntil(this.destroy$),
      timeout(10000),
      finalize(() => { this.loading = false; this.cdr.detectChanges(); }),
    ).subscribe({
      next: (res: any) => {
        this.loading = false;
        this.contractors = res || [];
        this.cdr.detectChanges();
      },
      error: () => { this.loading = false; this.cdr.detectChanges(); },
    });
  }

  openRegistrationForm() {
    this.showForm = true;
    this.registrationResult = null;
    this.form = {
      name: '',
      email: '',
      mobile: '',
      password: this.generatePassword(),
      clientId: this.clientId || '',
      branchIds: [],
      scheduledEmployment: '',
    };
  }

  cancelForm() {
    this.showForm = false;
    this.form = {
      name: '',
      email: '',
      mobile: '',
      password: '',
      clientId: this.clientId || '',
      branchIds: [],
      scheduledEmployment: '',
    };
  }

  get emailError(): string {
    const v = (this.form.email || '').trim();
    if (!v) return '';
    if (!v.includes('@')) return 'Email must include @ symbol';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return 'Please enter a valid email address';
    return '';
  }

  get mobileError(): string {
    const v = (this.form.mobile || '').trim();
    if (!v) return '';
    const cleaned = v.replace(/[\s-]/g, '');
    if (!/^\+\d{1,3}[6-9]\d{9}$/.test(cleaned)) return 'Mobile must include country code + 10 digits (e.g. +919876543210)';
    return '';
  }

  generatePassword(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
    let password = '';
    for (let i = 0; i < 8; i++) {
      password += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return password;
  }

  registerContractor() {
    if (!this.form.name || !this.form.email || !this.form.password || !this.form.clientId) {
      this.toast.warning('Name, Email, Password, and Client are required');
      return;
    }
    if (this.emailError) {
      this.toast.warning(this.emailError);
      return;
    }
    if (this.mobileError) {
      this.toast.warning(this.mobileError);
      return;
    }

    this.loading = true;
    this.contractorApi.registerContractor(this.form).pipe(takeUntil(this.destroy$)).subscribe({
      next: (res: any) => {
        this.registrationResult = res;
        this.loading = false;
        this.cdr.detectChanges();
        this.loadContractors();
      },
      error: (err) => {
        this.toast.error(err?.error?.message || 'Failed to register contractor');
        this.loading = false;
        this.cdr.detectChanges();
      },
    });
  }

  closeCredentials() {
    this.registrationResult = null;
    this.cancelForm();
  }

  quoteBranchId = '';
  quoteBranches: any[] = [];



  downloadQuoteTemplate() {
    this.contractorApi
      .downloadQuotationTemplate()
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (blob) => {
          void downloadBlob(blob, 'contractor-rate-card-template.xlsx').catch(() =>
            this.toast.error('Download failed'),
          );
        },
        error: () => this.toast.error('Could not download quotation template'),
      });
  }


  openQuoteUpload(contractor: any) {
    this.quoteBranchId = '';
    this.quoteMode = 'excel';
    this.quoteDesignation = '';
    this.quoteSkill = '';
    this.quoteRounding = 'RUPEE';
    this.quoteOvertimeRate = 'SINGLE';
    this.quoteComponents = [this.newQuoteComponent()];
    this.vendorFile = null;
    this.vendorRead = null;
    this.vendorDrafts = [];
    this.quoteBranches = [];
    this.contractorApi
      .quotationBranches(contractor.id)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (rows) => {
          if (this.quoteUploadFor?.id !== contractor.id) return;
          this.quoteBranches = Array.isArray(rows) ? rows : rows.branches || rows.data || [];
          this.cdr.markForCheck();
        },
        error: () => this.toast.error('Could not load quotation branches'),
      });
    this.quoteUploadFor = contractor;
    this.quoteFile = null;
    this.quoteUploadResult = null;
    this.quoteEffectiveFrom = new Date().toISOString().slice(0, 10);
  }

  closeQuoteUpload() {
    if (this.quoteUploading) return;
    this.quoteUploadFor = null;
    this.quoteFile = null;
    this.quoteUploadResult = null;
    this.quoteUploading = false;
  }

  onQuoteFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    this.quoteFile = input.files?.[0] ?? null;
  }

  uploadQuote() {
    if (this.quoteUploading) return;
    if (!this.quoteEffectiveFrom || !/^\d{4}-\d{2}-\d{2}$/.test(this.quoteEffectiveFrom)) {
      this.toast.warning('Choose the quotation effective date'); return;
    }
    let file = this.quoteFile;
    if (this.quoteMode !== 'excel') {
      try { file = this.quoteMode === 'manual' ? this.manualQuoteFile() : this.vendorQuoteFile(); }
      catch (err) { this.toast.warning((err as Error).message); return; }
    }
    if (!this.quoteUploadFor?.id || !this.quoteUploadFor?.clientId || !file) {
      this.toast.warning('Select quotation Excel file');
      return;
    }
    this.quoteUploading = true;
    this.contractorApi.uploadQuotationWages({
      clientId: this.quoteUploadFor.clientId,
      contractorUserId: this.quoteUploadFor.id,
      effectiveFrom: this.quoteEffectiveFrom,
      branchId: this.quoteBranchId || undefined,
      file,
    }).pipe(
      takeUntil(this.destroy$),
      finalize(() => { this.quoteUploading = false; this.cdr.detectChanges(); }),
    ).subscribe({
      next: (res) => {
        this.quoteUploadResult = res;
        this.toast.success(`Quotation uploaded: ${res.inserted || 0} inserted, ${res.updated || 0} updated`);
      },
      error: (err) => this.toast.error(err?.error?.message || 'Quotation upload failed'),
    });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }
}
