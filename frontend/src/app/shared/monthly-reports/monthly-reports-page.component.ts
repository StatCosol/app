import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription } from 'rxjs';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { ActivatedRoute } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { environment } from '../../../environments/environment';

interface Narrative { whatChanged: string; atRisk: string; nextSteps: string; }
interface ReportListRow {
  id: string; kind: 'CLIENT' | 'CEO'; clientId: string | null; clientName: string | null; period: string;
  status: 'DRAFT' | 'APPROVED' | 'SENT'; narrativeSource: string; complianceScore: number | null;
  scoreChange: number | null; sentAt: string | null; sendStatus: string | null;
}
interface Report extends ReportListRow {
  facts: any; narrative: Narrative; factRows: Array<[string, string]>;
  aiRejected: Array<{ key: string; numbers: string[] }> | null;
  sentTo: string | null; sendError: string | null;
  warnings?: Array<{ key: string; number: string }>;
}

/**
 * Monthly report list + reader, with the review workflow for staff.
 * CRM reviews client reports, CCO reviews the CEO report; clients and the CEO
 * only ever receive approved reports from the API.
 */
@Component({
  selector: 'app-monthly-reports-page',
  standalone: true,
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
  <div class="p-4 space-y-4">
    <header>
      <h1 class="text-xl font-semibold">{{ kind === 'CEO' ? 'CEO monthly report' : 'Monthly compliance reports' }}</h1>
      <p class="text-sm text-gray-600">
        {{ canReview ? 'Drafts are created on the 2nd of each month. Review the text, approve, then send. Nothing is emailed before approval.'
                     : 'Approved monthly reports, newest first.' }}
      </p>
    </header>
    @if (message()) { <p role="status" class="text-sm border rounded p-2 bg-amber-50">{{ message() }}</p> }

    <div class="grid gap-4 lg:grid-cols-3">
      <section class="bg-white border rounded-xl p-3 lg:col-span-1" aria-label="Report history">
        @if (loading()) { <p class="text-sm text-gray-500">Loading…</p> }
        @else if (!rows().length) { <p class="text-sm text-gray-500">No reports yet.</p> }
        <ul class="divide-y max-h-[70vh] overflow-auto">
          @for (r of rows(); track r.id) {
            <li>
              <button type="button" class="w-full text-left py-2 px-1 hover:bg-gray-50" [disabled]="busy()" [class.bg-teal-50]="r.id === selectedId()" (click)="open(r.id)">
                <div class="flex justify-between gap-2 text-sm font-medium">
                  <span>{{ r.kind === 'CEO' ? 'CEO report' : (r.clientName || 'Client') }}</span>
                  <span class="text-xs rounded px-2 py-0.5" [class]="badge(r.status)">{{ r.status }}</span>
                </div>
                <div class="text-xs text-gray-600">{{ r.period }} · Score {{ r.complianceScore ?? '—' }}{{ r.complianceScore === null ? '' : '%' }}</div>
              </button>
            </li>
          }
        </ul>
      </section>

      <section class="bg-white border rounded-xl p-4 lg:col-span-2 space-y-4" aria-label="Report">
        @if (current(); as rep) {
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 class="font-semibold">{{ rep.kind === 'CEO' ? 'StatCo portfolio' : rep.facts.clientName }} · {{ rep.facts.periodLabel }}</h2>
              <p class="text-xs text-gray-500">
                {{ rep.status }} · text: {{ rep.narrativeSource === 'AI' ? 'AI-written, numbers verified' : rep.narrativeSource === 'EDITED' ? 'edited by reviewer' : 'standard template' }}
                @if (rep.sentTo && rep.status === 'SENT') { · sent to {{ rep.sentTo }} }
              </p>
            </div>
            <div class="flex flex-wrap gap-2">
              <button type="button" class="border rounded px-3 py-1 text-sm" [disabled]="busy()" (click)="downloadPdf(rep)">Download PDF</button>
              @if (canReview) {
                @if (rep.status !== 'SENT') { <button type="button" class="border rounded px-3 py-1 text-sm" [disabled]="busy()" (click)="act(rep, 'regenerate')">Regenerate</button> }
                @if (rep.status === 'DRAFT') { <button type="button" class="rounded px-3 py-1 text-sm bg-teal-700 text-white" [disabled]="busy()" (click)="act(rep, 'approve')">Approve</button> }
                @if (rep.status === 'APPROVED') { <button type="button" class="rounded px-3 py-1 text-sm bg-teal-700 text-white" [disabled]="busy()" (click)="act(rep, 'send')">{{ rep.kind === 'CEO' ? 'Send to CEO' : 'Send to client contacts' }}</button> }
              }
            </div>
          </div>
          @if (canReview && rep.sendError) { <p class="text-sm text-red-700">Last send: {{ rep.sendError }}</p> }
          @if (canReview && rep.aiRejected?.length) {
            <p class="text-xs text-amber-800 bg-amber-50 border rounded p-2">Some AI text used numbers that are not in the facts and was replaced by the standard wording ({{ rejectedLabel(rep) }}).</p>
          }

          @for (p of paragraphs; track p.key) {
            <div>
              <h3 class="text-sm font-semibold text-teal-900">{{ p.title }}</h3>
              @if (canReview && rep.status === 'DRAFT') {
                <textarea class="w-full border rounded p-2 text-sm" rows="4" maxlength="1500" [attr.aria-label]="p.title" [(ngModel)]="draft[p.key]"></textarea>
              } @else { <p class="text-sm whitespace-pre-line">{{ rep.narrative[p.key] }}</p> }
            </div>
          }
          @if (canReview && rep.status === 'DRAFT') {
            <button type="button" class="border rounded px-3 py-1 text-sm" [disabled]="busy()" (click)="saveText(rep)">Save text</button>
            @if (rep.warnings?.length) { <p class="text-xs text-amber-800">Check these numbers — they are not in the facts table: {{ warningLabel(rep) }}</p> }
          }

          <div class="grid gap-4 md:grid-cols-2">
            <div>
              <h3 class="text-sm font-semibold mb-1">Key facts</h3>
              <table class="w-full text-sm"><tbody>
                @for (f of rep.factRows; track f[0]) { <tr class="border-b"><td class="py-1 pr-2 text-gray-600">{{ f[0] }}</td><td class="py-1 font-medium">{{ f[1] }}</td></tr> }
              </tbody></table>
            </div>
            <div>
              <h3 class="text-sm font-semibold mb-1">Compliance score, last six months</h3>
              <div class="flex items-end gap-2 h-40 border-b" role="img" [attr.aria-label]="trendLabel(rep)">
                @for (t of rep.facts.trend; track t.period) {
                  <div class="flex-1 flex flex-col items-center justify-end h-full">
                    <span class="text-xs">{{ t.score === null ? '—' : t.score + '%' }}</span>
                    <div class="w-full rounded-t bg-teal-600" [style.height.%]="t.score ?? 0"></div>
                  </div>
                }
              </div>
              <div class="flex gap-2">@for (t of rep.facts.trend; track t.period) { <span class="flex-1 text-center text-xs text-gray-500">{{ t.period.slice(5) }}</span> }</div>
            </div>
          </div>

          @if (rep.kind === 'CLIENT') {
            @if (rep.facts.byBranch.length) {
              <div>
                <h3 class="text-sm font-semibold mb-1">Items by branch</h3>
                @for (b of rep.facts.byBranch; track b.branchName) {
                  <div class="mb-2">
                    <div class="flex justify-between text-xs"><span>{{ b.branchName }}</span><span>{{ b.onTime }} on time · {{ b.late }} late · {{ b.missed }} missed</span></div>
                    <div class="flex h-3 rounded overflow-hidden bg-gray-100" role="img" [attr.aria-label]="b.branchName + ': ' + b.onTime + ' on time, ' + b.late + ' late, ' + b.missed + ' missed'">
                      <div class="bg-teal-600" [style.width.%]="share(b.onTime, b.total)"></div>
                      <div class="bg-amber-500" [style.width.%]="share(b.late, b.total)"></div>
                      <div class="bg-red-600" [style.width.%]="share(b.missed, b.total)"></div>
                    </div>
                  </div>
                }
              </div>
            }
            @if (rep.facts.audits.keyFindings.length) {
              <div><h3 class="text-sm font-semibold mb-1">Key audit findings</h3>
                <ul class="text-sm list-disc pl-5">@for (k of rep.facts.audits.keyFindings; track $index) { <li><b>{{ k.risk }}</b> · {{ k.branchName }} — {{ k.observation }}</li> }</ul></div>
            }
            @if (rep.facts.expiries.items.length) {
              <div><h3 class="text-sm font-semibold mb-1">Upcoming expiries</h3>
                <ul class="text-sm list-disc pl-5">@for (e of rep.facts.expiries.items; track $index) { <li>{{ e.expiryDate }} · {{ e.branchName }} — {{ e.type }}</li> }</ul></div>
            }
          } @else {
            <div class="grid gap-4 md:grid-cols-2">
              <div><h3 class="text-sm font-semibold mb-1">Top clients</h3>
                <ol class="text-sm list-decimal pl-5">@for (c of rep.facts.topClients; track c.clientId) { <li>{{ c.clientName }} — {{ c.score }}% ({{ c.missed }} missed)</li> }</ol></div>
              <div><h3 class="text-sm font-semibold mb-1">Clients needing attention</h3>
                @if (!rep.facts.bottomClients.length) { <p class="text-sm text-gray-500">None beyond the list on the left.</p> }
                <ol class="text-sm list-decimal pl-5">@for (c of rep.facts.bottomClients; track c.clientId) { <li>{{ c.clientName }} — {{ c.score }}% ({{ c.missed }} missed)</li> }</ol></div>
            </div>
            <div><h3 class="text-sm font-semibold mb-1">CRM performance</h3>
              <table class="w-full text-sm"><thead><tr class="text-left border-b"><th>CRM</th><th>Clients</th><th>Score</th><th>Missed</th><th>Open corrections</th><th>Helpdesk SLA</th></tr></thead><tbody>
                @for (c of rep.facts.crmPerformance; track c.crmName) { <tr class="border-b"><td>{{ c.crmName }}</td><td>{{ c.clients }}</td><td>{{ c.score === null ? '—' : c.score + '%' }}</td><td>{{ c.missed }}</td><td>{{ c.openCorrections }}</td><td>{{ c.helpdeskSlaPercent === null ? '—' : c.helpdeskSlaPercent + '%' }}</td></tr> }
              </tbody></table></div>
          }
          @for (s of rep.facts.sections; track s.key) {
            <div><h3 class="text-sm font-semibold mb-1">{{ s.title }}</h3>
              <ul class="text-sm">@for (r of s.rows; track r.label) { <li>{{ r.label }}: <b>{{ r.value }}</b></li> }</ul></div>
          }
        } @else if (selectedId()) {
          <p role="status" class="text-sm text-gray-500">Loading selected report...</p>
        } @else { <p class="text-sm text-gray-500">Select a report to read it.</p> }
      </section>
    </div>
  </div>`,
})
export class MonthlyReportsPageComponent implements OnInit {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  private detailRequest?: Subscription;
  private pdfRequest?: Subscription;
  readonly selectedId = signal<string | null>(null);

  kind: 'CLIENT' | 'CEO' = 'CLIENT';
  rows = signal<ReportListRow[]>([]);
  current = signal<Report | null>(null);
  loading = signal(true);
  busy = signal(false);
  message = signal('');
  draft: Narrative = { whatChanged: '', atRisk: '', nextSteps: '' };
  readonly paragraphs: Array<{ key: keyof Narrative; title: string }> = [
    { key: 'whatChanged', title: 'What changed' },
    { key: 'atRisk', title: "What's at risk" },
    { key: 'nextSteps', title: 'What to do next' },
  ];
  private role = computed(() => this.auth.getUser()?.roleCode || '');

  get canReview(): boolean {
    const r = this.role();
    return r === 'ADMIN' || (this.kind === 'CLIENT' ? r === 'CRM' : r === 'CCO');
  }
  private get base(): string {
    const root = `${environment.apiBaseUrl || ''}/api/v1`;
    return this.role() === 'CLIENT' ? `${root}/client/monthly-reports` : `${root}/monthly-reports`;
  }

  ngOnInit() {
    this.kind = this.route.snapshot.data['kind'] === 'CEO' ? 'CEO' : 'CLIENT';
    this.load();
  }

  load(openId?: string) {
    this.loading.set(true);
    const url = this.role() === 'CLIENT' ? this.base : `${this.base}?kind=${this.kind}`;
    this.http.get<ReportListRow[]>(url).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (rows) => {
        this.rows.set(rows); this.loading.set(false);
        const id = openId || rows[0]?.id;
        if (id) this.open(id);
      },
      error: () => { this.loading.set(false); this.message.set('Reports could not be loaded. Refresh to try again.'); },
    });
  }

  open(id: string) {
    if (this.busy() || this.selectedId() === id) return;
    this.detailRequest?.unsubscribe();
    this.pdfRequest?.unsubscribe();
    this.selectedId.set(id);
    this.current.set(null);
    this.message.set('');
    const unavailable = () => {
      this.selectedId.set(null);
      this.message.set('This report could not be opened.');
    };
    this.detailRequest = this.http.get<Report>(`${this.base}/${id}`)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: rep => rep.id === id ? this.show(rep) : unavailable(),
        error: unavailable,
      });
  }

  private show(rep: Report) {
    this.current.set(rep);
    this.draft = { ...rep.narrative };
  }

  saveText(rep: Report) {
    if (this.busy() || this.current()?.id !== rep.id) return;
    this.busy.set(true); this.message.set('');
    this.http.patch<Report>(`${this.base}/${rep.id}/text`, { ...this.draft }).subscribe({
      next: (r) => { this.busy.set(false); this.show(r); this.message.set('Text saved.'); this.refreshRow(r); },
      error: (e) => this.fail(e, 'Text could not be saved.'),
    });
  }

  act(rep: Report, action: 'approve' | 'send' | 'regenerate') {
    if (this.busy() || this.current()?.id !== rep.id) return;
    const confirmText = action === 'send' ? 'Email this approved report now?' : action === 'regenerate' ? 'Recalculate the facts and rewrite the text? Your edits will be replaced.' : '';
    if (confirmText && !confirm(confirmText)) return;
    this.busy.set(true); this.message.set('');
    this.http.post<Report>(`${this.base}/${rep.id}/${action}`, {}).subscribe({
      next: (r) => {
        this.busy.set(false); this.show(r); this.refreshRow(r);
        this.message.set(action === 'send'
          ? (r.status === 'SENT' ? 'Report sent.' : (r.sendError || 'Report was not sent.'))
          : action === 'approve' ? 'Approved. It is now visible to the recipient; use Send to email it.' : 'Draft regenerated.');
      },
      error: (e) => this.fail(e, 'Action could not be completed.'),
    });
  }

  downloadPdf(rep: Report) {
    if (this.busy() || this.current()?.id !== rep.id) return;
    this.pdfRequest?.unsubscribe();
    this.pdfRequest = this.http.get(`${this.base}/${rep.id}/pdf`, { responseType: 'blob' })
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `monthly-report-${rep.period}.pdf`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      },
      error: () => this.message.set('The PDF could not be downloaded.'),
    });
  }

  private refreshRow(r: Report) {
    this.rows.update((rows) => rows.map((x) => (x.id === r.id ? { ...x, status: r.status, narrativeSource: r.narrativeSource, complianceScore: r.facts.complianceScore } : x)));
  }
  private fail(e: any, fallback: string) {
    this.busy.set(false);
    const m = e?.error?.message;
    this.message.set(Array.isArray(m) ? m.join(', ') : m || fallback);
  }
  share(part: number, total: number) { return total ? (part * 100) / total : 0; }
  badge(s: string) { return s === 'SENT' ? 'bg-teal-100 text-teal-900' : s === 'APPROVED' ? 'bg-blue-100 text-blue-900' : 'bg-amber-100 text-amber-900'; }
  rejectedLabel(rep: Report) { return (rep.aiRejected || []).map((r) => r.numbers.join(', ')).join('; '); }
  warningLabel(rep: Report) { return (rep.warnings || []).map((w) => w.number).join(', '); }
  trendLabel(rep: Report) { return (rep.facts.trend as Array<{ period: string; score: number | null }>).map((t) => `${t.period}: ${t.score ?? 'no data'}`).join(', '); }
}
