import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import { AiDocCheckView } from './ai-doc-check.api';

/** Issue codes meaning the AI service, not the file, was the problem. */
const AI_DID_NOT_RUN = new Set(['AI_SERVICE_ACCOUNT', 'AI_SERVICE_FAILED', 'AI_REPLY_UNUSABLE']);

/**
 * Renders what the AI read from a document: a one-line verdict, the
 * warnings, and (for reviewers) the extracted fields with confidence.
 * Suggestions only — the page that hosts it decides what happens next.
 */
@Component({
  standalone: true,
  selector: 'app-ai-doc-check-result',
  imports: [CommonModule],
  providers: [DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (view) {
      <div class="ai-check" [class.ok]="tone === 'ok'" [class.warn]="tone === 'warn'"
           [class.fail]="tone === 'fail'" role="status" aria-live="polite">
        <p class="headline">
          <span class="badge">AI check</span>
          {{ headline }}
        </p>
        @if (view.issues.length) {
          <ul class="issues">
            @for (issue of view.issues; track issue.code + $index) {
              <li [class]="'sev-' + issue.severity.toLowerCase()">{{ issue.message }}</li>
            }
          </ul>
        }
        @if (showFields && view.extracted; as x) {
          <dl class="fields">
            @for (row of fieldRows(x); track row.label) {
              <dt>{{ row.label }}</dt>
              <dd>
                {{ row.value }}
                @if (row.confidence !== null) {
                  <span class="conf" [class.low]="row.confidence < 0.6">{{ row.confidence * 100 | number: '1.0-0' }}%</span>
                }
              </dd>
            }
          </dl>
        }
        <p class="note">AI suggestions only — please check the document yourself.</p>
      </div>
    }
  `,
  styles: [`
    .ai-check { border: 1px solid #d1d5db; border-left-width: 4px; border-radius: 8px; padding: 10px 12px; background: #f9fafb; font-size: 13px; color: #1f2937; margin: 8px 0; }
    .ai-check.ok { border-left-color: #047857; background: #ecfdf5; }
    .ai-check.warn { border-left-color: #b45309; background: #fffbeb; }
    .ai-check.fail { border-left-color: #b91c1c; background: #fef2f2; }
    .headline { margin: 0; font-weight: 600; }
    .badge { display: inline-block; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: #374151; background: #e5e7eb; border-radius: 4px; padding: 1px 6px; margin-right: 6px; }
    .issues { margin: 6px 0 0; padding-left: 18px; }
    .issues li { margin: 2px 0; }
    .issues .sev-high { color: #991b1b; font-weight: 600; }
    .issues .sev-medium { color: #92400e; }
    .issues .sev-low { color: #374151; }
    .fields { display: grid; grid-template-columns: max-content 1fr; gap: 2px 12px; margin: 8px 0 0; }
    .fields dt { color: #4b5563; }
    .fields dd { margin: 0; word-break: break-word; }
    .conf { margin-left: 6px; font-size: 11px; color: #047857; }
    .conf.low { color: #b45309; }
    .note { margin: 6px 0 0; font-size: 11px; color: #4b5563; }
  `],
})
export class AiDocCheckResultComponent {
  @Input() view: AiDocCheckView | null = null;
  /** Show the extracted-field table (reviewers). */
  @Input() showFields = false;

  constructor(private date: DatePipe) {}

  get tone(): 'ok' | 'warn' | 'fail' | 'none' {
    const v = this.view;
    if (!v) return 'none';
    if (v.result === 'FAIL') return 'fail';
    if (v.result === 'WARN') return 'warn';
    return v.contentRead ? 'ok' : 'none';
  }

  get headline(): string {
    const v = this.view;
    if (!v) return '';
    if (v.aiAvailable === false) return 'AI checking is not switched on.';
    // The file reached the AI step but the AI service gave no reading: the
    // reason is listed below, and it is not about the file.
    if (v.issues.some((i) => AI_DID_NOT_RUN.has(i.code))) return 'The AI check did not run.';
    if (!v.contentRead) {
      return v.notReadReason
        ? `AI could not read this file (${v.notReadReason}).`
        : 'AI could not read this file.';
    }
    if (v.result === 'FAIL' || v.result === 'WARN') {
      const what = this.describe();
      return what ? `${what} — please check:` : 'AI found things to check:';
    }
    const what = this.describe();
    return what ? `${what} ✓` : 'Nothing to flag ✓';
  }

  /** "Looks like a Form VI licence, valid to 31-Mar-2027" */
  private describe(): string {
    const x = this.view?.extracted;
    if (!x) return this.view?.summary ?? '';
    const type = x.documentType?.value;
    const validTo = x.validTo?.value ? this.fmt(x.validTo.value) : null;
    const period = x.periodMonth?.value;
    if (!type) return this.view?.summary ?? '';
    let s = `Looks like ${type}`;
    if (validTo) s += `, valid to ${validTo}`;
    else if (period) s += ` for ${period}`;
    return s;
  }

  fieldRows(x: NonNullable<AiDocCheckView['extracted']>) {
    const yesNo = (b: boolean | null) => (b === null ? '—' : b ? 'Yes' : 'No');
    const rows = [
      { label: 'Document type', f: x.documentType, text: x.documentType?.value },
      { label: 'Name on document', f: x.entityName, text: x.entityName?.value },
      { label: 'Registration / licence no.', f: x.registrationNumber, text: x.registrationNumber?.value },
      { label: 'Issued on', f: x.issueDate, text: this.fmt(x.issueDate?.value) },
      { label: 'Valid from', f: x.validFrom, text: this.fmt(x.validFrom?.value) },
      { label: 'Valid to', f: x.validTo, text: this.fmt(x.validTo?.value) },
      { label: 'For month', f: x.periodMonth, text: x.periodMonth?.value },
      { label: 'Issuing authority', f: x.issuingAuthority, text: x.issuingAuthority?.value },
      { label: 'Signature', f: x.signaturePresent, text: yesNo(x.signaturePresent?.value ?? null) },
      { label: 'Seal', f: x.sealPresent, text: yesNo(x.sealPresent?.value ?? null) },
    ];
    return [
      ...rows.map((r) => ({
        label: r.label,
        value: r.text || '—',
        confidence: r.f && r.f.value !== null ? r.f.confidence : null,
      })),
      { label: 'Legibility', value: x.legibility, confidence: null },
    ];
  }

  private fmt(iso: string | null | undefined): string {
    if (!iso) return '';
    return this.date.transform(iso, 'dd-MMM-yyyy') ?? iso;
  }
}
