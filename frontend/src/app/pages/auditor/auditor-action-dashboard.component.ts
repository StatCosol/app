import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { Subscription, timeout } from 'rxjs';
import { environment } from '../../../environments/environment';

export interface DashboardAction {
  kind: string;
  text: string;
  tab: string;
  button: string;
}
export interface DashboardAudit {
  auditId: string;
  auditCode: string;
  clientId: string;
  clientName: string;
  branchId: string;
  branchName: string;
  scheduleId: string | null;
  scheduleTitle: string | null;
  periodCode: string;
  auditType: string;
  contractorName: string | null;
  dueDate: string | null;
  status: string;
  deadlineActionable: boolean;
  actions: DashboardAction[];
}
/** What happened, in the words an auditor would use. */
const KIND_LABELS: Record<string, string> = {
  CRM_QUERY: 'CRM query',
  CORRECTION: 'Resubmitted',
  UPLOAD: 'Documents uploaded',
  RETURNED: 'Returned by CRM',
  AI_FAILED: 'AI review failed',
  AI_READY: 'AI review completed',
  REVIEW: 'Review pending',
  SITE_REVIEW: 'Site inspection pending',
  STATUTORY: 'Statutory checklist',
  REPORT: 'Report',
  CHECKLIST: 'Not started',
  MISSING: 'Upload pending',
  WAITING: 'Awaiting correction',
  CONTINUE: 'In progress',
};
/** One audit at the end of a drill-down branch, with the link that opens its work. */
export interface DrillTarget {
  audit: DashboardAudit;
  /** The vendor for a contractor audit, otherwise the audit category. */
  label: string;
  action: DashboardAction;
}
export interface DrillUnit {
  key: string;
  label: string;
  targets: DrillTarget[];
}
export interface DrillSchedule {
  key: string;
  label: string;
  count: number;
  units: DrillUnit[];
}
export interface DrillClient {
  id: string;
  name: string;
  count: number;
  overdue: number;
  schedules: DrillSchedule[];
}
export function deadlineDays(today: string, due: string | null): number | null {
  if (!due) return null;
  const n =
    (Date.parse(due.slice(0, 10) + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000;
  return Number.isFinite(n) ? n : null;
}
@Component({
  selector: 'app-auditor-action-dashboard',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  templateUrl: './auditor-action-dashboard.component.html',
  styleUrls: ['./auditor-action-dashboard.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AuditorActionDashboardComponent implements OnInit, OnDestroy {
  items: DashboardAudit[] = [];
  today = '';
  loading = true;
  error = '';
  client = '';
  kind = 'ALL';
  search = '';
  page = 1;
  readonly pageSize = 10;
  /** LIST: one card per audit, most urgent first. TREE: the same audits, client by client. */
  view: 'LIST' | 'TREE' = 'LIST';
  private request?: Subscription;
  constructor(
    private http: HttpClient,
    private cdr: ChangeDetectorRef,
  ) {}
  ngOnInit() {
    this.refresh();
  }
  ngOnDestroy() {
    this.request?.unsubscribe();
  }
  refresh() {
    this.request?.unsubscribe();
    this.loading = true;
    this.error = '';
    this.request = this.http
      .get<{ today: string; items: DashboardAudit[] }>(
        `${environment.apiBaseUrl}/api/v1/auditor/action-dashboard`,
      )
      .pipe(timeout(60000))
      .subscribe({
        next: (r) => {
          this.items = r.items;
          this.today = r.today;
          this.loading = false;
          this.page = 1;
          this.cdr.markForCheck();
        },
        error: () => {
          this.loading = false;
          this.error =
            'Audit actions could not be refreshed. Retry before relying on these counts.';
          this.items = [];
          this.cdr.markForCheck();
        },
      });
  }
  get clients() {
    return [...new Map(this.items.map((a) => [a.clientId, a.clientName])).entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  get scoped() {
    const q = this.search.trim().toLowerCase();
    return this.items.filter(
      (a) =>
        (!this.client || a.clientId === this.client) &&
        (!q ||
          [
            a.clientName,
            a.scheduleTitle,
            a.scheduleId,
            a.auditCode,
            a.branchName,
            a.contractorName,
            a.auditType,
            a.periodCode,
          ]
            .join(' ')
            .toLowerCase()
            .includes(q)),
    );
  }
  days(a: DashboardAudit) {
    return deadlineDays(this.today, a.dueDate);
  }
  actionable(a: DashboardAudit) {
    return a.deadlineActionable;
  }
  count(kind: string) {
    return this.scoped.filter((a) => this.matches(a, kind)).length;
  }
  matches(a: DashboardAudit, kind: string) {
    const days = this.days(a);
    if (kind === 'ALL') return true;
    if (kind === 'OVERDUE') return this.actionable(a) && days !== null && days < 0;
    if (kind === 'TODAY') return this.actionable(a) && days === 0;
    if (kind === 'SOON') return this.actionable(a) && days !== null && days > 0 && days <= 7;
    return a.actions.some((x) => x.kind === kind);
  }
  get filtered() {
    return this.scoped.filter((a) => this.matches(a, this.kind));
  }
  get visible() {
    return this.filtered.slice((this.page - 1) * this.pageSize, this.page * this.pageSize);
  }
  get pages() {
    return Math.max(1, Math.ceil(this.filtered.length / this.pageSize));
  }
  select(kind: string) {
    this.kind = kind;
    this.page = 1;
  }
  /**
   * The audits on screen, grouped client > audit schedule > unit > vendor or
   * category. It follows the client, search and card filters, so a card's count
   * can be opened client by client.
   */
  get tree(): DrillClient[] {
    const clients = new Map<string, DrillClient>();
    for (const a of this.filtered) {
      const action = this.primaryAction(a);
      if (!action) continue;
      let client = clients.get(a.clientId);
      if (!client) {
        client = { id: a.clientId, name: a.clientName || 'Client not specified', count: 0, overdue: 0, schedules: [] };
        clients.set(a.clientId, client);
      }
      const scheduleKey = a.scheduleId || 'period:' + (a.periodCode || '');
      let schedule = client.schedules.find((s) => s.key === scheduleKey);
      if (!schedule) {
        schedule = {
          key: scheduleKey,
          label: a.scheduleTitle || (a.periodCode ? 'Period ' + a.periodCode : 'Schedule not specified'),
          count: 0,
          units: [],
        };
        client.schedules.push(schedule);
      }
      const unitKey = a.branchId || 'none';
      let unit = schedule.units.find((u) => u.key === unitKey);
      if (!unit) {
        unit = { key: unitKey, label: a.branchName || 'Unit not specified', targets: [] };
        schedule.units.push(unit);
      }
      unit.targets.push({ audit: a, label: a.contractorName || this.sentence(a.auditType), action });
      schedule.count++;
      client.count++;
      if (this.ageing(a) === 'late') client.overdue++;
    }
    return [...clients.values()].sort((x, y) => x.name.localeCompare(y.name));
  }
  /** The action a drill-down row opens: the one the selected card is about, else the most urgent. */
  primaryAction(a: DashboardAudit): DashboardAction | undefined {
    return a.actions.find((x) => x.kind === this.kind) || a.actions[0];
  }
  /** late: past its due date. soon: due within two days. ok: later. none: no date, or waiting on others. */
  ageing(a: DashboardAudit): 'late' | 'soon' | 'ok' | 'none' {
    const n = this.days(a);
    if (n === null || !this.actionable(a)) return 'none';
    return n < 0 ? 'late' : n <= 2 ? 'soon' : 'ok';
  }
  /** IN_PROGRESS -> "In progress". */
  sentence(value: string) {
    const text = String(value || '').toLowerCase().replace(/_/g, ' ');
    return text.charAt(0).toUpperCase() + text.slice(1);
  }
  dueLabel(a: DashboardAudit) {
    const n = this.days(a);
    if (n === null) return 'Due date not set';
    if (!this.actionable(a)) return 'Awaiting review';
    if (n < 0) return `${Math.abs(n)} day(s) overdue`;
    if (n === 0) return 'Due today';
    return `Due in ${n} day(s)`;
  }
  label(value: string) {
    return value.replace(/_/g, ' ');
  }
  /** The audit number is the reference an auditor quotes, so it leads the card. */
  title(a: DashboardAudit) {
    return a.auditCode ? 'Audit ' + a.auditCode : a.scheduleTitle || 'Audit';
  }
  kindLabel(kind: string) {
    return KIND_LABELS[kind] || this.label(kind);
  }
  actionRoute(a: DashboardAudit, action: DashboardAction) {
    if (action.tab === 'crm-queries') return ['/auditor/audits', a.auditId, 'crm-queries'];
    return action.tab === 'statutory'
      ? ['/auditor/entry']
      : ['/auditor/audits', a.auditId, 'workspace'];
  }
  params(a: DashboardAudit, action: DashboardAction) {
    if (action.tab === 'crm-queries') return {};
    if (action.tab === 'statutory') return { auditId: a.auditId };
    return {
      tab: action.tab,
      clientId: a.clientId,
      scheduleId: a.scheduleId,
      branchId: a.branchId,
      auditType: a.auditType,
    };
  }
}
