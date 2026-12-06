import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { randomUUID } from 'crypto';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { ReqUser } from '../access/access-scope.service';
import { actualAuditSql, isTestAudit } from '../common/actual-records';

export class AuditProgrammeDto {
  @IsOptional() @IsUUID() scheduleId?: string;
  @IsUUID() clientId: string;
  @IsString() @MinLength(3) @MaxLength(160) title: string;
  @IsString() @MinLength(1) @MaxLength(20) periodCode: string;
  @IsIn(['ACTUAL', 'TEST']) recordScope: 'ACTUAL' | 'TEST';
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  auditIds: string[];
}

@Injectable()
export class AuditProgrammeService {
  constructor(private readonly db: DataSource) {}

  /** Return only assigned child scopes, including when a programme has several auditors. */
  async list(user: ReqUser, scope = 'ACTUAL') {
    if (!['CRM', 'AUDITOR'].includes(user?.roleCode))
      throw new ForbiddenException();
    if (!['ACTUAL', 'TEST'].includes(scope))
      throw new BadRequestException('Invalid record scope');
    const allowed =
      user.roleCode === 'AUDITOR'
        ? 'a.assigned_auditor_id=$1'
        : `EXISTS (SELECT 1 FROM client_assignments_current ca WHERE ca.client_id=a.client_id
          AND ca.assignment_type='CRM' AND ca.assigned_to_user_id=$1)`;
    return this.db.query(
      `SELECT a.id, a.audit_code AS "auditCode", a.client_id AS "clientId",
      c.client_name AS "clientName", a.branch_id AS "branchId", b.branchname AS "branchName",
      a.audit_type AS "auditType", a.period_code AS "periodCode", a.status, a.score,
      u.name AS "contractorName", a.due_date AS "dueDate",
      p.id AS "scheduleId", p.title AS "scheduleTitle"
      FROM audits a JOIN clients c ON c.id=a.client_id
      LEFT JOIN client_branches b ON b.id=a.branch_id
      LEFT JOIN users u ON u.id=a.contractor_user_id
      LEFT JOIN audit_programme_members m ON m.audit_id=a.id
      LEFT JOIN audit_programmes p ON p.id=m.programme_id AND p.client_id=a.client_id
      WHERE ${allowed} AND COALESCE(c.is_deleted,false)=false
        AND ${scope === 'TEST' ? 'NOT ' : ''}${actualAuditSql('a')}
      ORDER BY c.client_name, a.period_code DESC, p.title, b.branchname, a.audit_type, a.id`,
      [user.userId || user.id],
    );
  }

  /** Group explicitly selected assignments; never change their evidence or status. */
  async create(user: ReqUser, dto: AuditProgrammeDto) {
    if (user?.roleCode !== 'CRM')
      throw new ForbiddenException('CRM access only');
    if (!dto.title?.trim() || !dto.periodCode?.trim() || !dto.auditIds?.length)
      throw new BadRequestException(
        'Select a schedule name, period and component audits',
      );
    return this.db.transaction(async (manager) => {
      const assignment = await manager.query(
        `SELECT 1 FROM client_assignments_current ca
        JOIN clients c ON c.id=ca.client_id WHERE ca.client_id=$1 AND ca.assignment_type='CRM'
        AND ca.assigned_to_user_id=$2 AND c.status='ACTIVE' AND COALESCE(c.is_deleted,false)=false`,
        [dto.clientId, user.userId || user.id],
      );
      if (!assignment.length)
        throw new ForbiddenException('Client is not assigned to this CRM');
      const audits = await manager.query(
        `SELECT id, client_id, period_code, branch_id AS "branchId",
        audit_code AS "auditCode", notes FROM audits WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
        [dto.auditIds],
      );
      if (
        audits.length !== dto.auditIds.length ||
        audits.some(
          (a) =>
            a.client_id !== dto.clientId ||
            a.period_code !== dto.periodCode.trim() ||
            !a.branchId ||
            isTestAudit(a) !== (dto.recordScope === 'TEST'),
        )
      )
        throw new BadRequestException(
          'Every component must belong to the selected client, period and record scope and have a branch',
        );
      const existing = await manager.query(
        'SELECT audit_id FROM audit_programme_members WHERE audit_id=ANY($1::uuid[])',
        [dto.auditIds],
      );
      if (existing.length)
        throw new ConflictException(
          'An audit already belongs to a schedule. Refresh before selecting components.',
        );
      const id = dto.scheduleId || randomUUID();
      if (dto.scheduleId) {
        const parent = await manager.query(
          'SELECT id FROM audit_programmes WHERE id=$1 AND client_id=$2 AND period_code=$3 AND is_test=$4 FOR UPDATE',
          [id, dto.clientId, dto.periodCode.trim(), dto.recordScope === 'TEST'],
        );
        if (!parent.length)
          throw new BadRequestException(
            'Select a schedule in the same client, period and record scope',
          );
      } else
        await manager.query(
          `INSERT INTO audit_programmes(id,client_id,title,period_code,is_test,created_by)
        VALUES($1,$2,$3,$4,$5,$6)`,
          [
            id,
            dto.clientId,
            dto.title.trim(),
            dto.periodCode.trim(),
            dto.recordScope === 'TEST',
            user.userId || user.id,
          ],
        );
      await manager.query(
        `INSERT INTO audit_programme_members(audit_id,programme_id)
        SELECT unnest($1::uuid[]),$2::uuid`,
        [dto.auditIds, id],
      );
      return { id, componentCount: audits.length };
    });
  }
}
