import { ChangeDetectionStrategy, Component, EventEmitter, Input, OnInit, Output, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { RouterModule } from '@angular/router';
import { environment } from '../../../environments/environment';

export interface ChecklistAudit {
  id: string;
  auditCode?: string | null;
  periodCode?: string | null;
  branchName?: string | null;
  status?: string | null;
  /** ONLINE: the auditee uploads per point. PHYSICAL: the auditor checks on site. */
  mode?: 'ONLINE' | 'PHYSICAL' | null;
  submitted?: boolean;
  points?: number;
  uploaded?: number;
  reuploadRequested?: number;
  corrections?: number;
}

/**
 * Lists the auditee's open audits that have a checklist: what the auditor will check,
 * how many documents are in, and what came back. Online audits take a document against
 * each point; physical ones are shown so the records can be kept ready. Shows nothing
 * when there is no such audit, and nothing when the list cannot be read.
 */
@Component({
  standalone: true,
  selector: 'app-checklist-audits-notice',
  imports: [RouterModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (audits().length) {
      <section class="checklist-notice" role="status" data-testid="checklist-audits-notice">
        <h3>Audit checklists</h3>
        @if (onlineCount(); as count) {
          <p>
            {{ count === 1 ? 'An online audit asks' : count + ' online audits ask' }}
            for a document against each checklist point. Those are uploaded on the checklist screen; a
            file uploaded anywhere else is not attached to a checklist point.
          </p>
        }
        <ul>
          @for (a of audits(); track a.id) {
            <li>
              <span>
                {{ label(a) }}
                @if (progress(a)) {
                  <small>{{ progress(a) }}</small>
                }
              </span>
              <a [routerLink]="link" [queryParams]="{ auditId: a.id }">{{ action(a) }}</a>
            </li>
          }
        </ul>
      </section>
    }
  `,
  styles: [
    `
      .checklist-notice {
        margin: 0 0 1rem;
        padding: 0.875rem 1rem;
        border: 1px solid #bfdbfe;
        border-left: 4px solid #1d4ed8;
        border-radius: 0.5rem;
        background: #eff6ff;
        color: #1e3a8a;
      }
      h3 {
        margin: 0 0 0.25rem;
        font-size: 1rem;
        font-weight: 600;
      }
      p {
        margin: 0 0 0.5rem;
      }
      ul {
        margin: 0;
        padding: 0;
        list-style: none;
      }
      li {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.25rem 1rem;
        padding: 0.375rem 0;
      }
      small {
        display: block;
      }
      a {
        display: inline-flex;
        align-items: center;
        min-height: 2.75rem;
        font-weight: 600;
        color: #1d4ed8;
        text-decoration: underline;
      }
    `,
  ],
})
export class ChecklistAuditsNoticeComponent implements OnInit {
  /** Where the point-wise upload screen lives in this portal. */
  @Input() link = '/contractor/audit-checklist-documents';
  // Optional so a page that embeds this still renders where no HTTP client is provided.
  private readonly http = inject(HttpClient, { optional: true });
  readonly audits = signal<ChecklistAudit[]>([]);
  /** Every audit of this auditee that has a checklist, open or not. */
  @Output() readonly loaded = new EventEmitter<ChecklistAudit[]>();

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.http
      ?.get<ChecklistAudit[]>(`${environment.apiBaseUrl}/api/v1/auditee/statutory-audit-entry`)
      .subscribe({
        next: (rows) => {
          this.audits.set(openChecklistAudits(rows));
          this.loaded.emit(Array.isArray(rows) ? rows.filter((a) => !!a?.id) : []);
        },
        // The workboard must stay usable when this list cannot be read.
        error: () => this.audits.set([]),
      });
  }

  onlineCount(): number {
    return this.audits().filter((a) => a.mode !== 'PHYSICAL' && !a.submitted).length;
  }

  progress(a: ChecklistAudit): string {
    if (a.corrections)
      return `${a.corrections} correction${a.corrections === 1 ? '' : 's'} waiting for you`;
    if (a.submitted) return 'Submitted by the auditor';
    if (a.mode === 'PHYSICAL') return `${a.points} points · the auditor checks these on site`;
    if (a.mode !== 'ONLINE') return '';
    return `${a.uploaded} of ${a.points} points have a document${
      a.reuploadRequested ? ` · ${a.reuploadRequested} to upload again` : ''
    }`;
  }

  action(a: ChecklistAudit): string {
    return a.mode === 'PHYSICAL' || a.submitted ? 'View checklist' : 'Upload checklist documents';
  }

  label(a: ChecklistAudit): string {
    return [a.auditCode || 'Audit', a.branchName || 'Company-wide', a.periodCode]
      .filter(Boolean)
      .join(' · ');
  }
}

/** Audits still worth pointing at: one that is submitted, closed or cancelled needs nothing more. */
export function openChecklistAudits(rows: unknown): ChecklistAudit[] {
  return (Array.isArray(rows) ? rows : []).filter(
    (a: ChecklistAudit) => !!a?.id && !['SUBMITTED', 'COMPLETED', 'CLOSED', 'CANCELLED'].includes(String(a.status || '')),
  );
}
