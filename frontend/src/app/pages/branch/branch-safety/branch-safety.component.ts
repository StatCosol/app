import { IconComponent } from '../../../shared/ui/icon/icon.component';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
} from '@angular/core';

import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { Subject, forkJoin, of } from 'rxjs';
import { catchError, finalize, takeUntil } from 'rxjs/operators';

import { AuthService } from '../../../core/auth.service';
import { BranchSafetyApiService } from '../../../core/api/branch-safety-api.service';
import {
  ExpiringDocument,
  MasterDocument,
  SafetyDocument,
  SafetyDocumentsApi,
  SafetyScore,
} from '../../../core/api/safety-documents.api';
import { BranchPickerComponent, openingBranch } from '../../../shared/branch-picker/branch-picker.component';
import { ToastService } from '../../../shared/toast/toast.service';

type PeriodicityTab =
  | 'ALL'
  | 'MONTHLY'
  | 'QUARTERLY'
  | 'HALF_YEARLY'
  | 'YEARLY'
  | 'EVENT_BASED';
type RequirementStatus = 'UPLOADED' | 'MISSING' | 'EXPIRED';

interface SafetyRequiredDocPayload {
  docMasterId: number;
  documentName: string;
  category: string;
  frequency: string;
  isMandatory: boolean;
  uploaded?: boolean;
  uploadStatus?: string | null;
  uploadId?: string | null;
}

interface SafetyRequirementRow {
  docMasterId: number;
  documentName: string;
  category: string;
  frequency: PeriodicityTab;
  isMandatory: boolean;
  status: RequirementStatus;
  uploadStatus: string | null;
  uploadId: string | null;
  latestDocument: SafetyDocument | null;
  lastUploadedAt: string | null;
  daysToExpiry: number | null;
}

