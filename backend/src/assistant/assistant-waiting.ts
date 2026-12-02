import { DataSource } from 'typeorm';
import { operationalDate } from '../common/operational-date';
import {
  AssistantRole,
  AssistantScope,
  scopePredicate,
} from './assistant-scope.service';
import { actualAuditRequestSql } from '../helpdesk/actual-audit-request';
import type { ServiceModuleCode } from '../service-entitlements/service-entitlements.constants';
import type {
  AssistantToolDefinition,
  CitationCollector,
  CitationKind,
} from './assistant-tools.service';

/**
 * Open work outside the Task Center queue: the approvals and filings that sit
 * in their own module screens. Read-only, and scoped exactly like every other
 * lookup: by the resolved scope in SQL, never by anything the model supplies.
 */
export type WaitingArea =
  | 'LEAVE'
  | 'NOMINATIONS'
  | 'CONTRACTOR_ATTENDANCE'
  | 'NOTICES'
  | 'RETURNS'
  | 'SUPPORT';

const STAFF: AssistantRole[] = ['ADMIN', 'CEO', 'CCO', 'CRM'];
const COMPANY_SIDE: AssistantRole[] = ['CLIENT', 'BRANCH'];
const AREA_LIMIT = 8;

interface AreaSpec {
  area: WaitingArea;
  label: string;
  kind: CitationKind;
  roles: AssistantRole[];
  /**
   * The service module whose own screens show this area to that role. A
   * company that has not bought the module must not see it here either.
   */
  module?: (role: AssistantRole) => ServiceModuleCode | null;
  /** A SELECT of the common columns, already filtered by the scope. */
  sql(scope: AssistantScope, params: unknown[]): string;
}

const text = (value: unknown) =>
  typeof value === 'string'
    ? value.replace(/\s+/g, ' ').trim()
    : typeof value === 'number'
      ? String(value)
      : null;
const day = (value: unknown) => text(value)?.slice(0, 10) || null;

const companyScope = (
  scope: AssistantScope,
  params: unknown[],
  alias: string,
) =>
  scopePredicate(scope, params, {
    client: `${alias}.client_id`,
    branch: `${alias}.branch_id`,
  });

