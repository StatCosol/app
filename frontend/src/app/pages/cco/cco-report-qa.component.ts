import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject, finalize, takeUntil } from 'rxjs';
import { AuditsService } from '../../core/audits.service';
import { AuditFilePreviewComponent, AuditFilePreview } from '../../shared/files/components/audit-file-preview.component';
import { ActionButtonComponent, LoadingSpinnerComponent, PageHeaderComponent } from '../../shared/ui';
import { auditTypeLabel } from '../auditor/audit-context';
import { describeApiError } from '../../shared/utils/api-error.util';

type Verdict = 'BENCHMARK' | 'COACHING_NOTE' | 'RECALL_REQUESTED';

interface Scorecard {
  citationAccuracy: number | null;
  evidenceClarity: number | null;
  briefProfessionalism: number | null;
  aiOverrideAccuracy: number | null;
  verdict: Verdict | '';
  note: string;
}

const REASONS: Record<string, string> = {
  CORRECTION: 'Recheck after requested corrections',
  HIGH_RISK: 'High or critical finding',
  MANY_NCS: 'Several non-compliances',
  NEW_AUDITOR: "One of this auditor's first reports",
  RANDOM: 'Random sample',
};
const VERDICTS: Record<Verdict, string> = {
  BENCHMARK: 'Benchmark',
  COACHING_NOTE: 'Coaching note',
  RECALL_REQUESTED: 'Recall requested',
};

