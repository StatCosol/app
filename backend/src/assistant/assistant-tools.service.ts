import { currentFilingTaskSql } from '../returns/filing-task-owner';
import { Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { actualAuditSql } from '../common/actual-records';
import { addCalendarDays, operationalDate } from '../common/operational-date';
import {
  AssistantRole,
  AssistantScope,
  scopePredicate,
} from './assistant-scope.service';
import { WAITING_TOOL, waitingItems } from './assistant-waiting';
import {
  LOOKUP_MODULES,
  ModuleLookup,
  scopeHasModule,
} from './assistant-modules';
import { ServiceEntitlementsService } from '../service-entitlements/service-entitlements.service';

/** Record kinds the UI knows how to open. */
export type CitationKind =
  | 'TASK'
  | 'COMPLIANCE_TASK'
  | 'REGISTRATION'
  | 'BRANCH_DOCUMENT'
  | 'AUDIT'
  | 'NC'
  | 'PAYROLL_RUN'
  | 'LEAVE'
  | 'ATTENDANCE'
  | 'PAYSLIP'
  | 'LEAVE_REQUEST'
  | 'NOMINATION'
  | 'CONTRACTOR_ATTENDANCE'
  | 'NOTICE'
  | 'RETURN'
  | 'TICKET';

export interface AssistantCitation {
  ref: string;
  kind: CitationKind;
  id: string;
  label: string;
  detail?: string;
  /** For NC links, which open under their audit. */
  auditId?: string;
}

/** Hands out the short reference ids ("R1", "R2", …) the model cites. */
export class CitationCollector {
  private readonly items: AssistantCitation[] = [];
  add(citation: Omit<AssistantCitation, 'ref'>): string {
    const ref = `R${this.items.length + 1}`;
    this.items.push({ ...citation, ref });
    return ref;
  }
  all(): AssistantCitation[] {
    return [...this.items];
  }
}

export interface AssistantToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  roles: AssistantRole[];
}

type ToolArgs = Record<string, unknown>;
type ToolResult = Record<string, unknown>;

const STAFF_COMPANY: AssistantRole[] = ['ADMIN', 'CEO', 'CCO', 'CRM'];
const COMPANY: AssistantRole[] = [...STAFF_COMPANY, 'CLIENT', 'BRANCH'];
/** Roles outside StatCo see audit findings only once published to them. */
const EXTERNAL: AssistantRole[] = ['CLIENT', 'BRANCH', 'CONTRACTOR'];
const ROW_LIMIT = 15;

export const ASSISTANT_TOOLS: AssistantToolDefinition[] = [
  {
    name: 'my_work',
    description:
      "Open items in the user's My Work queue (tasks assigned to their role), with due dates and overdue flags.",
    parameters: {
      type: 'object',
      properties: {
        overdue_only: { type: 'boolean', description: 'Only overdue items' },
      },
      additionalProperties: false,
    },
    roles: [...COMPANY, 'AUDITOR', 'PAYROLL', 'CONTRACTOR'],
  },
  {
    name: 'compliance_due',
    description:
      'Open compliance tasks (pending, in progress, rejected or overdue) due within the next N days, including those already overdue.',
    parameters: {
      type: 'object',
      properties: {
        days_ahead: {
          type: 'integer',
          minimum: 0,
          maximum: 90,
          description: 'Look-ahead window in days (default 30)',
        },
        overdue_only: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    roles: COMPANY,
  },
  {
    name: 'expiring_registrations',
    description:
      'Branch licences and registrations that have expired or expire within the next N days.',
    parameters: {
      type: 'object',
      properties: {
        days_ahead: {
          type: 'integer',
          minimum: 0,
          maximum: 365,
          description: 'Look-ahead window in days (default 60)',
        },
      },
      additionalProperties: false,
    },
    roles: COMPANY,
  },
  {
    name: 'audit_status',
    description:
      'Audits visible to the user with their status, due date, score (when final) and count of open corrections (non-compliances).',
    parameters: {
      type: 'object',
      properties: {
        open_only: {
          type: 'boolean',
          description: 'Only audits not yet closed (default true)',
        },
      },
      additionalProperties: false,
    },
    roles: [...COMPANY, 'AUDITOR', 'CONTRACTOR'],
  },
  {
    name: 'open_corrections',
    description:
      'Open audit corrections / non-compliances (NCs) awaiting re-upload or re-verification, with due dates.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    roles: [...COMPANY, 'AUDITOR', 'CONTRACTOR'],
  },
  {
    name: 'compliance_score',
    description:
      'Compliance task completion score for a month (approved ÷ applicable tasks due that month) with the breakdown that explains it, plus the average score of recent final audits.',
    parameters: {
      type: 'object',
      properties: {
        month: { type: 'integer', minimum: 1, maximum: 12 },
        year: { type: 'integer', minimum: 2000, maximum: 2100 },
      },
      additionalProperties: false,
    },
    roles: COMPANY,
  },
  {
    name: 'find_document',
    description:
      'Search stored branch registrations/licences and branch documents by name, type or number.',
    parameters: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'Words to look for, e.g. "factory licence" or "CLRA"',
        },
      },
      required: ['text'],
      additionalProperties: false,
    },
    roles: COMPANY,
  },
  {
    name: 'payroll_runs',
    description:
      'Payroll runs with status (draft, submitted, approved, rejected…), period and employee count.',
    parameters: {
      type: 'object',
      properties: {
        month: { type: 'integer', minimum: 1, maximum: 12 },
        year: { type: 'integer', minimum: 2000, maximum: 2100 },
      },
      additionalProperties: false,
    },
    roles: ['ADMIN', 'CEO', 'PAYROLL', 'PAYDEK'],
  },
  {
    name: 'my_leave',
    description:
      "The employee's own leave balances for this year and recent leave applications.",
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    roles: ['EMPLOYEE'],
  },
  {
    name: 'my_attendance',
    description:
      "The employee's own attendance for the last N days: counts by status and recent days.",
    parameters: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 1, maximum: 62 },
      },
      additionalProperties: false,
    },
    roles: ['EMPLOYEE'],
  },
  {
    name: 'my_payslips',
    description: "The employee's own published payslips (latest first).",
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    roles: ['EMPLOYEE'],
  },
  WAITING_TOOL,
];

