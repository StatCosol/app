import { ChangeDetectionStrategy, Component, OnInit, computed, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../../environments/environment';
import { describeApiError } from '../utils/api-error.util';

type TriggerType = 'DOCUMENT_EXPIRING' | 'COMPLIANCE_DUE' | 'COMPLIANCE_OVERDUE' | 'UPLOAD_MISSING' | 'AUDIT_NC_OPEN' | 'TASK_OVERDUE' | 'PAYROLL_NOT_RELEASED';
type ActionType = 'CREATE_TASK' | 'NOTIFY' | 'ESCALATE';

export interface RuleAction {
  type: ActionType;
  recipientRole?: string;
  recipientUserId?: string;
  channels?: string[];
  dueInDays?: number;
  priority?: string;
  message?: string;
}
export interface RuleStep { afterDays: number; actions: RuleAction[]; }
export interface Rule {
  id?: string;
  clientId: string | null;
  clientName?: string;
  name: string;
  description?: string | null;
  trigger: { type: TriggerType; days?: number; dayOfMonth?: number };
  conditions: { branchIds?: string[]; stateCodes?: string[]; categories?: string[]; documentTypes?: string[]; priorities?: string[] };
  steps: RuleStep[];
  runAt: string;
  maxActionsPerRun: number;
  enabled?: boolean;
  templateKey?: string | null;
  version?: number;
  lastRun?: { id: string; status: string; started_at: string; result?: any } | null;
}
interface TriggerMeta { label: string; sentence: string; param: 'days' | 'dayOfMonth'; defaultValue: number; help: string; }
interface Template { key: string; name: string; description: string; mirrors: string | null; overlapNote: string | null; definition: Omit<Rule, 'clientId'>; }
interface Options {
  role: 'ADMIN' | 'CRM' | 'CLIENT';
  triggers: Record<TriggerType, TriggerMeta>;
  recipientRoles: string[];
  templates: Template[];
  companies: { id: string; name: string }[];
  branches: { id: string; name: string; stateCode?: string }[];
  users: { id: string; name: string; role: string }[];
}

export const RECIPIENT_LABELS: Record<string, string> = {
  OWNER: 'the person responsible',
  CRM: 'the company’s CRM',
  CLIENT_ADMIN: 'company admin users',
  BRANCH_USERS: 'the branch users',
  AUDITOR: 'the auditor',
  ADMIN: 'StatCo administrators',
  USER: 'a specific user',
};
const ACTION_LABELS: Record<ActionType, string> = { CREATE_TASK: 'create a task for', NOTIFY: 'notify', ESCALATE: 'escalate to' };
const csv = (v: string) => v.split(',').map((s) => s.trim()).filter(Boolean);

/** Plain-language summary of a rule: "When … if … then …". */
export function describeRule(rule: Rule, triggers?: Record<string, TriggerMeta>): string {
  const meta = triggers?.[rule.trigger.type];
  const n = meta?.param === 'dayOfMonth' ? rule.trigger.dayOfMonth : rule.trigger.days;
  const when = meta ? meta.sentence.replace('{n}', String(n ?? meta.defaultValue)) : rule.trigger.type;
  const ifs: string[] = [];
  const c = rule.conditions || {};
  if (c.branchIds?.length) ifs.push(`${c.branchIds.length} branch${c.branchIds.length > 1 ? 'es' : ''}`);
  if (c.stateCodes?.length) ifs.push(`state ${c.stateCodes.join('/')}`);
  if (c.categories?.length) ifs.push(`category ${c.categories.join('/')}`);
  if (c.documentTypes?.length) ifs.push(`type ${c.documentTypes.join('/')}`);
  if (c.priorities?.length) ifs.push(`priority ${c.priorities.join('/')}`);
  const then = rule.steps
    .map((s) => `${s.afterDays ? `after ${s.afterDays} day${s.afterDays > 1 ? 's' : ''} ` : ''}${s.actions.map((a) => `${ACTION_LABELS[a.type]} ${RECIPIENT_LABELS[a.recipientRole || 'OWNER']}`).join(' and ')}`)
    .join(', then ');
  return `When ${when}${ifs.length ? `, if ${ifs.join(', ')}` : ''}, then ${then}.`;
}

@Component({
  selector: 'app-automation-rules',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './automation-rules.component.html',
  styleUrl: './automation-rules.component.scss',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class AutomationRulesComponent implements OnInit {
  readonly base = `${environment.apiBaseUrl}/api/v1/automation/rules`;
  readonly recipientLabels = RECIPIENT_LABELS;
  readonly priorities = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
  readonly triggerTypes: TriggerType[] = ['DOCUMENT_EXPIRING', 'COMPLIANCE_DUE', 'COMPLIANCE_OVERDUE', 'UPLOAD_MISSING', 'AUDIT_NC_OPEN', 'TASK_OVERDUE', 'PAYROLL_NOT_RELEASED'];

  options = signal<Options | null>(null);
  rules = signal<Rule[]>([]);
  companyFilter = signal('');
  view = signal<'list' | 'templates' | 'edit' | 'history'>('list');
  draft = signal<Rule | null>(null);
  draftText = { states: '', categories: '', documentTypes: '' };
  branchOptions = signal<Options['branches']>([]);
  userOptions = signal<Options['users']>([]);
  preview = signal<any | null>(null);
  history = signal<{ rule: Rule; runs: any[]; firings: any[] } | null>(null);
  busy = signal(false);
  error = signal('');
  message = signal('');

  isClient = computed(() => this.options()?.role === 'CLIENT');
  summary = (r: Rule) => describeRule(r, this.options()?.triggers);
  triggerMeta = (t: TriggerType) => this.options()?.triggers[t];
  templateSummary = (t: Template) => describeRule({ ...t.definition, clientId: null } as Rule, this.options()?.triggers);

  constructor(private readonly http: HttpClient) {}

  ngOnInit(): void {
    this.http.get<Options>(`${this.base}/options`).subscribe({
      next: (o) => {
        this.options.set(o);
        if (o.role === 'CLIENT' && o.companies[0]) this.companyFilter.set(o.companies[0].id);
        this.load();
      },
      error: (e) => this.error.set(describeApiError(e, 'Automation rules could not be loaded.')),
    });
  }

  load(): void {
    const q = this.companyFilter() ? `?clientId=${encodeURIComponent(this.companyFilter())}` : '';
    this.http.get<Rule[]>(`${this.base}${q}`).subscribe({
      next: (rows) => this.rules.set(rows),
      error: (e) => this.error.set(describeApiError(e)),
    });
  }

  private flash(text: string) {
    this.message.set(text);
    this.error.set('');
  }
  private fail(e: unknown) {
    this.busy.set(false);
    this.error.set(describeApiError(e));
    this.message.set('');
  }

  private loadCompany(clientId: string | null) {
    const q = clientId ? `?clientId=${encodeURIComponent(clientId)}` : '';
    this.http.get<Options>(`${this.base}/options${q}`).subscribe({
      next: (o) => {
        this.branchOptions.set(o.branches);
        this.userOptions.set(o.users);
      },
      error: (e) => this.fail(e),
    });
  }

  blank(): Rule {
    const o = this.options();
    const company = this.companyFilter() || (o?.role === 'ADMIN' ? null : o?.companies[0]?.id || null);
    return {
      clientId: company,
      name: '',
      trigger: { type: 'DOCUMENT_EXPIRING', days: 30 },
      conditions: {},
      steps: [{ afterDays: 0, actions: [{ type: 'NOTIFY', recipientRole: 'BRANCH_USERS', channels: ['IN_APP'] }] }],
      runAt: '09:00',
      maxActionsPerRun: 100,
    };
  }

  startNew(base?: Rule, templateKey?: string): void {
    const rule = structuredClone(base || this.blank());
    if (templateKey) rule.templateKey = templateKey;
    this.edit(rule);
  }

  fromTemplate(t: Template): void {
    const company = this.companyFilter() || (this.options()?.role === 'ADMIN' ? null : this.options()?.companies[0]?.id || null);
    this.startNew({ ...structuredClone(t.definition), clientId: company } as Rule, t.key);
  }

  edit(rule: Rule): void {
    const copy = structuredClone(rule);
    copy.conditions ||= {};
    this.draftText = {
      states: (copy.conditions.stateCodes || []).join(', '),
      categories: (copy.conditions.categories || []).join(', '),
      documentTypes: (copy.conditions.documentTypes || []).join(', '),
    };
    this.draft.set(copy);
    this.preview.set(null);
    this.loadCompany(copy.clientId);
    this.view.set('edit');
  }

  companyChanged(id: string | null): void {
    const d = this.draft();
    if (!d) return;
    d.clientId = id || null;
    d.conditions.branchIds = [];
    this.loadCompany(d.clientId);
  }

  triggerChanged(type: TriggerType): void {
    const d = this.draft();
    const meta = this.triggerMeta(type);
    if (!d || !meta) return;
    d.trigger = meta.param === 'days' ? { type, days: meta.defaultValue } : { type, dayOfMonth: meta.defaultValue };
  }

  triggerValue(): number {
    const d = this.draft()!;
    return (this.triggerMeta(d.trigger.type)?.param === 'dayOfMonth' ? d.trigger.dayOfMonth : d.trigger.days) ?? 0;
  }
  setTriggerValue(v: number): void {
    const d = this.draft()!;
    if (this.triggerMeta(d.trigger.type)?.param === 'dayOfMonth') d.trigger.dayOfMonth = Number(v);
    else d.trigger.days = Number(v);
  }
  sentenceParts(): [string, string] {
    const d = this.draft();
    const s = d ? this.triggerMeta(d.trigger.type)?.sentence || '' : '';
    const [a, b = ''] = s.split('{n}');
    return [a, b];
  }

  toggleIn(list: string[] | undefined, value: string): string[] {
    const set = new Set(list || []);
    if (set.has(value)) set.delete(value);
    else set.add(value);
    return [...set];
  }
  toggleBranch(id: string): void {
    const d = this.draft()!;
    d.conditions.branchIds = this.toggleIn(d.conditions.branchIds, id);
  }
  togglePriority(p: string): void {
    const d = this.draft()!;
    d.conditions.priorities = this.toggleIn(d.conditions.priorities, p);
  }
  toggleChannel(a: RuleAction, c: string): void {
    a.channels = this.toggleIn(a.channels, c);
  }

  actionTypeChanged(a: RuleAction): void {
    if (a.type === 'CREATE_TASK') {
      delete a.channels;
      a.dueInDays ??= 7;
      a.priority ??= 'MEDIUM';
    } else {
      delete a.dueInDays;
      delete a.priority;
      a.channels = a.channels?.length ? a.channels : ['IN_APP'];
    }
  }
  recipientChanged(a: RuleAction): void {
    if (a.recipientRole !== 'USER') delete a.recipientUserId;
  }

  addStep(): void {
    const d = this.draft()!;
    const last = d.steps[d.steps.length - 1]?.afterDays ?? 0;
    d.steps.push({ afterDays: last + 3, actions: [{ type: 'NOTIFY', recipientRole: this.isClient() ? 'CLIENT_ADMIN' : 'CRM', channels: ['IN_APP'] }] });
  }
  removeStep(i: number): void {
    this.draft()!.steps.splice(i, 1);
  }
  addAction(step: RuleStep): void {
    step.actions.push({ type: 'NOTIFY', recipientRole: 'OWNER', channels: ['IN_APP'] });
  }
  removeAction(step: RuleStep, i: number): void {
    step.actions.splice(i, 1);
  }

  /** The request body: the DTO accepts exactly these properties. */
  private body(): Record<string, unknown> {
    const d = this.draft()!;
    const conditions = {
      branchIds: d.conditions.branchIds || [],
      stateCodes: csv(this.draftText.states),
      categories: csv(this.draftText.categories),
      documentTypes: csv(this.draftText.documentTypes),
      priorities: d.conditions.priorities || [],
    };
    const steps = d.steps.map((s) => ({
      afterDays: Number(s.afterDays),
      actions: s.actions.map((a) => {
        const out: RuleAction = { type: a.type, recipientRole: a.recipientRole };
        if (a.recipientRole === 'USER' && a.recipientUserId) out.recipientUserId = a.recipientUserId;
        if (a.type === 'CREATE_TASK') {
          out.dueInDays = Number(a.dueInDays ?? 7);
          out.priority = a.priority || 'MEDIUM';
        } else out.channels = a.channels?.length ? a.channels : ['IN_APP'];
        if (a.message?.trim()) out.message = a.message.trim();
        return out;
      }),
    }));
    const body: Record<string, unknown> = {
      name: d.name,
      description: d.description || undefined,
      trigger: d.trigger,
      conditions,
      steps,
      runAt: d.runAt,
      maxActionsPerRun: Number(d.maxActionsPerRun),
    };
    if (d.clientId) body['clientId'] = d.clientId;
    if (d.id) body['version'] = d.version;
    else if (d.templateKey) body['templateKey'] = d.templateKey;
    return body;
  }

  runPreview(): void {
    this.busy.set(true);
    this.http.post<any>(`${this.base}/preview`, this.body()).subscribe({
      next: (p) => {
        this.busy.set(false);
        this.preview.set(p);
      },
      error: (e) => this.fail(e),
    });
  }

  save(): void {
    const d = this.draft()!;
    this.busy.set(true);
    const req = d.id ? this.http.put<Rule>(`${this.base}/${d.id}`, this.body()) : this.http.post<Rule>(this.base, this.body());
    req.subscribe({
      next: () => {
        this.busy.set(false);
        this.flash(d.id ? 'Rule saved.' : 'Rule created. It is switched off until you enable it.');
        this.view.set('list');
        this.load();
      },
      error: (e) => this.fail(e),
    });
  }

  setEnabled(rule: Rule, enabled: boolean): void {
    this.http.post<Rule>(`${this.base}/${rule.id}/enabled`, { enabled, version: rule.version }).subscribe({
      next: () => {
        this.flash(enabled ? `“${rule.name}” is on. It runs daily at ${rule.runAt} India time.` : `“${rule.name}” is off.`);
        this.load();
      },
      error: (e) => this.fail(e),
    });
  }

  dryRun(rule: Rule): void {
    this.busy.set(true);
    this.http.post<any>(`${this.base}/${rule.id}/dry-run`, {}).subscribe({
      next: (p) => {
        this.busy.set(false);
        this.history.set(null);
        this.preview.set({ ...p, ruleName: rule.name });
        this.view.set('history');
      },
      error: (e) => this.fail(e),
    });
  }

  runNow(rule: Rule): void {
    if (!confirm(`Run “${rule.name}” now? Due steps will create tasks and send notifications. Steps that already fired are never repeated.`)) return;
    const requestId = (crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');
    this.busy.set(true);
    this.http.post<any>(`${this.base}/${rule.id}/run`, { requestId }).subscribe({
      next: (run) => {
        this.busy.set(false);
        this.flash(`Run ${run.status.toLowerCase()}: ${run.result?.stepsFired ?? 0} step(s) fired, ${run.result?.tasksCreated ?? 0} task(s), ${run.result?.notified ?? 0} notification(s).`);
        this.openHistory(rule);
        this.load();
      },
      error: (e) => this.fail(e),
    });
  }

  openHistory(rule: Rule): void {
    this.http.get<{ runs: any[]; firings: any[] }>(`${this.base}/${rule.id}/runs`).subscribe({
      next: (h) => {
        this.preview.set(null);
        this.history.set({ rule, ...h });
        this.view.set('history');
      },
      error: (e) => this.fail(e),
    });
  }

  remove(rule: Rule): void {
    if (!confirm(`Delete “${rule.name}”? It stops running; its history stays in the Control Centre.`)) return;
    this.http.delete(`${this.base}/${rule.id}`).subscribe({
      next: () => {
        this.flash('Rule deleted.');
        this.load();
      },
      error: (e) => this.fail(e),
    });
  }

  actionText(a: any): string {
    const who = a.recipients?.length ? a.recipients.map((r: any) => r.name || 'user').join(', ') : RECIPIENT_LABELS[a.recipientRole || 'OWNER'];
    if (a.skipped) return `${ACTION_LABELS[a.type as ActionType]} ${RECIPIENT_LABELS[a.recipientRole || 'OWNER']} — skipped: ${a.skipped}`;
    if (a.type === 'CREATE_TASK') return `Task for ${a.taskAssignedRole === 'BRANCH' ? 'the branch queue' : a.taskAssignedRole === 'CLIENT' ? 'the company queue' : who}`;
    return `${a.type === 'ESCALATE' ? 'Escalate to' : 'Notify'} ${who}${a.channels?.length ? ` (${a.channels.join(', ').replace('IN_APP', 'in-app').replace('EMAIL', 'email')})` : ''}`;
  }
  stepLabel(i: number, afterDays: number): string {
    return i === 0 && afterDays === 0 ? 'Straight away' : `After ${afterDays} day${afterDays === 1 ? '' : 's'}`;
  }
}
