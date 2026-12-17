import { addCalendarDays, operationalDate } from '../common/operational-date';
import { applyClientBranchScope } from '../common/portal-client-scope';
import {
  actualAuditObservationSql,
  actualAuditSql,
  isTestAudit,
} from '../common/actual-records';
import {
  CLIENT_AUDIT_FINISHED,
  CLIENT_AUDIT_SCORE,
  ISSUED_REPORT_JOIN,
} from './client-audit-progress';
import { contractorScopeReadiness } from './contractor-audit-scope';
import { publishedObservationSql } from './client-audit-progress';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { ReqUser } from '../access/access-scope.service';
import { AssignmentsService } from '../assignments/assignments.service';
import { UsersService } from '../users/users.service';
import { AuditEntity } from './entities/audit.entity';
import { AuditObservationEntity } from './entities/audit-observation.entity';

export interface BranchAuditKpiItem {
  periodCode: string;
  critical: number;
  high: number;
  medium: number;
  low: number;
  open: number;
  closed: number;
}

/**
 * What a client or branch login may read about an audit. Names only: the joined
 * records also carry the auditor's phone, email and account fields. The score and
 * final remark reach the client in the published report, not while the audit is
 * still being reviewed.
 */
/**
 * What the client, a branch and a contractor read of an audit. Notes are left out: the
 * auditor writes status notes there (a closing note too), not only the CRM.
 */
export function clientAuditRow(audit: AuditEntity) {
  const { score, finalRemark, client, notes, ...a } = audit;
  return {
    ...a,
    branch: a.branch && { id: a.branch.id, branchName: a.branch.branchName },
    contractorUser: a.contractorUser && {
      id: a.contractorUser.id,
      name: a.contractorUser.name,
    },
    assignedAuditor: a.assignedAuditor && {
      id: a.assignedAuditor.id,
      name: a.assignedAuditor.name,
    },
  };
}

@Injectable()
export class AuditListingService {
  constructor(
    @InjectRepository(AuditEntity)
    private readonly repo: Repository<AuditEntity>,
    @InjectRepository(AuditObservationEntity)
    private readonly observationRepo: Repository<AuditObservationEntity>,
    private readonly assignmentsService: AssignmentsService,
    private readonly usersService: UsersService,
    private readonly dataSource: DataSource,
  ) {}

  private assertCrm(user: ReqUser) {
    if (!user || user.roleCode !== 'CRM') {
      throw new ForbiddenException('CRM access only');
    }
  }

  private assertAuditor(user: ReqUser) {
    if (!user || user.roleCode !== 'AUDITOR') {
      throw new ForbiddenException('Auditor access only');
    }
  }

  private assertContractor(user: ReqUser) {
    if (!user || user.roleCode !== 'CONTRACTOR') {
      throw new ForbiddenException('Contractor access only');
    }
  }