export function toolsForRole(role: AssistantRole): AssistantToolDefinition[] {
  return ASSISTANT_TOOLS.filter((tool) => tool.roles.includes(role));
}

function int(value: unknown, fallback: number, min: number, max: number) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}
/** Text from a DB cell; objects (never expected here) become null, not "[object Object]". */
const scalar = (value: unknown): string | null => {
  if (value instanceof Date) return value.toISOString();
  if (['string', 'number', 'bigint', 'boolean'].includes(typeof value))
    return String(value as string | number | bigint | boolean);
  return null;
};
const day = (value: unknown) => scalar(value)?.slice(0, 10) || null;
const clip = (value: unknown, max = 160) =>
  scalar(value)?.replace(/\s+/g, ' ').trim().slice(0, max) ?? null;

/**
 * Read-only lookups behind Ask StatCo. Each one:
 *  - refuses roles it is not listed for,
 *  - filters by the resolved scope in its own SQL (never by model input),
 *  - returns compact rows tagged with a citation ref.
 */
@Injectable()
export class AssistantToolsService {
  constructor(
    private readonly db: DataSource,
    @Optional() private readonly entitlements?: ServiceEntitlementsService,
  ) {}

  async run(
    name: string,
    rawArgs: ToolArgs,
    scope: AssistantScope,
    refs: CitationCollector,
  ): Promise<ToolResult> {
    const tool = ASSISTANT_TOOLS.find((t) => t.name === name);
    if (!tool) return { error: `Unknown lookup ${name}` };
    if (!tool.roles.includes(scope.role) || scope.kind === 'NONE')
      return {
        unavailable: 'This information is not available for your role.',
      };
    const entitled: ModuleLookup | undefined = this.entitlements
      ? (clientId, module) => this.entitlements!.hasModule(clientId, module)
      : undefined;
    if (
      !(await scopeHasModule(
        scope,
        LOOKUP_MODULES[name]?.(scope.role),
        entitled,
      ))
    )
      return {
        unavailable: 'This is not part of the services your company uses.',
      };
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    switch (name) {
      case 'my_work':
        return this.myWork(scope, args, refs);
      case 'compliance_due':
        return this.complianceDue(scope, args, refs);
      case 'expiring_registrations':
        return this.expiringRegistrations(scope, args, refs);
      case 'audit_status':
        return this.auditStatus(scope, args, refs);
      case 'open_corrections':
        return this.openCorrections(scope, refs);
      case 'compliance_score':
        return this.complianceScore(scope, args, refs);
      case 'find_document':
        return this.findDocument(scope, args, refs);
      case 'payroll_runs':
        return this.payrollRuns(scope, args, refs);
      case 'my_leave':
        return this.myLeave(scope, refs);
      case 'my_attendance':
        return this.myAttendance(scope, args, refs);
      case 'my_payslips':
        return this.myPayslips(scope, refs);
      case 'waiting_items':
        return waitingItems(this.db, scope, args, refs, entitled);
      default:
        return { error: `Unknown lookup ${name}` };
    }
  }

