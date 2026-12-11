import { ChangeDetectionStrategy, Component, Input, OnInit, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { RouterModule } from '@angular/router';
import { environment } from '../../../environments/environment';

interface ChecklistAudit {
  id: string;
  auditCode?: string | null;
  periodCode?: string | null;
  branchName?: string | null;
  status?: string | null;
}

/**
 * Tells an auditee that an online audit of theirs asks for a document against each
 * checklist point, and links to the screen where those are uploaded. A contractor's
 * "Audit Documents" page is their workboard, which has no place for point-wise uploads,
 * so without this a contractor never learns the checklist exists. Shows nothing when
 * there is no such audit, and nothing when the list cannot be read.
 */
@Component({
  standalone: true,
  selector: 'app-checklist-audits-notice',
  imports: [RouterModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (audits().length) {
      <section class="checklist-notice" role="status" data-testid="checklist-audits-notice">
        <h3>Online audit checklist</h3>
        <p>
          {{ audits().length === 1 ? 'An online audit asks' : audits().length + ' online audits ask' }}
          for a document against each checklist point. Those are uploaded on a separate screen; a
          file uploaded on this page is not attached to a checklist point.
        </p>
        <ul>
          @for (a of audits(); track a.id) {
            <li>
              <span>{{ label(a) }}</span>
              <a [routerLink]="link" [queryParams]="{ auditId: a.id }">Upload checklist documents</a>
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

  ngOnInit(): void {
    this.http
      ?.get<ChecklistAudit[]>(`${environment.apiBaseUrl}/api/v1/auditee/statutory-audit-entry`)
      .subscribe({
        next: (rows) => this.audits.set(openChecklistAudits(rows)),
        // The workboard must stay usable when this list cannot be read.
        error: () => this.audits.set([]),
      });
  }

  label(a: ChecklistAudit): string {
    return [a.auditCode || 'Audit', a.branchName || 'Company-wide', a.periodCode]
      .filter(Boolean)
      .join(' · ');
  }
}

/** Audits still worth pointing at: a closed or cancelled one needs no more documents. */
export function openChecklistAudits(rows: unknown): ChecklistAudit[] {
  return (Array.isArray(rows) ? rows : []).filter(
    (a: ChecklistAudit) => !!a?.id && !['CLOSED', 'CANCELLED'].includes(String(a.status || '')),
  );
}
