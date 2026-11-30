import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AccessScopeService, ReqUser } from '../access/access-scope.service';

/**
 * Who is asking, reduced to the rows they may see.
 *
 * Every Ask StatCo lookup filters by this object in SQL. It is resolved from
 * the signed-in user and the database only — the model never supplies a
 * client, branch, contractor or employee id, so a question (or a prompt
 * injected through a record's text) cannot widen it.
 *
 * Resolution fails closed: anything unrecognised or incomplete becomes NONE,
 * which every lookup treats as "no data".
 */
export type AssistantRole =
  | 'ADMIN'
  | 'CEO'
  | 'CCO'
  | 'CRM'
  | 'AUDITOR'
  | 'PAYROLL'
  | 'PAYDEK'
  | 'CLIENT'
  | 'BRANCH'
  | 'CONTRACTOR'
  | 'EMPLOYEE'
  | 'OTHER';

interface ScopeBase {
  role: AssistantRole;
  userId: string;
}

export type AssistantScope = ScopeBase &
  (
    | { kind: 'ALL' }
    | { kind: 'CLIENTS'; clientIds: string[] }
    | { kind: 'CLIENT'; clientId: string }
    | { kind: 'BRANCHES'; clientId: string; branchIds: string[] }
    | { kind: 'CONTRACTOR'; clientId: string | null; contractorUserId: string }
    | { kind: 'EMPLOYEE'; clientId: string; employeeId: string }
    | { kind: 'NONE' }
  );

export function assistantRole(user: ReqUser): AssistantRole {
  const code = String(user?.roleCode || '').toUpperCase();
  if (
    code === 'BRANCH_DESK' ||
    (code === 'CLIENT' &&
      String(user.userType || '').toUpperCase() === 'BRANCH')
  )
    return 'BRANCH';
  if (
    [
      'ADMIN',
      'CEO',
      'CCO',
      'CRM',
      'AUDITOR',
      'PAYROLL',
      'PAYDEK',
      'CLIENT',
      'CONTRACTOR',
      'EMPLOYEE',
    ].includes(code)
  )
    return code as AssistantRole;
  return 'OTHER';
}

@Injectable()
export class AssistantScopeService {
  constructor(
    private readonly access: AccessScopeService,
    private readonly db: DataSource,
  ) {}

  async resolve(user: ReqUser): Promise<AssistantScope> {
    const userId = user?.userId || user?.id;
    const role = assistantRole(user);
    const none: AssistantScope = { kind: 'NONE', role, userId: userId || '' };
    if (!userId) return none;
    try {
      switch (role) {
        case 'ADMIN':
        case 'CEO':
          return { kind: 'ALL', role, userId };
        case 'CCO': {
          // CCO is "global" in AccessScopeService, but the CCO portal is
          // limited to the companies of the CRMs that report to them.
          const clientIds = await this.access.getCcoClientIds(userId);
          return { kind: 'CLIENTS', role, userId, clientIds: clientIds || [] };
        }
        case 'CRM':
        case 'AUDITOR':
        case 'PAYROLL':
        case 'PAYDEK': {
          const scope = await this.access.getScope(user);
          if (scope.level !== 'clients') return none;
          return {
            kind: 'CLIENTS',
            role,
            userId,
            clientIds: scope.clientIds || [],
          };
        }
        case 'CLIENT':
          return user.clientId
            ? { kind: 'CLIENT', role, userId, clientId: user.clientId }
            : none;
        case 'BRANCH': {
          if (!user.clientId) return none;
          // Re-read the mapping and keep only live branches of the user's own
          // company: a stale token or a mapping to another company's branch
          // must not widen the scope.
          const rows: { id: string }[] = await this.db.query(
            `SELECT b.id FROM user_branches ub
               JOIN client_branches b ON b.id = ub.branch_id
              WHERE ub.user_id = $1 AND b.clientid = $2 AND b.isdeleted = false`,
            [userId, user.clientId],
          );
          const branchIds = rows.map((row) => row.id);
          return branchIds.length
            ? {
                kind: 'BRANCHES',
                role,
                userId,
                clientId: user.clientId,
                branchIds,
              }
            : none;
        }
        case 'CONTRACTOR':
          return {
            kind: 'CONTRACTOR',
            role,
            userId,
            clientId: user.clientId || null,
            contractorUserId: userId,
          };
        case 'EMPLOYEE':
          return user.clientId && user.employeeId
            ? {
                kind: 'EMPLOYEE',
                role,
                userId,
                clientId: user.clientId,
                employeeId: user.employeeId,
              }
            : none;
        default:
          return none;
      }
    } catch {
      return none;
    }
  }
}

/**
 * SQL fragment restricting `clientCol` / `branchCol` to the scope. Pushes its
 * values onto `params` and returns a predicate using their placeholders.
 * Kinds that have no company-level meaning (contractor, employee, none) match
 * nothing — lookups that serve those roles filter on their own keys instead.
 */
export function scopePredicate(
  scope: AssistantScope,
  params: unknown[],
  cols: { client: string; branch?: string },
): string {
  const add = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  switch (scope.kind) {
    case 'ALL':
      return 'TRUE';
    case 'CLIENTS':
      return `${cols.client} = ANY(${add(scope.clientIds)}::uuid[])`;
    case 'CLIENT':
      return `${cols.client} = ${add(scope.clientId)}::uuid`;
    case 'BRANCHES':
      // No branch column means company-level rows: a branch user sees none.
      if (!cols.branch) return 'FALSE';
      return `(${cols.client} = ${add(scope.clientId)}::uuid AND ${cols.branch} = ANY(${add(scope.branchIds)}::uuid[]))`;
    default:
      return 'FALSE';
  }
}