  /* ── My Work (system_tasks) ─────────────────────────────────────── */
  async myWork(scope: AssistantScope, args: ToolArgs, refs: CitationCollector) {
    const today = operationalDate();
    const params: unknown[] = [];
    const add = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    // Same queue mapping as the Task Center.
    const queueRoles =
      scope.role === 'CEO'
        ? ['ADMIN']
        : scope.role === 'CCO'
          ? ['CCO', 'ADMIN']
          : scope.role === 'PAYROLL'
            ? ['PAYROLL', 'ADMIN']
            : [scope.role];
    const where = [
      `t.assigned_role = ANY(${add(queueRoles)}::text[])`,
      `(t.assigned_user_id = ${add(scope.userId)}::uuid OR t.assigned_user_id IS NULL)`,
      `t.status NOT IN ('CLOSED', 'CANCELLED')`,
      currentFilingTaskSql,
    ];
    if (scope.role === 'PAYROLL') where.push(`t.module = 'PAYROLL'`);
    if (scope.kind === 'CONTRACTOR')
      where.push(`t.contractor_id = ${add(scope.contractorUserId)}::uuid`);
    else
      where.push(
        scopePredicate(scope, params, {
          client: 't.client_id',
          branch: 't.branch_id',
        }),
      );
    if (args.overdue_only === true)
      where.push(
        `t.due_date IS NOT NULL AND t.due_date::date < ${add(today)}::date`,
      );
    const rows: any[] = await this.db.query(
      `SELECT t.id, t.module, t.title, t.priority, t.status, t.due_date::text AS due_date,
              c.client_name, b.branchname, COUNT(*) OVER() AS total
         FROM system_tasks t
         LEFT JOIN clients c ON c.id = t.client_id
         LEFT JOIN client_branches b ON b.id = t.branch_id
        WHERE ${where.join(' AND ')}
        ORDER BY (t.due_date IS NOT NULL AND t.due_date::date < CURRENT_DATE) DESC,
                 t.due_date ASC NULLS LAST, t.created_at DESC
        LIMIT ${ROW_LIMIT}`,
      params,
    );
    return {
      total: Number(rows[0]?.total ?? 0),
      today,
      items: rows.map((r) => ({
        ref: refs.add({
          kind: 'TASK',
          id: String(r.id),
          label: clip(r.title, 90) || 'Task',
          detail: [day(r.due_date) && `Due ${day(r.due_date)}`, r.status]
            .filter(Boolean)
            .join(' · '),
        }),
        title: clip(r.title),
        module: r.module,
        priority: r.priority,
        status: r.status,
        dueDate: day(r.due_date),
        overdue: !!(day(r.due_date) && day(r.due_date)! < today),
        company: r.client_name || null,
        branch: r.branchname || null,
      })),
    };
  }

  /* ── Compliance tasks due / overdue ─────────────────────────────── */
  async complianceDue(
    scope: AssistantScope,
    args: ToolArgs,
    refs: CitationCollector,
  ) {
    const today = operationalDate();
    const until = addCalendarDays(today, int(args.days_ahead, 30, 0, 90));
    const params: unknown[] = [];
    const predicate = scopePredicate(scope, params, {
      client: 'ct.client_id',
      branch: 'ct.branch_id',
    });
    params.push(args.overdue_only === true ? today : until, today);
    const untilP = `$${params.length - 1}`;
    const todayP = `$${params.length}`;
    const rows: any[] = await this.db.query(
      `SELECT ct.id, ct.title, ct.status, ct.due_date::text AS due_date, ct.branch_id,
              c.client_name, b.branchname, COUNT(*) OVER() AS total,
              COUNT(*) FILTER (WHERE ct.due_date < ${todayP}::date) OVER() AS overdue_total
         FROM compliance_tasks ct
         LEFT JOIN clients c ON c.id = ct.client_id
         LEFT JOIN client_branches b ON b.id = ct.branch_id
        WHERE ${predicate}
          AND ct.status IN ('PENDING', 'IN_PROGRESS', 'REJECTED', 'OVERDUE')
          AND ct.due_date ${args.overdue_only === true ? '<' : '<='} ${untilP}::date
          AND (b.id IS NULL OR b.isdeleted = false)
        ORDER BY ct.due_date ASC, ct.id ASC
        LIMIT ${ROW_LIMIT}`,
      params,
    );
    return {
      today,
      windowEnd: until,
      total: Number(rows[0]?.total ?? 0),
      overdueTotal: Number(rows[0]?.overdue_total ?? 0),
      items: rows.map((r) => ({
        ref: refs.add({
          kind: 'COMPLIANCE_TASK',
          id: String(r.id),
          label: clip(r.title, 90) || 'Compliance task',
          detail: [r.branchname, `Due ${day(r.due_date)}`, r.status]
            .filter(Boolean)
            .join(' · '),
        }),
        title: clip(r.title),
        status: r.status,
        dueDate: day(r.due_date),
        overdue: day(r.due_date)! < today,
        company: r.client_name || null,
        branch: r.branchname || null,
      })),
    };
  }