@Component({
  selector: 'app-cco-report-qa',
  standalone: true,
  imports: [CommonModule, FormsModule, PageHeaderComponent, ActionButtonComponent, LoadingSpinnerComponent, AuditFilePreviewComponent],
  templateUrl: './cco-report-qa.component.html',
  styleUrl: './cco-report-qa.component.scss',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class CcoReportQaComponent implements OnInit, OnDestroy {
  rows: any[] = [];
  rule: any = null;
  show: 'TO_REVIEW' | 'REVIEWED' | 'ALL' = 'TO_REVIEW';
  search = '';
  loading = false;
  busy = false;
  error = '';
  message = '';
  /** The report whose text and scorecard are open. */
  openId = '';
  detail: any = null;
  detailLoading = false;
  detailError = '';
  preview: AuditFilePreview | null = null;
  previewBusy = false;
  card: Scorecard = this.blank();
  readonly ratings = [1, 2, 3, 4, 5];
  readonly verdicts = Object.entries(VERDICTS) as [Verdict, string][];
  private readonly destroy$ = new Subject<void>();
  private readonly selectionChanged$ = new Subject<void>();

  constructor(private api: AuditsService, private cdr: ChangeDetectorRef) {}

  ngOnInit() { this.load(); }

  get visibleRows() {
    const query = this.search.trim().toLowerCase();
    return this.rows.filter((r) =>
      (this.show === 'ALL' || (this.show === 'REVIEWED') === !!r.reviewId) &&
      (!query || [r.auditCode, r.clientName, r.branchName, r.auditorName, r.contractorName].join(' ').toLowerCase().includes(query)));
  }
  get toReview() { return this.rows.filter((r) => !r.reviewId).length; }
  get reviewed() { return this.rows.length - this.toReview; }

  reason(code: string) { return REASONS[code] || REASONS['RANDOM']; }
  verdictLabel(code: Verdict) { return VERDICTS[code] || code; }
  readonly typeLabel = auditTypeLabel;
  statusLabel(code: string) { return String(code || '').toLowerCase().replace(/_/g, ' ').replace(/^nc\b/, 'NC').replace(/^./, (c) => c.toUpperCase()); }

  load() {
    this.loading = true;
    this.error = '';
    this.api.ccoReportQaQueue().pipe(takeUntil(this.destroy$), finalize(() => { this.loading = false; this.cdr.markForCheck(); })).subscribe({
      next: (data) => { this.rows = data?.items || []; this.rule = data?.rule || null; },
      error: (e) => { this.error = describeApiError(e, 'Unable to load the reports to review.'); },
    });
  }

  toggle(row: any) {
    // Neither a delayed error nor a previous revision's PDF belongs to the next sample.
    this.selectionChanged$.next();
    this.preview = null;
    if (this.openId === row.reportId) { this.openId = ''; return; }
    this.openId = row.reportId;
    this.detail = null;
    this.detailError = '';
    this.card = this.blank();
    this.detailLoading = true;
    this.api.ccoReportQaDetail(row.reportId).pipe(takeUntil(this.selectionChanged$), takeUntil(this.destroy$), finalize(() => { this.detailLoading = false; this.cdr.markForCheck(); })).subscribe({
      next: (detail) => { if (this.openId !== row.reportId) return;
        if (row.status && (row.status !== detail.status || row.versionNo !== detail.versionNo)) {
          this.detailError = 'Report changed. Reload the queue before reviewing.';
          return;
        }
        this.detail = detail; },
      error: (e) => { this.detailError = describeApiError(e, 'Unable to open this report.'); },
    });
  }

  openReport(row: any) {
    if (this.previewBusy) return;
    this.previewBusy = true;
    this.detailError = '';
    this.api.ccoReportQaPreview(row.reportId).pipe(takeUntil(this.selectionChanged$), takeUntil(this.destroy$), finalize(() => { this.previewBusy = false; this.cdr.markForCheck(); })).subscribe({
      next: (blob) => { if (this.openId === row.reportId) this.preview = { blob, name: `${row.auditCode || 'Audit'} - report.pdf` }; },
      error: () => { if (this.openId === row.reportId) this.detailError = 'Unable to open the full report. Refresh the list and try again.'; },
    });
  }

  /** What still stops the scorecard being saved; empty when it is ready. */
  get missing(): string {
    const c = this.card;
    if (!c.citationAccuracy || !c.evidenceClarity || !c.briefProfessionalism) return 'Rate citations, evidence and wording.';
    if (!c.verdict) return 'Choose a verdict.';
    if (c.verdict !== 'BENCHMARK' && c.note.trim().length < 10) return 'Add a note of at least 10 characters saying what to improve.';
    return '';
  }

  save(row: any) {
    if (this.busy || row.reviewId || row.heldAt || this.missing) return;
    this.busy = true;
    this.error = '';
    this.message = '';
    const c = this.card;
    this.api.ccoReviewReport(row.reportId, {
      versionNo: this.detail?.versionNo ?? row.versionNo, expectedStatus: this.detail?.status ?? row.status,
      citationAccuracy: c.citationAccuracy, evidenceClarity: c.evidenceClarity, briefProfessionalism: c.briefProfessionalism,
      aiOverrideAccuracy: c.aiOverrideAccuracy, verdict: c.verdict, note: c.note.trim(),
    }).pipe(takeUntil(this.destroy$), finalize(() => { this.busy = false; this.cdr.markForCheck(); })).subscribe({
      next: (result) => {
        this.message = `Review saved for ${row.auditCode || 'the report'}. ` + this.whoWasTold(result);
        this.openId = '';
        this.load();
      },
      error: (e) => { this.error = describeApiError(e, 'The review was not saved.'); },
    });
  }

  /** Names each person the notice did not reach, so the CCO knows whom to tell. */
  private whoWasTold(result: any): string {
    const notice = result?.notice;
    if (!notice) return result?.notified ? 'The auditor and CRM have been told.' : 'No notice could be sent; tell the auditor and CRM yourself.';
    const people = [{ name: 'auditor', state: notice.auditor }, { name: 'CRM', state: notice.crm }];
    const names = (state: string) => people.filter((p) => p.state === state).map((p) => p.name).join(' and ');
    const sent = names('SENT');
    const failed = names('FAILED');
    const none = names('NONE');
    return [
      sent ? `The ${sent} ${sent.includes(' and ') ? 'have' : 'has'} been told.` : '',
      failed ? `The notice to the ${failed} could not be sent; tell the ${failed} yourself.` : '',
      none ? `This audit has no ${none.replace(' and ', ' or ')} assigned.` : '',
    ].filter(Boolean).join(' ');
  }

  private blank(): Scorecard {
    return { citationAccuracy: null, evidenceClarity: null, briefProfessionalism: null, aiOverrideAccuracy: null, verdict: '', note: '' };
  }

  ngOnDestroy() { this.destroy$.next(); this.destroy$.complete(); }
}
