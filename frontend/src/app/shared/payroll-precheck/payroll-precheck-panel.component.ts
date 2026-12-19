import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  Input,
  OnChanges,
  OnDestroy,
  computed,
  inject,
  signal,
  WritableSignal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { AuthService } from '../../core/auth.service';
import { IconComponent } from '../ui/icon/icon.component';

export type PrecheckKind = 'EMPLOYEE_RUN' | 'CONTRACTOR_VERSION';
type Severity = 'HIGH' | 'MEDIUM' | 'LOW';

export interface PrecheckFinding {
  id: string;
  ruleCode: string;
  severity: Severity;
  source: 'RULE' | 'AI';
  employeeCode: string | null;
  employeeName: string | null;
  message: string;
  explanation?: string | null;
  acknowledged: boolean;
  acknowledgedByName: string | null;
  acknowledgedAt: string | null;
  ackReason: string | null;
}

export interface PrecheckReport {
  clientId: string;
  settings: Record<string, number | string | boolean>;
  checkedAt: string | null;
  trigger: string | null;
  aiStatus: string | null;
  aiMessage: string | null;
  summary: {
    HIGH: number;
    MEDIUM: number;
    LOW: number;
    total: number;
    acknowledgedHigh: number;
    blockingHigh: number;
    employeesChecked: number;
  };
  releasable: boolean;
  findings: PrecheckFinding[];
}

/** Who may re-run / acknowledge (mirrors the backend @Roles). */
const ACTOR_ROLES: Record<PrecheckKind, string[]> = {
  EMPLOYEE_RUN: ['PAYROLL', 'ADMIN', 'CCO'],
  CONTRACTOR_VERSION: ['CRM', 'AUDITOR', 'ADMIN', 'CCO'],
};

export function precheckBase(kind: PrecheckKind, runId: string): string {
  return kind === 'EMPLOYEE_RUN'
    ? `/api/v1/payroll/runs/${runId}/precheck`
    : `/api/v1/contractor-payroll/versions/${runId}/precheck`;
}

export function releaseBlockers(findings: Pick<PrecheckFinding, 'severity' | 'acknowledged' | 'ruleCode'>[]) {
  const counts = new Map<string, number>();
  for (const f of findings) {
    if (f.severity !== 'HIGH' || f.acknowledged) continue;
    counts.set(f.ruleCode, (counts.get(f.ruleCode) ?? 0) + 1);
  }
  return Array.from(counts, ([code, count]) => ({code, count})).sort((a,b) => b.count - a.count);
}