const AREAS: AreaSpec[] = [
  {
    area: 'LEAVE',
    label: 'Leave requests awaiting approval',
    kind: 'LEAVE_REQUEST',
    roles: COMPANY_SIDE,
    module: () => 'EMPLOYEE_COMPLIANCE',
    sql: (scope, params) => `
      SELECT x.id::text AS id,
             COALESCE(e.name, 'Employee') || ' · ' || x.leave_type || ' · ' ||
               x.total_days::text || ' day(s)' AS title,
             x.status, x.from_date::text AS due_date,
             x.client_id, x.branch_id, x.applied_at AS sort_at
        FROM leave_applications x
        LEFT JOIN employees e ON e.id = x.employee_id
       WHERE x.status = 'SUBMITTED' AND ${companyScope(scope, params, 'x')}`,
  },
  {
    area: 'NOMINATIONS',
    label: 'Nominations awaiting approval',
    kind: 'NOMINATION',
    roles: COMPANY_SIDE,
    module: () => 'EMPLOYEE_COMPLIANCE',
    sql: (scope, params) => `
      SELECT x.id::text AS id,
             COALESCE(e.name, 'Employee') || ' · ' || x.nomination_type AS title,
             x.status, NULL::text AS due_date,
             x.client_id, x.branch_id, x.submitted_at AS sort_at
        FROM employee_nominations x
        LEFT JOIN employees e ON e.id = x.employee_id
       WHERE x.status = 'SUBMITTED' AND x.client_id IS NOT NULL
         AND ${companyScope(scope, params, 'x')}`,
  },
  {
    area: 'CONTRACTOR_ATTENDANCE',
    label: 'Contractor attendance',
    kind: 'CONTRACTOR_ATTENDANCE',
    roles: [...COMPANY_SIDE, 'CONTRACTOR'],
    module: (role) => (role === 'CONTRACTOR' ? 'CONTRACTOR_PORTAL' : null),
    sql: (scope, params) => {
      // The branch approves what is PENDING; the vendor redoes what came back.
      let who: string;
      if (scope.kind === 'CONTRACTOR') {
        params.push(scope.contractorUserId);
        who = `x.status = 'RETURNED' AND x.contractor_user_id = $${params.length}::uuid`;
      } else {
        who = `x.status = 'PENDING' AND ${companyScope(scope, params, 'x')}`;
      }
      return `
      SELECT x.id::text AS id,
             COALESCE(u.name, 'Contractor') || ' · ' || x.period_month AS title,
             x.status, NULL::text AS due_date,
             x.client_id, x.branch_id, x.created_at AS sort_at
        FROM contractor_attendance_batches x
        LEFT JOIN users u ON u.id = x.contractor_user_id
       WHERE x.is_current AND ${who}`;
    },
  },
  {
    area: 'NOTICES',
    label: 'Open notices',
    kind: 'NOTICE',
    roles: [...STAFF, ...COMPANY_SIDE],
    module: () => 'EMPLOYEE_COMPLIANCE',
    sql: (scope, params) => `
      SELECT x.id::text AS id,
             x.notice_code || ' · ' || x.subject AS title,
             x.status, x.response_due_date::text AS due_date,
             x.client_id, x.branch_id, x.created_at AS sort_at
        FROM notices x
       WHERE x.status <> 'CLOSED' AND ${companyScope(scope, params, 'x')}`,
  },
  {
    area: 'RETURNS',
    label: 'Statutory returns not yet closed',
    kind: 'RETURN',
    roles: [...STAFF, ...COMPANY_SIDE],
    module: () => 'EMPLOYEE_COMPLIANCE',
    sql: (scope, params) => `
      SELECT x.id::text AS id,
             x.return_type || COALESCE(' · ' || x.period_label, '') AS title,
             x.status, x.due_date::text AS due_date,
             x.client_id, x.branch_id, x.created_at AS sort_at
        FROM compliance_returns x
       WHERE x.is_deleted = false
         AND x.status IN ('PENDING', 'IN_PROGRESS', 'SUBMITTED', 'REJECTED')
         AND ${companyScope(scope, params, 'x')}`,
  },
  {
    area: 'SUPPORT',
    label: 'Open support requests',
    kind: 'TICKET',
    roles: [...STAFF, ...COMPANY_SIDE],
    sql: (scope, params) => `
      SELECT t.id::text AS id,
             t.category || ' · ' || left(t.description, 80) AS title,
             t.status,
             (t.sla_due_at AT TIME ZONE 'Asia/Kolkata')::date::text AS due_date,
             t.client_id, t.branch_id, t.created_at AS sort_at
        FROM helpdesk_tickets t
       WHERE t.is_test = false AND t.status NOT IN ('RESOLVED', 'CLOSED')
         AND ${actualAuditRequestSql()}
         AND ${companyScope(scope, params, 't')}`,
  },
];

export const WAITING_AREAS = AREAS.map((a) => a.area);

export const WAITING_TOOL: AssistantToolDefinition = {
  name: 'waiting_items',
  description:
    'Open approvals and filings outside the My Work queue: leave requests and nominations awaiting approval, contractor attendance awaiting approval (or returned to the vendor), open notices, statutory returns not yet closed, and open support requests. Use together with my_work when the user asks what is pending, due or waiting on them.',
  parameters: {
    type: 'object',
    properties: {
      area: {
        type: 'string',
        enum: WAITING_AREAS,
        description: 'Only this area (default: every area the user may see)',
      },
      overdue_only: { type: 'boolean', description: 'Only overdue items' },
    },
    additionalProperties: false,
  },
  roles: [...STAFF, ...COMPANY_SIDE, 'CONTRACTOR'],
};

