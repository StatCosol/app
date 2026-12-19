import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import {
  IsUUID,
  IsDateString,
  Matches,
  IsIn,
  IsNumber,
  Min,
  Max,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { AttendanceService } from '../attendance/attendance.service';
import { AttendanceEntity } from '../attendance/entities/attendance.entity';
import { assertClientRecord } from '../common/portal-client-scope';
import {
  ActionActor,
  ActionAdapter,
  ActionPreview,
  ActionResult,
} from './assistant-actions';
import { currentUser } from './helpdesk-actions';
import { strictActionInput, revisionOf } from './governance-actions';

class AttendanceInput {
  @IsUUID() employeeId: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) date: string;
  @IsIn(['PRESENT', 'ABSENT', 'HALF_DAY', 'ON_LEAVE', 'HOLIDAY', 'WEEK_OFF'])
  status: AttendanceEntity['status'];
  // Omitted punches are preserved; explicit null must not silently clear them.
  @ValidateIf((_object, value) => value !== undefined)
  @Matches(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/)
  checkIn?: string;
  @ValidateIf((_object, value) => value !== undefined)
  @Matches(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/)
  checkOut?: string;
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(24) workedHours: number;
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(24) overtimeHours: number;
  @IsString() @MaxLength(2000) remarks: string;
}
export class AttendanceAction implements ActionAdapter<EntityManager> {
  readonly name = 'attendance.record-manual';
  constructor(private readonly attendance: AttendanceService) {}
  validate(raw: unknown) {
    const input = strictActionInput(AttendanceInput, raw);
    if (!input.remarks.trim())
      throw new BadRequestException('Attendance reason is required');
    if (
      input.status === 'ABSENT' &&
      (input.workedHours > 0 ||
        input.overtimeHours > 0 ||
        input.checkIn ||
        input.checkOut)
    )
      throw new BadRequestException(
        'Absent attendance cannot contain working hours or punches',
      );
    return input;
  }
  async authorize(tx: EntityManager, actor: ActionActor) {
    if ((await currentUser(tx, actor)).roleCode !== 'CLIENT')
      throw new ForbiddenException('Client attendance access required');
  }
  private async run(
    tx: EntityManager,
    actor: ActionActor,
    input: AttendanceInput,
    previewOnly: boolean,
  ) {
    const user = await currentUser(tx, actor);
    const [employee] = await tx.query(
      'SELECT branch_id FROM employees WHERE id=$1 AND client_id=$2 AND is_active=true',
      [input.employeeId, user.clientId],
    );
    if (!employee)
      throw new BadRequestException('Active employee in your client required');
    await assertClientRecord(tx, user, user.clientId!, employee.branch_id);
    return this.attendance.markAttendance(
      user.clientId!,
      input,
      user.userType === 'MASTER' ? null : user.branchIds || [],
      actor.userId,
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
    const input = this.validate(raw),
      result = await this.run(tx, actor, input, true);
    if (!('employee' in result))
      throw new BadRequestException('Preview unavailable');
    const existing = result.existing;
    return {
      summary: `Manual attendance: ${result.employee.name}, ${input.date}`,
      revision: revisionOf(result),
      changes: [
        {
          label: 'Status',
          before: existing?.status || 'Not recorded',
          after: input.status,
        },
        {
          label: 'Worked hours',
          before: String(existing?.workedHours ?? ''),
          after: String(input.workedHours),
        },
        {
          label: 'Overtime hours',
          before: String(existing?.overtimeHours ?? ''),
          after: String(input.overtimeHours),
        },
        {
          label: 'Check in',
          before: existing?.checkIn || '',
          after: input.checkIn ?? existing?.checkIn ?? '',
        },
        {
          label: 'Check out',
          before: existing?.checkOut || '',
          after: input.checkOut ?? existing?.checkOut ?? '',
        },
        {
          label: 'Remarks',
          before: existing?.remarks || '',
          after: input.remarks,
        },
        {
          label: 'Approval',
          before: existing?.approvalStatus || '',
          after: 'PENDING',
        },
      ],
    };
  }
  async execute(
    tx: EntityManager,
    actor: ActionActor,
    raw: unknown,
  ): Promise<ActionResult> {
    const result = await this.run(tx, actor, this.validate(raw), false);
    if (!('id' in result))
      throw new BadRequestException('Saved attendance could not be verified');
    return {
      status: 'AWAITING_APPROVAL',
      summary:
        'Manual attendance saved for approval. Payroll and leave balances were not recalculated.',
      recordIds: [result.id],
    };
  }
}
