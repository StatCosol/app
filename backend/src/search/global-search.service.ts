import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ReqUser } from '../access/access-scope.service';
import { likeContains, likePrefix } from '../common/db/paginate-qb';
import { SEARCH_DEFAULT_PER_TYPE } from './dto/global-search-query.dto';

export const SEARCH_TYPES = [
  'client',
  'branch',
  'employee',
  'contractor',
  'document',
  'audit',
  'ticket',
  'invoice',
] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

export interface SearchResult {
  type: SearchType;
  id: string;
  title: string;
  subtitle: string | null;
  route: string;
}

export interface SearchResponse {
  query: string;
  results: SearchResult[];
}

/** Positional parameter list: every user value is bound, never interpolated. */
class Params {
  readonly values: unknown[] = [];
  add(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}

/**
 * Row scope for the caller, expressed as SQL predicates.
 *
 * Scope is resolved inside the query (sub-selects on the assignment tables)
 * rather than from token claims, so a stale token can never widen it. A
 * branch-level scope compares a branch column with the user's own active
 * branch mappings; a NULL branch therefore fails closed.
 */
interface Scope {
  client(column: string, p: Params): string;
  branch(column: string, p: Params): string | null;
}

const ALL: Scope = { client: () => 'TRUE', branch: () => null };
const NONE: Scope = { client: () => 'FALSE', branch: () => 'FALSE' };

function clientSubquery(sql: (p: Params) => string): Scope {
  return {
    client: (column, p) => `${column} IN (${sql(p)})`,
    branch: () => null,
  };
}

function singleClient(clientId: string): Scope {
  return {
    client: (column, p) => `${column} = ${p.add(clientId)}::uuid`,
    branch: () => null,
  };
}

function ownBranches(userId: string, clientId: string): Scope {
  return {
    client: (column, p) => `${column} = ${p.add(clientId)}::uuid`,
    branch: (column, p) =>
      `${column} IN (SELECT ub.branch_id FROM user_branches ub JOIN client_branches ubb ON ubb.id = ub.branch_id WHERE ub.user_id = ${p.add(userId)}::uuid AND ubb.clientid = ${p.add(clientId)}::uuid AND ubb.isactive = TRUE AND ubb.isdeleted = FALSE)`,
  };
}

type RouteFn = (row: Row) => string;
interface Row {
  id: string;
  title: string | null;
  subtitle: string | null;
  rank: number | string;
  client_id?: string | null;
}

interface TypeQuery {
  type: SearchType;
  sql: string;
  params: unknown[];
  route: RouteFn;
}

/** What a role may search, where each result opens, and which rows it may see. */
interface RolePlan {
  scope: Scope;
  routes: Partial<Record<SearchType, RouteFn>>;
  /** Extra predicates for row ownership that are not client/branch based. */
  ownAuditor?: boolean;
  ownContractor?: boolean;
  ownTickets?: boolean;
  pfTeamTickets?: boolean;
}

const enc = encodeURIComponent;

@Injectable()
export class GlobalSearchService {
  private readonly logger = new Logger(GlobalSearchService.name);

  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  async search(
    user: ReqUser,
    rawQuery: string,
    perType = SEARCH_DEFAULT_PER_TYPE,
  ): Promise<SearchResponse> {
    const query = (rawQuery ?? '').replace(/\s+/g, ' ').trim();
    const plan = this.planFor(user);
    if (!plan || query.length < 2) return { query, results: [] };

    const queries = this.buildQueries(user, plan, query, perType);
    const settled = await Promise.all(
      queries.map(async (tq) => {
        try {
          const rows: Row[] = await this.ds.query(tq.sql, tq.params);
          return rows.map<SearchResult>((r) => ({
            type: tq.type,
            id: String(r.id),
            title: (r.title ?? '').toString().trim() || '(untitled)',
            subtitle: r.subtitle ? String(r.subtitle) : null,
            route: tq.route(r),
          }));
        } catch (err) {
          // One missing optional table must not blank the whole palette.
          this.logger.warn(
            `Search for ${tq.type} failed: ${(err as Error).message}`,
          );
          return [];
        }
      }),
    );
    return { query, results: settled.flat() };
  }

