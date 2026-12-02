import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { IsUUID, IsIn } from 'class-validator';
import { AuditListingService } from '../audits/audit-listing.service';
import { actualAuditSql } from '../common/actual-records';
import {
  ActionAdapter,
  ActionActor,
  ActionPreview,
  ActionResult,
} from './assistant-actions';
import { currentUser } from './helpdesk-actions';
import { strictActionInput, revisionOf } from './governance-actions';

class AssignmentInput {
  @IsUUID() auditId: string;
  @IsUUID() assignedAuditorId: string;
  @IsIn(['ACTUAL', 'TEST']) recordScope: string;
}
export class AuditAssignmentAction implements ActionAdapter<EntityManager> {
  readonly name = 'audits.assign-auditor';
  constructor(private readonly listing: AuditListingService) {}
  validate(raw: unknown) {
    return strictActionInput(AssignmentInput, raw);
  }
  async authorize(tx: EntityManager, actor: ActionActor) {
    if ((await currentUser(tx, actor)).roleCode !== 'CRM')
      throw new ForbiddenException('CRM assignment access required');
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
    const audit = await this.listing.assignAuditorForCrm(
      user,
      input.auditId,
      { assignedAuditorId: input.assignedAuditorId },
      tx,
      true,
    );
    const [scope] = await tx.query(
      `SELECT ${actualAuditSql('a')} AS actual, a.audit_code, c.client_name FROM audits a LEFT JOIN clients c ON c.id=a.client_id WHERE a.id=$1`,
      [input.auditId],
    );
    if (scope.actual !== (input.recordScope === 'ACTUAL'))
      throw new BadRequestException('Audit record scope changed');
    const names = await tx.query(
      'SELECT id,name FROM users WHERE id=ANY($1::uuid[])',
      [[audit.assignedAuditorId, input.assignedAuditorId].filter(Boolean)],
    );
    const name = (id: string | null) =>
      names.find((r: { id: string }) => r.id === id)?.name ||
      id ||
      'Unassigned';
    return {
      summary: `Assign auditor to audit ${[scope.audit_code, scope.client_name].filter(Boolean).join(' · ') || input.auditId}`,
      revision: revisionOf([
        audit,
        names.sort((a, b) => a.id.localeCompare(b.id)),
      ]),
      changes: [
        {
          label: 'Auditor',
          before: name(audit.assignedAuditorId),
          after: name(input.assignedAuditorId),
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
    const input = this.validate(raw);
    await this.listing.assignAuditorForCrm(
      await currentUser(tx, actor),
      input.auditId,
      { assignedAuditorId: input.assignedAuditorId },
      tx,
    );
    return {
      status: 'COMPLETED',
      summary:
        'Auditor assignment saved. Audit scope and findings are unchanged.',
      recordIds: [input.auditId],
    };
  }
}
