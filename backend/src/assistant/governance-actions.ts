import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { EntityManager } from 'typeorm';
import {
  IsUUID,
  IsIn,
  IsString,
  MaxLength,
  IsBoolean,
  validateSync,
} from 'class-validator';
import { createHash } from 'crypto';
import {
  ActionActor,
  ActionAdapter,
  ActionPreview,
  ActionResult,
} from './assistant-actions';
import { currentUser } from './helpdesk-actions';
import { actualAuditSql } from '../common/actual-records';
import { transitionGovernedReport } from '../audits/report-governance';
import { tellCcoReportWaiting } from '../audits/cco-audit-notices';
import type { NotificationsService } from '../notifications/notifications.service';
import { AdminApplicabilityConfigService } from '../admin/admin-applicability-config.service';
import {
  UnitComplianceMasterEntity,
  CompliancePackageEntity,
  PackageComplianceEntity,
  ApplicabilityRuleEntity,
  PackageRuleEntity,
} from '../masters/entities';

export function strictActionInput<T extends object>(
  type: new () => T,
  raw: unknown,
): T {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new BadRequestException('Action details are required');
  const dto = Object.assign(new type(), raw);
  if (validateSync(dto, { whitelist: true, forbidNonWhitelisted: true }).length)
    throw new BadRequestException(
      'Provide valid action details without extra fields',
    );
  return dto;
}
export const revisionOf = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

