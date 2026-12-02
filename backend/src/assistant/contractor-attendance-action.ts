import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { IsIn, IsString, IsUUID, MaxLength } from 'class-validator';
import { ContractorComputationService } from '../contractor/contractor-computation.service';
import {
  ActionActor,
  ActionAdapter,
  ActionPreview,
  ExecutedAction,
} from './assistant-actions';
import { currentUser } from './helpdesk-actions';
import { revisionOf, strictActionInput } from './governance-actions';

class ReviewInput {
  @IsUUID() id: string;
  @IsIn(['APPROVE', 'RETURN']) decision: 'APPROVE' | 'RETURN';
  // The length floor is checked in validate() so the user is told what is missing.
  @IsString() @MaxLength(2000) remarks: string;
}

interface SubmittedRow {
  employee_code?: string;
  days_worked?: number | string;
  ot_hours?: number | string;
  sunday_days_worked?: number | string;
}

const sum = (rows: SubmittedRow[], key: keyof SubmittedRow) =>
  Math.round(rows.reduce((n, r) => n + (Number(r[key]) || 0), 0) * 100) / 100;

/**
 * A branch reviewer approves a vendor's submitted attendance exactly as it was
 * submitted, or sends it back. Approval calculates and saves the contractor
 * payroll draft in the same transaction as the confirmation, through the same
 * service the approvals page uses. Corrections to days or overtime stay on
 * that page: the assistant never edits the figures.
 */
export class ContractorAttendanceAction implements ActionAdapter<EntityManager> {
  readonly name = 'contractor-attendance.decide';
  constructor(private readonly computation: ContractorComputationService) {}

  validate(raw: unknown) {
    const input = strictActionInput(ReviewInput, raw);
    if (input.remarks.trim().length < 5)
      throw new BadRequestException(
        'Provide review remarks (5 to 2000 characters)',
      );
    return input;
  }

  private async reviewer(tx: EntityManager, actor: ActionActor) {
    const user = await currentUser(tx, actor);
    const branchUser =
      user.roleCode === 'BRANCH_DESK' ||
      (user.roleCode === 'CLIENT' &&
        String(user.userType || '').toUpperCase() === 'BRANCH');
    if (!branchUser)
      throw new ForbiddenException(
        'Only the assigned branch user can approve attendance',
      );
    return user;
  }

  async authorize(tx: EntityManager, actor: ActionActor) {
    await this.reviewer(tx, actor);
  }

  private decision(input: ReviewInput) {
    return input.decision === 'APPROVE' ? 'approve' : 'return';
  }

  async preview(
    tx: EntityManager,
    raw: unknown,
    _lock: boolean,
    actor?: ActionActor,
  ): Promise<ActionPreview> {
    if (!actor) throw new ForbiddenException('Sign in again');
    const input = this.validate(raw);
    const checked = await this.computation.reviewAttendance(
      await this.reviewer(tx, actor),
      input.id,
      this.decision(input),
      input.remarks,
      undefined,
      { manager: tx, previewOnly: true },
    );
    if (!('batch' in checked))
      throw new BadRequestException('Attendance preview unavailable');
    const batch = checked.batch as {
      contractor_user_id: string;
      branch_id: string;
      period_month: string;
      status: string;
      source: string;
    };
    const rows = (checked.rows || []) as SubmittedRow[];
    const [names]: { vendor: string | null; branch: string | null }[] =
      await tx.query(
        `SELECT (SELECT name FROM users WHERE id=$1) AS vendor,
                (SELECT branchname FROM client_branches WHERE id=$2) AS branch`,
        [batch.contractor_user_id, batch.branch_id],
      );
    const approve = input.decision === 'APPROVE';
    const vendor = names?.vendor || 'Contractor';
    const same = (label: string, value: string) => ({
      label,
      before: value,
      after: value,
    });
    return {
      summary: `${approve ? 'Approve' : 'Return'} contractor attendance: ${vendor}, ${batch.period_month}`,
      revision: revisionOf(batch),
      changes: [
        {
          label: 'Status',
          before: batch.status,
          after: approve ? 'APPROVED' : 'RETURNED',
        },
        same('Contractor', vendor),
        same('Branch', names?.branch || 'Branch'),
        same('Month', batch.period_month),
        same('Source', batch.source === 'SYSTEM' ? 'Device' : 'Excel'),
        same('Workers', String(rows.length)),
        same('Payable days (total)', String(sum(rows, 'days_worked'))),
        same('Overtime hours (total)', String(sum(rows, 'ot_hours'))),
        same('Sundays worked (total)', String(sum(rows, 'sunday_days_worked'))),
        {
          label: 'Contractor payroll',
          before: 'Not calculated for this attendance',
          after: approve
            ? 'A draft is calculated from these figures as submitted'
            : 'Not calculated; the contractor must resubmit',
        },
        { label: 'Remarks', before: '', after: input.remarks.trim() },
      ],
    };
  }

  async execute(
    tx: EntityManager,
    actor: ActionActor,
    raw: unknown,
  ): Promise<ExecutedAction> {
    const input = this.validate(raw);
    const done = await this.computation.reviewAttendance(
      await this.reviewer(tx, actor),
      input.id,
      this.decision(input),
      input.remarks,
      undefined,
      { manager: tx },
    );
    const total = 'total' in done ? Number(done.total) : 0;
    return {
      status: 'COMPLETED',
      summary:
        input.decision === 'APPROVE'
          ? `Attendance approved. A contractor payroll draft was calculated for ${total} worker(s); it still goes through payroll review.`
          : 'Attendance returned to the contractor. No payroll was calculated.',
      recordIds: [input.id],
      ...('afterCommit' in done && done.afterCommit
        ? { afterCommit: done.afterCommit }
        : {}),
    };
  }
}