  /* ── Licences / registrations expiring ──────────────────────────── */
  async expiringRegistrations(
    scope: AssistantScope,
    args: ToolArgs,
    refs: CitationCollector,
  ) {
    const today = operationalDate();
    const until = addCalendarDays(today, int(args.days_ahead, 60, 0, 365));
    const params: unknown[] = [];
    const predicate = scopePredicate(scope, params, {
      client: 'r.client_id',
      branch: 'r.branch_id',
    });
    params.push(until);
    const rows: any[] = await this.db.query(
      `SELECT r.id, r.type, r.registration_number, r.authority, r.status,
              r.expiry_date::text AS expiry_date, c.client_name, b.branchname,
              COUNT(*) OVER() AS total
         FROM branch_registrations r
         JOIN client_branches b ON b.id = r.branch_id AND b.isdeleted = false
         LEFT JOIN clients c ON c.id = r.client_id
        WHERE ${predicate}
          AND r.expiry_date IS NOT NULL
          AND r.expiry_date <= $${params.length}::date
          AND UPPER(COALESCE(r.status, '')) NOT IN ('RENEWED', 'INACTIVE', 'CANCELLED', 'SURRENDERED', 'CLOSED')
        ORDER BY r.expiry_date ASC, r.id ASC
        LIMIT ${ROW_LIMIT}`,
      params,
    );
    return {
      today,
      windowEnd: until,
      total: Number(rows[0]?.total ?? 0),
      items: rows.map((r) => ({
        ref: refs.add({
          kind: 'REGISTRATION',
          id: String(r.id),
          label: clip(
            `${r.type}${r.branchname ? ' – ' + r.branchname : ''}`,
            90,
          )!,
          detail: `Expires ${day(r.expiry_date)}`,
        }),
        type: clip(r.type, 80),
        number: clip(r.registration_number, 60),
        authority: clip(r.authority, 80),
        expiryDate: day(r.expiry_date),
        expired: day(r.expiry_date)! < today,
        company: r.client_name || null,
        branch: r.branchname || null,
      })),
    };
  }

  /** Audit visibility: company scope, plus own-assignment for auditors / contractors. */
  private auditPredicate(scope: AssistantScope, params: unknown[]) {
    const parts: string[] = [actualAuditSql('a'), `a.status <> 'CANCELLED'`];
    if (scope.kind === 'CONTRACTOR') {
      params.push(scope.contractorUserId);
      parts.push(`a.contractor_user_id = $${params.length}::uuid`);
    } else {
      parts.push(
        scopePredicate(scope, params, {
          client: 'a.client_id',
          branch: 'a.branch_id',
        }),
      );
    }
    if (scope.role === 'AUDITOR') {
      params.push(scope.userId);
      parts.push(`a.assigned_auditor_id = $${params.length}::uuid`);
    }
    return parts.join(' AND ');
  }

