import { ForbiddenException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import type { ServiceModuleCode } from '../service-entitlements/service-entitlements.constants';
import type { AssistantRole, AssistantScope } from './assistant-scope.service';
import type { ActionActor, ActionAdapter } from './assistant-actions';
import { currentUser } from './helpdesk-actions';

/**
 * Service modules, applied to Ask StatCo.
 *
 * A company buys modules (ServiceEntitlementsGuard refuses the screens of the
 * ones it has not bought). The assistant reads and acts through its own
 * routes, which that guard does not match, so each lookup and action names
 * the module its own screens need and is checked here.
 *
 * As in the guard, only the company's and contractor's own users are limited;
 * StatCo staff are not bound by a client's package. When the check cannot be
 * made, the answer is no.
 */
export type ModuleLookup = (
  clientId: string,
  module: ServiceModuleCode,
) => Promise<boolean>;

/** Whether this scope may use something that needs the module. */
export async function scopeHasModule(
  scope: AssistantScope,
  module: ServiceModuleCode | null | undefined,
  entitled?: ModuleLookup,
): Promise<boolean> {
  if (!module) return true;
  if (
    scope.kind !== 'CLIENT' &&
    scope.kind !== 'BRANCHES' &&
    scope.kind !== 'CONTRACTOR'
  )
    return true;
  if (!entitled || !scope.clientId) return false;
  return entitled(scope.clientId, module).catch(() => false);
}

const AUDITS = (role: AssistantRole): ServiceModuleCode =>
  role === 'CONTRACTOR' ? 'CONTRACTOR_PORTAL' : 'CONTRACTOR_AUDIT';

/**
 * The module behind each read-only lookup, by the screen that shows the same
 * records. Lookups not listed have no module gate on their own screens
 * (the work queue, and an employee's own leave, attendance and payslips).
 */
export const LOOKUP_MODULES: Record<
  string,
  (role: AssistantRole) => ServiceModuleCode | null
> = {
  compliance_due: () => 'EMPLOYEE_COMPLIANCE',
  expiring_registrations: () => 'EMPLOYEE_COMPLIANCE',
  compliance_score: () => 'EMPLOYEE_COMPLIANCE',
  find_document: () => 'EMPLOYEE_COMPLIANCE',
  audit_status: AUDITS,
  open_corrections: AUDITS,
};

/**
 * The module behind each confirmed action, by the role using it. Actions not
 * listed have no module gate on their own screens (support and registration
 * requests, answer preferences) or are staff-only.
 */
export const ACTION_MODULES: Record<
  string,
  (roleCode: string) => ServiceModuleCode | null
> = {
  'compliance.review-task': (role) =>
    role === 'CONTRACTOR' ? 'CONTRACTOR_PORTAL' : 'EMPLOYEE_COMPLIANCE',
  'attendance.record-manual': () => 'EMPLOYEE_ATTENDANCE',
  'attendance.approve-manual': () => 'EMPLOYEE_ATTENDANCE',
  'payroll.review-run': () => 'PAYROLL',
};

const COMPANY_ROLES = ['CLIENT', 'BRANCH_DESK', 'CONTRACTOR', 'EMPLOYEE'];

/**
 * Wrap an action so the company's package is checked wherever the action's
 * own permission is: on preview and again on confirm.
 */
export function withModuleGate(
  adapter: ActionAdapter<EntityManager>,
  entitled?: ModuleLookup,
): ActionAdapter<EntityManager> {
  const moduleFor = ACTION_MODULES[adapter.name];
  if (!moduleFor) return adapter;
  return {
    name: adapter.name,
    validate: (raw) => adapter.validate(raw),
    preview: (tx, input, lock, actor) =>
      adapter.preview(tx, input, lock, actor),
    execute: (tx, actor, input) => adapter.execute(tx, actor, input),
    async authorize(tx: EntityManager, actor: ActionActor, input: unknown) {
      await adapter.authorize(tx, actor, input);
      const user = await currentUser(tx, actor);
      if (!COMPANY_ROLES.includes(user.roleCode) || !user.clientId) return;
      const module = moduleFor(user.roleCode);
      if (!module) return;
      const ok = entitled
        ? await entitled(user.clientId, module).catch(() => false)
        : false;
      if (!ok)
        throw new ForbiddenException(
          `This client is not approved for ${module.replace(/_/g, ' ').toLowerCase()}`,
        );
    },
  };
}
