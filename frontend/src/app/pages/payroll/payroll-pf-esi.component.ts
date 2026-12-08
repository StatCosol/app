import { IconComponent } from '../../shared/ui/icon/icon.component';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
} from '@angular/core';

import { FormsModule } from '@angular/forms';
import { Subject, Subscription, forkJoin, of } from 'rxjs';
import { catchError, finalize, takeUntil } from 'rxjs/operators';

import {
  PayrollApiService,
  PayrollClient,
  PfEsiChallanRow,
  PfEsiGapRow,
  PfEsiRemittanceRow,
  PfEsiSummaryResponse,
} from './payroll-api.service';
import { PayrollSetupApiService } from './payroll-setup-api.service';
import { ActivatedRoute } from '@angular/router';
import { ToastService } from '../../shared/toast/toast.service';
import { ClientContextStripComponent } from '../../shared/ui/client-context-strip/client-context-strip.component';
import { DashboardHeroComponent, HeroMetric } from '../../shared/ui';

type SchemeFilter = 'ALL' | 'PF' | 'ESI';
type RemittanceFilter = 'ALL' | 'READY' | 'IN_PROGRESS' | 'NOT_STARTED' | 'REWORK' | 'UNKNOWN';
type IdentifierFilter = 'ALL' | 'MISSING_ID' | 'HAS_ID';

type UploadRegisterType = 'PF_CHALLAN_REGISTER' | 'ESI_CHALLAN_REGISTER' | 'ECR' | 'ESI';