  /* ── Audit status ───────────────────────────────────────────────── */
  async auditStatus(
    scope: AssistantScope,
    args: ToolArgs,
    refs: CitationCollector,
  ) {
    const params: unknown[] = [];
    const predicate = this.auditPredicate(scope, params);
    const external = EXTERNAL.includes(scope.role);
    const openOnly = args.open_only !== false;
    const rows: any[] = await this.db.query(
      `SELECT a.id, a.audit_code, a.audit_type, a.period_code, a.status,
              a.due_date::text AS due_date, a.score, c.client_name, b.branchname,
              (SELECT COUNT(*) FROM audit_non_compliances nc
                WHERE nc.audit_id = a.id AND nc.status NOT IN ('ACCEPTED', 'CLOSED')
                  ${external ? 'AND nc.published_at IS NOT NULL' : ''}) AS open_ncs,
              COUNT(*) OVER() AS total
         FROM audits a
         LEFT JOIN clients c ON c.id = a.client_id
         LEFT JOIN client_branches b ON b.id = a.branch_id
        WHERE ${predicate}
          ${openOnly ? `AND a.status <> 'CLOSED'` : `AND a.created_at >= NOW() - INTERVAL '365 days'`}
        ORDER BY a.due_date ASC NULLS LAST, a.created_at DESC
        LIMIT ${ROW_LIMIT}`,
      params,
    );
    const finalStates = [
      'SUBMITTED',
      'CORRECTION_PENDING',
      'REVERIFICATION_PENDING',
      'CLOSED',
      'COMPLETED',
    ];
    return {
      total: Number(rows[0]?.total ?? 0),
      items: rows.map((r) => ({
        ref: refs.add({
          kind: 'AUDIT',
          id: String(r.id),
          label: clip(
            [r.audit_code || r.audit_type, r.period_code, r.branchname]
              .filter(Boolean)
              .join(' · '),
            90,
          )!,
          detail: r.status,
        }),
        code: r.audit_code,
        type: r.audit_type,
        period: r.period_code,
        status: r.status,
        dueDate: day(r.due_date),
        // Clients see a score only once the audit is final; working scores move.
        score:
          r.score == null || (external && !finalStates.includes(r.status))
            ? null
            : Number(r.score),
        openCorrections: Number(r.open_ncs ?? 0),
        company: r.client_name || null,
        branch: r.branchname || null,
      })),
    };
  }

  /* ── Open corrections (NCs) ─────────────────────────────────────── */
  async openCorrections(scope: AssistantScope, refs: CitationCollector) {
    const params: unknown[] = [];
    const predicate = this.auditPredicate(scope, params);
    const external = EXTERNAL.includes(scope.role);
    const rows: any[] = await this.db.query(
      `SELECT nc.id, nc.audit_id, nc.document_name, nc.remark, nc.status,
              nc.due_date::text AS due_date, a.audit_code, a.period_code,
              c.client_name, b.branchname, COUNT(*) OVER() AS total
         FROM audit_non_compliances nc
         JOIN audits a ON a.id = nc.audit_id
         LEFT JOIN clients c ON c.id = a.client_id
         LEFT JOIN client_branches b ON b.id = a.branch_id
        WHERE ${predicate}
          AND nc.status NOT IN ('ACCEPTED', 'CLOSED')
          ${external ? 'AND nc.published_at IS NOT NULL' : ''}
        ORDER BY nc.due_date ASC NULLS LAST, nc.raised_at ASC
        LIMIT ${ROW_LIMIT}`,
      params,
    );
    return {
      total: Number(rows[0]?.total ?? 0),
      items: rows.map((r) => ({
        ref: refs.add({
          kind: 'NC',
          id: String(r.id),
          auditId: String(r.audit_id),
          label: clip(r.document_name || 'Audit correction', 90)!,
          detail: [r.audit_code, r.status].filter(Boolean).join(' · '),
        }),
        document: clip(r.document_name, 120),
        remark: clip(r.remark, 240),
        status: r.status,
        dueDate: day(r.due_date),
        audit: [r.audit_code, r.period_code].filter(Boolean).join(' '),
        company: r.client_name || null,
        branch: r.branchname || null,
      })),
    };
  }

