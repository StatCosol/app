import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { IsUUID, IsIn, IsString, MaxLength } from 'class-validator';
import { PayrollApprovalService } from '../payroll/payroll-approval.service';
import { PayrollRunEntity } from '../payroll/entities/payroll-run.entity';
import { isTestPayrollRecord } from '../payroll/payroll-operational-records';
import { currentUser } from './helpdesk-actions';
import { strictActionInput, revisionOf } from './governance-actions';
import {
  ActionActor,
  ActionAdapter,
  ActionPreview,
  ActionResult,
} from './assistant-actions';

class DecisionInput {
  @IsUUID() runId: string;
  @IsIn(['SUBMIT', 'APPROVE', 'REJECT', 'REVERT']) decision:
    | 'SUBMIT'
    | 'APPROVE'
    | 'REJECT'
    | 'REVERT';
  @IsIn(['ACTUAL', 'TEST']) recordScope: string;
  @IsString() @MaxLength(2000) remarks: string;
}
export class PayrollDecisionAction implements ActionAdapter<EntityManager> {
  readonly name = 'payroll.review-run';
  constructor(private readonly approval: PayrollApprovalService) {}
  validate(raw: unknown) {
    return strictActionInput(DecisionInput, raw);
  }
  async authorize(tx: EntityManager, actor: ActionActor, raw: unknown) {
    const input = this.validate(raw),
      user = await currentUser(tx, actor);
    const roles = {
      SUBMIT: ['PAYROLL', 'ADMIN', 'CLIENT'],
      APPROVE: ['CCO'],
      REJECT: ['CCO'],
      REVERT: ['PAYROLL', 'ADMIN', 'CCO'],
    };
    if (!roles[input.decision].includes(user.roleCode))
      throw new ForbiddenException('Role cannot perform this payroll decision');
  }
  async preview(
    tx: EntityManager,
    raw: unknown,
    _lock: boolean,
    actor?: ActionActor,
  ): Promise<ActionPreview> {
    if (!actor) throw new ForbiddenException('Sign in again');
    const input = this.validate(raw),
      user = await currentUser(tx, actor);
    const run = (await this.approval.confirmedTransition(
      user,
      input.runId,
      input.decision,
      input.remarks,
      tx,
      true,
    )) as PayrollRunEntity;
    if (
      isTestPayrollRecord(run.title, run.approvalComments) !==
      (input.recordScope === 'TEST')
    )
      throw new BadRequestException('Payroll record scope changed');
    const employees = await tx.query(
      'SELECT * FROM payroll_run_employees WHERE run_id=$1 ORDER BY id FOR UPDATE',
      [run.id],
    );
    if (!employees.length)
      throw new BadRequestException(
        'Review a payroll run containing employees',
      );
    const [totals] = await tx.query(
      'SELECT COALESCE(sum(gross_earnings),0)::text AS gross, COALESCE(sum(total_deductions),0)::text AS deductions, COALESCE(sum(net_pay),0)::text AS net FROM payroll_run_employees WHERE run_id=$1',
      [run.id],
    );
    const target = {
      SUBMIT: 'SUBMITTED',
      APPROVE: 'APPROVED',
      REJECT: 'REJECTED',
      REVERT: 'DRAFT',
    }[input.decision];
    return {
      summary: `Payroll ${run.title || run.id}: ${input.decision.toLowerCase()}`,
      revision: revisionOf([run, employees]),
      changes: [
        { label: 'Status', before: run.status, after: target },
        {
          label: 'Employees',
          before: String(employees.length),
          after: String(employees.length),
        },
        { label: 'Gross earnings', before: totals.gross, after: totals.gross },
        {
          label: 'Deductions',
          before: totals.deductions,
          after: totals.deductions,
        },
        { label: 'Net pay', before: totals.net, after: totals.net },
        {
          label: 'Period',
          before: `${run.periodYear}-${run.periodMonth}`,
          after: `${run.periodYear}-${run.periodMonth}`,
        },
        {
          label: 'Record scope',
          before: input.recordScope,
          after: input.recordScope,
        },
        { label: 'Remarks', before: '', after: input.remarks },
      ],
    };
  }
  async execute(
    tx: EntityManager,
    actor: ActionActor,
    raw: unknown,
  ): Promise<ActionResult> {
    const input = this.validate(raw);
    const result = await this.approval.confirmedTransition(
      await currentUser(tx, actor),
      input.runId,
      input.decision,
      input.remarks,
      tx,
      false,
    );
    return {
      status: input.decision === 'SUBMIT' ? 'AWAITING_APPROVAL' : 'COMPLETED',
      summary: `Payroll run is now ${result.status}.`,
      recordIds: [input.runId],
    };
  }
}
