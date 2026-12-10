import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import { describeApiError } from '../../shared/utils/api-error.util';

export interface CrossCheckDocument {
  number: number;
  filename: string;
  itemId: string;
  serial: number | null;
}
export interface CrossCheckFinding {
  title: string;
  detail: string;
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  documents: CrossCheckDocument[];
}
export interface CrossCheckSource extends CrossCheckDocument {
  head: string;
  read: 'TEXT' | 'IMAGE' | 'UNREADABLE' | 'NOT_COMPARED';
  note: string;
}
export interface CrossCheckView {
  configured: boolean;
  limit: number;
  mode: 'ONLINE' | 'PHYSICAL';
  state: 'NONE' | 'QUEUED' | 'READY' | 'FAILED';
  available: number;
  stale: boolean;
  summary?: string;
  findings?: CrossCheckFinding[];
  sources?: CrossCheckSource[];
  failureReason?: string;
  updatedAt?: string;
}

const POLL_MS = 5000;
const MAX_POLLS = 120;

/**
 * The documents of one statutory audit compared with each other by AI: a
 * muster roll against the wage register against the PF challan. What it finds
 * is a lead for the auditor to verify, never an answer.
 */
@Component({
  standalone: true,
  selector: 'app-auditor-cross-register-check',
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (view; as v) {
      <section class="cross-check" aria-label="Cross-register check" data-testid="cross-check">
        <header>
          <div>
            <strong>Cross-register check</strong>
            <p>
              AI compares the {{ v.mode === 'ONLINE' ? 'uploaded documents' : 'onsite artifacts' }} of this
              audit with each other and lists figures that contradict.
              {{ v.available }} different document{{ v.available === 1 ? '' : 's' }} on this audit.
            </p>
          </div>
          @if (!readonly) {
            <button
              type="button"
              data-testid="cross-check-run"
              (click)="run()"
              [disabled]="busy || v.state === 'QUEUED' || v.available < 2 || !v.configured"
              [title]="runTitle(v)"
            >
              {{ v.state === 'QUEUED' ? 'Comparing…' : v.state === 'NONE' ? 'Run cross-register check' : 'Run again' }}
            </button>
          }
        </header>
        @if (error) {
          <p class="problem" role="alert">{{ error }}</p>
        }
        @if (v.state === 'QUEUED') {
          <p role="status">AI is reading and comparing the documents. This can take a minute or two; you can keep working.</p>
        }
        @if (v.state === 'FAILED') {
          <p class="problem" role="status" data-testid="cross-check-failed">{{ v.failureReason }}</p>
        }
        @if (v.state === 'READY') {
          @if (v.stale) {
            <p class="problem" role="status" data-testid="cross-check-stale">
              Documents have been added or replaced since this check ({{ v.updatedAt | date: 'dd MMM yyyy, HH:mm' }}).
              Run it again before relying on it.
            </p>
          }
          @if (v.summary) {
            <p class="summary">{{ v.summary }}</p>
          }
          @if (v.findings?.length) {
            <ol class="findings">
              @for (f of v.findings; track $index) {
                <li [class]="'finding ' + f.severity.toLowerCase()">
                  <span class="severity">{{ severityLabel(f.severity) }}</span>
                  <strong>{{ f.title }}</strong>
                  <p>{{ f.detail }}</p>
                  <div class="pills">
                    @for (d of f.documents; track d.number) {
                      <button type="button" class="pill" (click)="openPoint.emit(d.itemId)" [title]="'Show the point this document was uploaded for'">
                        {{ d.filename }}@if (d.serial !== null) { · point {{ d.serial }} }
                      </button>
                    }
                  </div>
                </li>
              }
            </ol>
          } @else {
            <p data-testid="cross-check-clean">
              No contradiction between the documents was found. This does not confirm each document is
              correct: each point still needs your own check.
            </p>
          }
          <p class="note">
            These are leads from an AI reading, not findings. Verify the figures in the documents before
            recording anything.
          </p>
        }
        @if (v.sources?.length && v.state !== 'QUEUED') {
          <details>
            <summary>Documents in this check ({{ comparedCount(v) }} compared of {{ v.sources!.length }})</summary>
            <ul class="sources">
              @for (s of v.sources; track s.number) {
                <li>
                  <span>{{ s.number }}. {{ s.filename }}</span>
                  <span class="read" [class.skipped]="s.read === 'UNREADABLE' || s.read === 'NOT_COMPARED'">{{ readLabel(s.read) }}</span>
                  @if (s.note) {
                    <small>{{ s.note }}</small>
                  }
                </li>
              }
            </ul>
          </details>
        }
      </section>
    }
  `,
  styles: [
    `
      .cross-check {
        margin: 12px 0;
        padding: 12px 14px;
        border: 1px solid #d6dcf5;
        border-radius: 10px;
        background: #f7f8fe;
      }
      header {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
      }
      header p,
      .summary,
      .note {
        margin: 4px 0 0;
      }
      .note {
        font-size: 0.8rem;
        color: #475569;
      }
      .problem {
        margin: 8px 0 0;
        padding: 8px 10px;
        border-radius: 8px;
        background: #fff4e5;
        color: #8a4b08;
      }
      .findings {
        margin: 10px 0 0;
        padding-left: 20px;
      }
      .finding {
        margin-bottom: 10px;
        padding: 8px 10px;
        border-left: 4px solid #94a3b8;
        background: #fff;
        border-radius: 6px;
      }
      .finding.high {
        border-left-color: #b42318;
      }
      .finding.medium {
        border-left-color: #b54708;
      }
      .finding p {
        margin: 4px 0 6px;
        white-space: pre-line;
      }
      .severity {
        display: inline-block;
        margin-right: 8px;
        font-size: 0.72rem;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: #475569;
      }
      .finding.high .severity {
        color: #b42318;
      }
      .finding.medium .severity {
        color: #8a4b08;
      }
      .pills {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .pill {
        padding: 2px 10px;
        border: 1px solid #c7d2fe;
        border-radius: 999px;
        background: #eef2ff;
        color: #312e81;
        font-size: 0.8rem;
        overflow-wrap: anywhere;
        text-align: left;
      }
      details {
        margin-top: 8px;
      }
      .sources {
        margin: 6px 0 0;
        padding-left: 0;
        list-style: none;
      }
      .sources li {
        display: flex;
        flex-wrap: wrap;
        gap: 4px 10px;
        padding: 3px 0;
        overflow-wrap: anywhere;
      }
      .read {
        font-size: 0.78rem;
        font-weight: 600;
        color: #20553a;
      }
      .read.skipped {
        color: #8a4b08;
      }
      .sources small {
        flex-basis: 100%;
        color: #475569;
      }
    `,
  ],
})
export class AuditorCrossRegisterCheckComponent implements OnChanges, OnDestroy {
  private http = inject(HttpClient);
  private cdr = inject(ChangeDetectorRef);
  @Input() auditId = '';
  @Input() readonly = false;
  /** Changes whenever a document of the audit is added, replaced or refreshed. */
  @Input() documentsChanged = 0;
  /** A document of a finding was clicked: the checklist shows that point. */
  @Output() openPoint = new EventEmitter<string>();
  view: CrossCheckView | null = null;
  busy = false;
  error = '';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private polls = 0;
  /** Changes with the audit, so a late reply for the previous audit is dropped. */
  private epoch = 0;

  private get url() {
    return `${environment.apiBaseUrl}/api/v1/auditor/statutory-audit-entry/${this.auditId}/cross-check`;
  }

  ngOnChanges(changes: SimpleChanges) {
    if (!changes['auditId']) {
      // Same audit, different documents: the count, the button and the
      // out-of-date warning are read again; the result on screen stays.
      if (changes['documentsChanged'] && this.auditId) void this.load();
      return;
    }
    this.stop();
    this.epoch++;
    this.view = null;
    this.error = '';
    if (this.auditId) void this.load();
  }
  ngOnDestroy() {
    this.stop();
    this.epoch++;
  }
  private stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  async load() {
    const epoch = this.epoch;
    try {
      const view = await firstValueFrom(this.http.get<CrossCheckView>(this.url));
      if (epoch !== this.epoch) return;
      this.view = view;
      if (view.state === 'QUEUED') this.schedule();
      else this.polls = 0;
    } catch {
      // The checklist works without this panel: it stays hidden, with no error
      // over the auditor's work, unless they asked for a check themselves.
      if (epoch === this.epoch && this.view?.state === 'QUEUED') this.schedule();
    } finally {
      this.cdr.markForCheck();
    }
  }
  private schedule() {
    this.stop();
    if (this.polls >= MAX_POLLS) return;
    this.polls++;
    this.timer = setTimeout(() => void this.load(), POLL_MS);
  }

  async run() {
    if (this.readonly || this.busy || !this.view) return;
    const epoch = this.epoch;
    this.busy = true;
    this.error = '';
    try {
      await firstValueFrom(this.http.post(this.url, {}));
      if (epoch !== this.epoch) return;
      this.polls = 0;
      this.view = { ...this.view, state: 'QUEUED', stale: false };
      this.schedule();
    } catch (e) {
      if (epoch === this.epoch) this.error = describeApiError(e, 'The cross-register check could not be started.');
    } finally {
      this.busy = false;
      this.cdr.markForCheck();
    }
  }

  runTitle(v: CrossCheckView) {
    if (!v.configured) return 'AI is not configured on this server';
    if (v.available < 2)
      return v.mode === 'ONLINE'
        ? 'Needs at least two different documents uploaded by the auditee'
        : 'Upload onsite artifacts on at least two points first';
    return `Compares up to ${v.limit} documents of this audit with each other`;
  }
  comparedCount(v: CrossCheckView) {
    return (v.sources || []).filter((s) => s.read === 'TEXT' || s.read === 'IMAGE').length;
  }
  severityLabel(severity: string) {
    return severity === 'HIGH' ? 'High' : severity === 'LOW' ? 'Low' : 'Medium';
  }
  readLabel(read: string) {
    return read === 'TEXT'
      ? 'Read'
      : read === 'IMAGE'
        ? 'Read as a scan'
        : read === 'UNREADABLE'
          ? 'Could not be read'
          : 'Not compared';
  }
}
