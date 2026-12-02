import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { LeaveApplicationEntity } from './entities/leave-application.entity';
import { LeaveBalanceEntity } from './entities/leave-balance.entity';
import { LeaveLedgerEntity } from './entities/leave-ledger.entity';
import { EmployeeNominationEntity } from '../employees/entities/employee-nomination.entity';

/**
 * Leave and nomination decisions, written once.
 *
 * The approvals pages and Ask StatCo's confirmed actions both end here, each
 * inside its own transaction, so the two can never drift apart.
 */
export type ApprovalDecision = 'APPROVE' | 'REJECT';

export function assertClientBranchScope(
  row: { clientId?: string | null; branchId?: string | null },
  clientId?: string,
  allowedBranchIds?: string[] | 'ALL',
) {
  if (clientId && row.clientId !== clientId) {
    throw new ForbiddenException('Not in client scope');
  }
  if (
    allowedBranchIds &&
    allowedBranchIds !== 'ALL' &&
    row.branchId &&
    !allowedBranchIds.includes(row.branchId)
  ) {
    throw new ForbiddenException('Not in branch scope');
  }
}

/**
 * Approve a leave application that is still SUBMITTED.
 *
 * The transition itself is the guard: two approvals racing on one application
 * both read SUBMITTED, but only one update matches a row, so the balance is
 * debited and the ledger written exactly once.
 */
export async function applyLeaveApproval(
  mgr: EntityManager,
  app: Pick<
    LeaveApplicationEntity,
    | 'id'
    | 'employeeId'
    | 'clientId'
    | 'leaveType'
    | 'fromDate'
    | 'toDate'
    | 'totalDays'
  >,
  userId: string,
): Promise<void> {
  const claimed = await mgr
    .createQueryBuilder()
    .update(LeaveApplicationEntity)
    .set({
      status: 'APPROVED',
      approverUserId: userId,
      actionedAt: new Date(),
    })
    .where('id = :id AND status = :expected', {
      id: app.id,
      expected: 'SUBMITTED',
    })
    .execute();
  if (!claimed.affected) {
    throw new BadRequestException('Not in SUBMITTED status');
  }

  const yr = new Date(app.fromDate).getFullYear();
  const totalDays = parseFloat(app.totalDays);
  if (!Number.isFinite(totalDays) || totalDays <= 0) {
    throw new BadRequestException('Invalid leave total days');
  }
  await mgr
    .createQueryBuilder()
    .update(LeaveBalanceEntity)
    .set({
      used: () => `used + ${totalDays}`,
      available: () => `available - ${totalDays}`,
      lastUpdatedAt: new Date(),
    })
    .where('employee_id = :eid AND year = :yr AND leave_type = :lt', {
      eid: app.employeeId,
      yr,
      lt: app.leaveType,
    })
    .execute();

  const ledger = mgr.create(LeaveLedgerEntity, {
    employeeId: app.employeeId,
    clientId: app.clientId,
    leaveType: app.leaveType,
    entryDate: app.fromDate,
    qty: String(-totalDays),
    refType: 'APPLICATION',
    refId: app.id,
    remarks: `Leave approved ${app.fromDate} to ${app.toDate}`,
  });
  await mgr.save(ledger);
}

/** Reject a leave application that is still SUBMITTED. Nothing is debited. */
export async function applyLeaveRejection(
  mgr: EntityManager,
  leaveId: string,
  userId: string,
  reason?: string | null,
): Promise<void> {
  const claimed = await mgr
    .createQueryBuilder()
    .update(LeaveApplicationEntity)
    .set({
      status: 'REJECTED',
      approverUserId: userId,
      actionedAt: new Date(),
      rejectionReason: reason || null,
    })
    .where('id = :id AND status = :expected', {
      id: leaveId,
      expected: 'SUBMITTED',
    })
    .execute();
  if (!claimed.affected) {
    throw new BadRequestException('Not in SUBMITTED status');
  }
}

/** Approve or reject a nomination that is still SUBMITTED. */
export async function applyNominationDecision(
  mgr: EntityManager,
  nominationId: string,
  decision: ApprovalDecision,
  userId: string,
  reason?: string | null,
): Promise<void> {
  const claimed = await mgr
    .createQueryBuilder()
    .update(EmployeeNominationEntity)
    .set({
      status: decision === 'APPROVE' ? 'APPROVED' : 'REJECTED',
      approvedAt: new Date(),
      approvedByUserId: userId,
      ...(decision === 'REJECT' ? { rejectionReason: reason || null } : {}),
    })
    .where('id = :id AND status = :expected', {
      id: nominationId,
      expected: 'SUBMITTED',
    })
    .execute();
  if (!claimed.affected) {
    throw new BadRequestException('Not in SUBMITTED status');
  }
}

export interface ApprovalScope {
  clientId?: string;
  allowedBranchIds?: string[] | 'ALL';
}

/**
 * Load a leave application the caller may decide, locked for the rest of the
 * transaction, and refuse it unless it is still awaiting a decision.
 */
export async function loadLeaveForDecision(
  mgr: EntityManager,
  leaveId: string,
  scope: ApprovalScope,
): Promise<LeaveApplicationEntity> {
  const app = await mgr.getRepository(LeaveApplicationEntity).findOne({
    where: { id: leaveId },
    lock: { mode: 'pessimistic_write' },
  });
  if (!app) throw new NotFoundException('Leave application not found');
  assertClientBranchScope(app, scope.clientId, scope.allowedBranchIds);
  if (app.status !== 'SUBMITTED')
    throw new BadRequestException('Not in SUBMITTED status');
  return app;
}

/** The nomination counterpart of loadLeaveForDecision. */
export async function loadNominationForDecision(
  mgr: EntityManager,
  nominationId: string,
  scope: ApprovalScope,
): Promise<EmployeeNominationEntity> {
  const nom = await mgr.getRepository(EmployeeNominationEntity).findOne({
    where: { id: nominationId },
    lock: { mode: 'pessimistic_write' },
  });
  if (!nom) throw new NotFoundException('Nomination not found');
  assertClientBranchScope(nom, scope.clientId, scope.allowedBranchIds);
  if (nom.status !== 'SUBMITTED')
    throw new BadRequestException('Not in SUBMITTED status');
  return nom;
}