@Component({
  selector: 'app-payroll-precheck-panel',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="precheck" aria-label="Pre-release check">
      <header class="pc-head">
        <div>
          <h4>Pre-release check</h4>
          <p class="pc-sub">
            @if (report()?.checkedAt) {
              Last checked {{ report()!.checkedAt | date: 'd MMM y, h:mm a' }}
              · {{ report()!.summary.employeesChecked }} employees
              @if (report()!.aiStatus === 'OFF') { · AI off (rules only) }
              @if (report()!.aiStatus === 'ERROR') { · AI check failed (rules ran) }
            } @else {
              Not checked yet. It runs automatically when payroll is computed and again before
              approval.
            }
          </p>
        </div>
        <div class="pc-actions">
          @if (canAct()) {
            <button type="button" class="standard-action" (click)="rerun()" [disabled]="busy() || previewing()"
              title="Re-run check" aria-label="Re-run check">
              <ui-icon name="refresh" [size]="18" /> <span>Re-run check</span>
            </button>
          }
          @if (isAdmin() && report()?.clientId) {
            <button type="button" class="standard-action" [disabled]="busy() || previewing()" (click)="toggleSettings()" [attr.aria-expanded]="settingsOpen()"
              title="Thresholds for this client" aria-label="Thresholds for this client">
              <ui-icon name="cog" [size]="18" /> <span>Thresholds</span>
            </button>
          }
          <button type="button" class="standard-action" (click)="exportXlsx()"
            [disabled]="busy() || previewing() || !report()?.checkedAt" title="Export to Excel" aria-label="Export to Excel">
            <ui-icon name="download" [size]="18" /> <span>Export</span>
          </button>
        </div>
      </header>

      @if (settingsOpen()) {
        <form class="pc-settings" (ngSubmit)="saveSettings()" aria-label="Pre-release check thresholds">
          @for (f of settingFields; track f.key) {
            <label>{{ f.label }}
              @if (f.type === 'number') {
                <input type="number" min="0" step="any" [name]="f.key" [(ngModel)]="draft[f.key]" />
              } @else if (f.type === 'bool') {
                <input type="checkbox" [name]="f.key" [(ngModel)]="draft[f.key]" />
              } @else {
                <select [name]="f.key" [(ngModel)]="draft[f.key]">
                  @for (o of f.options; track o) { <option [value]="o">{{ o }}</option> }
                </select>
              }
            </label>
          }
          <div class="ack-btns"><button type="submit" [disabled]="busy()">Save thresholds</button>
            <button type="button" class="link" (click)="settingsOpen.set(false)">Close</button></div>
        </form>
      }

      @if (error()) {
        <p class="pc-error" role="alert">{{ error() }}
          <button type="button" class="link" [disabled]="busy()" (click)="load()">Refresh report</button>
        </p>
      }

      @if (report(); as r) {
        <div class="pc-counts" role="group" aria-label="Findings by severity">
          <button type="button" class="chip" [class.active]="filter() === 'ALL'" (click)="changeFilter(filter, 'ALL')" [disabled]="busy() || previewing()">
            All {{ r.summary.total }}
          </button>
          <button type="button" class="chip high" [class.active]="filter() === 'HIGH'" (click)="changeFilter(filter, 'HIGH')" [disabled]="busy() || previewing()">
            High {{ r.summary.HIGH }}
          </button>
          <button type="button" class="chip medium" [class.active]="filter() === 'MEDIUM'" (click)="changeFilter(filter, 'MEDIUM')" [disabled]="busy() || previewing()">
            Medium {{ r.summary.MEDIUM }}
          </button>
          <button type="button" class="chip low" [class.active]="filter() === 'LOW'" (click)="changeFilter(filter, 'LOW')" [disabled]="busy() || previewing()">
            Low {{ r.summary.LOW }}
          </button>
          @if (r.checkedAt) {
            <span class="gate" [class.blocked]="r.summary.blockingHigh > 0" role="status">
              @if (r.summary.blockingHigh > 0) {
                {{ r.summary.blockingHigh }} HIGH finding(s) block release
              } @else {
                Clear to release{{ r.summary.acknowledgedHigh ? ' (' + r.summary.acknowledgedHigh + ' acknowledged)' : '' }}
              }
            </span>
          }
        </div>

        @if (r.summary.blockingHigh > 0) {
          <div class="pc-blockers">
            <strong>Blocking release</strong>
            @for (reason of blockers(); track reason.code) {
              @if (employeePanel()) {
                <button type="button" class="link" [disabled]="busy() || previewing()" (click)="resetFilters(reason.code)">
                  {{ ruleLabel(reason.code) }} ({{ reason.count }})
                </button>
              } @else {
                <span>{{ ruleLabel(reason.code) }} ({{ reason.count }})</span>
              }
            }
            <span>Medium and low findings are advisory.</span>
          </div>
        }
        @if (employeePanel() && r.findings.length) {
          @if (!previewing()) {
            <div class="pc-filters" aria-label="Filter payroll findings" role="group">
              <label>Finding type
                <select [ngModel]="rule()" (ngModelChange)="changeFilter(rule, $event)">
                  <option value="">All findings</option>
                  @for (code of rules(); track code) {
                    <option [value]="code">{{ ruleLabel(code) }}</option>
                  }
                </select>
              </label>
              <label>Status
                <select [ngModel]="status()" (ngModelChange)="changeFilter(status, $event)">
                  <option value="">All statuses</option>
                  <option value="OPEN">Open</option>
                  <option value="ACK">Acknowledged</option>
                </select>
              </label>
              <label>Employee
                <input type="search" placeholder="Code or name" [ngModel]="search()"
                  (ngModelChange)="changeFilter(search, $event)" />
              </label>
              <button type="button" class="link" (click)="resetFilters()">Clear filters</button>
            </div>
            <div class="pc-selection">
              <span role="status">{{ visible().length }} of {{ r.findings.length }} findings</span>
              @if (canAct() && openRows().length) {
                <label>
                  <input type="checkbox" [checked]="allSelected()" [indeterminate]="selected().size > 0 && !allSelected()"
                    [disabled]="busy() || openRows().length > 500" (change)="toggleAll()" />
                  Select all open ({{ openRows().length }})
                </label>
                @if (openRows().length > 500) { <span>Filter to 500 or fewer to select all.</span> }
                <button type="button" class="pc-primary" [disabled]="busy() || !selected().size"
                  (click)="previewing.set(true); ackOpen.set(null); settingsOpen.set(false)">Bulk remarks ({{ selected().size }})</button>
              }
            </div>
          }
          @if (previewing() && selectedRows().length) {
            <div class="pc-preview" aria-label="Bulk remarks preview" role="group">
              <strong>Review {{ selectedRows().length }} selected findings</strong>
              <p>Only the rows shown below will be acknowledged. This will clear
                <strong>{{ selectedHigh() }} of {{ r.summary.blockingHigh }} release blockers</strong>.
                Payroll amounts stay unchanged. Payroll will not be released.</p>
              <label>Common remark
                <textarea rows="2" minlength="10" maxlength="1000" #commonRemark [value]="remark()"
                  (input)="remark.set(commonRemark.value)" [disabled]="busy()"
                  placeholder="Explain why these findings are acceptable (10–1,000 characters)"></textarea>
              </label>
              <div class="ack-btns">
                <button type="button" class="pc-primary" [disabled]="busy() || !validRemark()"
                  (click)="saveSelected()">Confirm acknowledgement ({{ selectedRows().length }})</button>
                <button type="button" class="link" [disabled]="busy()" (click)="previewing.set(false)">Back to selection</button>
              </div>
            </div>
          }
        }
        @if (notice()) { <p class="acked" role="status">{{ notice() }}</p> }
        @if (visible().length) {
          <div class="pc-table-wrap">
            <table class="pc-table" [class.employee-findings]="employeePanel()">
              <thead>
                <tr>
                  @if (employeePanel() && canAct() && !previewing()) { <th scope="col">Select</th> }
                  <th scope="col">Severity</th>
                  <th scope="col">Employee</th>
                  <th scope="col">Finding</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                @for (f of (previewing() ? selectedRows() : visible()); track f.id) {
                  <tr>
                    @if (employeePanel() && canAct() && !previewing()) {
                      <td class="pc-select">
                        @if (!f.acknowledged) {
                          <input type="checkbox" [checked]="selected().has(f.id)"
                            [disabled]="busy() || (!selected().has(f.id) && selected().size >= 500)"
                            [attr.aria-label]="'Select ' + (f.employeeCode || 'whole run') + ' ' + ruleLabel(f.ruleCode)"
                            (change)="toggleRow(f.id)" />
                        }
                      </td>
                    }
                    <td class="pc-severity"><span class="sev" [class]="'sev ' + f.severity.toLowerCase()">{{ f.severity }}</span>
                      @if (f.source === 'AI') { <span class="ai-tag">AI</span> }
                    </td>
                    <td class="pc-employee">
                      @if (f.employeeCode) {
                        <strong>{{ f.employeeCode }}</strong><br />{{ f.employeeName }}
                      } @else { Whole run }
                    </td>
                    <td class="pc-finding">
                      <div class="rule">{{ ruleLabel(f.ruleCode) }}</div>
                      <div>{{ f.message }}</div>
                      @if (f.explanation) { <div class="expl">{{ f.explanation }}</div> }
                    </td>
                    <td class="status">
                      @if (f.acknowledged) {
                        <span class="acked">Acknowledged</span>
                        <div class="ack-meta">
                          {{ f.acknowledgedByName }} · {{ f.acknowledgedAt | date: 'd MMM, h:mm a' }}
                        </div>
                        <div class="ack-reason">“{{ f.ackReason }}”</div>
                      } @else if (previewing()) {
                        <span class="open">Selected</span>
                      } @else if (canAct()) {
                        @if (ackOpen() === f.id) {
                          <label class="sr-only" [for]="'ack-' + f.id">Reason for acknowledging</label>
                          <textarea [id]="'ack-' + f.id" rows="2" maxlength="1000"
                            [(ngModel)]="reasons[f.id]"
                            placeholder="Why is this acceptable? (min 10 characters)"></textarea>
                          <div class="ack-btns">
                            <button type="button" (click)="acknowledge(f)"
                              [disabled]="busy() || (reasons[f.id] || '').trim().length < 10">Acknowledge</button>
                            <button type="button" class="link" (click)="ackOpen.set(null)">Cancel</button>
                          </div>
                        } @else {
                          <button type="button" class="link" [disabled]="busy()" (click)="ackOpen.set(f.id)">Acknowledge…</button>
                        }
                      } @else {
                        <span class="open">Open</span>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        } @else if (r.checkedAt) {
          <p class="pc-empty">{{ r.findings.length ? 'No findings match these filters.' : 'No findings.' }}</p>
        }
      }
    </section>
  `,
  styles: [
    `
      .precheck { border: 1px solid var(--border-color, #d6dbe3); border-radius: 10px; padding: 14px 16px; margin: 12px 0; background: var(--surface, #fff); }
      .pc-head { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; align-items: flex-start; }
      h4 { margin: 0; font-size: 15px; }
      .pc-sub { margin: 2px 0 0; font-size: 12.5px; color: var(--text-muted, #4b5563); }
      .pc-actions { display: flex; gap: 8px; flex-wrap: wrap; }
      .pc-error { color: #b42318; font-size: 13px; }
      .pc-counts { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin: 10px 0; }
      .chip { border: 1px solid #c3c9d2; background: transparent; border-radius: 999px; padding: 3px 10px; font-size: 12.5px; cursor: pointer; color: inherit; }
      .chip.active { background: #1f2937; color: #fff; border-color: #1f2937; }
      .chip.high { border-color: #d92d20; } .chip.medium { border-color: #b54708; } .chip.low { border-color: #667085; }
      .gate { margin-left: auto; font-size: 12.5px; font-weight: 600; color: #067647; }
      .pc-blockers { display: flex; flex-wrap: wrap; gap: 6px 16px; padding: 10px; margin: 0 0 10px; background: #fff7ed; color: #7c2d12; font-size: 13px; }
      .gate.blocked { color: #b42318; }
      .pc-table-wrap { overflow-x: auto; max-height: 460px; }
      .pc-table { width: 100%; border-collapse: collapse; font-size: 13px; }
      .pc-table th, .pc-table td { text-align: left; padding: 7px 8px; border-bottom: 1px solid #e4e7ec; vertical-align: top; }
      .pc-table th { position: sticky; top: 0; background: var(--surface, #fff); font-size: 12px; }
      .sev { display: inline-block; font-size: 11px; font-weight: 700; padding: 1px 7px; border-radius: 6px; }
      .sev.high { background: #fee4e2; color: #912018; } .sev.medium { background: #fef0c7; color: #93370d; } .sev.low { background: #f2f4f7; color: #344054; }
      .ai-tag { font-size: 10.5px; margin-left: 4px; color: #5925dc; font-weight: 700; }
      .rule { font-size: 11.5px; color: #475467; font-weight: 600; }
      .expl { margin-top: 3px; font-size: 12px; color: #475467; }
      .status { min-width: 190px; }
      .status textarea { width: 100%; font: inherit; font-size: 12.5px; }
      .ack-btns { display: flex; gap: 6px; margin-top: 4px; }
      .link { background: none; border: none; color: #175cd3; cursor: pointer; padding: 0; text-decoration: underline; font: inherit; }
      .acked { color: #067647; font-weight: 600; } .open { color: #475467; }
      .ack-meta, .ack-reason { font-size: 11.5px; color: #475467; }
      .pc-settings { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 8px 14px; margin: 10px 0; font-size: 12.5px; }
      .pc-settings label { display: flex; flex-direction: column; gap: 3px; }
      .pc-settings input[type='checkbox'] { align-self: flex-start; }
      .pc-filters, .pc-selection { display: flex; flex-wrap: wrap; gap: 10px 16px; font-size: 13px; margin: 12px 0; align-items: center; }
      .pc-filters { align-items: end; }
      .pc-filters label { display: grid; gap: 4px; flex: 1 1 155px; min-width: 0; }
      .pc-filters label:first-child { flex-grow: 2; }
      .pc-filters select, .pc-filters input, .pc-preview textarea { width: 100%; min-width: 0; box-sizing: border-box; padding: 8px; color: inherit; background: var(--surface, #fff); border: 1px solid #94a3b8; border-radius: 6px; font: inherit; }
      .pc-selection label { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
      .pc-preview { border: 1px solid #5b9d8e; border-radius: 8px; font-size: 13px; padding: 12px; margin-bottom: 10px; }
      .pc-preview p { margin: 6px 0 10px; }
      .pc-preview textarea { display: block; margin: 5px 0; }
      .pc-preview .ack-btns { gap: 16px; flex-wrap: wrap; }
      .precheck button.pc-primary { background: #106355; border: 0; border-radius: 7px; color: white; padding: 9px 14px; cursor: pointer; }
      .precheck button.pc-primary:disabled { opacity: .55; cursor: default; }
      .pc-selection .pc-primary { margin-left: auto; }
      .precheck input[type=checkbox] { width: 17px; height: 17px; accent-color: #106355; }
      .pc-blockers button.link { text-decoration: underline; color: #7c2d12; }
      @media (max-width: 600px) { .pc-selection .pc-primary { width: 100%; } .pc-filters label:first-child { flex-basis: 100%; } }
      @media (max-width: 720px) {
        .employee-findings, .employee-findings tbody { display: block; }
        .employee-findings thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
        .employee-findings tr { display: grid; grid-template-columns: auto 1fr auto; align-items: start; padding: 10px 0; border-bottom: 1px solid #cbd5e1; }
        .employee-findings tr td { min-width: 0; border: 0; padding: 4px; overflow-wrap: anywhere; }
        .employee-findings .pc-select { grid-area: 1 / 1; }
        .employee-findings .pc-employee { grid-area: 1 / 2; }
        .employee-findings .pc-severity { grid-area: 1 / 3; }
        .employee-findings .pc-finding, .employee-findings .status { grid-column: 1 / -1; }
      }
      .pc-empty { font-size: 13px; color: #475467; }
      .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
      :host-context([data-theme="dark"]) {
        .precheck { background: transparent; }
        .pc-sub, .rule, .expl, .ack-meta, .ack-reason, .pc-empty, .open { color: #cbd5e1; }
        .pc-table th { background: #111827; }
        .link { color: #84caff; }
      }
    `,
  ],
})
export class PayrollPrecheckPanelComponent implements OnChanges, OnDestroy {
  @Input({ required: true }) kind!: PrecheckKind;
  @Input({ required: true }) runId!: string;

  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private sub?: Subscription;

  readonly report = signal<PrecheckReport | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly filter = signal<'ALL' | Severity>('ALL');
  readonly ackOpen = signal<string | null>(null);
  reasons: Record<string, string> = {};
  readonly settingsOpen = signal(false);
  draft: Record<string, any> = {};
  readonly settingFields: { key: string; label: string; type: 'number' | 'bool' | 'select'; options?: string[] }[] = [
    { key: 'momEmployeePct', label: 'Employee month-on-month change limit (%)', type: 'number' },
    { key: 'momTotalPct', label: 'Run total month-on-month change limit (%)', type: 'number' },
    { key: 'pfWageCeiling', label: 'PF wage ceiling (₹)', type: 'number' },
    { key: 'esiWageCeiling', label: 'ESI wage ceiling (₹)', type: 'number' },
    { key: 'esiExemptDailyWage', label: 'ESI exempt average daily wage (₹)', type: 'number' },
    { key: 'amountTolerance', label: 'Amount tolerance (₹)', type: 'number' },
    { key: 'daysTolerance', label: 'Paid-days tolerance', type: 'number' },
    { key: 'otHoursTolerance', label: 'OT hours tolerance', type: 'number' },
    { key: 'minWageBasis', label: 'Minimum wage compared with', type: 'select', options: ['GROSS', 'BASIC_DA'] },
    { key: 'missingBankSeverity', label: 'Missing bank account severity', type: 'select', options: ['HIGH', 'MEDIUM', 'LOW'] },
    { key: 'aiEnabled', label: 'Add AI outliers when AI is configured', type: 'bool' },
  ];

  readonly isAdmin = computed(() => String(this.auth.getRoleCode() || '').toUpperCase() === 'ADMIN');

  toggleSettings(): void {
    this.draft = { ...(this.report()?.settings ?? {}) };
    this.settingsOpen.set(!this.settingsOpen());
  }

  saveSettings(): void {
    const clientId = this.report()?.clientId;
    if (!clientId) return;
    const body: Record<string, any> = {};
    for (const f of this.settingFields) {
      const v = this.draft[f.key];
      body[f.key] = f.type === 'number' ? Number(v) : f.type === 'bool' ? !!v : v;
    }
    this.busy.set(true);
    this.http.put(`/api/v1/payroll/precheck/settings/${clientId}`, body).subscribe({
      next: () => {
        this.settingsOpen.set(false);
        this.rerun();
      },
      error: (err) => this.fail(err),
    });
  }

  readonly blockers = computed(() => releaseBlockers(this.report()?.findings ?? []));

  readonly employeePanel = signal(false);
  readonly rule = signal('');
  readonly search = signal('');
  readonly status = signal('');
  readonly remark = signal('');
  readonly previewing = signal(false);
  readonly notice = signal('');
  readonly selected = signal(new Set<string>());
  readonly rules = computed(() => [...new Set(this.report()?.findings.map(f => f.ruleCode))].sort());

  readonly visible = computed(() => {
    const term = this.search().trim().toLowerCase();
    return (this.report()?.findings ?? []).filter(f =>
      (this.filter() === 'ALL' || f.severity === this.filter()) &&
      (!this.rule() || f.ruleCode === this.rule()) &&
      (!this.status() || f.acknowledged === (this.status() === 'ACK')) &&
      (!term || [f.employeeCode, f.employeeName].some(v => v?.toLowerCase().includes(term)))
    );
  });
  readonly openRows = computed(() => this.visible().filter(f => !f.acknowledged));
  readonly selectedRows = computed(() => this.openRows().filter(f => this.selected().has(f.id)));
  readonly selectedHigh = computed(() => this.selectedRows().filter(f => f.severity === 'HIGH').length);
  readonly allSelected = computed(() => this.openRows().length > 0 && this.selectedRows().length === this.openRows().length);
  readonly validRemark = computed(() => this.remark().trim().length >= 10 && this.remark().length <= 1000);

  private clearSelection(): void {
    this.selected.set(new Set());
    this.previewing.set(false);
    this.remark.set('');
    this.notice.set('');
    this.ackOpen.set(null);
  }

  changeFilter<T extends string>(field: WritableSignal<T>, value: T): void {
    this.clearSelection();
    field.set(value);
  }

  resetFilters(code = ''): void {
    this.clearSelection();
    this.filter.set(code ? 'HIGH' : 'ALL');
    this.status.set(code ? 'OPEN' : '');
    this.rule.set(code);
    this.search.set('');
  }

  toggleRow(id: string): void {
    const next = new Set(this.selected());
    if (!next.delete(id) && next.size < 500) next.add(id);
    this.selected.set(next);
  }

  toggleAll(): void {
    if (this.openRows().length > 500) return;
    this.selected.set(new Set(this.allSelected() ? [] : this.openRows().map(f => f.id)));
  }

  saveSelected(): void {
    if (this.busy() || !this.canAct() || !this.employeePanel() || !this.previewing() || !this.validRemark()) return;
    const findingIds = this.selectedRows().map(f => f.id);
    if (!findingIds.length || findingIds.length !== this.selected().size || findingIds.length > 500) return;
    this.call(
      this.http.post<PrecheckReport>(`${precheckBase(this.kind, this.runId)}/findings/acknowledge`,
        { findingIds, reason: this.remark().trim() }),
      () => {
        for (const id of findingIds) delete this.reasons[id];
        this.clearSelection();
        this.notice.set(`Acknowledged ${findingIds.length} ${findingIds.length === 1 ? 'finding' : 'findings'}. Payroll has not been released.`);
      },
    );
  }

  readonly canAct = computed(() =>
    ACTOR_ROLES[this.employeePanel() ? 'EMPLOYEE_RUN' : 'CONTRACTOR_VERSION'].includes(
      String(this.auth.getRoleCode() || '').toUpperCase(),
    ),
  );

  ngOnChanges(): void {
    this.sub?.unsubscribe();
    this.employeePanel.set(this.kind === 'EMPLOYEE_RUN');
    this.report.set(null);
    this.settingsOpen.set(false);
    this.reasons = {};
    this.resetFilters();
    if (this.runId) this.load();
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
  }

  /** Re-read the stored report (call after compute / approve elsewhere on the page). */
  load(): void {
    this.clearSelection();
    this.call(this.http.get<PrecheckReport>(precheckBase(this.kind, this.runId)));
  }

  rerun(): void {
    this.clearSelection();
    this.call(this.http.post<PrecheckReport>(`${precheckBase(this.kind, this.runId)}/run`, {}));
  }

  acknowledge(f: PrecheckFinding): void {
    const reason = (this.reasons[f.id] || '').trim();
    if (reason.length < 10) return;
    this.call(
      this.http.post<PrecheckReport>(
        `${precheckBase(this.kind, this.runId)}/findings/${f.id}/acknowledge`,
        { reason },
      ),
      () => {
        this.clearSelection();
        delete this.reasons[f.id];
      },
    );
  }

  exportXlsx(): void {
    this.busy.set(true);
    this.http
      .get(`${precheckBase(this.kind, this.runId)}/export`, { responseType: 'blob' })
      .subscribe({
        next: (blob) => {
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `payroll-precheck-${this.runId}.xlsx`;
          a.click();
          URL.revokeObjectURL(url);
          this.busy.set(false);
        },
        error: (err) => this.fail(err),
      });
  }

  ruleLabel(code: string): string {
    return code
      .replace(/^AI_/, 'AI: ')
      .replaceAll('_', ' ')
      .toLowerCase()
      .replace(/^\w/, (c) => c.toUpperCase())
      .replace(/\b(esi|pf|uan|ai)\b/gi, (word) => word.toUpperCase());
  }

  private call(obs: ReturnType<HttpClient['get']>, after?: () => void): void {
    this.sub?.unsubscribe();
    this.busy.set(true);
    this.error.set('');
    this.sub = (obs as any).subscribe({
      next: (r: PrecheckReport) => {
        this.report.set(r);
        this.busy.set(false);
        after?.();
      },
      error: (err: any) => this.fail(err),
    });
  }

  private fail(err: any): void {
    if (err?.status === 409) this.clearSelection();
    const m = err?.error?.message;
    this.error.set(Array.isArray(m) ? m.join('; ') : m || 'Could not load the pre-release check.');
    this.busy.set(false);
  }
}
