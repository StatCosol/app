import {
  Component,
  inject,
  signal,
  OnInit,
  OnDestroy,
  ChangeDetectionStrategy,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { ActivatedRoute } from '@angular/router';
import { Subscription } from 'rxjs';
import { ProtectedFileService } from '../files/services/protected-file.service';

interface Invoice {
  id: string | null;
  revision: string;
  branchId: string;
  contractorId: string;
  branch: string;
  contractor: string;
  month: string;
  divisor: number;
  status: string;
  version: number | null;
  payroll: string | null;
  attendance: string | null;
  gross: number;
  expected: number | null;
  variance: number | null;
  wageVariance: number | null;
  issues: string[];
  canSubmit: boolean;
  canApprove: boolean;
  canReturn: boolean;
  workers: {
    code: string;
    name: string;
    approvedDays: number;
    days: number;
    wage: number;
    charge: number;
    flags: string[];
  }[];
  files: {
    comparison?: string;
    name: string;
    path: string;
    kind: string;
    status: string;
    id: string;
  }[];
  history: {
    action: string;
    role: string;
    at: string;
    details: { subtotal: number; wages: number; reference: string; note: string };
  }[];
}
const endpoint = '/api/v1/invoice-verification';
export function invoiceCsv(client: string, x: Invoice) {
  const rows: unknown[][] = [
    ['Invoice verification', client, x.branch, x.contractor, x.month, x.status],
    [
      'Payroll version',
      x.version,
      x.payroll,
      'Attendance',
      x.attendance,
      'Working days',
      x.divisor,
    ],
    [
      'Reference',
      'Declared before tax',
      'Contract charge',
      'Difference',
      'Declared wages',
      'Gross wages',
      'Wage difference',
    ],
    [
      x.history[0]?.details.reference,
      x.history[0]?.details.subtotal,
      x.expected,
      x.variance,
      x.history[0]?.details.wages,
      x.workers.length ? x.gross : null,
      x.wageVariance,
    ],
    ['Checks', x.issues.length],
    ...x.issues.map((i) => [i]),
    [
      'Worker code',
      'Name',
      'Approved days',
      'Payroll days',
      'Gross wages',
      'Contract charge',
      'Checks',
    ],
    ...x.workers.map((w) => [
      w.code,
      w.name,
      w.approvedDays,
      w.days,
      w.wage,
      w.charge,
      w.flags.join(' / '),
    ]),
    ['Document', 'File', 'Status', 'Comparison'],
    ...x.files.map((f) => [f.kind, f.name, f.status, f.comparison || 'Manual review']),
    ['Decision', 'Role', 'Date', 'Reference', 'Subtotal', 'Wages', 'Remark'],
    ...x.history.map((h) => [
      h.action,
      h.role,
      h.at,
      h.details.reference,
      h.details.subtotal,
      h.details.wages,
      h.details.note,
    ]),
  ];
  return rows
    .map((row) =>
      row
        .map((value) => {
          const raw = String(value ?? '');
          return (
            '"' +
            (typeof value === 'string' && /^\s*[=+@-]/.test(raw) ? "'" : '') +
            raw.replace(/"/g, '""') +
            '"'
          );
        })
        .join(','),
    )
    .join('\r\n');
}
@Component({
  standalone: true,
  selector: 'app-invoice-verification',
  imports: [FormsModule, CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: ` <section class="iv">
    <header>
      <div>
        <small>CONTRACTOR BILLING</small>
        <h1>Invoice verification</h1>
        <p>
          Check attendance, contract charges and wages before tax. Approval here does not release
          payment.
        </p>
      </div>
      <button (click)="refresh()" [disabled]="busy()">Refresh</button>
    </header>
    <fieldset [disabled]="busy()">
      <label
        >Client<select [(ngModel)]="client" (ngModelChange)="load()">
          @for (c of clients(); track c.id) {
            <option [value]="c.id">{{ c.clientName }}</option>
          }
        </select></label
      >
      <label
        >Invoice month<input type="month" [(ngModel)]="month" (ngModelChange)="load()"
      /></label>
      <label
        >Branch<select [(ngModel)]="branch" (ngModelChange)="pick(null)">
          <option value="">All branches</option>
          @for (b of branches(); track b.branchId) {
            <option [value]="b.branchId">{{ b.branch }}</option>
          }
        </select></label
      >
      <label
        >Contractor<input
          type="search"
          placeholder="Search by name"
          [(ngModel)]="search"
          (ngModelChange)="pick(null)"
      /></label>
    </fieldset>
    @if (error()) {
      <p class="warn" role="alert">{{ error() }}</p>
    }
    @if (message()) {
      <p role="status">{{ message() }}</p>
    }
    @if (busy()) {
      <p role="status">Updating invoice checks…</p>
    } @else if (!rows().length && !error()) {
      <p>
        {{
          clients().length
            ? 'No assignments or invoice records for this month.'
            : 'No assigned clients available.'
        }}
      </p>
    } @else if (rows().length) {
      <div class="layout">
        <aside>
          <h2>Monthly queue · {{ filtered().length }}</h2>
          @for (r of filtered(); track r.revision + r.branchId + r.contractorId) {
            <button
              type="button"
              class="invoice-queue-card"
              [class.active]="selected() === r"
              [attr.aria-pressed]="selected() === r"
              (click)="selectInvoice(r)"
            >
              <b>{{ r.contractor }}</b
              ><span>{{ r.branch }}</span
              ><span
                >{{ r.status }} ·
                {{ r.issues.length ? r.issues.length + (r.issues.length === 1 ? ' issue' : ' issues') : 'Checks clear' }}</span
              >
            </button>
          } @empty {
            <p>No matches</p>
          }
        </aside>
        @if (selected(); as x) {
          <article>
            <header>
              <div>
                <small>{{ x.branch }} · {{ x.month }}</small>
                <h2>{{ x.contractor }}</h2>
              </div>
              <button (click)="download(x)">Download CSV</button>
            </header>
            <p>
              <strong>{{ x.status }}</strong> · Attendance batch {{ x.attendance || 'missing' }} · Payroll
              {{ x.version ? 'v' + x.version + ' ' + x.payroll : 'missing' }} ·
              {{ x.divisor }} working days
            </p>
            @if (x.history[0]; as last) {
              <p>Invoice {{ last.details.reference }} · {{ last.details.note }}</p>
            }
            <div class="scroll">
              <table class="amounts">
                <thead>
                  <tr>
                    <th>Amount (₹)</th>
                    <th>Calculated</th>
                    <th>Declared</th>
                    <th>Difference</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Before tax</td>
                    <td>{{ money(x.expected) }}</td>
                    <td>{{ money(x.history[0]?.details?.subtotal) }}</td>
                    <td>{{ money(x.variance) }}</td>
                  </tr>
                  <tr>
                    <td>Gross wages</td>
                    <td>{{ money(x.workers.length ? x.gross : null) }}</td>
                    <td>{{ money(x.history[0]?.details?.wages) }}</td>
                    <td>{{ money(x.wageVariance) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            @if (x.status === 'Changed') {
              <p class="warn">
                Evidence changed. Previous figures are historical. Submit again for review.
              </p>
            }
            @if (x.issues.length) {
              <div class="warn">
                <b>{{ x.issues.length }} {{ x.issues.length === 1 ? 'check needs' : 'checks need' }} attention</b>
                <ul>
                  @for (i of x.issues; track $index) {
                    <li>{{ i }}</li>
                  }
                </ul>
              </div>
            }
            <h3>Monthly evidence</h3>
            <p>
              Compare the uploaded invoice with the declared amounts. File contents require manual
              review.
            </p>
            @for (f of x.files; track f.id) {
              <button class="file" [disabled]="!f.path" (click)="file(f.path, f.name)">
                {{ f.kind }} · {{ f.name }} · {{ f.status }} · {{ f.comparison || 'Manual review' }}
              </button>
            } @empty {
              <p>Waiting for contractor uploads.</p>
            }
            <details>
              <summary>Worker comparison · {{ x.workers.length }}</summary>
              <div class="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Worker</th>
                      <th>Approved days</th>
                      <th>Payroll days</th>
                      <th>Wages ₹</th>
                      <th>Charge ₹</th>
                      <th>Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (w of x.workers; track $index) {
                      <tr>
                        <td>{{ w.name }} · {{ w.code }}</td>
                        <td>{{ w.approvedDays ?? '—' }}</td>
                        <td>{{ w.days }}</td>
                        <td>{{ money(w.wage) }}</td>
                        <td>{{ money(w.charge) }}</td>
                        <td>{{ w.flags.join(', ') || 'Match' }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            </details>
            @if (x.canSubmit || x.canReturn) {
              <form (submit)="$event.preventDefault()">
                @if (x.canSubmit) {
                  <h3>Enter amounts from the invoice</h3>
                  <fieldset>
                    <label
                      >Invoice reference<input name="ref" [(ngModel)]="reference" maxlength="100"
                    /></label>
                    <label
                      >Before tax (₹)<input
                        name="subtotal"
                        type="number"
                        min="0"
                        step=".01"
                        [(ngModel)]="subtotal"
                    /></label>
                    <label
                      >Gross wages (₹)<input
                        name="wages"
                        type="number"
                        min="0"
                        step=".01"
                        [(ngModel)]="wages"
                    /></label>
                  </fieldset>
                }
                <label
                  >Remarks<textarea
                    name="note"
                    [(ngModel)]="note"
                    maxlength="1000"
                    placeholder="Required when requesting a correction"
                  ></textarea>
                </label>
                @if (x.canSubmit) {
                  <button
                    type="button"
                    class="primary"
                    [disabled]="
                      !reference.trim() ||
                      subtotal === null ||
                      wages === null ||
                      subtotal < 0 ||
                      wages < 0
                    "
                    (click)="act(x, 'submit')"
                  >
                    {{ x.history.length ? 'Resubmit' : 'Submit to CRM' }}
                  </button>
                } @else {
                  <button type="button" [disabled]="!note.trim()" (click)="act(x, 'return')">
                    Request correction
                  </button>
                  @if (x.canApprove) {
                    <label class="confirm"
                      ><input type="checkbox" name="checked" [(ngModel)]="checked" /> I checked the
                      invoice and attendance files</label
                    >
                  }
                  <button
                    type="button"
                    class="primary"
                    [disabled]="!x.canApprove || !checked"
                    (click)="act(x, 'approve')"
                  >
                    Approve invoice
                  </button>
                }
              </form>
            }
            <details>
              <summary>Review history · {{ x.history.length }}</summary>
              @for (h of x.history; track $index) {
                <p>
                  {{ h.at | date: 'dd MMM y, HH:mm' : '+0530' }} IST · {{ h.role }} ·
                  {{ h.action.replace('BILL_', '') }} · {{ h.details.reference }} · ₹{{
                    money(h.details.subtotal)
                  }}<br />{{ h.details.note }}
                </p>
              }
            </details>
          </article>
        } @else {
          <p>Select a contractor to review the invoice.</p>
        }
      </div>
    }
  </section>`,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
      }
      .iv {
        color: #142f42;
        padding: clamp(10px, 2vw, 28px);
        font: 15px/1.5 system-ui;
      }
      .iv * {
        box-sizing: border-box;
      }
      h1,
      h2,
      h3,
      p {
        margin: 0 0 10px;
      }
      h1 {
        font-size: 28px;
      }
      h2 {
        font-size: 19px;
      }
      h3 {
        font-size: 16px;
        margin-top: 18px;
      }
      small {
        color: #106853;
        font-weight: 700;
        letter-spacing: 0.06em;
      }
      p,
      span {
        color: #486174;
      }
      header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        flex-wrap: wrap;
        gap: 10px;
      }
      fieldset {
        border: 0;
        margin: 14px 0;
        padding: 0;
        display: grid;
        gap: 12px;
        grid-template-columns: repeat(auto-fit, minmax(min(185px, 100%), 1fr));
        min-width: 0;
      }
      label {
        display: grid;
        gap: 4px;
        min-width: 0;
        font-weight: 600;
      }
      button,
      select,
      input,
      textarea {
        font: inherit;
        border: 1px solid #becec9;
        background: white;
        color: inherit;
        padding: 10px;
        border-radius: 8px;
        min-width: 0;
        max-width: 100%;
      }
      button,
      summary {
        cursor: pointer;
        color: #095f4f;
        font-weight: 600;
      }
      button:hover,
      .active {
        background: #e6f6ee;
        border-color: #207861;
      }
      button:disabled {
        opacity: 0.5;
        cursor: default;
      }
      .layout {
        display: grid;
        grid-template-columns: minmax(220px, 27%) minmax(0, 1fr);
        gap: 18px;
      }
      aside,
      article {
        background: white;
        border: 1px solid #d7e1de;
        border-radius: 14px;
        padding: 16px;
        overflow-wrap: anywhere;
        min-width: 0;
      }
      aside {
        max-height: 75vh;
        overflow: auto;
      }
      aside button,
      .file {
        display: grid;
        width: 100%;
        text-align: left;
        margin-bottom: 8px;
      }
      aside .invoice-queue-card {
        grid-template-columns: minmax(0, 1fr);
        justify-items: start;
        gap: 3px;
        white-space: normal;
        overflow-wrap: anywhere;
        line-height: 1.4;
        color: #142f42;
        background: white;
      }
      aside .invoice-queue-card:hover {
        background: #f3f9f6;
      }
      aside .invoice-queue-card.active {
        background: #e6f6ee;
        color: #095f4f;
        box-shadow: inset 3px 0 #207861;
      }
      span {
        font-size: 13px;
      }
      .scroll {
        overflow: auto;
      }
      table {
        width: 100%;
        font-size: 14px;
        border-collapse: collapse;
      }
      th,
      td {
        padding: 9px;
        text-align: right;
        border-bottom: 1px solid #dde6e3;
        white-space: nowrap;
      }
      th {
        background: #eff5f3;
      }
      th:first-child,
      td:first-child {
        text-align: left;
      }
      .warn {
        background: #fff5df;
        color: #804308;
        border-radius: 8px;
        padding: 12px;
        margin: 12px 0;
        max-height: 210px;
        overflow: auto;
      }
      details,
      form {
        padding: 14px 0;
        border-top: 1px solid #dde6e3;
        margin-top: 12px;
      }
      summary {
        margin-bottom: 8px;
      }
      .primary {
        background: #096755;
        color: white;
      }
      .confirm {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      form button {
        margin: 10px 8px 10px 0;
      }
      @media (min-width: 520px) and (max-width: 840px) {
        .iv > fieldset { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      }
      @media (max-width: 520px) {
        .amounts th, .amounts td { padding: 7px 2px; font-size: 12px; white-space: normal; text-transform: none; letter-spacing: 0; }
        .amounts th:first-child, .amounts td:first-child { width: 20%; }
      }
      @media (max-width: 800px) {
        .layout {
          grid-template-columns: minmax(0, 1fr);
        }
        aside {
          max-height: 260px;
        }
        article,
        aside {
          padding: 10px;
        }
      }
    `,
  ],
})
export class InvoiceVerificationComponent implements OnInit, OnDestroy {
  private http = inject(HttpClient);
  private files = inject(ProtectedFileService);
  private request?: Subscription;
  clients = signal<{ id: string; clientName: string }[]>([]);
  rows = signal<Invoice[]>([]);
  selected = signal<Invoice | null>(null);
  busy = signal(false);
  error = signal('');
  message = signal('');
  month = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' })
    .format(new Date())
    .slice(0, 7);
  client = '';
  branch = '';
  search = '';
  reference = '';
  note = '';
  subtotal: number | null = null;
  wages: number | null = null;
  checked = false;
  private route = inject(ActivatedRoute, { optional: true });
  private requestedBranch = '';
  private pendingReview?: Pick<Invoice, 'id' | 'branchId' | 'contractorId'>;
  ngOnInit() {
    const query = this.route?.snapshot?.queryParamMap;
    const month = query?.get('month');
    if (month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month)) this.month = month;
    this.requestedBranch = query?.get('branchId') || '';
    this.refresh();
  }
  ngOnDestroy() {
    this.request?.unsubscribe();
  }
  refresh() {
    if (this.client) return this.load(this.pendingReview);
    this.busy.set(true);
    this.error.set('');
    this.request = this.http
      .get<{ id: string; clientName: string }[]>('/api/v1/contractor-payroll/versions/clients')
      .subscribe({
        next: (list) => {
          this.clients.set(list);
          this.client = list[0]?.id || '';
          this.load();
        },
        error: () => this.fail(),
      });
  }
  fail() {
    this.busy.set(false);
    this.error.set('Unable to load invoice checks. Refresh to retry.');
  }
  load(keep?: Pick<Invoice, 'id' | 'branchId' | 'contractorId'>) {
    // Retry only the list read after a saved review. A client or month change drops this scope.
    this.pendingReview = keep;
    this.request?.unsubscribe();
    this.error.set('');
    this.rows.set([]);
    this.pick(null);
    if (!keep) {
      this.branch = '';
      this.search = '';
      this.message.set('');
    }
    if (!this.month || !this.client) {
      this.busy.set(false);
      return;
    }
    this.busy.set(true);
    this.request = this.http
      .get<Invoice[]>(endpoint, { params: { periodMonth: this.month, clientId: this.client } })
      .subscribe({
        next: (rows) => {
          this.pendingReview = undefined;
          this.rows.set(rows);
          if (this.requestedBranch) {
            this.branch = this.requestedBranch;
            this.requestedBranch = '';
          }
          this.busy.set(false);
          const visible = this.filtered();
          const next = keep
            ? visible.find(
                (row) =>
                  row.id === keep.id &&
                  row.branchId === keep.branchId &&
                  row.contractorId === keep.contractorId,
              )
            : visible[0];
          this.pick(next ?? null);
          if (keep && !next) {
            this.message.set('Invoice review saved. The reviewed version is no longer in this list.');
          }
        },
        error: () => this.fail(),
      });
  }
  branches() {
    return [...new Map(this.rows().map((x) => [x.branchId, x])).values()];
  }
  filtered() {
    return this.rows().filter(
      (x) =>
        (!this.branch || x.branchId === this.branch) &&
        x.contractor.toLowerCase().includes(this.search.trim().toLowerCase()),
    );
  }
  selectInvoice(x: Invoice) {
    if (x === this.selected()) return;
    this.message.set('');
    this.error.set('');
    this.pick(x);
  }
  pick(x: Invoice | null) {
    this.selected.set(x);
    this.checked = false;
    this.note = '';
    const d = x?.history[0]?.details;
    this.reference = d?.reference || '';
    this.subtotal = d?.subtotal ?? null;
    this.wages = d?.wages ?? null;
  }
  money(n: number | null | undefined) {
    return n == null
      ? '—'
      : Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  act(x: Invoice, action: string) {
    if (this.busy() || this.selected() !== x || !x.id) return;
    this.busy.set(true);
    this.message.set('');
    this.error.set('');
    this.request = this.http
      .post(endpoint + '/' + x.id, {
        action,
        clientId: this.client,
        periodMonth: this.month,
        revision: x.revision,
        note: this.note,
        reference: this.reference,
        subtotal: this.subtotal,
        wages: this.wages,
        checked: this.checked,
      })
      .subscribe({
        next: () => {
          this.message.set('Invoice review saved.');
          this.load({ id: x.id, branchId: x.branchId, contractorId: x.contractorId });
        },
        error: (e) => {
          this.busy.set(false);
          this.error.set(
            e.error?.message || 'Unable to confirm the change. Refresh before retrying.',
          );
        },
      });
  }
  file(path: string, name: string) {
    this.files
      .download(path, name)
      .subscribe({ error: () => this.error.set('File unavailable. Refresh and try again.') });
  }
  download(x: Invoice) {
    const csv = invoiceCsv(this.clients().find((c) => c.id === this.client)?.clientName || '', x);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
    a.download = 'invoice-verification-' + x.month + '-' + (x.id || x.branchId) + '.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
}