  /* ── Compliance score + why ─────────────────────────────────────── */
  async complianceScore(
    scope: AssistantScope,
    args: ToolArgs,
    refs: CitationCollector,
  ) {
    const [cy, cm] = operationalDate().split('-').map(Number);
    const month = int(args.month, cm, 1, 12);
    const year = int(args.year, cy, 2000, 2100);
    const from = `${year}-${String(month).padStart(2, '0')}-01`;
    const params: unknown[] = [];
    const predicate = scopePredicate(scope, params, {
      client: 'ct.client_id',
      branch: 'ct.branch_id',
    });
    params.push(from);
    const fromP = `$${params.length}`;
    const [counts]: any[] = await this.db.query(
      `SELECT COUNT(*) FILTER (WHERE ct.status <> 'NOT_APPLICABLE') AS applicable,
              COUNT(*) FILTER (WHERE ct.status = 'APPROVED') AS approved,
              COUNT(*) FILTER (WHERE ct.status = 'SUBMITTED') AS submitted,
              COUNT(*) FILTER (WHERE ct.status IN ('PENDING', 'IN_PROGRESS') AND ct.due_date >= CURRENT_DATE) AS pending,
              COUNT(*) FILTER (WHERE ct.status = 'REJECTED') AS rejected,
              COUNT(*) FILTER (WHERE ct.status = 'OVERDUE' OR (ct.status IN ('PENDING', 'IN_PROGRESS') AND ct.due_date < CURRENT_DATE)) AS overdue
         FROM compliance_tasks ct
         LEFT JOIN client_branches b ON b.id = ct.branch_id
        WHERE ${predicate}
          AND ct.due_date >= ${fromP}::date
          AND ct.due_date < (${fromP}::date + INTERVAL '1 month')
          AND (b.id IS NULL OR b.isdeleted = false)`,
      params,
    );
    const gaps: any[] = await this.db.query(
      `SELECT ct.id, ct.title, ct.status, ct.due_date::text AS due_date, b.branchname
         FROM compliance_tasks ct
         LEFT JOIN client_branches b ON b.id = ct.branch_id
        WHERE ${predicate}
          AND ct.due_date >= ${fromP}::date
          AND ct.due_date < (${fromP}::date + INTERVAL '1 month')
          AND (b.id IS NULL OR b.isdeleted = false)
          AND (ct.status IN ('OVERDUE', 'REJECTED')
               OR (ct.status IN ('PENDING', 'IN_PROGRESS') AND ct.due_date < CURRENT_DATE))
        ORDER BY ct.due_date ASC, ct.id ASC
        LIMIT 6`,
      params,
    );
    const auditParams: unknown[] = [];
    const auditPredicate = this.auditPredicate(scope, auditParams);
    const [audit]: any[] = await this.db.query(
      `SELECT ROUND(AVG(a.score)::numeric, 1) AS avg_score, COUNT(*) AS audits
         FROM audits a
        WHERE ${auditPredicate}
          AND a.score IS NOT NULL
          AND a.status IN ('SUBMITTED', 'CORRECTION_PENDING', 'REVERIFICATION_PENDING', 'CLOSED', 'COMPLETED')
          AND a.created_at >= NOW() - INTERVAL '365 days'`,
      auditParams,
    );
    const applicable = Number(counts?.applicable ?? 0);
    const approved = Number(counts?.approved ?? 0);
    return {
      period: { month, year },
      basis:
        'Approved compliance tasks ÷ applicable tasks (not-applicable excluded) whose due date falls in the month.',
      scorePercent: applicable
        ? Math.round((approved / applicable) * 100)
        : null,
      applicable,
      approved,
      submittedAwaitingReview: Number(counts?.submitted ?? 0),
      pendingNotYetDue: Number(counts?.pending ?? 0),
      rejected: Number(counts?.rejected ?? 0),
      overdue: Number(counts?.overdue ?? 0),
      biggestGaps: gaps.map((r) => ({
        ref: refs.add({
          kind: 'COMPLIANCE_TASK',
          id: String(r.id),
          label: clip(r.title, 90) || 'Compliance task',
          detail: [r.branchname, r.status].filter(Boolean).join(' · '),
        }),
        title: clip(r.title),
        status: r.status,
        dueDate: day(r.due_date),
        branch: r.branchname || null,
      })),
      auditAverageLast12Months:
        audit?.avg_score == null ? null : Number(audit.avg_score),
      finalAuditsCounted: Number(audit?.audits ?? 0),
    };
  }