  /** Role → scope + routable result types. Unknown roles get nothing. */
  planFor(user: ReqUser): RolePlan | null {
    const role = user?.roleCode;
    const userId = user?.id;
    if (!role || !userId) return null;

    switch (role) {
      case 'ADMIN':
        return {
          scope: ALL,
          routes: {
            client: (r) => `/admin/clients/${enc(r.id)}`,
            branch: (r) => `/admin/clients/${enc(String(r.client_id))}`,
            ticket: (r) => `/admin/helpdesk/${enc(r.id)}`,
          },
        };
      case 'CEO':
        return {
          scope: ALL,
          routes: { branch: (r) => `/ceo/branches/${enc(r.id)}` },
        };
      case 'CRM':
        return {
          scope: clientSubquery(
            (p) =>
              `SELECT ca.client_id FROM client_assignments_current ca WHERE ca.assigned_to_user_id = ${p.add(userId)}::uuid`,
          ),
          routes: {
            client: (r) => `/crm/clients/${enc(r.id)}/overview`,
            branch: (r) => `/crm/clients/${enc(String(r.client_id))}/branches`,
            contractor: (r) =>
              `/crm/clients/${enc(String(r.client_id))}/contractors`,
            document: (r) =>
              `/crm/clients/${enc(String(r.client_id))}/compliance-docs`,
            audit: (r) => `/crm/audits?auditId=${enc(r.id)}`,
            ticket: () => '/crm/helpdesk',
          },
        };
      case 'AUDITOR':
        return {
          scope: clientSubquery(
            (p) =>
              `SELECT ca.client_id FROM client_assignments_current ca WHERE ca.assigned_to_user_id = ${p.add(userId)}::uuid`,
          ),
          ownAuditor: true,
          routes: {
            audit: (r) => `/auditor/audits/${enc(r.id)}/workspace`,
          },
        };
      case 'PAYROLL':
        return {
          scope: clientSubquery(
            (p) =>
              `SELECT pca.client_id FROM payroll_client_assignments pca WHERE pca.payroll_user_id = ${p.add(userId)}::uuid AND pca.status = 'ACTIVE' AND pca.end_date IS NULL`,
          ),
          routes: {
            client: (r) => `/payroll/clients/${enc(r.id)}/overview`,
            employee: (r) =>
              `/payroll/clients/${enc(String(r.client_id))}/employees/${enc(r.id)}`,
          },
        };
      case 'CLIENT': {
        if (!user.clientId) return null;
        if (user.userType === 'BRANCH') {
          return {
            scope: ownBranches(userId, user.clientId),
            routes: {
              employee: (r) => `/branch/employees/${enc(r.id)}`,
              contractor: () => '/branch/contractors',
              document: () => '/branch/compliance-library',
              audit: (r) => `/branch/audits?auditId=${enc(r.id)}`,
              ticket: () => '/branch/helpdesk',
            },
          };
        }
        return {
          scope: singleClient(user.clientId),
          routes: {
            branch: (r) => `/client/branches/${enc(r.id)}`,
            employee: (r) => `/client/employees/${enc(r.id)}`,
            contractor: () => '/client/contractors',
            document: () => '/client/compliance/library',
            audit: (r) => `/client/audits?auditId=${enc(r.id)}`,
            ticket: (r) => `/client/queries/${enc(r.id)}`,
          },
        };
      }
      case 'BRANCH_DESK':
        if (!user.clientId) return null;
        return {
          scope: ownBranches(userId, user.clientId),
          routes: {
            employee: (r) => `/branch/employees/${enc(r.id)}`,
            document: () => '/branch/compliance-library',
            audit: (r) => `/branch/audits?auditId=${enc(r.id)}`,
          },
        };
      case 'CONTRACTOR':
        if (!user.clientId) return null;
        return {
          scope: singleClient(user.clientId),
          ownContractor: true,
          routes: {
            employee: () => '/contractor/employees',
            audit: (r) => `/contractor/tasks/${enc(r.id)}?type=AUDIT`,
          },
        };
      case 'EMPLOYEE':
        if (!user.clientId) return null;
        return {
          scope: singleClient(user.clientId),
          ownTickets: true,
          routes: { ticket: () => '/ess/helpdesk' },
        };
      case 'PF_TEAM':
        return {
          scope: ALL,
          pfTeamTickets: true,
          routes: { ticket: (r) => `/pf-team/tickets/${enc(r.id)}` },
        };
      case 'ACCOUNTS':
        // Billing only: finance never navigates into the admin (IT) module.
        return {
          scope: ALL,
          routes: {
            client: () => '/accounts/clients',
            invoice: (r) => `/accounts/invoices/${enc(r.id)}`,
          },
        };
      default:
        // CCO, SALES, PAYDEK, time office…: page shortcuts only.
        return { scope: NONE, routes: {} };
    }
  }

  private buildQueries(
    user: ReqUser,
    plan: RolePlan,
    query: string,
    perType: number,
  ): TypeQuery[] {
    const out: TypeQuery[] = [];
    for (const type of SEARCH_TYPES) {
      const route = plan.routes[type];
      if (!route) continue;
      const p = new Params();
      const contains = p.add(likeContains(query));
      const prefix = p.add(likePrefix(query));
      const exact = p.add(query.toLowerCase());
      const sql = this.sqlFor(type, user, plan, p, {
        contains,
        prefix,
        exact,
      });
      if (!sql) continue;
      const limit = p.add(perType);
      out.push({
        type,
        sql: `${sql} LIMIT ${limit}`,
        params: p.values,
        route,
      });
    }
    return out;
  }