@Component({
  selector: 'app-branch-safety',
  standalone: true,
  imports: [IconComponent, FormsModule, BranchPickerComponent],
  templateUrl: './branch-safety.component.html',
  styleUrls: ['./branch-safety.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BranchSafetyComponent implements OnInit, OnDestroy {
  private readonly destroy$ = new Subject<void>();
  private readonly load$ = new Subject<void>();

  loading = true;
  uploading = false;
  branchId = '';

  documents: SafetyDocument[] = [];
  expiringDocs: ExpiringDocument[] = [];
  masterList: MasterDocument[] = [];
  safetyScore: SafetyScore | null = null;

  requirements: SafetyRequirementRow[] = [];
  filteredRequirements: SafetyRequirementRow[] = [];
  selectedRequirement: SafetyRequirementRow | null = null;

  activePeriodicity: PeriodicityTab = 'ALL';
  categoryFilter = 'ALL';
  statusFilter: 'ALL' | RequirementStatus = 'ALL';
  searchTerm = '';

  selectedFile: File | null = null;
  uploadRemarks = '';

  readonly periodicityTabs: Array<{ value: PeriodicityTab; label: string }> = [
    { value: 'ALL', label: 'All' },
    { value: 'MONTHLY', label: 'Monthly' },
    { value: 'QUARTERLY', label: 'Quarterly' },
    { value: 'HALF_YEARLY', label: 'Half-Yearly' },
    { value: 'YEARLY', label: 'Yearly' },
    { value: 'EVENT_BASED', label: 'Event-Based' },
  ];

  constructor(
    private readonly auth: AuthService,
    private readonly route: ActivatedRoute,
    private readonly safetyApi: SafetyDocumentsApi,
    private readonly branchSafetyApi: BranchSafetyApiService,
    private readonly toast: ToastService,
    private readonly cdr: ChangeDetectorRef,
  ) {}

  ngOnInit(): void {
    this.branchId = openingBranch(this.auth, this.route);
    this.loadWorkspace();
  }

  /** Nothing of the previous branch may stay open: an upload would go to the new one. */
  changeBranch(branchId: string): void {
    this.branchId = branchId;
    this.documents = [];
    this.expiringDocs = [];
    this.safetyScore = null;
    this.requirements = [];
    this.filteredRequirements = [];
    this.selectedRequirement = null;
    this.selectedFile = null;
    this.uploadRemarks = '';
    this.loadWorkspace();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  get totalRequired(): number {
    return this.filteredRequirements.length;
  }

  get uploadedCount(): number {
    return this.filteredRequirements.filter((row) => row.status === 'UPLOADED').length;
  }

  get missingCount(): number {
    return this.filteredRequirements.filter((row) => row.status === 'MISSING').length;
  }

  get expiredCount(): number {
    return this.filteredRequirements.filter((row) => row.status === 'EXPIRED').length;
  }

  get completenessPct(): number {
    if (!this.totalRequired) return 0;
    return Math.round((this.uploadedCount / this.totalRequired) * 100);
  }

  get categories(): string[] {
    return Array.from(
      new Set(this.requirements.map((row) => row.category).filter(Boolean)),
    ).sort((a, b) => a.localeCompare(b));
  }

  get missingItems(): SafetyRequirementRow[] {
    return this.filteredRequirements
      .filter((row) => row.status === 'MISSING')
      .sort((a, b) => Number(b.isMandatory) - Number(a.isMandatory))
      .slice(0, 12);
  }

  get expiryAlerts(): ExpiringDocument[] {
    return this.expiringDocs.filter((doc) =>
      this.activePeriodicity === 'ALL'
        ? true
        : this.normalizeFrequency(doc?.category || doc?.documentType || '') === this.activePeriodicity,
    );
  }

  get incidentLogs(): SafetyDocument[] {
    return this.documents
      .filter((doc) => this.isIncidentDoc(doc))
      .filter((doc) => this.matchTabByDocument(doc))
      .sort((a, b) => this.timeValue(b.createdAt) - this.timeValue(a.createdAt))
      .slice(0, 10);
  }

  get trainingLogs(): SafetyDocument[] {
    return this.documents
      .filter((doc) => this.isTrainingDoc(doc))
      .filter((doc) => this.matchTabByDocument(doc))
      .sort((a, b) => this.timeValue(b.createdAt) - this.timeValue(a.createdAt))
      .slice(0, 10);
  }

  get committeeRecords(): SafetyDocument[] {
    return this.documents
      .filter((doc) => this.isCommitteeDoc(doc))
      .filter((doc) => this.matchTabByDocument(doc))
      .sort((a, b) => this.timeValue(b.createdAt) - this.timeValue(a.createdAt))
      .slice(0, 10);
  }

  trackRequirement(_: number, row: SafetyRequirementRow): string {
    return `${row.docMasterId}-${row.documentName}`;
  }

  trackDocument(_: number, row: SafetyDocument): string {
    return row.id;
  }

  setPeriodicity(tab: PeriodicityTab): void {
    this.activePeriodicity = tab;
    this.applyFilters();
  }

  applyFilters(): void {
    const q = this.searchTerm.trim().toLowerCase();
    this.filteredRequirements = this.requirements.filter((row) => {
      if (this.activePeriodicity !== 'ALL' && row.frequency !== this.activePeriodicity) return false;
      if (this.categoryFilter !== 'ALL' && row.category !== this.categoryFilter) return false;
      if (this.statusFilter !== 'ALL' && row.status !== this.statusFilter) return false;
      if (!q) return true;
      const text = `${row.documentName} ${row.category}`.toLowerCase();
      return text.includes(q);
    });

    this.hydrateSelection(this.selectedRequirement?.docMasterId || null);
    this.cdr.markForCheck();
  }

  clearFilters(): void {
    this.activePeriodicity = 'ALL';
    this.categoryFilter = 'ALL';
    this.statusFilter = 'ALL';
    this.searchTerm = '';
    this.applyFilters();
  }

  selectRequirement(row: SafetyRequirementRow): void {
    this.selectedRequirement = row;
    this.selectedFile = null;
    this.uploadRemarks = '';
  }

  onFileSelect(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.selectedFile = input.files?.[0] || null;
  }

  uploadForSelectedRequirement(): void {
    const req = this.selectedRequirement;
    if (!req) {
      this.toast.error('Select a safety requirement first.');
      return;
    }
    if (!this.selectedFile) {
      this.toast.error('Choose a file before upload.');
      return;
    }
    if (!this.branchId) {
      this.toast.error('Branch mapping not found for current user.');
      return;
    }

    this.uploading = true;
    const now = new Date();
    const fd = new FormData();
    fd.append('file', this.selectedFile);
    fd.append('branchId', this.branchId);
    fd.append('documentType', req.documentName);
    fd.append('documentName', req.documentName);
    fd.append('category', req.category);
    fd.append('frequency', this.backendFrequency(req.frequency));
    if (req.docMasterId) fd.append('masterDocumentId', String(req.docMasterId));
    if (this.uploadRemarks.trim()) fd.append('remarks', this.uploadRemarks.trim());

    if (req.frequency === 'MONTHLY') {
      fd.append('periodMonth', String(now.getMonth() + 1));
      fd.append('periodYear', String(now.getFullYear()));
    }
    if (req.frequency === 'QUARTERLY') {
      fd.append('periodQuarter', String(Math.floor(now.getMonth() / 3) + 1));
      fd.append('periodYear', String(now.getFullYear()));
    }
    if (req.frequency === 'HALF_YEARLY' || req.frequency === 'YEARLY') {
      fd.append('periodYear', String(now.getFullYear()));
    }

    this.safetyApi
      .uploadDocument(fd)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.uploading = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: () => {
          this.selectedFile = null;
          this.uploadRemarks = '';
          this.toast.success(req.uploadId ? 'Safety document reuploaded.' : 'Safety document uploaded.');
          this.loadWorkspace();
        },
        error: (err) => this.toast.error(err?.error?.message || 'Failed to upload safety document'),
      });
  }

  downloadLatest(): void {
    const req = this.selectedRequirement;
    if (!req?.latestDocument?.id) return;
    this.safetyApi
      .downloadBranch(req.latestDocument.id)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (blob) => {
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = req.latestDocument?.fileName || `${req.documentName}.pdf`;
          a.click();
          URL.revokeObjectURL(url);
        },
        error: () => this.toast.error('Download failed'),
      });
  }

  statusClass(status: RequirementStatus): string {
    if (status === 'UPLOADED') return 'badge badge--good';
    if (status === 'EXPIRED') return 'badge badge--bad';
    return 'badge badge--warn';
  }

  dueClass(daysToExpiry: number | null): string {
    if (daysToExpiry === null) return 'badge badge--muted';
    if (daysToExpiry < 0) return 'badge badge--bad';
    if (daysToExpiry <= 15) return 'badge badge--warn';
    return 'badge badge--good';
  }

  dueText(daysToExpiry: number | null): string {
    if (daysToExpiry === null) return 'No validity window';
    if (daysToExpiry < 0) return `${Math.abs(daysToExpiry)}d overdue`;
    if (daysToExpiry === 0) return 'Due today';
    return `${daysToExpiry}d left`;
  }

  periodicityLabel(value: PeriodicityTab): string {
    if (value === 'HALF_YEARLY') return 'Half-Yearly';
    if (value === 'EVENT_BASED') return 'Event-Based';
    if (value === 'YEARLY') return 'Yearly';
    if (value === 'MONTHLY') return 'Monthly';
    if (value === 'QUARTERLY') return 'Quarterly';
    return 'All';
  }

  formatDate(input?: string | null): string {
    if (!input) return '-';
    const d = new Date(input);
    if (Number.isNaN(d.getTime())) return '-';
    return d.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  }

  private loadWorkspace(): void {
    const branchId = this.branchId || undefined;
    this.load$.next(); // a late answer for the previous branch is dropped
    this.loading = true;
    forkJoin({
      docs: this.safetyApi.listForBranch().pipe(catchError(() => of([] as SafetyDocument[]))),
      expiring: this.safetyApi.getExpiringBranch(branchId).pipe(catchError(() => of([] as ExpiringDocument[]))),
      score: this.safetyApi.getSafetyScoreBranch(branchId).pipe(catchError(() => of(null))),
      master: this.safetyApi.getMasterList().pipe(catchError(() => of([] as MasterDocument[]))),
      required: this.branchId
        ? this.branchSafetyApi.getRequiredDocs(this.branchId).pipe(catchError(() => of(null)))
        : of(null),
    })
      .pipe(
        takeUntil(this.load$),
        takeUntil(this.destroy$),
        finalize(() => {
          this.loading = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: ({ docs, expiring, score, master, required }) => {
          this.documents = (docs || []).filter((doc) => !branchId || String(doc.branchId) === branchId);
          this.expiringDocs = expiring || [];
          this.safetyScore = score;
          this.masterList = master || [];
          this.requirements = this.buildRequirements(required, this.documents, this.masterList);
          this.applyFilters();
        },
        error: (err) => {
          this.documents = [];
          this.expiringDocs = [];
          this.safetyScore = null;
          this.masterList = [];
          this.requirements = [];
          this.filteredRequirements = [];
          this.selectedRequirement = null;
          this.toast.error(err?.error?.message || 'Failed to load safety workspace');
        },
      });
  }

  private buildRequirements(
    requiredRaw: unknown,
    docs: SafetyDocument[],
    masters: MasterDocument[],
  ): SafetyRequirementRow[] {
    const all: SafetyRequiredDocPayload[] = masters.map((m) => ({
      docMasterId: m.id,
      documentName: m.document_name,
      category: m.category,
      frequency: m.frequency,
      isMandatory: !!m.is_mandatory,
    }));
    // Fallback when branch-required API is unavailable: the whole safety master list.
    const listed = this.extractRequiredPayload(requiredRaw);
    const required = listed.length ? listed : all;

    // Matched against every known requirement, so a document filed for one this
    // branch does not need is not shown under one with a similar name.
    const listedIds = new Set(required.map((item) => Number(item.docMasterId)));
    const known = [...required, ...all.filter((item) => !listedIds.has(Number(item.docMasterId)))];
    const filed = new Map<SafetyRequiredDocPayload, SafetyDocument[]>();
    for (const doc of docs) {
      const item = this.requirementFor(doc, known);
      if (item) filed.set(item, [...(filed.get(item) || []), doc]);
    }
    return required
      .map((item) => this.mapRequirementItem(item, filed.get(item) || []))
      .sort((a, b) => this.compareByStatusThenName(a, b));
  }

  private mapRequirementItem(
    raw: SafetyRequiredDocPayload,
    matches: SafetyDocument[],
  ): SafetyRequirementRow {
    const normalizedFrequency = this.normalizeFrequency(raw.frequency);
    const newestFirst = [...matches].sort((a, b) => this.timeValue(b.createdAt) - this.timeValue(a.createdAt));
    const latest = newestFirst[0] || null;
    // A periodic requirement is met only by a document for the current period;
    // the latest one is still shown and downloadable.
    const current = newestFirst.find((doc) => this.isForCurrentPeriod(doc, normalizedFrequency)) || null;

    const expiryDays = latest ? this.daysToExpiry(latest) : null;

    let status: RequirementStatus = 'MISSING';
    if (current) {
      const days = this.daysToExpiry(current);
      if (days !== null && days < 0) status = 'EXPIRED';
      else status = current.status?.toUpperCase() === 'ACTIVE' ? 'UPLOADED' : 'EXPIRED';
    } else if (!latest && raw.uploaded) {
      status = 'UPLOADED';
    }

    return {
      docMasterId: Number(raw.docMasterId || 0),
      documentName: String(raw.documentName || 'Safety Document'),
      category: String(raw.category || 'General'),
      frequency: normalizedFrequency,
      isMandatory: !!raw.isMandatory,
      status,
      uploadStatus: raw.uploadStatus || null,
      uploadId: latest?.id || raw.uploadId || null,
      latestDocument: latest,
      lastUploadedAt: latest?.createdAt || null,
      daysToExpiry: expiryDays,
    };
  }

  private daysToExpiry(doc: SafetyDocument): number | null {
    return doc.validTo && !Number.isNaN(new Date(doc.validTo).getTime())
      ? Math.ceil((new Date(doc.validTo).getTime() - Date.now()) / (24 * 60 * 60 * 1000))
      : null;
  }

  /**
   * Whether a document is for the period now running, in India time: the month
   * for a monthly requirement, the quarter for a quarterly one, the year for a
   * half-yearly or yearly one (no half is recorded). The period sent with the
   * upload counts; without one, the day it was uploaded. Other frequencies
   * have no period.
   */
  private isForCurrentPeriod(doc: SafetyDocument, frequency: PeriodicityTab): boolean {
    if (!['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY'].includes(frequency)) return true;
    const now = this.indiaYearMonth(new Date());
    const made = doc.createdAt ? this.indiaYearMonth(new Date(doc.createdAt)) : null;
    const year = doc.periodYear ?? made?.year;
    if (year !== now.year) return false;
    if (frequency === 'MONTHLY') return (doc.periodMonth ?? made?.month) === now.month;
    if (frequency === 'QUARTERLY') {
      const quarter = doc.periodQuarter ?? (doc.periodMonth ? Math.ceil(doc.periodMonth / 3) : null)
        ?? (made ? Math.ceil(made.month / 3) : null);
      return quarter === Math.ceil(now.month / 3);
    }
    return true;
  }

  private indiaYearMonth(date: Date): { year: number; month: number } {
    const parts = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', year: 'numeric', month: 'numeric' })
      .formatToParts(date);
    const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    return { year: part('year'), month: part('month') };
  }

  /**
   * The one requirement a document was filed for. Uploads made on this page, and
   * those the CRM files against a chosen requirement, carry its number. Older
   * uploads carry only a name and are matched on whole words within the same
   * frequency: the exact name, then the longest requirement name found in it,
   * then a shortened name of two or more words, and at least half the
   * requirement's words, if it can mean only one
   * requirement. An "as needed" requirement never matches another frequency.
   */
  private requirementFor(
    doc: SafetyDocument,
    known: SafetyRequiredDocPayload[],
  ): SafetyRequiredDocPayload | null {
    if (doc.masterDocumentId) {
      const own = known.find((item) => Number(item.docMasterId) === Number(doc.masterDocumentId));
      if (own) return own;
    }

    const words = (value: string | null | undefined) =>
      String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const within = (outer: string, inner: string) => ` ${outer} `.includes(` ${inner} `);
    const docFreq = this.matchFrequency(doc.frequency);
    const named = known.filter((item) => !!words(item.documentName));
    // A document with no frequency may still match by name; one with a frequency
    // only matches requirements of that same frequency.
    const candidates = named.filter((item) => {
      const freq = this.matchFrequency(item.frequency);
      return freq === docFreq || !docFreq || !freq;
    });
    const sameFrequency = docFreq
      ? named.filter((item) => this.matchFrequency(item.frequency) === docFreq)
      : [];
    const names = [words(doc.documentName), words(doc.documentType)].filter(Boolean);

    for (const name of names) {
      const exact = candidates.find((item) => words(item.documentName) === name);
      if (exact) return exact;
    }
    for (const name of names) {
      const inside = candidates
        .filter((item) => within(name, words(item.documentName)))
        .sort((x, y) => words(y.documentName).length - words(x.documentName).length);
      if (inside.length) return inside[0];
      const size = name.split(' ').length;
      if (size < 2) continue;
      const shortened = sameFrequency.filter(
        (item) => within(words(item.documentName), name) && size * 2 >= words(item.documentName).split(' ').length,
      );
      if (shortened.length === 1) return shortened[0];
    }
    return null;
  }

  /** Frequency as compared when matching by name; '' when none was recorded. */
  private matchFrequency(value: string | null | undefined): string {
    const normalized = String(value || '').trim().toUpperCase().replace(/[-\s]+/g, '_');
    if (!normalized) return '';
    const tab = this.normalizeFrequency(normalized);
    return tab === 'ALL' ? normalized : tab;
  }

  private extractRequiredPayload(requiredRaw: unknown): SafetyRequiredDocPayload[] {
    if (!requiredRaw) return [];
    if (Array.isArray(requiredRaw)) return requiredRaw as SafetyRequiredDocPayload[];

    const payload = requiredRaw as { required?: unknown };
    if (Array.isArray(payload.required)) {
      return payload.required as SafetyRequiredDocPayload[];
    }
    return [];
  }

  private hydrateSelection(docMasterId: number | null): void {
    if (!this.filteredRequirements.length) {
      this.selectedRequirement = null;
      return;
    }

    if (docMasterId !== null) {
      const found = this.filteredRequirements.find((row) => row.docMasterId === docMasterId);
      if (found) {
        this.selectedRequirement = found;
        return;
      }
    }

    // A file chosen for one requirement must not be uploaded for the next one.
    this.selectRequirement(this.filteredRequirements[0]);
  }

  private compareByStatusThenName(a: SafetyRequirementRow, b: SafetyRequirementRow): number {
    const rank = (value: RequirementStatus): number => {
      if (value === 'MISSING') return 0;
      if (value === 'EXPIRED') return 1;
      return 2;
    };
    const diff = rank(a.status) - rank(b.status);
    if (diff !== 0) return diff;
    return a.documentName.localeCompare(b.documentName);
  }

  private normalizeFrequency(value: string | null | undefined): PeriodicityTab {
    const normalized = String(value || '')
      .trim()
      .toUpperCase()
      .replace(/-/g, '_')
      .replace(/\s+/g, '_');

    if (normalized.includes('HALF')) return 'HALF_YEARLY';
    if (normalized.includes('QUART')) return 'QUARTERLY';
    if (normalized.includes('MONTH')) return 'MONTHLY';
    if (normalized.includes('ANNUAL') || normalized.includes('YEAR')) return 'YEARLY';
    if (normalized.includes('EVENT')) return 'EVENT_BASED';
    return 'ALL';
  }

  private backendFrequency(value: PeriodicityTab): string {
    if (value === 'YEARLY') return 'ANNUAL';
    return value;
  }

  private matchTabByDocument(doc: SafetyDocument): boolean {
    if (this.activePeriodicity === 'ALL') return true;
    return this.normalizeFrequency(doc.frequency) === this.activePeriodicity;
  }

  private isIncidentDoc(doc: SafetyDocument): boolean {
    const text = `${doc.category || ''} ${doc.documentName || ''} ${doc.documentType || ''}`.toLowerCase();
    return (
      text.includes('incident') ||
      text.includes('accident') ||
      text.includes('dangerous occurrence') ||
      this.normalizeFrequency(doc.frequency) === 'EVENT_BASED'
    );
  }

  private isTrainingDoc(doc: SafetyDocument): boolean {
    const text = `${doc.category || ''} ${doc.documentName || ''} ${doc.documentType || ''}`.toLowerCase();
    return text.includes('training') || text.includes('drill') || text.includes('awareness');
  }

  private isCommitteeDoc(doc: SafetyDocument): boolean {
    const text = `${doc.category || ''} ${doc.documentName || ''} ${doc.documentType || ''}`.toLowerCase();
    return text.includes('committee');
  }

  private timeValue(input?: string | null): number {
    if (!input) return 0;
    const value = new Date(input).getTime();
    return Number.isNaN(value) ? 0 : value;
  }
}

