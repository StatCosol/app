import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import {
  IsUUID,
  IsArray,
  ArrayMinSize,
  ArrayMaxSize,
  ArrayUnique,
} from 'class-validator';
import { AttendanceService } from '../attendance/attendance.service';
import {
  ActionAdapter,
  ActionActor,
  ActionPreview,
  ActionResult,
} from './assistant-actions';
import { currentUser } from './helpdesk-actions';
import { strictActionInput, revisionOf } from './governance-actions';

class ApprovalInput {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  ids: string[];
}
export class AttendanceApprovalAction implements ActionAdapter<EntityManager> {
  readonly name = 'attendance.approve-manual';
  constructor(private readonly attendance: AttendanceService) {}
  validate(raw: unknown) {
    return strictActionInput(ApprovalInput, raw);
  }
  async authorize(tx: EntityManager, actor: ActionActor) {
    if ((await currentUser(tx, actor)).roleCode !== 'CLIENT')
      throw new ForbiddenException('Client attendance access required');
  }
  private async run(
    tx: EntityManager,
    actor: ActionActor,
    raw: unknown,
    previewOnly: boolean,
  ) {
    const input = this.validate(raw),
      user = await currentUser(tx, actor);
    if (!user.clientId) throw new ForbiddenException('Client scope required');
    return this.attendance.approveRecords(
      user.clientId,
      input.ids,
      actor.userId,
      user.userType === 'MASTER' ? null : user.branchIds || [],
      tx,
      previewOnly,
    );
  }
  async preview(
    tx: EntityManager,
    raw: unknown,
    _lock: boolean,
    actor?: ActionActor,
  ): Promise<ActionPreview> {
    if (!actor) throw new ForbiddenException('Sign in again');
    const result = await this.run(tx, actor, raw, true);
    if (!result.records)
      throw new BadRequestException('Attendance preview unavailable');
    // People confirm names, not ids: an id cannot be checked by eye.
    const people: { id: string; name: string; employee_code: string }[] =
      await tx.query(
        'SELECT id,name,employee_code FROM employees WHERE id=ANY($1::uuid[])',
        [result.records.map((r) => r.employeeId)],
      );
    const who = (id: string) => {
      const p = people.find((row) => row.id === id);
      return p ? [p.name, p.employee_code].filter(Boolean).join(' · ') : id;
    };
    return {
      summary: `Approve ${result.records.length} manual attendance record(s)`,
      revision: revisionOf(result.records),
      changes: result.records.map((r) => ({
        label: `${who(r.employeeId)} · ${r.date} · ${r.workedHours} hours`,
        before: r.approvalStatus,
        after: 'APPROVED',
      })),
    };
  }
  async execute(
    tx: EntityManager,
    actor: ActionActor,
    raw: unknown,
  ): Promise<ActionResult> {
    await this.run(tx, actor, raw, false);
    return {
      status: 'COMPLETED',
      summary:
        'Manual attendance approved. Payroll, leave balances and device attendance are unchanged.',
      recordIds: this.validate(raw).ids,
    };
  }
}