@Component({
  selector: 'app-payroll-pf-esi',
  standalone: true,
  imports: [IconComponent, FormsModule, ClientContextStripComponent, DashboardHeroComponent],
  templateUrl: './payroll-pf-esi.component.html',
  styleUrls: ['./payroll-pf-esi.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PayrollPfEsiComponent implements OnInit, OnDestroy {
  private readonly destroy$ = new Subject<void>();
  private baseSub?: Subscription;
  private boardsSub?: Subscription;
  private baseSeq = 0;
  private boardsSeq = 0;

  loading = true;
  refreshing = false;
  error = '';
  partialWarning = '';

  clients: PayrollClient[] = [];
  selectedClientId = '';
  selectedYear = new Date().getFullYear();
  selectedMonth = 0;

  summary: PfEsiSummaryResponse | null = null;
  gapRows: PfEsiGapRow[] = [];
  remittanceRows: PfEsiRemittanceRow[] = [];
  challanRows: PfEsiChallanRow[] = [];

  schemeFilter: SchemeFilter = 'ALL';
  identifierFilter: IdentifierFilter = 'ALL';
  remittanceFilter: RemittanceFilter = 'ALL';
  gapSearch = '';
  downloadBusyId = '';
  generateBusyKey = '';

  // Upload state
  uploadClientId = '';
  uploadRegisterType: UploadRegisterType = 'PF_CHALLAN_REGISTER';
  uploadYear = new Date().getFullYear();
  uploadMonth = new Date().getMonth() + 1;
  uploadTitle = '';
  uploadFile: File | null = null;
  uploading = false;

  readonly uploadTypeOptions: Array<{ value: UploadRegisterType; label: string }> = [
    { value: 'PF_CHALLAN_REGISTER', label: 'PF Challan (paid receipt)' },
    { value: 'ECR', label: 'PF ECR file' },
    { value: 'ESI_CHALLAN_REGISTER', label: 'ESI Challan (paid receipt)' },
    { value: 'ESI', label: 'ESI Contribution / Return' },
  ];

  selectedException: PfEsiGapRow | null = null;
  showExceptionDrawer = false;

  readonly monthOptions = [
    { value: 0, label: 'All months' },
    { value: 1, label: 'January' },
    { value: 2, label: 'February' },
    { value: 3, label: 'March' },
    { value: 4, label: 'April' },
    { value: 5, label: 'May' },
    { value: 6, label: 'June' },
    { value: 7, label: 'July' },
    { value: 8, label: 'August' },
    { value: 9, label: 'September' },
    { value: 10, label: 'October' },
    { value: 11, label: 'November' },
    { value: 12, label: 'December' },
  ];

  readonly yearOptions = this.buildYearOptions();

  constructor(
    private readonly payrollApi: PayrollApiService,
    private readonly setupApi: PayrollSetupApiService,
    private readonly toast: ToastService,
    private readonly cdr: ChangeDetectorRef,
    private readonly route: ActivatedRoute,
  ) {}

  ngOnInit(): void {
    const routeClientId = this.route.snapshot.paramMap.get('clientId') || '';
    if (routeClientId) this.selectedClientId = routeClientId;
    this.loadBase();
  }

  ngOnDestroy(): void {
    this.baseSub?.unsubscribe();
    this.boardsSub?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
  }

  get combinedCoveragePct(): number | null {
    const den = this.pfApplicableCount + this.esiApplicableCount;
    if (!den) return null;
    return this.percent(this.pfRegisteredCount + this.esiRegisteredCount, den);
  }

  get heroMetrics(): HeroMetric[] {
    return [
      { label: 'PF Registered', value: this.pfRegisteredCount, tone: 'emerald' },
      { label: 'PF Pending', value: this.pfPendingCount, tone: this.pfPendingCount > 0 ? 'amber' : 'emerald' },
      { label: 'ESI Registered', value: this.esiRegisteredCount, tone: 'emerald' },
      { label: 'ESI Pending', value: this.esiPendingCount, tone: this.esiPendingCount > 0 ? 'amber' : 'emerald' },
    ];
  }

  get filteredGapRows(): PfEsiGapRow[] {
    const q = this.gapSearch.trim().toLowerCase();
    return this.gapRows.filter((row) => {
      if (this.schemeFilter !== 'ALL' && row.scheme !== this.schemeFilter) return false;
      if (this.identifierFilter === 'MISSING_ID' && this.hasIdentifier(row)) return false;
      if (this.identifierFilter === 'HAS_ID' && !this.hasIdentifier(row)) return false;
      if (!q) return true;
      const blob = `${row.clientName} ${row.empCode} ${row.name}`.toLowerCase();
      return blob.includes(q);
    });
  }

  get filteredRemittanceRows(): PfEsiRemittanceRow[] {
    return this.remittanceRows.filter((row) => {
      if (this.remittanceFilter !== 'ALL' && row.remittanceState !== this.remittanceFilter) return false;
      return true;
    });
  }

  get pfApplicableCount(): number {
    return this.selectedSummaryClients.reduce((sum, c) => sum + c.pf.registered + c.pf.pending, 0);
  }

  get pfRegisteredCount(): number {
    return this.selectedSummaryClients.reduce((sum, c) => sum + c.pf.registered, 0);
  }

  get pfPendingCount(): number {
    return this.selectedSummaryClients.reduce((sum, c) => sum + c.pf.pending, 0);
  }

  get esiApplicableCount(): number {
    return this.selectedSummaryClients.reduce((sum, c) => sum + c.esi.registered + c.esi.pending, 0);
  }

  get esiRegisteredCount(): number {
    return this.selectedSummaryClients.reduce((sum, c) => sum + c.esi.registered, 0);
  }

  get esiPendingCount(): number {
    return this.selectedSummaryClients.reduce((sum, c) => sum + c.esi.pending, 0);
  }

  get pfCoveragePercent(): number {
    return this.percent(this.pfRegisteredCount, this.pfApplicableCount);
  }

  get esiCoveragePercent(): number {
    return this.percent(this.esiRegisteredCount, this.esiApplicableCount);
  }

  get selectedClientName(): string {
    if (!this.selectedClientId) return 'All assigned clients';
    const fromClients = this.clients.find((c) => c.id === this.selectedClientId)?.name;
    if (fromClients) return fromClients;
    const fromSummary = this.summary?.clients?.find((c) => c.clientId === this.selectedClientId)?.clientName;
    return fromSummary || 'Selected client';
  }

  get missingIdentifierCount(): number {
    return this.gapRows.filter((row) => !this.hasIdentifier(row)).length;
  }

  get highAgingCount(): number {
    return this.gapRows.filter((row) => Number(row.pendingDays || 0) > 30).length;
  }

  get remittanceReadyCount(): number {
    return this.remittanceRows.filter((row) => row.remittanceState === 'READY').length;
  }

  get remittanceInProgressCount(): number {
    return this.remittanceRows.filter((row) => row.remittanceState === 'IN_PROGRESS').length;
  }

  get remittanceReworkCount(): number {
    return this.remittanceRows.filter((row) => row.remittanceState === 'REWORK').length;
  }

  readonly remittanceDerivedText =
    'Remittance state is derived from payroll run lifecycle until dedicated remittance APIs are exposed.';

  trackGap(_: number, row: PfEsiGapRow): string {
    return `${row.scheme}-${row.employeeId}`;
  }

  trackRemittance(_: number, row: PfEsiRemittanceRow): string {
    return row.runId;
  }

  trackChallan(_: number, row: PfEsiChallanRow): string {
    return row.id;
  }

  onClientOrPeriodChange(): void {
    this.reloadBoards();
  }

  refresh(): void {
    this.reloadBoards(true, true);
  }

  openException(row: PfEsiGapRow): void {
    this.selectedException = row;
    this.showExceptionDrawer = true;
  }

  closeExceptionDrawer(): void {
    this.showExceptionDrawer = false;
    this.selectedException = null;
  }

  remittanceStateClass(state: PfEsiRemittanceRow['remittanceState']): string {
    if (state === 'READY') return 'badge badge--good';
    if (state === 'IN_PROGRESS') return 'badge badge--info';
    if (state === 'NOT_STARTED') return 'badge badge--muted';
    if (state === 'REWORK') return 'badge badge--bad';
    return 'badge badge--warn';
  }

  approvalClass(status: string): string {
    const value = String(status || '').toUpperCase();
    if (value === 'APPROVED') return 'badge badge--good';
    if (value === 'REJECTED') return 'badge badge--bad';
    return 'badge badge--warn';
  }

  pendingClass(days: number): string {
    if (days > 30) return 'days days--critical';
    if (days > 7) return 'days days--warn';
    return 'days';
  }

  statusHint(row: PfEsiGapRow): string {
    if (row.scheme === 'PF') {
      return row.uanAvailable ? 'UAN available' : 'UAN missing';
    }
    return row.ipNumberAvailable ? 'IP number available' : 'IP number missing';
  }

  schemeClass(scheme: PfEsiGapRow['scheme'] | PfEsiChallanRow['scheme']): string {
    if (scheme === 'PF') return 'badge badge--info';
    if (scheme === 'ESI') return 'badge badge--warn';
    return 'badge badge--muted';
  }

  monthYearLabel(year: number | null, month: number | null): string {
    if (!year || !month || month < 1 || month > 12) return '-';
    return `${this.monthOptions[month].label} ${year}`;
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

  downloadLabel(row: PfEsiChallanRow): string {
    if (!row.id) return 'Not available';
    if (this.downloadBusyId === row.id) return 'Downloading...';
    return 'Download';
  }

  generateBusyFor(row: PfEsiRemittanceRow, scheme: 'PF' | 'ESI'): boolean {
    return this.generateBusyKey === `${scheme}:${row.runId}`;
  }

  generatePfFile(row: PfEsiRemittanceRow): void {
    this.generateContribution(row, 'PF');
  }

  generateEsiFile(row: PfEsiRemittanceRow): void {
    this.generateContribution(row, 'ESI');
  }

  // ── Upload handlers ──
  onUploadFileChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.uploadFile = input.files && input.files.length ? input.files[0] : null;
  }

  onUploadTypeChange(): void {
    if (this.uploadTitle && this.uploadTitle.trim()) return;
    // do not auto-fill if user already typed; otherwise leave blank for user input
  }

  uploadChallan(): void {
    if (this.uploading) return;
    const clientId = this.uploadClientId || this.selectedClientId;
    if (!clientId) { this.toast.error('Select a client to upload to'); return; }
    if (!this.uploadFile) { this.toast.error('Choose a file to upload'); return; }
    if (!this.uploadYear || !this.uploadMonth) { this.toast.error('Period year & month are required'); return; }
    const typeLabel = (this.uploadTypeOptions.find(o => o.value === this.uploadRegisterType)?.label) || this.uploadRegisterType;
    const period = `${this.uploadYear}-${String(this.uploadMonth).padStart(2, '0')}`;
    const title = (this.uploadTitle && this.uploadTitle.trim()) || `${typeLabel} - ${period}`;
    this.uploading = true;
    this.payrollApi
      .uploadPfEsiRecord({
        file: this.uploadFile,
        clientId,
        title,
        registerType: this.uploadRegisterType,
        category: 'RECORD',
        periodYear: this.uploadYear,
        periodMonth: this.uploadMonth,
      })
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.uploading = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: () => {
          this.toast.success('File uploaded');
          this.uploadFile = null;
          this.uploadTitle = '';
          this.reloadBoards();
        },
        error: (err) => this.toast.error(err?.error?.message || 'Upload failed'),
      });
  }

  private generateContribution(row: PfEsiRemittanceRow, scheme: 'PF' | 'ESI'): void {
    if (!row.runId || this.generateBusyKey) return;
    this.generateBusyKey = `${scheme}:${row.runId}`;
    const obs = scheme === 'PF'
      ? this.setupApi.generatePfEcr(row.runId)
      : this.setupApi.generateEsi(row.runId);
    const ext = 'txt';
    const period = `${row.periodYear || 'na'}-${String(row.periodMonth || 0).padStart(2, '0')}`;
    const fileName = `${scheme === 'PF' ? 'PF_ECR' : 'ESI'}_${period}.${ext}`;
    obs
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.generateBusyKey = '';
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (blob) => {
          try {
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = fileName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
          } catch {
            // ignore download errors; file is still saved server-side
          }
          this.toast.success(`${scheme} contribution file generated`);
          this.reloadBoards();
        },
        error: (err) => this.toast.error(err?.error?.message || `${scheme} generation failed`),
      });
  }

  downloadChallan(row: PfEsiChallanRow): void {
    if (!row.id || this.downloadBusyId) return;
    this.downloadBusyId = row.id;
    const fallbackName = `${row.scheme.toLowerCase()}-${row.periodYear || 'na'}-${row.periodMonth || 'na'}-${row.id}.pdf`;
    this.payrollApi
      .downloadPfEsiChallan(row.id, fallbackName)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.downloadBusyId = '';
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: () => this.toast.success('Download started'),
        error: (err) => this.toast.error(err?.error?.message || 'Download failed'),
      });
  }

  loadBase(): void {
    this.baseSub?.unsubscribe();
    const seq = ++this.baseSeq;
    this.loading = true;
    this.error = '';
    this.partialWarning = '';
    let clientsLoadFailed = false;

    this.baseSub = forkJoin({
      clients: this.payrollApi.getAssignedClients().pipe(
        catchError(() => {
          clientsLoadFailed = true;
          return of([] as PayrollClient[]);
        }),
      ),
      summary: this.payrollApi.getPfEsiSummary(),
    })
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          if (seq !== this.baseSeq) return;
          this.loading = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: ({ clients, summary }) => {
          if (seq !== this.baseSeq) return;
          this.clients = clients || [];
          this.summary = summary || null;

          if (clientsLoadFailed) {
            this.partialWarning = 'Assigned client list could not be loaded; preserving active selection.';
          } else if (this.selectedClientId && !this.clients.find((c) => c.id === this.selectedClientId)) {
            this.selectedClientId = '';
          }

          this.gapRows = this.extractGapsFromSummary(this.summary, this.selectedClientId || undefined);
          this.reloadBoards(false, false);
        },
        error: (err) => {
          if (seq !== this.baseSeq) return;
          this.error = err?.error?.message || 'Failed to load PF/ESI dashboard';
          this.toast.error(this.error);
        },
      });
  }

  private extractGapsFromSummary(summary: PfEsiSummaryResponse | null, clientId?: string): PfEsiGapRow[] {
    const sourceClients = clientId
      ? (summary?.clients || []).filter((c) => c.clientId === clientId)
      : (summary?.clients || []);
    const rows: PfEsiGapRow[] = [];
    for (const client of sourceClients) {
      for (const emp of client.pf?.pendingEmployees || []) {
        rows.push({
          ...emp,
          scheme: 'PF',
          clientId: client.clientId,
          clientName: client.clientName,
        });
      }
      for (const emp of client.esi?.pendingEmployees || []) {
        rows.push({
          ...emp,
          scheme: 'ESI',
          clientId: client.clientId,
          clientName: client.clientName,
        });
      }
    }
    return rows.sort((a, b) => Number(b.pendingDays || 0) - Number(a.pendingDays || 0));
  }

  private reloadBoards(showToast = false, refreshSummary = false): void {
    this.boardsSub?.unsubscribe();
    const seq = ++this.boardsSeq;
    this.refreshing = true;
    const failedBoards: string[] = [];

    this.boardsSub = forkJoin({
      summary: refreshSummary
        ? this.payrollApi.getPfEsiSummary().pipe(
            catchError(() => {
              failedBoards.push('PF/ESI summary');
              return of(this.summary);
            }),
          )
        : of(this.summary),
      remittances: this.payrollApi
        .getPfEsiRemittances({
          clientId: this.selectedClientId || undefined,
          periodYear: this.selectedYear || undefined,
          periodMonth: this.selectedMonth || undefined,
        })
        .pipe(
          catchError(() => {
            failedBoards.push('remittances');
            return of([] as PfEsiRemittanceRow[]);
          }),
        ),
      challans: this.payrollApi
        .getPfEsiChallans({
          clientId: this.selectedClientId || undefined,
          periodYear: this.selectedYear || undefined,
          periodMonth: this.selectedMonth || undefined,
        })
        .pipe(
          catchError(() => {
            failedBoards.push('challans');
            return of([] as PfEsiChallanRow[]);
          }),
        ),
    })
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          if (seq !== this.boardsSeq) return;
          this.refreshing = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: ({ summary, remittances, challans }) => {
          if (seq !== this.boardsSeq) return;
          if (refreshSummary && summary) {
            this.summary = summary;
          }
          this.gapRows = this.extractGapsFromSummary(this.summary, this.selectedClientId || undefined);
          this.remittanceRows = (remittances || [])
            .map((row) => ({ ...row, clientName: row.clientName || this.clientNameFor(row.clientId) }))
            .sort((a, b) => this.periodSort(b.periodYear, b.periodMonth) - this.periodSort(a.periodYear, a.periodMonth));
          this.challanRows = (challans || []).map((row) => ({
            ...row,
            clientName: row.clientName || this.clientNameFor(row.clientId),
          }));

          if (failedBoards.length) {
            this.partialWarning = `Could not refresh ${failedBoards.join(', ')}. Retry to load complete boards.`;
            if (showToast) this.toast.error(this.partialWarning);
          } else {
            this.partialWarning = '';
            if (showToast) this.toast.success('PF/ESI dashboard refreshed');
          }
        },
        error: () => {
          if (seq !== this.boardsSeq) return;
          this.partialWarning = 'Refresh failed. Please try again.';
          if (showToast) this.toast.error('Refresh failed');
        },
      });
  }

  private get selectedSummaryClients(): PfEsiSummaryResponse['clients'] {
    if (!this.summary) return [];
    if (!this.selectedClientId) return this.summary.clients || [];
    return (this.summary.clients || []).filter((c) => c.clientId === this.selectedClientId);
  }

  private percent(num: number, den: number): number {
    if (!den) return 0;
    return Math.round((num / den) * 100);
  }

  private clientNameFor(clientId: string): string {
    return this.clients.find((c) => c.id === clientId)?.name || 'Unknown client';
  }

  private hasIdentifier(row: PfEsiGapRow): boolean {
    if (row.scheme === 'PF') return !!row.uanAvailable;
    if (row.scheme === 'ESI') return !!row.ipNumberAvailable;
    return false;
  }

  private periodSort(year: number, month: number): number {
    return Number(year || 0) * 100 + Number(month || 0);
  }

  private buildYearOptions(): number[] {
    const year = new Date().getFullYear();
    return [year - 2, year - 1, year, year + 1];
  }
}