export interface WaitingAreaResult {
  area: WaitingArea;
  label: string;
  total: number;
  overdue: number;
  items: Array<Record<string, unknown>>;
}

/**
 * One area failing (for example a table missing on an older database) must
 * not hide the others, so each area is queried and guarded on its own.
 */
export async function waitingItems(
  db: DataSource,
  scope: AssistantScope,
  args: Record<string, unknown>,
  refs: CitationCollector | null,
  /**
   * Whether the user's company has a service module. Asked only for company
   * and contractor users, as the route guard does; StatCo staff are not
   * limited by a client's package. Without it, guarded areas stay hidden.
   */
  entitled?: (clientId: string, module: ServiceModuleCode) => Promise<boolean>,
): Promise<{ today: string; areas: WaitingAreaResult[] }> {
  const today = operationalDate();
  const only = WAITING_AREAS.includes(args.area as WaitingArea)
    ? (args.area as WaitingArea)
    : null;
  const overdueOnly = args.overdue_only === true;
  const areas: WaitingAreaResult[] = [];
  for (const spec of AREAS) {
    if (only && spec.area !== only) continue;
    if (!spec.roles.includes(scope.role) || scope.kind === 'NONE') continue;
    const required = spec.module?.(scope.role) ?? null;
    if (
      required &&
      (scope.kind === 'CLIENT' ||
        scope.kind === 'BRANCHES' ||
        scope.kind === 'CONTRACTOR')
    ) {
      if (!entitled || !scope.clientId) continue;
      if (!(await entitled(scope.clientId, required).catch(() => false)))
        continue;
    }
    // A leave request carries its start date, which is not a deadline.
    const hasDeadline = spec.area !== 'LEAVE';
    if (overdueOnly && !hasDeadline) continue;
    const params: unknown[] = [];
    const inner = spec.sql(scope, params);
    params.push(today);
    const late = hasDeadline
      ? `(q.due_date IS NOT NULL AND q.due_date::date < $${params.length}::date)`
      : `(FALSE AND $${params.length}::date IS NULL)`;
    let rows: any[];
    try {
      rows = await db.query(
        `SELECT q.*, c.client_name, b.branchname,
                COUNT(*) OVER() AS total,
                COUNT(*) FILTER (WHERE ${late}) OVER() AS overdue
           FROM (${inner}) q
           LEFT JOIN clients c ON c.id = q.client_id
           LEFT JOIN client_branches b ON b.id = q.branch_id
          ${overdueOnly ? `WHERE ${late}` : ''}
          ORDER BY ${late} DESC, q.due_date ASC NULLS LAST, q.sort_at ASC NULLS LAST
          LIMIT ${AREA_LIMIT}`,
        params,
      );
    } catch {
      continue;
    }
    if (!rows.length) continue;
    areas.push({
      area: spec.area,
      label: spec.label,
      total: Number(rows[0].total ?? 0),
      overdue: Number(rows[0].overdue ?? 0),
      items: rows.map((r) => {
        const due = day(r.due_date);
        const title = (text(r.title) || spec.label).slice(0, 160);
        const detail = [
          due && (hasDeadline ? `Due ${due}` : `From ${due}`),
          r.status,
        ]
          .filter(Boolean)
          .join(' · ');
        return {
          ...(refs
            ? {
                ref: refs.add({
                  kind: spec.kind,
                  id: String(r.id),
                  label: title.slice(0, 90),
                  detail,
                }),
              }
            : {}),
          id: String(r.id),
          title,
          status: r.status,
          [hasDeadline ? 'dueDate' : 'fromDate']: due,
          overdue: hasDeadline && !!due && due < today,
          company: r.client_name || null,
          branch: r.branchname || null,
        };
      }),
    });
  }
  return { today, areas };
}
