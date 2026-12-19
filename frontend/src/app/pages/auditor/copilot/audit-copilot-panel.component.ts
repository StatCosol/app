import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { finalize, takeUntil } from 'rxjs/operators';
import { Subject } from 'rxjs';
import {
  AuditCopilotService,
  CopilotChecklistSuggestion,
  CopilotVerdict,
} from '../../../core/audit-copilot.service';
import { ToastService } from '../../../shared/toast/toast.service';
import { describeApiError } from '../../../shared/utils/api-error.util';

interface Row extends CopilotChecklistSuggestion {
  status: CopilotVerdict;
  remarks: string;
  selected: boolean;
  busy: boolean;
  error?: string;
}

/**
 * Checklist pre-fill. Suggestions are shown beside the checklist and saved
 * as the point's answer only when the auditor accepts them.
 */
@Component({
  standalone: true,
  selector: 'app-audit-copilot-panel',
  imports: [CommonModule, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="copilot card" aria-labelledby="copilot-title">
      <header class="copilot__head">
        <div>
          <h2 id="copilot-title">AI co-pilot</h2>
          <p class="copilot__intro">{{ mode === 'OFFLINE' ? 'Draft checklist answers from site artifacts and your brief remarks.' : 'Check mapped uploaded documents and draft checklist answers.' }} AI prepares suggestions; you review and accept them before submitting the audit. CRM approval and publication remain separate.</p>
          <p class="copilot__muted">AI reads at most eight files per request, with limited extracts of PDF, Excel (.xlsx) and image files. Unreadable or unexamined evidence still needs manual verification. Check every original before accepting.</p>
        </div>
        <button type="button" class="btn btn-secondary" [disabled]="!canEdit || loading || bulkBusy || (mode === 'OFFLINE' && !brief.trim())" (click)="suggest()">
          {{ loading ? 'Preparing suggestions…' : rows.length ? 'Refresh suggestions' : 'Suggest answers' }}
        </button>
      </header>
      <label>Auditor brief / site remarks
        <textarea rows="3" maxlength="5000" [(ngModel)]="brief" [disabled]="!canEdit || loading" placeholder="Describe what you checked. Upload artifacts against the relevant checklist points before requesting an offline draft."></textarea>
      </label>
      @if (!canEdit) {
        <p class="copilot__muted">The co-pilot is off for closed or published audits.</p>
      }
      @if (meta) {
        <p class="copilot__muted">
          {{ metaLine }}
          @if (meta.skippedDecided) { · {{ meta.skippedDecided }} decided point(s) skipped }
        </p>
      }
      @if (meta && !rows.length) {
        <p class="copilot__muted">No open checklist points to suggest for.</p>
      }
      @if (rows.length) {
        <div class="copilot__bulk">
          <label><input type="checkbox" [checked]="allSelected" (change)="toggleAll($any($event.target).checked)" /> Select all</label>
          <button type="button" class="btn btn-primary" [disabled]="bulkBusy || !selectedCount" (click)="decideSelected('ACCEPT')">Accept selected ({{ selectedCount }})</button>
          <button type="button" class="btn btn-secondary" [disabled]="bulkBusy || !selectedCount" (click)="decideSelected('REJECT')">Reject selected</button>
        </div>
        <ul class="copilot__list">
          @for (row of rows; track row.id) {
            <li class="copilot__row" [attr.data-verdict]="row.verdict">
              <div class="copilot__row-head">
                <label class="copilot__pick"><input type="checkbox" [(ngModel)]="row.selected" [attr.aria-label]="'Select ' + row.itemLabel" /> <strong>{{ row.itemLabel }}</strong></label>
                <span class="copilot__badge" [attr.data-verdict]="row.verdict">Suggested: {{ label(row.verdict) }}</span>
              </div>
              @if (row.source) {
                <small>{{ row.source === 'AI' ? 'AI draft' : 'Rule-based suggestion' }}</small>
              }
              <p class="copilot__reason">{{ row.reason }}</p>
              <p class="copilot__docs">
                Relied on:
                @if (row.documents.length) {
                  @for (d of row.documents; track d.id; let last = $last) { <span>{{ d.name }}</span>@if (!last) {, } }
                } @else { <em>no documents</em> }
              </p>
              @if (row.automatedRemarks) {
                <p class="copilot__auto">Automated check: {{ row.automatedRemarks }}</p>
              }
              <div class="copilot__edit">
                <label>Your decision
                  <select [(ngModel)]="row.status" [attr.aria-label]="'Decision for ' + row.itemLabel">
                    @for (v of verdicts; track v) { <option [value]="v">{{ label(v) }}</option> }
                  </select>
                </label>
                <label class="copilot__remarks">Remarks
                  <textarea rows="2" [(ngModel)]="row.remarks" [attr.aria-label]="'Remarks for ' + row.itemLabel"></textarea>
                </label>
              </div>
              @if (row.error) { <p class="copilot__error" role="alert">{{ row.error }}</p> }
              <div class="copilot__actions">
                <button type="button" class="btn btn-primary" [disabled]="row.busy || bulkBusy || row.remarks.trim().length < 5" (click)="decide(row, 'ACCEPT')">{{ edited(row) ? 'Accept with edits' : 'Accept' }}</button>
                <button type="button" class="btn btn-secondary" [disabled]="row.busy || bulkBusy" (click)="decide(row, 'REJECT')">Reject</button>
              </div>
            </li>
          }
        </ul>
      }
    </section>
  `,
  styles: [`
    .copilot { margin-bottom: 1.25rem; }
    .copilot__head { display: flex; justify-content: space-between; gap: 1rem; align-items: flex-start; flex-wrap: wrap; }
    .copilot__head h2 { margin: 0; }
    .copilot__intro, .copilot__muted { margin: .25rem 0; font-size: .85rem; color: var(--text-muted, #4b5563); }
    .copilot__bulk { display: flex; gap: .75rem; align-items: center; flex-wrap: wrap; margin: .75rem 0; }
    .copilot__list { list-style: none; padding: 0; margin: 0; display: grid; gap: .75rem; }
    .copilot__row { border: 1px solid var(--border-color, #d1d5db); border-radius: .5rem; padding: .75rem; }
    .copilot__row-head { display: flex; justify-content: space-between; gap: .5rem; flex-wrap: wrap; }
    .copilot__badge { font-size: .75rem; font-weight: 600; padding: .1rem .5rem; border-radius: 999px; background: #e5e7eb; color: #1f2937; }
    .copilot__badge[data-verdict='COMPLIED'] { background: #d1fae5; color: #065f46; }
    .copilot__badge[data-verdict='NON_COMPLIED'] { background: #fee2e2; color: #991b1b; }
    .copilot__badge[data-verdict='NEEDS_EVIDENCE'] { background: #fef3c7; color: #92400e; }
    .copilot__reason { margin: .4rem 0 .2rem; }
    .copilot__docs, .copilot__auto { margin: 0 0 .4rem; font-size: .8rem; color: var(--text-muted, #4b5563); }
    .copilot__edit { display: grid; grid-template-columns: minmax(10rem, 14rem) 1fr; gap: .75rem; }
    .copilot__edit label { display: grid; gap: .25rem; font-size: .8rem; }
    .copilot__actions { display: flex; gap: .5rem; margin-top: .5rem; }
    .copilot__error { color: #b91c1c; font-size: .8rem; margin: .25rem 0 0; }
    @media (max-width: 640px) { .copilot__edit { grid-template-columns: 1fr; } }
  `],
})
export class AuditCopilotPanelComponent implements OnChanges, OnDestroy {
  @Input({ required: true }) auditId = '';
  @Input() canEdit = true;
  @Input() mode: 'ONLINE'|'OFFLINE' = 'ONLINE';
  brief='';
  private readonly scopeChanged$=new Subject<void>();
  /** Emitted after an accepted suggestion was saved to the checklist. */
  @Output() applied = new EventEmitter<void>();

  readonly verdicts: CopilotVerdict[] = ['COMPLIED', 'NON_COMPLIED', 'NOT_APPLICABLE', 'NEEDS_EVIDENCE'];
  rows: Row[] = [];
  meta: { model: string; aiEnabled: boolean; aiFailed: boolean; skippedDecided: number } | null = null;
  loading = false;
  bulkBusy = false;

  constructor(
    private readonly api: AuditCopilotService,
    private readonly toast: ToastService,
    private readonly cdr: ChangeDetectorRef,
  ) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['auditId'] || changes['mode']) {
      this.scopeChanged$.next();
      this.brief='';this.loading=false;this.bulkBusy=false;
      this.rows = [];
      this.meta = null;
    }
  }
  ngOnDestroy(): void { this.scopeChanged$.next();this.scopeChanged$.complete(); }

  /** Where the suggestions came from, in words. */
  get metaLine(): string {
    const m = this.meta;
    if (!m) return '';
    if (m.aiEnabled && m.aiFailed) return 'Some points have rule-based suggestions because AI did not return a usable draft. Check each source before accepting.';
    if (m.aiEnabled) return 'Model: ' + m.model;
    return m.aiFailed
      ? 'AI returned no usable drafts. These suggestions use rules only. Review the evidence or refresh to retry.'
      : 'AI is not configured — rule-based suggestions from document metadata.';
  }

  get selectedCount(): number {
    return this.rows.filter((r) => r.selected).length;
  }

  get allSelected(): boolean {
    return this.rows.length > 0 && this.rows.every((r) => r.selected);
  }

  label(v: string): string {
    return { COMPLIED: 'Complied', NON_COMPLIED: 'Non-complied', NOT_APPLICABLE: 'Not applicable', NEEDS_EVIDENCE: 'Needs evidence' }[v] || v;
  }

  edited(row: Row): boolean {
    return row.status !== row.verdict || row.remarks.trim() !== row.reason.trim();
  }

  toggleAll(on: boolean): void {
    this.rows.forEach((r) => (r.selected = on));
  }

  suggest(): void {
    if (!this.auditId || this.loading || !this.canEdit || this.bulkBusy || this.rows.some(r=>r.busy) || (this.mode==='OFFLINE' && !this.brief.trim())) return;
    this.loading = true;
    this.api
      .suggestChecklist(this.auditId, {mode:this.mode,brief:this.brief.trim()})
      .pipe(takeUntil(this.scopeChanged$),finalize(() => { this.loading = false; this.cdr.markForCheck(); }))
      .subscribe({
        next: (res) => {
          this.meta = { model: res.model, aiEnabled: res.aiEnabled, aiFailed: !!res.aiFailed, skippedDecided: res.skippedDecided };
          this.rows = res.suggestions.map((s) => ({ ...s, status: s.verdict, remarks: s.reason, selected: false, busy: false }));
        },
        error: (err) => this.toast.error(describeApiError(err, 'Could not get co-pilot suggestions')),
      });
  }

  decide(row: Row, decision: 'ACCEPT' | 'REJECT'): void {
    if (!this.canEdit || this.loading || row.busy || this.bulkBusy || !this.rows.includes(row)) return;
    row.busy = true;
    row.error = undefined;
    this.api
      .decide(this.auditId, row.id, this.body(row, decision))
      .pipe(takeUntil(this.scopeChanged$),finalize(() => { row.busy = false; this.cdr.markForCheck(); }))
      .subscribe({
        next: (res) => {
          this.rows = this.rows.filter((r) => r !== row);
          if (res.applied) this.applied.emit();
        },
        error: (err) => (row.error = describeApiError(err, 'Could not save this decision')),
      });
  }

  decideSelected(decision: 'ACCEPT' | 'REJECT'): void {
    if (!this.canEdit || this.loading || this.bulkBusy || this.rows.some(r=>r.busy)) return;
    const picked = this.rows.filter((r) => r.selected && (decision === 'REJECT' || r.remarks.trim().length >= 5));
    if (!picked.length) return;
    this.bulkBusy = true;
    this.api
      .decideMany(this.auditId, picked.map((r) => ({ suggestionId: r.id, ...this.body(r, decision) })))
      .pipe(takeUntil(this.scopeChanged$),finalize(() => { this.bulkBusy = false; this.cdr.markForCheck(); }))
      .subscribe({
        next: (res) => {
          const failed = new Map(res.results.filter((r) => !r.ok).map((r) => [r.suggestionId, r.error]));
          picked.forEach((r) => (r.error = failed.get(r.id)));
          this.rows = this.rows.filter((r) => !picked.includes(r) || failed.has(r.id));
          if (res.decided) {
            this.toast.success(`${res.decided} suggestion(s) ${decision === 'ACCEPT' ? 'accepted' : 'rejected'}`);
            if (decision === 'ACCEPT') this.applied.emit();
          }
          if (res.failed) this.toast.error(`${res.failed} could not be saved — see the highlighted points`);
        },
        error: (err) => this.toast.error(describeApiError(err, 'Could not save these decisions')),
      });
  }

  private body(row: Row, decision: 'ACCEPT' | 'REJECT') {
    return decision === 'REJECT'
      ? { decision }
      : {
          decision,
          status: row.status,
          remarks: row.remarks.trim(),
          // The auditor sees the automated remark in this row before accepting.
          automationReviewed: row.automatedRemarks ? true : undefined,
        };
  }
}