  // ─── CRM: list audits for assigned clients ──────────────────────
  async listForCrm(
    user: ReqUser,
    q: {
      page?: number | string;
      pageSize?: number | string;
      status?: string;
      year?: number | string;
      clientId?: string;
      auditType?: string;
      recordScope?: 'ACTUAL' | 'TEST';
    },
  ) {
    this.assertCrm(user);
    const recordScope = q?.recordScope || 'ACTUAL';
    if (!['ACTUAL', 'TEST'].includes(recordScope)) {
      throw new BadRequestException('Invalid audit record scope');
    }

    // Get all clients assigned to this CRM
    const assignedClientIds =
      await this.assignmentsService.getAssignedClientsForCrm(user.userId);

    if (!assignedClientIds || assignedClientIds.length === 0) {
      return { data: [], total: 0 };
    }

    const clientIds = assignedClientIds.map((c) => c.id);

    const page = Math.max(1, Number(q?.page) || 1);
    const pageSize = Math.min(250, Math.max(1, Number(q?.pageSize) || 25));

    const qb = this.repo
      .createQueryBuilder('a')
      .leftJoinAndSelect('a.client', 'client')
      .leftJoinAndSelect('a.branch', 'branch')
      .leftJoinAndSelect('a.contractorUser', 'contractor')
      .leftJoinAndSelect('a.assignedAuditor', 'auditor')
      .where('a.clientId IN (:...clientIds)', { clientIds });

    // Filter before pagination/counting; never rewrite or remove fixture history.
    qb.andWhere(
      recordScope === 'TEST'
        ? `NOT ${actualAuditSql('a')}`
        : actualAuditSql('a'),
    );

    if (q.status) {
      qb.andWhere('a.status = :st', { st: q.status });
    }
    if (q.year) {
      qb.andWhere('a.periodYear = :yy', { yy: Number(q.year) });
    }
    if (q.clientId) {
      qb.andWhere('a.clientId = :cid', { cid: q.clientId });
    }
    if (q.auditType) {
      qb.andWhere('a.auditType = :at', { at: q.auditType });
    }

    qb.addSelect(
      "CASE WHEN a.status IN ('PLANNED','IN_PROGRESS') THEN 0 ELSE 1 END",
      'status_rank',
    )
      .orderBy('status_rank', 'ASC')
      .addOrderBy('a.createdAt', 'DESC')
      .addOrderBy('a.id', 'DESC');

    const [rows, total] = await qb
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();

    const reports = rows.length
      ? await this.dataSource.query(
          `SELECT DISTINCT ON (audit_id) audit_id, status, held_at,
         bool_or(status = 'PUBLISHED' AND held_at IS NULL AND report_type = 'CLIENT')
           OVER (PARTITION BY audit_id) AS issued
       FROM audit_reports
       WHERE audit_id = ANY($1::uuid[]) ORDER BY audit_id, updated_at DESC, created_at DESC`,
          [rows.map((a) => a.id)],
        )
      : [];
    const latest = new Map(reports.map((r: any) => [r.audit_id, r]));
    return {
      data: rows.map((a) => {
        const r = latest.get(a.id) as any;
        return {
          ...a,
          reportStatus: r?.status || null,
          reportHeld: !!r?.held_at,
          publishedReportAvailable: !!r?.issued,
        };
      }),
      page,
      pageSize,
      total,
    };
  }

  async getForCrm(user: ReqUser, id: string) {
    this.assertCrm(user);
    const audit = await this.repo.findOne({
      where: { id },
      relations: ['client', 'branch', 'contractorUser', 'assignedAuditor'],
    });
    if (!audit) throw new NotFoundException('Audit not found');

    // Verify CRM is assigned to this client
    const ok = await this.assignmentsService.isClientAssignedToCrm(
      audit.clientId,
      user.userId,
    );
    if (!ok) throw new ForbiddenException('Client not assigned to this CRM');
    return audit;
  }