  /* ── Find a document ────────────────────────────────────────────── */
  async findDocument(
    scope: AssistantScope,
    args: ToolArgs,
    refs: CitationCollector,
  ) {
    const words = (typeof args.text === 'string' ? args.text : '')
      .toLowerCase()
      .replace(/[^a-z0-9 /-]/g, ' ')
      .split(/\s+/)
      .filter(
        (w) =>
          w.length >= 2 &&
          !['the', 'of', 'for', 'and', 'my', 'our'].includes(w),
      )
      .slice(0, 5);
    if (!words.length)
      return { items: [], note: 'Give a document name or type to search for.' };
    // Each word must match somewhere; LIKE wildcards cannot be injected (stripped above).
    const match = (cols: string[], params: unknown[]) =>
      words
        .map((w) => {
          params.push(`%${w}%`);
          const p = `$${params.length}`;
          return `(${cols.map((c) => `LOWER(COALESCE(${c}, '')) LIKE ${p}`).join(' OR ')})`;
        })
        .join(' AND ');

    const regParams: unknown[] = [];
    const regScope = scopePredicate(scope, regParams, {
      client: 'r.client_id',
      branch: 'r.branch_id',
    });
    const regMatch = match(
      ['r.type', 'r.registration_number', 'r.authority', 'b.branchname'],
      regParams,
    );
    const regs: any[] = await this.db.query(
      `SELECT r.id, r.type, r.registration_number, r.expiry_date::text AS expiry_date, b.branchname
         FROM branch_registrations r
         JOIN client_branches b ON b.id = r.branch_id AND b.isdeleted = false
        WHERE ${regScope} AND ${regMatch}
        ORDER BY r.expiry_date DESC NULLS LAST LIMIT 8`,
      regParams,
    );
    const docParams: unknown[] = [];
    const docScope = scopePredicate(scope, docParams, {
      client: 'd.client_id',
      branch: 'd.branch_id',
    });
    const docMatch = match(
      ['d.doc_type', 'd.category', 'd.file_name', 'b.branchname'],
      docParams,
    );
    const docs: any[] = await this.db.query(
      `SELECT d.id, d.doc_type, d.category, d.file_name, d.status, d.period_year, d.period_month, b.branchname
         FROM branch_documents d
         JOIN client_branches b ON b.id = d.branch_id AND b.isdeleted = false
        WHERE ${docScope} AND ${docMatch}
        ORDER BY d.created_at DESC LIMIT 8`,
      docParams,
    );
    return {
      registrations: regs.map((r) => ({
        ref: refs.add({
          kind: 'REGISTRATION',
          id: String(r.id),
          label: clip(
            `${r.type}${r.branchname ? ' – ' + r.branchname : ''}`,
            90,
          )!,
          detail: r.expiry_date ? `Expires ${day(r.expiry_date)}` : undefined,
        }),
        type: clip(r.type, 80),
        number: clip(r.registration_number, 60),
        expiryDate: day(r.expiry_date),
        branch: r.branchname,
      })),
      documents: docs.map((d) => ({
        ref: refs.add({
          kind: 'BRANCH_DOCUMENT',
          id: String(d.id),
          label: clip(d.file_name || d.doc_type, 90) || 'Document',
          detail: [d.branchname, d.status].filter(Boolean).join(' · '),
        }),
        type: clip(d.doc_type, 80),
        category: clip(d.category, 60),
        fileName: clip(d.file_name, 120),
        period: d.period_year
          ? `${d.period_year}${d.period_month ? '-' + String(d.period_month).padStart(2, '0') : ''}`
          : null,
        status: d.status,
        branch: d.branchname,
      })),
    };
  }

  /* ── Payroll runs ───────────────────────────────────────────────── */
  async payrollRuns(
    scope: AssistantScope,
    args: ToolArgs,
    refs: CitationCollector,
  ) {
    const params: unknown[] = [];
    const where = [
      scopePredicate(scope, params, {
        client: 'r.client_id',
        branch: 'r.branch_id',
      }),
    ];
    if (args.year !== undefined) {
      params.push(int(args.year, 0, 2000, 2100));
      where.push(`r.period_year = $${params.length}`);
    }
    if (args.month !== undefined) {
      params.push(int(args.month, 1, 1, 12));
      where.push(`r.period_month = $${params.length}`);
    }
    const rows: any[] = await this.db.query(
      `SELECT r.id, r.period_year, r.period_month, r.status, r.payroll_category, r.title,
              r.rejection_reason, c.client_name, b.branchname,
              (SELECT COUNT(*) FROM payroll_run_employees e WHERE e.run_id = r.id) AS employees,
              COUNT(*) OVER() AS total
         FROM payroll_runs r
         LEFT JOIN clients c ON c.id = r.client_id
         LEFT JOIN client_branches b ON b.id = r.branch_id
        WHERE ${where.join(' AND ')}
        ORDER BY r.period_year DESC, r.period_month DESC, r.created_at DESC
        LIMIT ${ROW_LIMIT}`,
      params,
    );
    return {
      total: Number(rows[0]?.total ?? 0),
      items: rows.map((r) => {
        const period = `${r.period_year}-${String(r.period_month).padStart(2, '0')}`;
        return {
          ref: refs.add({
            kind: 'PAYROLL_RUN',
            id: String(r.id),
            label: clip(`${r.client_name || 'Payroll'} · ${period}`, 90)!,
            detail: r.status,
          }),
          period,
          status: r.status,
          category: r.payroll_category,
          title: clip(r.title, 80),
          rejectionReason: clip(r.rejection_reason, 200),
          employees: Number(r.employees ?? 0),
          company: r.client_name || null,
          branch: r.branchname || null,
        };
      }),
    };
  }

