import { auditContentWritable } from './audit-content-writable';
import {
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import { AuditObservationEntity } from './entities/audit-observation.entity';
import { AuditObservationCategoryEntity } from './entities/audit-observation-category.entity';
import { AuditEntity } from './entities/audit.entity';
import { AssignmentsService } from '../assignments/assignments.service';
import { AiRiskCacheInvalidatorService } from '../ai/ai-risk-cache-invalidator.service';
import { generateObservationsPdfBuffer } from './utils/observations-pdf';
import { ReqUser } from '../access/access-scope.service';
import { isTestAudit, isTestAuditObservation } from '../common/actual-records';

@Injectable()
export class AuditorObservationsService {
  private readonly logger = new Logger(AuditorObservationsService.name);
  private lockedAudit?: AuditEntity;
  constructor(
    @InjectRepository(AuditObservationEntity)
    private readonly observationRepo: Repository<AuditObservationEntity>,
    @InjectRepository(AuditObservationCategoryEntity)
    private readonly categoryRepo: Repository<AuditObservationCategoryEntity>,
    @InjectRepository(AuditEntity)
    private readonly auditRepo: Repository<AuditEntity>,
    private readonly assignmentsService: AssignmentsService,
    private readonly riskCache: AiRiskCacheInvalidatorService,
  ) {}

  private async mutate<T>(
    user: ReqUser,
    auditId: string,
    action: (service: AuditorObservationsService) => Promise<T>,
  ): Promise<T> {
    const authorized = await this.verifyAuditorAccess(user.userId, auditId);
    return this.auditRepo.manager.transaction(async (manager) => {
      const audit = await manager.getRepository(AuditEntity).findOne({
        where: { id: auditId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!audit) throw new NotFoundException('Audit not found');
      if (
        audit.clientId !== authorized.clientId ||
        audit.assignedAuditorId !== authorized.assignedAuditorId
      )
        throw new ForbiddenException(
          'Audit assignment changed; reload before continuing',
        );
      if (audit.assignedAuditorId && audit.assignedAuditorId !== user.userId)
        throw new ForbiddenException('You are not assigned to this audit');
      const [report] = await manager.query(
        'SELECT status, held_at FROM audit_reports WHERE audit_id=$1 ORDER BY updated_at DESC, created_at DESC LIMIT 1',
        [auditId],
      );
      if (!auditContentWritable(audit.status, report))
        throw new BadRequestException(
          'This audit is read-only. Reopen the audit/report before changing observations.',
        );
      const scoped = new AuditorObservationsService(
        manager.getRepository(AuditObservationEntity),
        manager.getRepository(AuditObservationCategoryEntity),
        manager.getRepository(AuditEntity),
        this.assignmentsService,
        this.riskCache,
      );
      scoped.lockedAudit = audit;
      return action(scoped);
    });
  }

  async listCategories() {
    return this.categoryRepo.find({ order: { name: 'ASC' } });
  }

  private async verifyAuditorAccess(auditorUserId: string, auditId: string) {
    // The transaction already rechecked identity under the audit lock. Avoid an
    // extra pool connection for the legacy client-assignment fallback.
    if (this.lockedAudit?.id === auditId) return this.lockedAudit;
    const audit = await this.auditRepo.findOne({ where: { id: auditId } });
    if (!audit) throw new NotFoundException('Audit not found');

    // AX-H3: a CRM-style assignment to the client is not enough — the
    // observation tool is per-audit, so require the audit be assigned to the
    // calling auditor specifically. Falls back to the client-assignment check
    // only when no auditor is assigned (legacy data).
    if (audit.assignedAuditorId) {
      if (audit.assignedAuditorId !== auditorUserId) {
        throw new ForbiddenException('You are not assigned to this audit');
      }
    } else {
      const assignment =
        await this.assignmentsService.isClientAssignedToAuditor(
          audit.clientId,
          auditorUserId,
        );
      if (!assignment) {
        throw new ForbiddenException('You are not assigned to this audit');
      }
    }

    return audit;
  }

  async listForAuditor(user: ReqUser, auditId?: string, recordScope?: string) {
    if (
      recordScope !== undefined &&
      !['ACTUAL', 'TEST'].includes(recordScope)
    ) {
      throw new BadRequestException('recordScope must be ACTUAL or TEST');
    }
    const scoped = async (
      rows: AuditObservationEntity[],
      audits: AuditEntity[] = [],
    ) => {
      const ids = [...new Set(rows.map((row) => row.auditId))];
      const reports = ids.length
        ? await this.auditRepo.query(
            'SELECT DISTINCT ON (audit_id) audit_id,status,held_at FROM audit_reports WHERE audit_id=ANY($1::uuid[]) ORDER BY audit_id,updated_at DESC,created_at DESC',
            [ids],
          )
        : [];
      const reportByAudit = new Map(reports.map((r: any) => [r.audit_id, r]));
      return (
        rows
          .map((row) => ({
            ...row,
            readOnly: !auditContentWritable(
              (row.audit || audits.find((a) => a.id === row.auditId))?.status ||
                '',
              reportByAudit.get(row.auditId) as any,
            ),
            isTest:
              isTestAudit(
                row.audit || audits.find((a) => a.id === row.auditId) || {},
              ) || isTestAuditObservation(row.observation),
          }))
          // An explicit audit deep link retains its history. Global queues default to actual.
          .filter((row) =>
            auditId && recordScope === undefined
              ? true
              : row.isTest === (recordScope === 'TEST'),
          )
      );
    };
    if (auditId) {
      const audit = await this.verifyAuditorAccess(user.userId, auditId);
      const observations = await this.observationRepo.find({
        where: { auditId },
        relations: [
          'category',
          'audit',
          'audit.client',
          'audit.branch',
          'audit.contractorUser',
        ],
        order: { sequenceNumber: 'ASC', createdAt: 'ASC' },
      });
      return scoped(observations, [audit]);
    }

    // Get all audits assigned to this auditor
    const assignments =
      await this.assignmentsService.getAssignedClientsForAuditor(user.userId);
    const clientIds = assignments.map((c: { id: string }) => c.id);

    // Match getOne/export: explicit audit assignment wins over client assignment.
    // Legacy unassigned audits remain available only for assigned clients.
    const audits = await this.auditRepo.find({
      where: [
        { assignedAuditorId: user.userId },
        ...(clientIds.length
          ? [{ clientId: In(clientIds), assignedAuditorId: IsNull() }]
          : []),
      ],
    });
    const auditIds = audits.map((a) => a.id);

    if (auditIds.length === 0) return [];

    const observations = await this.observationRepo.find({
      where: auditIds.map((id) => ({ auditId: id })),
      relations: [
        'category',
        'audit',
        'audit.client',
        'audit.branch',
        'audit.contractorUser',
      ],
      order: { createdAt: 'DESC' },
    });
    return scoped(observations, audits);
  }

  async getOne(user: ReqUser, id: string) {
    const observation = await this.observationRepo.findOne({
      where: { id },
      relations: [
        'category',
        'audit',
        'audit.client',
        'audit.branch',
        'audit.contractorUser',
      ],
    });

    if (!observation) throw new NotFoundException('Observation not found');

    await this.verifyAuditorAccess(user.userId, observation.auditId);

    return observation;
  }

  async create(
    user: ReqUser,
    dto: {
      auditId: string;
      categoryId?: string;
      observation: string;
      consequences?: string;
      complianceRequirements?: string;
      elaboration?: string;
      clause?: string;
      recommendation?: string;
      risk?: string;
      evidenceFilePaths?: string[];
      checklistItemId?: string;
    },
  ) {
    return this.mutate(user, dto.auditId, (service) =>
      service.createDraft(user, dto),
    );
  }

  private async nextSequenceNumber(auditId: string): Promise<number> {
    const rows: Array<{ max_seq: number | null }> = await this.auditRepo.query(
      `SELECT COALESCE(MAX(sequence_number), 0)::int AS max_seq
         FROM audit_observations
        WHERE audit_id = $1`,
      [auditId],
    );
    return Number(rows?.[0]?.max_seq || 0);
  }

  private async createDraft(
    user: ReqUser,
    dto: {
      auditId: string;
      categoryId?: string;
      observation: string;
      consequences?: string;
      complianceRequirements?: string;
      elaboration?: string;
      clause?: string;
      recommendation?: string;
      risk?: string;
      evidenceFilePaths?: string[];
      checklistItemId?: string;
    },
  ) {
    if (!dto.observation) {
      throw new BadRequestException('Observation text is required');
    }

    await this.verifyAuditorAccess(user.userId, dto.auditId);

    // A finding may only point at a checklist point of its own audit.
    if (dto.checklistItemId) {
      const rows = await this.auditRepo.query(
        'SELECT 1 FROM audit_checklist_items WHERE id=$1 AND audit_id=$2',
        [dto.checklistItemId, dto.auditId],
      );
      if (!rows.length)
        throw new BadRequestException(
          'The checklist point does not belong to this audit',
        );
    }

    // Get next sequence number (MAX ignores NULLs; ORDER BY DESC in Postgres puts NULLS FIRST)
    const sequenceNumber = (await this.nextSequenceNumber(dto.auditId)) + 1;

    const observation = this.observationRepo.create({
      auditId: dto.auditId,
      categoryId: dto.categoryId || null,
      checklistItemId: dto.checklistItemId || null,
      sequenceNumber,
      observation: dto.observation,
      consequences: dto.consequences || null,
      complianceRequirements: dto.complianceRequirements || null,
      elaboration: dto.elaboration || null,
      clause: dto.clause || null,
      recommendation: dto.recommendation || null,
      risk: dto.risk || null,
      status: 'OPEN',
      recordedByUserId: user.userId,
      evidenceFilePaths: dto.evidenceFilePaths
        ? JSON.stringify(dto.evidenceFilePaths)
        : null,
    });

    const saved = await this.observationRepo.save(observation);

    // Invalidate risk cache — fetch audit for branchId
    const audit = await this.auditRepo.findOne({ where: { id: dto.auditId } });
    if (audit?.branchId)
      this.riskCache
        .invalidateBranch(audit.branchId)
        .catch((e) =>
          this.logger.warn('Risk cache invalidation failed', e?.message),
        );

    return saved;
  }

  /**
   * One observation per listed checklist point, from the point's name and the
   * auditor's own remark. A point is skipped when it is not marked
   * NON_COMPLIED, belongs to another audit, or already has an observation.
   */
  async createFromChecklistPoints(
    user: ReqUser,
    auditId: string,
    checklistItemIds: string[],
  ) {
    return this.mutate(user, auditId, (service) =>
      service.createDraftsFromPoints(user, auditId, checklistItemIds),
    );
  }

  private async createDraftsFromPoints(
    user: ReqUser,
    auditId: string,
    checklistItemIds: string[],
  ) {
    const points: Array<{
      id: string;
      item_label: string;
      remarks: string | null;
    }> = await this.auditRepo.query(
      `SELECT i.id, i.item_label, i.remarks
         FROM audit_checklist_items i
        WHERE i.audit_id=$1 AND i.id = ANY($2::uuid[]) AND i.status='NON_COMPLIED'
          AND NOT EXISTS (SELECT 1 FROM audit_observations o
                           WHERE o.audit_id=i.audit_id AND o.checklist_item_id=i.id)
        ORDER BY i.sort_order, i.created_at`,
      [auditId, checklistItemIds],
    );
    let sequenceNumber = await this.nextSequenceNumber(auditId);
    const observations: AuditObservationEntity[] = [];
    for (const point of points) {
      observations.push(
        await this.observationRepo.save(
          this.observationRepo.create({
            auditId,
            checklistItemId: point.id,
            sequenceNumber: ++sequenceNumber,
            observation: point.item_label,
            elaboration: String(point.remarks || '').trim() || null,
            // Same starting value as the form; the auditor sets the real one.
            risk: 'MEDIUM',
            status: 'OPEN',
            recordedByUserId: user.userId,
          }),
        ),
      );
    }
    if (observations.length && this.lockedAudit?.branchId)
      this.riskCache
        .invalidateBranch(this.lockedAudit.branchId)
        .catch((e) =>
          this.logger.warn('Risk cache invalidation failed', e?.message),
        );
    return {
      created: observations.length,
      skipped: checklistItemIds.length - observations.length,
      observations,
    };
  }

  async update(
    user: ReqUser,
    id: string,
    dto: Partial<{
      observation: string;
      consequences: string | null;
      complianceRequirements: string | null;
      elaboration: string | null;
      clause: string | null;
      recommendation: string | null;
      risk: string | null;
      status: string;
      categoryId: string | null;
      evidenceFilePaths: string[];
    }>,
  ) {
    return this.mutate(user, (await this.getOne(user, id)).auditId, (service) =>
      service.updateDraft(user, id, dto),
    );
  }

  private async updateDraft(
    user: ReqUser,
    id: string,
    dto: Partial<{
      observation: string;
      consequences: string | null;
      complianceRequirements: string | null;
      elaboration: string | null;
      clause: string | null;
      recommendation: string | null;
      risk: string | null;
      status: string;
      categoryId: string | null;
      evidenceFilePaths: string[];
    }>,
  ) {
    const observation = await this.getOne(user, id);

    const current = String(observation.status || 'OPEN').toUpperCase();
    if (current === 'CLOSED') {
      throw new BadRequestException(
        'Reopen the observation with a reason before editing it',
      );
    }
    if (dto.status !== undefined && dto.status !== current) {
      const transitions: Record<string, string[]> = {
        OPEN: ['ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED'],
        ACKNOWLEDGED: ['IN_PROGRESS', 'RESOLVED'],
        IN_PROGRESS: ['RESOLVED'],
        RESOLVED: [],
      };
      if (!(transitions[current] || []).includes(dto.status)) {
        throw new BadRequestException(
          'Invalid status transition; use verification or reopen with a reason',
        );
      }
    }

    if (dto.observation !== undefined)
      observation.observation = dto.observation;
    if (dto.consequences !== undefined)
      observation.consequences = dto.consequences;
    if (dto.complianceRequirements !== undefined)
      observation.complianceRequirements = dto.complianceRequirements;
    if (dto.elaboration !== undefined)
      observation.elaboration = dto.elaboration;
    if (dto.clause !== undefined) observation.clause = dto.clause;
    if (dto.recommendation !== undefined)
      observation.recommendation = dto.recommendation;
    if (dto.risk !== undefined) observation.risk = dto.risk;
    if (dto.status !== undefined) observation.status = dto.status;
    if (dto.categoryId !== undefined) observation.categoryId = dto.categoryId;
    if (dto.evidenceFilePaths !== undefined)
      observation.evidenceFilePaths = JSON.stringify(dto.evidenceFilePaths);

    const saved = await this.observationRepo.save(observation);

    // Invalidate risk cache — observation.audit is eager-loaded by getOne
    if (observation.audit?.branchId)
      this.riskCache
        .invalidateBranch(observation.audit.branchId)
        .catch((e) =>
          this.logger.warn('Risk cache invalidation failed', e?.message),
        );

    return saved;
  }

  async delete(user: ReqUser, id: string) {
    return this.mutate(user, (await this.getOne(user, id)).auditId, (service) =>
      service.deleteDraft(user, id),
    );
  }

  private async deleteDraft(user: ReqUser, id: string) {
    const observation = await this.getOne(user, id);
    const branchId = observation.audit?.branchId;
    await this.auditRepo.manager.query(
      "INSERT INTO audit_logs(entity_type,entity_id,action,performed_by,snapshot) VALUES ('AUDIT',$1,'OBSERVATION_DELETED',$2,$3::jsonb)",
      [
        observation.auditId,
        user.userId,
        JSON.stringify({ observationId: id, before: observation }),
      ],
    );
    await this.observationRepo.remove(observation);
    if (branchId)
      this.riskCache
        .invalidateBranch(branchId)
        .catch((e) =>
          this.logger.warn('Risk cache invalidation failed', e?.message),
        );
    return { message: 'Observation deleted successfully' };
  }

  async verifyClosure(user: ReqUser, id: string, remarks?: string) {
    return this.mutate(user, (await this.getOne(user, id)).auditId, (service) =>
      service.verifyClosureDraft(user, id, remarks),
    );
  }

  private async verifyClosureDraft(
    user: ReqUser,
    id: string,
    remarks?: string,
  ) {
    const observation = await this.getOne(user, id);
    const currentStatus = String(observation.status || '').toUpperCase();
    if (currentStatus !== 'RESOLVED') {
      throw new BadRequestException(
        `Only RESOLVED observations can be verified. Current: ${currentStatus || 'OPEN'}`,
      );
    }

    this.assertReason(remarks);
    observation.status = 'CLOSED';
    if (remarks?.trim()) {
      observation.elaboration = this.mergeRemarks(
        observation.elaboration,
        `Auditor verification: ${remarks.trim()}`,
      );
    }

    const saved = await this.observationRepo.save(observation);
    if (observation.audit?.branchId) {
      this.riskCache
        .invalidateBranch(observation.audit.branchId)
        .catch((e) =>
          this.logger.warn('Risk cache invalidation failed', e?.message),
        );
    }
    return saved;
  }

  async reopen(user: ReqUser, id: string, remarks?: string) {
    return this.mutate(user, (await this.getOne(user, id)).auditId, (service) =>
      service.reopenDraft(user, id, remarks),
    );
  }

  private async reopenDraft(user: ReqUser, id: string, remarks?: string) {
    const observation = await this.getOne(user, id);
    const currentStatus = String(observation.status || '').toUpperCase();
    if (!['CLOSED', 'RESOLVED'].includes(currentStatus)) {
      throw new BadRequestException(
        `Only CLOSED or RESOLVED observations can be reopened. Current: ${currentStatus || 'OPEN'}`,
      );
    }

    this.assertReason(remarks);
    observation.status = 'OPEN';
    if (remarks?.trim()) {
      observation.elaboration = this.mergeRemarks(
        observation.elaboration,
        `Auditor reopen note: ${remarks.trim()}`,
      );
    }

    const saved = await this.observationRepo.save(observation);
    if (observation.audit?.branchId) {
      this.riskCache
        .invalidateBranch(observation.audit.branchId)
        .catch((e) =>
          this.logger.warn('Risk cache invalidation failed', e?.message),
        );
    }
    return saved;
  }

  private assertReason(remarks?: string) {
    if (!remarks || remarks.trim().length < 5 || remarks.length > 2000) {
      throw new BadRequestException(
        'A reason of 5 to 2000 characters is required',
      );
    }
  }

  private mergeRemarks(existing: string | null, next: string): string {
    if (!existing?.trim()) return next;
    return `${existing}\n${next}`;
  }

  async exportPdf(
    user: ReqUser,
    auditId: string,
    recordScope?: string,
  ): Promise<Buffer> {
    const observations = await this.listForAuditor(user, auditId, recordScope);

    // Keep exported reports identifiable outside the portal.
    const auditWithClient = await this.auditRepo.findOne({
      where: { id: auditId },
      relations: ['client', 'branch', 'contractorUser'],
    });

    return generateObservationsPdfBuffer({
      auditId,
      scopeNotice:
        recordScope === 'TEST' || isTestAudit(auditWithClient || {})
          ? 'TEST ONLY — Synthetic findings. Not an actual compliance report.'
          : observations.some((o) => o.isTest)
            ? 'Selected audit history includes labelled TEST ONLY findings; these are not actual compliance findings.'
            : 'Actual findings only. Synthetic test findings are excluded.',
      auditCode: auditWithClient?.auditCode,
      auditType: auditWithClient?.auditType,
      periodCode: auditWithClient?.periodCode,
      clientName: auditWithClient?.client?.clientName ?? null,
      branchName: auditWithClient?.branch?.branchName ?? null,
      contractorName: auditWithClient?.contractorUser?.name ?? null,
      rows: observations.map((o) => ({
        sequenceNumber: o.sequenceNumber,
        observation: o.isTest ? `TEST ONLY — ${o.observation}` : o.observation,
        consequences: o.consequences,
        complianceRequirements: o.complianceRequirements,
        clause: o.clause,
        elaboration: o.elaboration,
        recommendation: o.recommendation,
        risk: o.risk,
        status: o.status,
        categoryName: o.category?.name ?? null,
        evidenceFilePaths: o.evidenceFilePaths,
      })),
    });
  }
}
