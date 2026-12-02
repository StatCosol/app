import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { IsIn, IsString, IsUUID, MaxLength } from 'class-validator';
import {
  ApprovalDecision,
  ApprovalScope,
  applyLeaveApproval,
  applyLeaveRejection,
  applyNominationDecision,
  loadLeaveForDecision,
  loadNominationForDecision,
} from '../ess/approval-decisions';
import {
  ActionActor,
  ActionAdapter,
  ActionPreview,
  ActionResult,
} from './assistant-actions';
import { currentUser } from './helpdesk-actions';
import { revisionOf, strictActionInput } from './governance-actions';

class DecisionInput {
  @IsUUID() id: string;
  @IsIn(['APPROVE', 'REJECT']) decision: ApprovalDecision;
  @IsString() @MaxLength(2000) remarks: string;
}

function validateDecision(raw: unknown): DecisionInput {
  const input = strictActionInput(DecisionInput, raw);
  if (input.decision === 'REJECT' && !input.remarks.trim())
    throw new BadRequestException('Give the reason for rejecting');
  return input;
}

/**
 * The same rule as the approvals pages: a company user decides for the whole
 * company, a branch user only for the branches they are mapped to.
 */
async function approverScope(
  tx: EntityManager,
  actor: ActionActor,
  entitled: ModuleCheck,
): Promise<ApprovalScope & { clientId: string }> {
  const user = await currentUser(tx, actor);
  if (user.roleCode !== 'CLIENT' || !user.clientId)
    throw new ForbiddenException('Client approval access required');
  // The approvals pages sit behind this module; so do these actions.
  if (!(await entitled(user.clientId).catch(() => false)))
    throw new ForbiddenException(
      'This client is not approved for employee compliance',
    );
  return {
    clientId: user.clientId,
    allowedBranchIds: user.branchIds?.length ? user.branchIds : 'ALL',
  };
}

/** Whether the company has the module the approvals pages require. */
export type ModuleCheck = (clientId: string) => Promise<boolean>;

async function employeeLabel(tx: EntityManager, employeeId: string) {
  const [row]: { name: string; employee_code: string }[] = await tx.query(
    'SELECT name, employee_code FROM employees WHERE id=$1',
    [employeeId],
  );
  return row
    ? [row.name, row.employee_code].filter(Boolean).join(' · ')
    : 'Employee';
}

/** Approve or reject a leave request that is waiting for the client. */
export class LeaveDecisionAction implements ActionAdapter<EntityManager> {
  readonly name = 'leave.decide';
  constructor(private readonly entitled: ModuleCheck) {}
  validate(raw: unknown) {
    return validateDecision(raw);
  }
  async authorize(tx: EntityManager, actor: ActionActor) {
    await approverScope(tx, actor, this.entitled);
  }
  async preview(
    tx: EntityManager,
    raw: unknown,
    _lock: boolean,
    actor?: ActionActor,
  ): Promise<ActionPreview> {
    if (!actor) throw new ForbiddenException('Sign in again');
    const input = this.validate(raw);
    const app = await loadLeaveForDecision(
      tx,
      input.id,
      await approverScope(tx, actor, this.entitled),
    );
    const who = await employeeLabel(tx, app.employeeId);
    const [balance]: { available: string }[] = await tx.query(
      'SELECT available::text AS available FROM leave_balances WHERE employee_id=$1 AND year=$2 AND leave_type=$3',
      [app.employeeId, new Date(app.fromDate).getFullYear(), app.leaveType],
    );
    const days = Number(app.totalDays);
    const approve = input.decision === 'APPROVE';
    const before = balance ? Number(balance.available) : null;
    return {
      summary: `${approve ? 'Approve' : 'Reject'} leave: ${who}`,
      revision: revisionOf([app, balance || null]),
      changes: [
        {
          label: 'Status',
          before: app.status,
          after: approve ? 'APPROVED' : 'REJECTED',
        },
        { label: 'Employee', before: who, after: who },
        { label: 'Leave type', before: app.leaveType, after: app.leaveType },
        {
          label: 'Dates',
          before: `${app.fromDate} to ${app.toDate}`,
          after: `${app.fromDate} to ${app.toDate}`,
        },
        { label: 'Days', before: String(days), after: String(days) },
        {
          label: 'Leave balance',
          before: before === null ? 'No balance record' : String(before),
          after:
            before === null
              ? 'No balance record'
              : String(approve ? before - days : before),
        },
        ...(input.remarks.trim()
          ? [
              {
                label: approve ? 'Remarks' : 'Reason',
                before: '',
                after: input.remarks.trim(),
              },
            ]
          : []),
      ],
    };
  }
  async execute(
    tx: EntityManager,
    actor: ActionActor,
    raw: unknown,
  ): Promise<ActionResult> {
    const input = this.validate(raw);
    const app = await loadLeaveForDecision(
      tx,
      input.id,
      await approverScope(tx, actor, this.entitled),
    );
    if (input.decision === 'APPROVE')
      await applyLeaveApproval(tx, app, actor.userId);
    else
      await applyLeaveRejection(tx, app.id, actor.userId, input.remarks.trim());
    return {
      status: 'COMPLETED',
      summary:
        input.decision === 'APPROVE'
          ? 'Leave approved and the balance debited.'
          : 'Leave rejected. The balance is unchanged.',
      recordIds: [app.id],
    };
  }
}

/** Approve or reject a nomination that is waiting for the client. */
export class NominationDecisionAction implements ActionAdapter<EntityManager> {
  readonly name = 'nominations.decide';
  constructor(private readonly entitled: ModuleCheck) {}
  validate(raw: unknown) {
    return validateDecision(raw);
  }
  async authorize(tx: EntityManager, actor: ActionActor) {
    await approverScope(tx, actor, this.entitled);
  }
  async preview(
    tx: EntityManager,
    raw: unknown,
    _lock: boolean,
    actor?: ActionActor,
  ): Promise<ActionPreview> {
    if (!actor) throw new ForbiddenException('Sign in again');
    const input = this.validate(raw);
    const nom = await loadNominationForDecision(
      tx,
      input.id,
      await approverScope(tx, actor, this.entitled),
    );
    const who = await employeeLabel(tx, nom.employeeId);
    const approve = input.decision === 'APPROVE';
    return {
      summary: `${approve ? 'Approve' : 'Reject'} ${nom.nominationType} nomination: ${who}`,
      revision: revisionOf(nom),
      changes: [
        {
          label: 'Status',
          before: nom.status,
          after: approve ? 'APPROVED' : 'REJECTED',
        },
        { label: 'Employee', before: who, after: who },
        {
          label: 'Nomination',
          before: nom.nominationType,
          after: nom.nominationType,
        },
        ...(input.remarks.trim()
          ? [
              {
                label: approve ? 'Remarks' : 'Reason',
                before: '',
                after: input.remarks.trim(),
              },
            ]
          : []),
      ],
    };
  }
  async execute(
    tx: EntityManager,
    actor: ActionActor,
    raw: unknown,
  ): Promise<ActionResult> {
    const input = this.validate(raw);
    const nom = await loadNominationForDecision(
      tx,
      input.id,
      await approverScope(tx, actor, this.entitled),
    );
    await applyNominationDecision(
      tx,
      nom.id,
      input.decision,
      actor.userId,
      input.remarks.trim(),
    );
    return {
      status: 'COMPLETED',
      summary:
        input.decision === 'APPROVE'
          ? 'Nomination approved.'
          : 'Nomination rejected.',
      recordIds: [nom.id],
    };
  }
}
