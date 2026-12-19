import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Subject, finalize, takeUntil } from 'rxjs';
import { POINT_STATUS_LABELS, PointAnswer, PointQuery, StatutoryPointQueriesService } from '../../core/statutory-point-queries.service';
import { describeApiError } from '../../shared/utils/api-error.util';

interface Draft { reply: string; correct: boolean; status: PointAnswer['status']; answer: string; remarks: string; }

@Component({
  selector: 'app-auditor-crm-queries',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  templateUrl: './auditor-crm-queries.component.html',
  styleUrl: './auditor-crm-queries.component.scss',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class AuditorCrmQueriesComponent implements OnInit, OnDestroy {
  auditId = '';
  audit: any = null;
  mode: string | null = null;
  queries: PointQuery[] = [];
  drafts: Record<string, Draft> = {};
  loading = false;
  busy = false;
  error = '';
  message = '';
  readonly statuses = Object.entries(POINT_STATUS_LABELS) as [PointAnswer['status'], string][];
  private readonly destroy$ = new Subject<void>();

  constructor(private api: StatutoryPointQueriesService, private route: ActivatedRoute, private cdr: ChangeDetectorRef) {}

  ngOnInit() {
    this.auditId = this.route.snapshot.paramMap.get('auditId') || '';
    this.load();
  }

  label(status: string | null | undefined) { return (status && POINT_STATUS_LABELS[status]) || 'Not answered'; }
  get open() { return this.queries.filter((q) => q.status === 'OPEN'); }
  get answered() { return this.queries.filter((q) => q.status !== 'OPEN'); }

  load() {
    if (!this.auditId) { this.error = 'No audit was chosen.'; return; }
    this.loading = true;
    this.error = '';
    this.api.auditorRead(this.auditId).pipe(takeUntil(this.destroy$), finalize(() => { this.loading = false; this.cdr.markForCheck(); })).subscribe({
      next: (data) => {
        this.audit = data.audit;
        this.mode = data.mode;
        this.queries = data.queries || [];
        for (const q of this.open) {
          this.drafts[q.id] ??= {
            reply: '', correct: false,
            status: q.current?.status || 'COMPLIED', answer: q.current?.answer || '', remarks: q.current?.remarks || '',
          };
        }
      },
      error: (e) => { this.error = describeApiError(e, 'Unable to load the CRM queries.'); },
    });
  }

  /** What still stops a reply being sent; empty when it is ready. */
  missing(query: PointQuery): string {
    const d = this.drafts[query.id];
    if (!d || d.reply.trim().length < 5) return 'Write a reply of at least 5 characters.';
    if (!d.correct) return '';
    if (!d.answer.trim()) return 'Enter the corrected answer.';
    if (d.status !== 'COMPLIED' && !d.remarks.trim()) return 'Explain non-compliance or non-applicability in the remarks.';
    const now = query.current;
    if (now && now.status === d.status && now.answer === d.answer.trim() && (now.remarks || '') === d.remarks.trim())
      return 'The correction is the same as the saved point. Change it, or untick "Correct this point".';
    return '';
  }

  send(query: PointQuery) {
    const d = this.drafts[query.id];
    if (this.busy || !d || this.missing(query)) return;
    this.busy = true;
    this.error = '';
    this.message = '';
    const change = d.correct ? { status: d.status, answer: d.answer.trim(), remarks: d.remarks.trim() } : null;
    this.api.reply(this.auditId, query.id, d.reply.trim(), change).pipe(takeUntil(this.destroy$), finalize(() => { this.busy = false; this.cdr.markForCheck(); })).subscribe({
      next: (result) => {
        this.message = result?.changed
          ? `Reply sent and point ${query.item?.serial ?? ''} corrected. The CRM will review the change.`
          : 'Reply sent to the CRM.';
        delete this.drafts[query.id];
        this.load();
      },
      error: (e) => { this.error = describeApiError(e, 'The reply was not sent.'); },
    });
  }

  ngOnDestroy() { this.destroy$.next(); this.destroy$.complete(); }
}