  /* ── ESS: own leave / attendance / payslips ─────────────────────── */
  private employeeScope(scope: AssistantScope) {
    return scope.kind === 'EMPLOYEE' ? scope : null;
  }

  async myLeave(scope: AssistantScope, refs: CitationCollector) {
    const emp = this.employeeScope(scope);
    if (!emp)
      return { unavailable: 'Only available in Employee Self Service.' };
    const year = Number(operationalDate().slice(0, 4));
    const balances: any[] = await this.db.query(
      `SELECT leave_type, opening, accrued, used, available
         FROM leave_balances
        WHERE employee_id = $1::uuid AND client_id = $2::uuid AND year = $3
        ORDER BY leave_type`,
      [emp.employeeId, emp.clientId, year],
    );
    const apps: any[] = await this.db.query(
      `SELECT id, leave_type, from_date::text AS from_date, to_date::text AS to_date,
              total_days, status, rejection_reason
         FROM leave_applications
        WHERE employee_id = $1::uuid AND client_id = $2::uuid
        ORDER BY from_date DESC LIMIT 10`,
      [emp.employeeId, emp.clientId],
    );
    return {
      year,
      balances: balances.map((b) => ({
        leaveType: b.leave_type,
        opening: Number(b.opening),
        accrued: Number(b.accrued),
        used: Number(b.used),
        available: Number(b.available),
      })),
      applications: apps.map((a) => ({
        ref: refs.add({
          kind: 'LEAVE',
          id: String(a.id),
          label: `${a.leave_type} ${day(a.from_date)} → ${day(a.to_date)}`,
          detail: a.status,
        }),
        leaveType: a.leave_type,
        from: day(a.from_date),
        to: day(a.to_date),
        days: Number(a.total_days),
        status: a.status,
        rejectionReason: clip(a.rejection_reason, 160),
      })),
    };
  }

  async myAttendance(
    scope: AssistantScope,
    args: ToolArgs,
    refs: CitationCollector,
  ) {
    const emp = this.employeeScope(scope);
    if (!emp)
      return { unavailable: 'Only available in Employee Self Service.' };
    const today = operationalDate();
    const from = addCalendarDays(today, -int(args.days, 30, 1, 62));
    const rows: any[] = await this.db.query(
      `SELECT id, date::text AS date, status, check_in, check_out, worked_hours, approval_status
         FROM attendance_records
        WHERE employee_id = $1::uuid AND client_id = $2::uuid AND date >= $3::date AND date <= $4::date
        ORDER BY date DESC`,
      [emp.employeeId, emp.clientId, from, today],
    );
    const byStatus: Record<string, number> = {};
    for (const r of rows) byStatus[r.status] = (byStatus[r.status] || 0) + 1;
    return {
      from,
      to: today,
      daysRecorded: rows.length,
      byStatus,
      recent: rows.slice(0, 10).map((r) => ({
        ref: refs.add({
          kind: 'ATTENDANCE',
          id: String(r.id),
          label: `Attendance ${day(r.date)}`,
          detail: r.status,
        }),
        date: day(r.date),
        status: r.status,
        checkIn: r.check_in,
        checkOut: r.check_out,
        workedHours: r.worked_hours == null ? null : Number(r.worked_hours),
        approval: r.approval_status,
      })),
    };
  }

  async myPayslips(scope: AssistantScope, refs: CitationCollector) {
    const emp = this.employeeScope(scope);
    if (!emp)
      return { unavailable: 'Only available in Employee Self Service.' };
    // Same match ESS uses: the employee's own company + employee code.
    const rows: any[] = await this.db.query(
      `SELECT p.id, p.period_year, p.period_month, p.generated_at
         FROM payroll_payslip_archives p
         JOIN employees e ON e.client_id = p.client_id AND e.employee_code = p.employee_code
        WHERE e.id = $1::uuid AND e.client_id = $2::uuid
        ORDER BY p.period_year DESC, p.period_month DESC LIMIT 6`,
      [emp.employeeId, emp.clientId],
    );
    return {
      items: rows.map((r) => {
        const period = `${r.period_year}-${String(r.period_month).padStart(2, '0')}`;
        return {
          ref: refs.add({
            kind: 'PAYSLIP',
            id: String(r.id),
            label: `Payslip ${period}`,
          }),
          period,
          generatedOn: day(
            r.generated_at instanceof Date
              ? r.generated_at.toISOString()
              : r.generated_at,
          ),
        };
      }),
    };
  }
}