class AuditReviewInput {
  @IsUUID() auditId: string;
  @IsUUID() reportId: string;
  @IsIn(['APPROVE', 'PUBLISH']) decision: string;
  @IsIn(['ACTUAL', 'TEST']) recordScope: string;
  @IsString() @MaxLength(2000) remarks: string;
}
export class AuditReviewAction implements ActionAdapter<EntityManager> {
  readonly name = 'audits.review-report';
  constructor(private readonly notifications?: NotificationsService) {}
  validate(raw: unknown) {
    return strictActionInput(AuditReviewInput, raw);
  }
  async authorize(tx: EntityManager, actor: ActionActor) {
    if ((await currentUser(tx, actor)).roleCode !== 'CRM')
      throw new ForbiddenException('CRM report review access required');
  }
  private async context(
    tx: EntityManager,
    actor: ActionActor,
    input: AuditReviewInput,
    lock: boolean,
  ) {
    const [audit] = await tx.query(
      `SELECT a.*, ${actualAuditSql('a')} AS actual FROM audits a WHERE a.id=$1${lock ? ' FOR UPDATE OF a' : ''}`,
      [input.auditId],
    );
    if (!audit) throw new NotFoundException('Audit not found');
    const assigned = await tx.query(
      "SELECT 1 FROM client_assignments_current WHERE client_id=$1 AND assigned_to_user_id=$2 AND assignment_type='CRM'",
      [audit.client_id, actor.userId],
    );
    if (!assigned.length)
      throw new ForbiddenException('Client not assigned to this CRM');
    if (audit.actual !== (input.recordScope === 'ACTUAL'))
      throw new BadRequestException('Audit record scope changed');
    if (!['SUBMITTED', 'COMPLETED', 'CLOSED'].includes(audit.status))
      throw new BadRequestException(
        'Submit the final audit before report review',
      );
    const [report] = await tx.query(
      `SELECT * FROM audit_reports WHERE audit_id=$1 ORDER BY updated_at DESC,created_at DESC LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
      [input.auditId],
    );
    if (!report || report.id !== input.reportId)
      throw new BadRequestException('Review the latest report revision');
    if (report.held_at)
      throw new BadRequestException('Release the report hold first');
    if (
      report.status !==
      (input.decision === 'APPROVE' ? 'SUBMITTED' : 'APPROVED')
    )
      throw new BadRequestException(
        'Report is not at the required review stage',
      );
    return { audit, report };
  }
  async preview(
    tx: EntityManager,
    raw: unknown,
    lock: boolean,
    actor?: ActionActor,
  ): Promise<ActionPreview> {
    if (!actor) throw new ForbiddenException('Sign in again');
    const input = this.validate(raw),
      { audit, report } = await this.context(tx, actor, input, lock);
    return {
      summary: `Review audit report ${audit.audit_code || audit.id}`,
      revision: revisionOf([audit, report]),
      changes: [
        {
          label: 'Report status',
          before: report.status,
          after: input.decision === 'APPROVE' ? 'APPROVED' : 'PUBLISHED',
        },
        {
          label: 'Revision',
          before: String(report.version_no),
          after: String(report.version_no),
        },
        {
          label: 'Record scope',
          before: input.recordScope,
          after: input.recordScope,
        },
        { label: 'Remarks', before: '', after: input.remarks.trim() },
      ],
    };
  }
  async execute(
    tx: EntityManager,
    actor: ActionActor,
    raw: unknown,
  ): Promise<ActionResult> {
    const input = this.validate(raw),
      { report } = await this.context(tx, actor, input, true);
    await transitionGovernedReport(
      tx.connection,
      report,
      input.decision === 'APPROVE' ? 'approve' : 'publishCrm',
      actor.userId,
      input.remarks,
      tx,
    );
    if (input.decision === 'APPROVE')
      await tellCcoReportWaiting(tx, this.notifications, report.id, {
        userId: actor.userId,
        roleCode: 'CRM',
      });
    return {
      status: 'COMPLETED',
      summary:
        input.decision === 'APPROVE'
          ? 'Report approved; publication is a separate action.'
          : 'Report published with its archived PDF.',
      recordIds: [input.auditId, report.id],
    };
  }
}

class AdminItemInput {
  @IsUUID() itemId: string;
  @IsString() @MaxLength(200) name: string;
  @IsBoolean() isActive: boolean;
  @IsIn([
    'MONTHLY',
    'QUARTERLY',
    'HALF_YEARLY',
    'ANNUAL',
    'EVENT_BASED',
    'ON_DEMAND',
  ])
  frequency: string;
}
export class AdminItemAction implements ActionAdapter<EntityManager> {
  readonly name = 'admin.configure-compliance-item';
  validate(raw: unknown) {
    const input = strictActionInput(AdminItemInput, raw);
    if (!input.name.trim()) throw new BadRequestException('Name is required');
    return input;
  }
  async authorize(tx: EntityManager, actor: ActionActor) {
    if ((await currentUser(tx, actor)).roleCode !== 'ADMIN')
      throw new ForbiddenException('Admin access required');
  }
  async preview(
    tx: EntityManager,
    raw: unknown,
    lock: boolean,
  ): Promise<ActionPreview> {
    const input = this.validate(raw);
    const item = await tx.getRepository(UnitComplianceMasterEntity).findOne({
      where: { id: input.itemId },
      ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    });
    if (!item) throw new NotFoundException('Compliance item not found');
    return {
      summary: `Configure compliance item ${item.code} (global master)`,
      revision: revisionOf(item),
      changes: [
        { label: 'Name', before: item.name, after: input.name.trim() },
        {
          label: 'Active',
          before: String(item.isActive),
          after: String(input.isActive),
        },
        { label: 'Frequency', before: item.frequency, after: input.frequency },
      ],
    };
  }
  async execute(
    tx: EntityManager,
    _actor: ActionActor,
    raw: unknown,
  ): Promise<ActionResult> {
    const input = this.validate(raw);
    const service = new AdminApplicabilityConfigService(
      tx.getRepository(UnitComplianceMasterEntity),
      tx.getRepository(CompliancePackageEntity),
      tx.getRepository(PackageComplianceEntity),
      tx.getRepository(ApplicabilityRuleEntity),
      tx.getRepository(PackageRuleEntity),
    );
    await service.updateComplianceItem(input.itemId, {
      name: input.name.trim(),
      isActive: input.isActive,
      frequency: input.frequency,
    });
    return {
      status: 'COMPLETED',
      summary: 'Compliance master configuration saved.',
      recordIds: [input.itemId],
    };
  }
}
