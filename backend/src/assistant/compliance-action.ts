import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { IsInt, Min, IsIn, IsString, MaxLength } from 'class-validator';
import {
  confirmedComplianceWorkflow,
  ComplianceDecision,
  isTestComplianceTask,
} from '../compliance/confirmed-compliance-workflow';
import { currentUser } from './helpdesk-actions';
import { strictActionInput, revisionOf } from './governance-actions';
import {
  ActionActor,
  ActionAdapter,
  ActionPreview,
  ActionResult,
} from './assistant-actions';
class Input {
  @IsInt() @Min(1) taskId: number;
  @IsIn(['SUBMIT', 'APPROVE', 'CORRECTION']) decision: ComplianceDecision;
  @IsIn(['ACTUAL', 'TEST']) recordScope: string;
  @IsString() @MaxLength(2000) remarks: string;
}
export class ComplianceAction implements ActionAdapter<EntityManager> {
  readonly name = 'compliance.review-task';
  validate(raw: unknown) {
    return strictActionInput(Input, raw);
  }
  async authorize(tx: EntityManager, actor: ActionActor, raw: unknown) {
    const input = this.validate(raw),
      user = await currentUser(tx, actor);
    if (
      !(
        input.decision === 'SUBMIT' ? ['CLIENT', 'CONTRACTOR'] : ['CRM']
      ).includes(user.roleCode)
    )
      throw new ForbiddenException(
        'Role cannot perform this compliance decision',
      );
  }
  async preview(
    tx: EntityManager,
    raw: unknown,
    _lock: boolean,
    actor?: ActionActor,
  ): Promise<ActionPreview> {
    if (!actor) throw new ForbiddenException('Sign in again');
    const input = this.validate(raw),
      result = await confirmedComplianceWorkflow(
        tx,
        await currentUser(tx, actor),
        input.taskId,
        input.decision,
        input.remarks,
        true,
      );
    if (isTestComplianceTask(result.task) !== (input.recordScope === 'TEST'))
      throw new BadRequestException('Compliance record scope changed');
    return {
      summary: `Compliance task ${result.task.title}`,
      revision: revisionOf(result),
      changes: [
        {
          label: 'Status',
          before: result.task.status,
          after:
            input.decision === 'SUBMIT'
              ? 'SUBMITTED'
              : input.decision === 'APPROVE'
                ? 'APPROVED'
                : 'REJECTED',
        },
        {
          label: 'Evidence files',
          before: String(result.evidence.length),
          after: String(result.evidence.length),
        },
        {
          label: 'Remarks',
          before: result.task.remarks || '',
          after: input.remarks.trim(),
        },
        {
          label: 'Record scope',
          before: input.recordScope,
          after: input.recordScope,
        },
      ],
    };
  }
  async execute(
    tx: EntityManager,
    actor: ActionActor,
    raw: unknown,
  ): Promise<ActionResult> {
    const input = this.validate(raw),
      result = await confirmedComplianceWorkflow(
        tx,
        await currentUser(tx, actor),
        input.taskId,
        input.decision,
        input.remarks,
        false,
      );
    return {
      status: input.decision === 'SUBMIT' ? 'AWAITING_APPROVAL' : 'COMPLETED',
      summary: `Compliance task is now ${result.task.status}.`,
      recordIds: [String(input.taskId)],
    };
  }
}