  private sqlFor(
    type: SearchType,
    user: ReqUser,
    plan: RolePlan,
    p: Params,
    m: { contains: string; prefix: string; exact: string },
  ): string | null {
    const { scope } = plan;
    const both = (clientCol: string, branchCol: string | null) => {
      const parts = [scope.client(clientCol, p)];
      const b = branchCol ? scope.branch(branchCol, p) : null;
      if (b) parts.push(b);
      return parts.join(' AND ');
    };
    const branchScoped = scope.branch('x', new Params()) !== null;

    switch (type) {
      case 'client':
        if (user.roleCode === 'ACCOUNTS') {
          return `SELECT bc.id, bc.legal_name AS title,
                    concat_ws(' · ', bc.billing_code, bc.trade_name) AS subtitle,
                    CASE WHEN lower(bc.billing_code) = ${m.exact} THEN 0
                         WHEN bc.legal_name ILIKE ${m.prefix} THEN 1 ELSE 2 END AS rank
               FROM billing_clients bc
              WHERE (bc.legal_name ILIKE ${m.contains} OR bc.trade_name ILIKE ${m.contains}
                     OR bc.billing_code ILIKE ${m.contains})
              ORDER BY rank, bc.legal_name`;
        }
        if (branchScoped) return null;
        return `SELECT c.id, c.client_name AS title, c.client_code AS subtitle, c.id AS client_id,
                  CASE WHEN lower(c.client_code) = ${m.exact} THEN 0
                       WHEN c.client_name ILIKE ${m.prefix} THEN 1 ELSE 2 END AS rank
             FROM clients c
            WHERE c.is_deleted IS NOT TRUE
              AND (c.client_name ILIKE ${m.contains} OR c.client_code ILIKE ${m.contains})
              AND ${both('c.id', null)}
            ORDER BY rank, c.client_name`;

      case 'branch':
        return `SELECT b.id, b.branchname AS title,
                  concat_ws(' · ', b.branch_code, c.client_name) AS subtitle, b.clientid AS client_id,
                  CASE WHEN lower(b.branch_code) = ${m.exact} THEN 0
                       WHEN b.branchname ILIKE ${m.prefix} THEN 1 ELSE 2 END AS rank
             FROM client_branches b
             JOIN clients c ON c.id = b.clientid
            WHERE b.isdeleted IS NOT TRUE AND c.is_deleted IS NOT TRUE
              AND (b.branchname ILIKE ${m.contains} OR b.branch_code ILIKE ${m.contains})
              AND ${both('b.clientid', 'b.id')}
            ORDER BY rank, b.branchname`;

      case 'employee':
        if (plan.ownContractor) {
          // A contractor sees only the workers they registered.
          return `SELECT ce.id, ce.name AS title,
                    concat_ws(' · ', ce.employee_code, ce.designation) AS subtitle, ce.client_id,
                    CASE WHEN lower(ce.employee_code) = ${m.exact} THEN 0
                         WHEN ce.name ILIKE ${m.prefix} THEN 1 ELSE 2 END AS rank
               FROM contractor_employees ce
              WHERE ce.contractor_user_id = ${p.add(user.id)}::uuid
                AND ${both('ce.client_id', null)}
                AND (ce.name ILIKE ${m.contains} OR ce.employee_code ILIKE ${m.contains})
              ORDER BY rank, ce.name`;
        }
        return `SELECT e.id, e.name AS title,
                  concat_ws(' · ', e.employee_code, b.branchname, c.client_name) AS subtitle, e.client_id,
                  CASE WHEN lower(e.employee_code) = ${m.exact} THEN 0
                       WHEN e.name ILIKE ${m.prefix} THEN 1 ELSE 2 END
                  + CASE WHEN e.is_active IS FALSE THEN 3 ELSE 0 END AS rank
             FROM employees e
             JOIN clients c ON c.id = e.client_id
             LEFT JOIN client_branches b ON b.id = e.branch_id
            WHERE (e.name ILIKE ${m.contains} OR e.employee_code ILIKE ${m.contains})
              AND ${both('e.client_id', 'e.branch_id')}
            ORDER BY rank, e.name`;

      case 'contractor': {
        const branchFilter = scope.branch('ce.branch_id', p);
        const branchClause = branchFilter
          ? `AND EXISTS (SELECT 1 FROM contractor_employees ce WHERE ce.contractor_user_id = u.id AND ${branchFilter})`
          : '';
        return `SELECT u.id, u.name AS title,
                  concat_ws(' · ', u.user_code, c.client_name) AS subtitle, u.client_id,
                  CASE WHEN lower(u.user_code) = ${m.exact} THEN 0
                       WHEN u.name ILIKE ${m.prefix} THEN 1 ELSE 2 END AS rank
             FROM users u
             JOIN roles r ON r.id = u.role_id
             JOIN clients c ON c.id = u.client_id
            WHERE r.code = 'CONTRACTOR' AND u.deleted_at IS NULL
              AND (u.name ILIKE ${m.contains} OR u.user_code ILIKE ${m.contains})
              AND ${both('u.client_id', null)}
              ${branchClause}
            ORDER BY rank, u.name`;
      }

      case 'document':
        return `SELECT d.id, d.return_name AS title,
                  concat_ws(' · ', d.uploaded_file_name, b.branchname, c.client_name) AS subtitle,
                  d.company_id AS client_id,
                  CASE WHEN lower(d.return_code) = ${m.exact} THEN 0
                       WHEN d.return_name ILIKE ${m.prefix} THEN 1 ELSE 2 END AS rank
             FROM compliance_documents d
             JOIN clients c ON c.id = d.company_id
             LEFT JOIN client_branches b ON b.id = d.branch_id
            WHERE (d.return_name ILIKE ${m.contains} OR d.return_code ILIKE ${m.contains}
                   OR d.uploaded_file_name ILIKE ${m.contains})
              AND ${both('d.company_id', 'd.branch_id')}
            ORDER BY rank, d.period_year DESC, d.return_name`;

      case 'audit': {
        const own: string[] = [];
        if (plan.ownAuditor)
          own.push(`a.assigned_auditor_id = ${p.add(user.id)}::uuid`);
        if (plan.ownContractor)
          own.push(`a.contractor_user_id = ${p.add(user.id)}::uuid`);
        return `SELECT a.id, a.audit_code AS title,
                  concat_ws(' · ', a.audit_type::text, a.period_code, c.client_name, a.status) AS subtitle,
                  a.client_id,
                  CASE WHEN lower(a.audit_code) = ${m.exact} THEN 0
                       WHEN a.audit_code ILIKE ${m.prefix} THEN 1 ELSE 2 END AS rank
             FROM audits a
             JOIN clients c ON c.id = a.client_id
            WHERE a.audit_code ILIKE ${m.contains}
              AND ${both('a.client_id', 'a.branch_id')}
              ${own.map((o) => `AND ${o}`).join(' ')}
            ORDER BY rank, a.audit_code DESC`;
      }

      case 'ticket': {
        const own: string[] = [];
        if (plan.ownTickets)
          own.push(`t.created_by_user_id = ${p.add(user.id)}::uuid`);
        if (plan.pfTeamTickets)
          own.push(
            `t.category IN ('PF', 'ESI', 'PAYSLIP') AND (t.assigned_to_user_id IS NULL OR t.assigned_to_user_id = ${p.add(user.id)}::uuid)`,
          );
        return `SELECT t.id, left(t.description, 90) AS title,
                  concat_ws(' · ', t.category, t.status, c.client_name) AS subtitle, t.client_id,
                  CASE WHEN lower(t.category) = ${m.exact} THEN 0
                       WHEN t.category ILIKE ${m.prefix} THEN 1 ELSE 2 END AS rank
             FROM helpdesk_tickets t
             JOIN clients c ON c.id = t.client_id
            WHERE t.is_test = FALSE
              AND (t.description ILIKE ${m.contains} OR t.category ILIKE ${m.contains}
                   OR t.sub_category ILIKE ${m.contains} OR t.employee_ref ILIKE ${m.contains})
              AND ${both('t.client_id', 't.branch_id')}
              ${own.map((o) => `AND ${o}`).join(' ')}
            ORDER BY rank, t.created_at DESC`;
      }

      case 'invoice':
        return `SELECT i.id, i.invoice_number AS title,
                  concat_ws(' · ', bc.legal_name, i.invoice_date::text, i.invoice_status::text) AS subtitle,
                  CASE WHEN lower(i.invoice_number) = ${m.exact} THEN 0
                       WHEN i.invoice_number ILIKE ${m.prefix} THEN 1 ELSE 2 END AS rank
             FROM invoices i
             JOIN billing_clients bc ON bc.id = i.billing_client_id
            WHERE (i.invoice_number ILIKE ${m.contains} OR bc.legal_name ILIKE ${m.contains}
                   OR bc.trade_name ILIKE ${m.contains})
              AND ${both('bc.client_id', null)}
            ORDER BY rank, i.invoice_date DESC`;
    }
    return null;
  }
}