  async assignAuditorForCrm(
    user: ReqUser,
    auditId: string,
    dto: {
      assignedAuditorId?: string;
      dueDate?: string | null;
      notes?: string | null;
    },
    manager?: EntityManager,
    previewOnly = false,
  ) {
    this.assertCrm(user);
    // Read under the lock: a second reassignment must see the first one's
    // auditor, or it would look for open tasks under the wrong person.
    if (!manager)
      return this.dataSource.transaction((em) =>
        this.assignAuditorForCrm(user, auditId, dto, em, previewOnly),
      );
    if (!manager.queryRunner?.isTransactionActive)
      throw new BadRequestException('Active transaction required');
    const repo = manager.getRepository(AuditEntity);
    const audit = await repo.findOne({
      where: { id: auditId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!audit) throw new NotFoundException('Audit not found');

    const ok =
      (
        await manager.query(
          "SELECT 1 FROM client_assignments_current WHERE client_id=$1 AND assigned_to_user_id=$2 AND assignment_type='CRM'",
          [audit.clientId, user.userId],
        )
      ).length > 0;
    if (!ok) {
      throw new ForbiddenException('Client not assigned to this CRM');
    }
    if (['CANCELLED', 'COMPLETED', 'CLOSED'].includes(audit.status)) {
      throw new BadRequestException(
        'Cancelled or completed audits cannot be reassigned',
      );
    }

    if (dto.assignedAuditorId) {
      const auditorRole = (
        await manager.query(
          'SELECT r.code FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=$1 AND u.is_active=true',
          [dto.assignedAuditorId],
        )
      )[0]?.code;
      if (auditorRole !== 'AUDITOR') {
        throw new BadRequestException(
          'assignedAuditorId must be an AUDITOR user',
        );
      }
    }

    if (previewOnly) return audit;
    const before = {
      auditorId: audit.assignedAuditorId,
      dueDate: audit.dueDate,
      test: isTestAudit(audit),
    };
    if (dto.assignedAuditorId) audit.assignedAuditorId = dto.assignedAuditorId;

    if (dto.dueDate !== undefined) {
      audit.dueDate = dto.dueDate || null;
    }
    if (dto.notes !== undefined) {
      audit.notes = dto.notes?.trim() || null;
      // Replacing the notes must not turn a test audit into an actual one.
      if (before.test && !isTestAudit(audit))
        audit.notes = `TEST ONLY - ${audit.notes || 'Audit scheduling verification'}`;
    }

    const saved = await repo.save(audit);
    const reassigned = before.auditorId !== saved.assignedAuditorId;
    // Open verification work follows the audit; the previous auditor can no
    // longer open it.
    if (reassigned && before.auditorId)
      await manager.query(
        `UPDATE system_tasks t SET assigned_user_id=$3, updated_at=NOW()
             FROM audit_non_compliances nc
            WHERE nc.audit_id=$1 AND t.reference_type='AUDIT_NON_COMPLIANCE'
              AND t.reference_id=nc.id AND t.assigned_role='AUDITOR'
              AND t.assigned_user_id=$2 AND t.status NOT IN ('CLOSED','CANCELLED')`,
        [saved.id, before.auditorId, saved.assignedAuditorId],
      );
    if (reassigned || before.dueDate !== saved.dueDate)
      await manager.query(
        `INSERT INTO audit_logs (entity_type,entity_id,action,performed_by,snapshot)
           VALUES ('AUDIT',$1,'ASSIGNMENT_CHANGED',$2,$3::jsonb)`,
        [
          saved.id,
          user.userId,
          JSON.stringify({
            previousAuditorId: before.auditorId,
            auditorId: saved.assignedAuditorId,
            previousDueDate: before.dueDate,
            dueDate: saved.dueDate,
          }),
        ],
      );
    return {
      id: saved.id,
      assignedAuditorId: saved.assignedAuditorId,
      dueDate: saved.dueDate,
      notes: saved.notes,
      updatedAt: saved.updatedAt,
    };
  }

  async getReadinessForCrm(user: ReqUser, id: string) {
    const audit = await this.getForCrm(user, id);
    const [totalObservations, openObservations] = await Promise.all([
      this.observationRepo
        .createQueryBuilder('obs')
        .where('obs.auditId = :auditId', { auditId: id })
        .getCount(),
      this.observationRepo
        .createQueryBuilder('obs')
        .where('obs.auditId = :auditId', { auditId: id })
        .andWhere(
          `UPPER(COALESCE(obs.status, 'OPEN')) NOT IN ('RESOLVED','CLOSED')`,
        )
        .getCount(),
    ]);

    const executionStarted = [
      'IN_PROGRESS',
      'SUBMITTED',
      'CORRECTION_PENDING',
      'REVERIFICATION_PENDING',
      'COMPLETED',
      'CLOSED',
    ].includes(String(audit.status || '').toUpperCase());
    const checklist = [
      ...contractorScopeReadiness(audit),
      {
        key: 'client_scope_linked',
        label: 'Client scope linked',
        ok: !!audit.clientId,
        hint: audit.clientId
          ? 'Client mapping available'
          : 'Client scope missing',
      },
      {
        key: 'period_configured',
        label: 'Period configured',
        ok: !!audit.periodYear && !!audit.periodCode,
        hint:
          audit.periodYear && audit.periodCode
            ? String(audit.periodCode)
            : 'Period year/code missing',
      },
      {
        key: 'auditor_assigned',
        label: 'Auditor assigned',
        ok: !!audit.assignedAuditorId,
        hint: audit.assignedAuditorId
          ? audit.assignedAuditor?.name || 'Assigned'
          : 'Assignment required',
      },
      {
        key: 'schedule_locked',
        label: 'Schedule locked',
        ok: !!audit.dueDate,
        hint: audit.dueDate ? String(audit.dueDate) : 'Due date not set',
      },
      {
        key: 'execution_started',
        label: 'Execution started',
        ok: executionStarted,
        hint: executionStarted
          ? `Current status: ${String(audit.status || '').replace('_', ' ')}`
          : 'Audit not started',
      },
      {
        key: 'capa_tracking_present',
        label: 'CAPA tracking present',
        ok: totalObservations > 0,
        hint:
          totalObservations > 0
            ? `${totalObservations} observations`
            : 'No observations linked yet',
      },
    ];

    return {
      auditId: audit.id,
      checklist,
      metrics: {
        totalObservations,
        openObservations,
      },
    };
  }

  async listForAuditor(
    user: ReqUser,
    q: {
      recordScope?: 'ACTUAL' | 'TEST';
      page?: number | string;
      pageSize?: number | string;
      frequency?: string;
      status?: string;
      year?: number | string;
      clientId?: string;
      contractorUserId?: string;
      branchId?: string;
    },
  ) {
    this.assertAuditor(user);

    const recordScope = q?.recordScope || 'ACTUAL';
    if (!['ACTUAL', 'TEST'].includes(recordScope)) {
      throw new BadRequestException('Invalid audit record scope');
    }

    const page = Math.max(1, Number(q?.page) || 1);
    const pageSize = Math.min(250, Math.max(1, Number(q?.pageSize) || 25));

    const qb = this.repo
      .createQueryBuilder('a')
      .leftJoinAndSelect('a.client', 'client')
      .leftJoinAndSelect('a.branch', 'branch')
      .leftJoinAndSelect('a.contractorUser', 'contractor')
      .where('a.assignedAuditorId = :uid', { uid: user.userId })
      .andWhere('COALESCE(client.is_deleted, false) = false')
      .andWhere(
        recordScope === 'TEST'
          ? `NOT ${actualAuditSql('a')}`
          : actualAuditSql('a'),
      );

    if (q.frequency) {
      qb.andWhere('a.frequency = :freq', { freq: q.frequency });
    }
    if (q.status) {
      qb.andWhere('a.status = :st', { st: q.status });
    }
    if (q.year) {
      qb.andWhere('a.periodYear = :yy', { yy: Number(q.year) });
    }
    if (q.clientId) {
      qb.andWhere('a.clientId = :cid', { cid: q.clientId });
    }
    if (q.contractorUserId) {
      qb.andWhere('a.contractorUserId = :kid', { kid: q.contractorUserId });
    }
    if (q.branchId) {
      qb.andWhere('a.branchId = :bid', { bid: q.branchId });
    }

    qb.addSelect(
      "CASE WHEN a.status IN ('PLANNED','IN_PROGRESS') THEN 0 ELSE 1 END",
      'status_rank',
    )
      .orderBy('status_rank', 'ASC')
      .addOrderBy('a.createdAt', 'DESC')
      .addOrderBy('a.id', 'DESC');

    const [rows, total] = await qb
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();

    return { data: rows, page, pageSize, total };
  }

  async listForContractor(
    user: ReqUser,
    q: {
      page?: number | string;
      pageSize?: number | string;
      status?: string;
      year?: number | string;
      clientId?: string;
      branchId?: string;
      recordScope?: 'ACTUAL' | 'TEST';
    },
  ) {
    this.assertContractor(user);
    const recordScope = q?.recordScope || 'ACTUAL';
    if (!['ACTUAL', 'TEST'].includes(recordScope)) {
      throw new BadRequestException('Invalid audit record scope');
    }

    const page = Math.max(1, Number(q?.page) || 1);
    const pageSize = Math.min(250, Math.max(1, Number(q?.pageSize) || 25));

    const qb = this.repo
      .createQueryBuilder('a')
      // Names only: full rows carry staff phone numbers, account fields and client contacts.
      .leftJoin('a.client', 'client')
      .addSelect(['client.id', 'client.clientName', 'client.clientCode'])
      .leftJoin('a.branch', 'branch')
      .addSelect(['branch.id', 'branch.branchName', 'branch.branchCode'])
      .leftJoin('a.assignedAuditor', 'assignedAuditor')
      .addSelect(['assignedAuditor.id', 'assignedAuditor.name'])
      .leftJoin('a.contractorUser', 'contractor')
      .addSelect(['contractor.id', 'contractor.name'])
      .where(
        `(a.contractorUserId = :uid OR (
          a.contractorUserId IS NULL
          AND a.clientId = :clientId
          AND a.auditType = :contractorAuditType
          AND (
            a.branchId IS NULL
            OR a.branchId IN (
              SELECT bc.branch_id FROM branch_contractor bc
              WHERE bc.contractor_user_id = :uid
                AND bc.client_id = :clientId
            )
          )
        ))`,
        {
          uid: user.userId,
          clientId: user.clientId,
          contractorAuditType: 'CONTRACTOR',
        },
      )
      .andWhere('COALESCE(client.is_deleted, false) = false')
      .andWhere(
        recordScope === 'TEST'
          ? `NOT ${actualAuditSql('a')}`
          : actualAuditSql('a'),
      );

    if (q.status) {
      qb.andWhere('a.status = :st', { st: q.status });
    } else {
      // Finished audits stay in the list, after the ones still being worked on.
      qb.andWhere("a.status <> 'CANCELLED'");
    }

    if (q.year) {
      qb.andWhere('a.periodYear = :yy', { yy: Number(q.year) });
    }
    if (q.clientId) {
      qb.andWhere('a.clientId = :cid', { cid: q.clientId });
    }
    if (q.branchId) {
      qb.andWhere('a.branchId = :bid', { bid: q.branchId });
    }

    qb.addSelect(
      "CASE WHEN a.status IN ('PLANNED','IN_PROGRESS','CORRECTION_PENDING','REVERIFICATION_PENDING') THEN 0 ELSE 1 END",
      'status_rank',
    )
      .orderBy('status_rank', 'ASC')
      .addOrderBy('a.scheduledDate', 'ASC', 'NULLS LAST')
      .addOrderBy('a.createdAt', 'DESC')
      .addOrderBy('a.id', 'DESC');

    const [rows, total] = await qb
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();

    return {
      data: await this.withIssuedResults(rows),
      page,
      pageSize,
      total,
    };
  }

  /**
   * A contractor reads the score a client would: the one issued with the report. The
   * auditor's final remark is shown once the latest version of the report is published.
   */
  private async withIssuedResults(audits: AuditEntity[]) {
    if (!audits.length) return [];
    const issued: {
      id: string;
      score: string | null;
      published: boolean;
      issued: boolean;
    }[] = await this.dataSource.query(
      `SELECT a.id, ${CLIENT_AUDIT_SCORE} AS score,
              (${CLIENT_AUDIT_FINISHED} AND issued.id IS NOT NULL) AS issued,
              (${CLIENT_AUDIT_FINISHED} AND issued.id IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM audit_reports r
                WHERE r.audit_id = a.id AND r.status <> 'PUBLISHED'
              )) AS published
       FROM audits a ${ISSUED_REPORT_JOIN}
       WHERE a.id = ANY($1::uuid[])`,
      [audits.map((a) => a.id)],
    );
    const byId = new Map(issued.map((r) => [r.id, r]));
    return audits.map(({ notes, ...a }) => ({
      ...a,
      // Issued, so an empty score means the report has none.
      reportIssued: !!byId.get(a.id)?.issued,
      score: byId.get(a.id)?.score ?? null,
      finalRemark: byId.get(a.id)?.published ? a.finalRemark : null,
    }));
  }

  async getForAuditor(user: ReqUser, id: string) {
    this.assertAuditor(user);
    const audit = await this.repo.findOne({
      where: { id },
      relations: ['client', 'branch', 'contractorUser', 'assignedAuditor'],
    });
    if (!audit) throw new NotFoundException('Audit not found');
    if (audit.assignedAuditorId !== user.userId) {
      throw new ForbiddenException('Not your audit');
    }
    return audit;
  }

  async listForClient(
    user: ReqUser,
    q: {
      frequency?: string;
      status?: string;
      year?: number | string;
      recordScope?: 'ACTUAL' | 'TEST';
    },
  ) {
    if (!user || user.roleCode !== 'CLIENT') {
      throw new ForbiddenException('CLIENT access only');
    }
    if (!user.clientId) {
      throw new ForbiddenException('Client missing clientId');
    }

    const recordScope = q.recordScope || 'ACTUAL';
    if (!['ACTUAL', 'TEST'].includes(recordScope)) {
      throw new BadRequestException('Invalid audit record scope');
    }

    const qb = this.repo
      .createQueryBuilder('a')
      .leftJoinAndSelect('a.branch', 'branch')
      .leftJoinAndSelect('a.contractorUser', 'contractor')
      .leftJoinAndSelect('a.assignedAuditor', 'auditor')
      .where('a.clientId = :clientId', { clientId: user.clientId });

    applyClientBranchScope(qb, user, 'a.branchId');
    qb.andWhere(
      recordScope === 'TEST'
        ? `NOT ${actualAuditSql('a')}`
        : actualAuditSql('a'),
    );
    if (q.frequency) {
      qb.andWhere('a.frequency = :freq', { freq: q.frequency });
    }
    if (q.status) {
      qb.andWhere('a.status = :st', { st: q.status });
    }
    if (q.year) {
      qb.andWhere('a.periodYear = :yy', { yy: Number(q.year) });
    }

    qb.orderBy('a.periodYear', 'DESC')
      .addOrderBy('a.createdAt', 'DESC')
      .addOrderBy('a.id', 'DESC');

    return (await qb.getMany()).map(clientAuditRow);
  }

  async getSummaryForClient(user: ReqUser) {
    if (!user || user.roleCode !== 'CLIENT') {
      throw new ForbiddenException('CLIENT access only');
    }
    if (!user.clientId) {
      throw new ForbiddenException('Client missing clientId');
    }

    const qb = this.repo
      .createQueryBuilder('a')
      .select('a.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .where('a.clientId = :clientId', { clientId: user.clientId });
    applyClientBranchScope(qb, user, 'a.branchId');
    qb.andWhere(actualAuditSql('a'));
    const rows = await qb.groupBy('a.status').getRawMany();

    let total = 0;
    let completed = 0;
    let inProgress = 0;
    let planned = 0;

    for (const r of rows) {
      const status = String(r.status);
      const count = Number(r.count);
      total += count;
      if (status === 'COMPLETED') completed += count;
      if (status === 'IN_PROGRESS') inProgress += count;
      if (status === 'PLANNED') planned += count;
    }

    return { total, completed, inProgress, planned };
  }

  private ensurePeriod(p?: string): string {
    if (!p || !/^\d{4}-(0[1-9]|1[0-2])$/.test(p)) {
      throw new BadRequestException(
        'Invalid period format. Use YYYY-MM (month 01-12)',
      );
    }
    return p;
  }

  async getBranchAuditKpi(
    branchId: string,
    from: string,
    to: string,
    publishedOnly = false,
  ) {
    const fromP = this.ensurePeriod(from);
    const toP = this.ensurePeriod(to);

    const rows: BranchAuditKpiItem[] = await this.dataSource.query(
      `SELECT
        a.period_code                                                          AS "periodCode",
        COALESCE(SUM(CASE WHEN ao.risk = 'CRITICAL' THEN 1 ELSE 0 END), 0)::int AS critical,
        COALESCE(SUM(CASE WHEN ao.risk = 'HIGH'     THEN 1 ELSE 0 END), 0)::int AS high,
        COALESCE(SUM(CASE WHEN ao.risk = 'MEDIUM'   THEN 1 ELSE 0 END), 0)::int AS medium,
        COALESCE(SUM(CASE WHEN ao.risk = 'LOW'      THEN 1 ELSE 0 END), 0)::int AS low,
        COALESCE(SUM(CASE WHEN ao.status NOT IN ('CLOSED','RESOLVED') THEN 1 ELSE 0 END), 0)::int AS open,
        COALESCE(SUM(CASE WHEN ao.status IN ('CLOSED','RESOLVED')     THEN 1 ELSE 0 END), 0)::int AS closed
      FROM audit_observations ao
      JOIN audits a ON a.id = ao.audit_id
      WHERE a.branch_id = $1
        AND ${actualAuditSql('a')}
        AND ${actualAuditObservationSql('ao')}
        ${publishedOnly ? `AND ${publishedObservationSql('ao', 'a')}` : ''}
        AND a.period_code >= $2
        AND a.period_code <= $3
      GROUP BY a.period_code
      ORDER BY a.period_code`,
      [branchId, fromP, toP],
    );

    return { branchId, from: fromP, to: toP, items: rows || [] };
  }

  async getBranchAuditKpiSingle(
    branchId: string,
    periodCode: string,
    publishedOnly = false,
  ) {
    const p = this.ensurePeriod(periodCode);

    const rows: BranchAuditKpiItem[] = await this.dataSource.query(
      `SELECT
        a.period_code                                                          AS "periodCode",
        COALESCE(SUM(CASE WHEN ao.risk = 'CRITICAL' THEN 1 ELSE 0 END), 0)::int AS critical,
        COALESCE(SUM(CASE WHEN ao.risk = 'HIGH'     THEN 1 ELSE 0 END), 0)::int AS high,
        COALESCE(SUM(CASE WHEN ao.risk = 'MEDIUM'   THEN 1 ELSE 0 END), 0)::int AS medium,
        COALESCE(SUM(CASE WHEN ao.risk = 'LOW'      THEN 1 ELSE 0 END), 0)::int AS low,
        COALESCE(SUM(CASE WHEN ao.status NOT IN ('CLOSED','RESOLVED') THEN 1 ELSE 0 END), 0)::int AS open,
        COALESCE(SUM(CASE WHEN ao.status IN ('CLOSED','RESOLVED')     THEN 1 ELSE 0 END), 0)::int AS closed
      FROM audit_observations ao
      JOIN audits a ON a.id = ao.audit_id
      WHERE a.branch_id = $1
        AND ${actualAuditSql('a')}
        AND ${actualAuditObservationSql('ao')}
        ${publishedOnly ? `AND ${publishedObservationSql('ao', 'a')}` : ''}
        AND a.period_code = $2
      GROUP BY a.period_code
      ORDER BY a.period_code`,
      [branchId, p],
    );

    return { branchId, period: p, items: rows || [] };
  }

  async listContractorsForAuditor(user: ReqUser, clientId: string) {
    this.assertAuditor(user);
    if (!clientId) throw new BadRequestException('clientId required');

    const isAssigned = await this.assignmentsService.isClientAssignedToAuditor(
      clientId,
      user.userId,
    );
    if (!isAssigned) {
      throw new ForbiddenException('Client not assigned to this auditor');
    }

    const rows = await this.dataSource.query(
      `SELECT u.id, u.name, u.email
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.client_id = $1
         AND r.code = 'CONTRACTOR'
         AND u.is_active = TRUE
         AND u.deleted_at IS NULL
       ORDER BY u.name`,
      [clientId],
    );
    return rows;
  }

  async getUploadLockForContractor(user: ReqUser, auditId: string) {
    this.assertContractor(user);
    const audit = await this.repo.findOne({ where: { id: auditId } });
    if (!audit) throw new NotFoundException('Audit not found');
    // The audits a contractor can list: their own, or their client's not yet assigned.
    if (
      audit.contractorUserId
        ? audit.contractorUserId !== user.userId
        : audit.clientId !== user.clientId
    ) {
      throw new ForbiddenException('Access denied');
    }
    return {
      auditId: audit.id,
      uploadLockFrom: audit.uploadLockFrom ?? null,
      uploadLockUntil: audit.uploadLockUntil ?? null,
      // Item #10: even while locked, REJECTED docs can be re-uploaded so
      // the frontend can surface a helpful banner instead of a hard block.
      allowRejectedReupload: true,
    };
  }

  async getDashboardAudits(
    user: ReqUser,
    tab: string,
    filters: {
      clientId?: string;
      auditType?: string;
      fromDate?: string;
      toDate?: string;
    },
  ): Promise<{ items: any[] }> {
    this.assertAuditor(user);

    const clauses: string[] = [
      'a.assigned_auditor_id = $1',
      "a.status != 'CANCELLED'",
      actualAuditSql('a'),
    ];
    const params: any[] = [user.userId];

    const pushParam = (val: unknown) => {
      params.push(val);
      return `$${params.length}`;
    };

    const today = operationalDate();

    if (tab === 'OVERDUE') {
      clauses.push(`a.due_date < '${today}'`);
      clauses.push("a.status NOT IN ('COMPLETED','SUBMITTED','CLOSED')");
    } else if (tab === 'DUE_SOON') {
      clauses.push(`a.due_date >= '${today}'`);
      clauses.push(`a.due_date <= '${addCalendarDays(today, 7)}'`);
      clauses.push("a.status NOT IN ('COMPLETED','SUBMITTED','CLOSED')");
    } else if (tab === 'COMPLETED') {
      clauses.push("a.status IN ('COMPLETED','SUBMITTED','CLOSED')");
    } else {
      // ACTIVE (default)
      clauses.push(
        "a.status IN ('PLANNED','IN_PROGRESS','CORRECTION_PENDING','REVERIFICATION_PENDING')",
      );
    }

    if (filters.clientId) {
      clauses.push(`a.client_id = ${pushParam(filters.clientId)}`);
    }
    if (filters.auditType) {
      clauses.push(`a.audit_type = ${pushParam(filters.auditType)}`);
    }
    if (filters.fromDate) {
      clauses.push(`a.due_date >= ${pushParam(filters.fromDate)}`);
    }
    if (filters.toDate) {
      clauses.push(`a.due_date <= ${pushParam(filters.toDate)}`);
    }

    const where = clauses.map((c) => `(${c})`).join(' AND ');

    const rows = await this.dataSource.query(
      `SELECT a.id AS "auditId",
              a.client_id AS "clientId",
              c.client_name AS "clientName",
              a.branch_id AS "branchId",
              COALESCE(cb.branchname, '') AS "branchName",
              CONCAT(a.audit_type, ' – ', a.period_code) AS "auditName",
              a.due_date AS "dueDate",
              a.status AS "status",
              CASE
                WHEN (SELECT COUNT(*) FROM audit_checklist_items ci WHERE ci.audit_id = a.id) = 0 THEN 0
                ELSE ROUND(
                  100.0 * (SELECT COUNT(*) FROM audit_checklist_items ci WHERE ci.audit_id = a.id AND ci.status IN ('COMPLIED','NON_COMPLIED','NOT_APPLICABLE'))
                  / (SELECT COUNT(*) FROM audit_checklist_items ci WHERE ci.audit_id = a.id)
                )
              END::int AS "progressPct"
       FROM audits a
       JOIN clients c ON c.id = a.client_id
       LEFT JOIN client_branches cb ON cb.id = a.branch_id
       WHERE ${where}
       ORDER BY
         CASE WHEN a.status = 'IN_PROGRESS' THEN 0 ELSE 1 END,
         a.due_date ASC NULLS LAST,
         a.id DESC
       LIMIT 50`,
      params,
    );

    return { items: rows };
  }

  // ═══════════════════════════════════════════════════════════════
  // ═══════════════════════════════════════════════════════════════
}
