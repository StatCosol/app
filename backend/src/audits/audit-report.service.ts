import { publicationQa } from './audit-report-qa';
import { tellCcoReportWaiting } from './cco-audit-notices';
import { NotificationsService } from '../notifications/notifications.service';
import { readIssuedReport } from './issued-report';
import {
  fieldworkAppendix,
  siteVisitLines,
  assertFieldworkReviewed,
} from './audit-fieldwork-report';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { ReqUser } from '../access/access-scope.service';
import { AssignmentsService } from '../assignments/assignments.service';
import { generateAuditReportPdfBuffer } from './utils/report-pdf';
import { AuditEntity } from './entities/audit.entity';
import { AuditObservationEntity } from './entities/audit-observation.entity';
import {
  assertReportAsSeen,
  normalizeReportRemarks,
  transitionGovernedReport,
} from './report-governance';

@Injectable()
export class AuditReportService {
  private auditReportColumnsCache: {
    scope: boolean;
    methodology: boolean;
    selectedObservationIds: boolean;
    finalizedAt: boolean;
  } | null = null;

  constructor(
    @InjectRepository(AuditEntity)
    private readonly repo: Repository<AuditEntity>,
    @InjectRepository(AuditObservationEntity)
    private readonly observationRepo: Repository<AuditObservationEntity>,
    private readonly dataSource: DataSource,
    private readonly assignmentsService: AssignmentsService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  private assertAuditor(user: ReqUser) {
    if (!user || user.roleCode !== 'AUDITOR') {
      throw new ForbiddenException('Auditor access only');
    }
  }

  private assertCrm(user: ReqUser) {
    if (!user || user.roleCode !== 'CRM') {
      throw new ForbiddenException('CRM access only');
    }
  }

  async getReportStatusForAuditor(user: ReqUser, id: string) {
    const audit = await this.ensureAuditorAuditAccess(user, id);
    return this.buildReportStatus(audit);
  }

  async getForCrm(user: ReqUser, id: string) {
    this.assertCrm(user);
    const audit = await this.repo.findOne({
      where: { id },
      relations: ['client', 'contractorUser', 'assignedAuditor'],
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

  private async buildReportStatus(audit: AuditEntity) {
    const latestReport = await this.getLatestReportRow(audit.id);
    if (!latestReport) {
      return {
        auditId: audit.id,
        stage: 'NOT_STARTED',
        status: null,
        held: false,
        holdRemarks: null,
        heldAt: null,
        updatedAt: null,
        finalizedAt: null,
      };
    }
    const status = String(latestReport.status || '').toUpperCase();
    const stage =
      status === 'DRAFT'
        ? 'DRAFT'
        : ['SUBMITTED', 'APPROVED', 'PUBLISHED'].includes(status)
          ? 'FINAL'
          : 'NOT_STARTED';
    return {
      auditId: audit.id,
      publicationQa:
        status === 'APPROVED' && latestReport.id
          ? await publicationQa(this.dataSource, latestReport.id)
          : null,
      stage,
      status,
      // Only a CLIENT version is ever released to the client and branch.
      version:
        String(latestReport.report_type || '').toUpperCase() === 'CLIENT'
          ? 'CLIENT'
          : 'INTERNAL',
      held: !!latestReport.held_at,
      holdRemarks: latestReport.hold_remarks || null,
      heldAt: latestReport.held_at || null,
      updatedAt: latestReport.updated_at || null,
      finalizedAt: latestReport.finalized_at || null,
      returnFeedback: await this.getReturnFeedback(audit.id),
      reviewHistory: latestReport.id
        ? await this.getReviewHistory(audit.id, latestReport.id)
        : [],
    };
  }

  async getReportStatusForCrm(user: ReqUser, id: string) {
    const audit = await this.getForCrm(user, id);
    return this.buildReportStatus(audit);
  }

  async approveReportForCrm(
    user: ReqUser,
    auditId: string,
    remarks?: string,
    seenUpdatedAt?: string,
  ) {
    const savedRemarks = normalizeReportRemarks(remarks);
    const audit = await this.getForCrm(user, auditId);
    this.assertSubmittedAudit(audit);
    const rows = await this.dataSource.query(
      `SELECT id, status, held_at
       FROM audit_reports
       WHERE audit_id = $1
       ORDER BY updated_at DESC, created_at DESC
       LIMIT 1`,
      [auditId],
    );
    const current = rows[0];
    if (!current) {
      throw new BadRequestException('No report draft found for this audit');
    }

    await transitionGovernedReport(
      this.dataSource,
      current,
      'approve',
      user.userId,
      savedRemarks,
      undefined,
      seenUpdatedAt,
    );
    await tellCcoReportWaiting(
      this.dataSource,
      this.notifications,
      current.id,
      {
        userId: user.userId,
        roleCode: 'CRM',
      },
    );
    return {
      auditId: audit.id,
      reportId: current.id,
      status: 'APPROVED',
      remarks: savedRemarks,
    };
  }

  async publishReportForCrm(
    user: ReqUser,
    auditId: string,
    remarks?: string,
    seenUpdatedAt?: string,
  ) {
    const savedRemarks = normalizeReportRemarks(remarks);
    const audit = await this.getForCrm(user, auditId);
    this.assertSubmittedAudit(audit);
    const rows = await this.dataSource.query(
      `SELECT id, status, held_at
       FROM audit_reports
       WHERE audit_id = $1
       ORDER BY updated_at DESC, created_at DESC
       LIMIT 1`,
      [auditId],
    );
    const current = rows[0];
    if (!current) {
      throw new BadRequestException('No report draft found for this audit');
    }

    await transitionGovernedReport(
      this.dataSource,
      current,
      'publishCrm',
      user.userId,
      savedRemarks,
      undefined,
      seenUpdatedAt,
    );
    return {
      auditId: audit.id,
      reportId: current.id,
      status: 'PUBLISHED',
      remarks: savedRemarks,
    };
  }

  async sendBackReportForCrm(
    user: ReqUser,
    auditId: string,
    remarks?: string,
    seenUpdatedAt?: string,
  ) {
    const audit = await this.getForCrm(user, auditId);
    if (['COMPLETED', 'CLOSED', 'CANCELLED'].includes(audit.status)) {
      throw new BadRequestException(
        'Reopen the audit before requesting report corrections',
      );
    }
    if (!remarks?.trim()) {
      throw new BadRequestException('remarks are required to send back report');
    }

    const rows = await this.dataSource.query(
      `SELECT id, status, held_at, updated_at, updated_at::text AS revision
       FROM audit_reports
       WHERE audit_id = $1
       ORDER BY updated_at DESC, created_at DESC
       LIMIT 1`,
      [auditId],
    );
    const current = rows[0];
    if (!current) {
      throw new BadRequestException('No report draft found for this audit');
    }
    assertReportAsSeen(seenUpdatedAt, current.updated_at);

    const status = String(current.status || '').toUpperCase();
    if (!['SUBMITTED', 'APPROVED'].includes(status)) {
      throw new BadRequestException(
        `Only SUBMITTED/APPROVED reports can be sent back. Current status: ${status}`,
      );
    }

    const availableCols = await this.getAuditReportColumnsAvailability();
    const draftSet = availableCols.finalizedAt
      ? "status = 'DRAFT', finalized_at = NULL, updated_at = NOW()"
      : "status = 'DRAFT', updated_at = NOW()";

    const changed = await this.dataSource.query(
      `WITH previous AS MATERIALIZED (
         SELECT * FROM audit_reports WHERE id = $1
           AND status IN ('SUBMITTED', 'APPROVED')
           AND updated_at::text = $5 FOR UPDATE
       ), changed AS (
         UPDATE audit_reports ar
         SET ${draftSet}, version_no=COALESCE(p.version_no,1)+1, held_at = NULL, held_by_user_id = NULL, hold_remarks = NULL,
             approved_by_user_id = NULL, approved_date = NULL, published_date = NULL
         FROM previous p WHERE ar.id = p.id
         RETURNING ar.id, to_jsonb(p) AS prior_report
       ), logged AS (
         INSERT INTO audit_logs (entity_type, entity_id, action, performed_by, snapshot)
         SELECT 'AUDIT', $2::uuid, 'RETURNED_FOR_CORRECTION', $3::uuid,
           jsonb_build_object('reportId', id, 'reason', $4::text, 'before', prior_report)
         FROM changed RETURNING id
       ) SELECT id FROM changed`,
      [current.id, auditId, user.userId, remarks.trim(), current.revision],
    );
    if (!changed.length)
      throw new BadRequestException('Report changed; reload before continuing');

    return {
      auditId: audit.id,
      reportId: current.id,
      status: 'DRAFT',
      remarks: remarks.trim(),
      action: 'SENT_BACK',
    };
  }

  private assertSubmittedAudit(audit: AuditEntity) {
    if (!['SUBMITTED', 'COMPLETED', 'CLOSED'].includes(audit.status)) {
      throw new BadRequestException(
        'Submit the final audit before approving or publishing its report',
      );
    }
  }

  async holdReportForCrm(user: ReqUser, auditId: string, remarks?: string) {
    const audit = await this.getForCrm(user, auditId);
    const rows = await this.dataSource.query(
      `SELECT id, status, held_at
       FROM audit_reports
       WHERE audit_id = $1
       ORDER BY updated_at DESC, created_at DESC
       LIMIT 1`,
      [auditId],
    );
    const current = rows[0];
    if (!current) {
      throw new BadRequestException('No report draft found for this audit');
    }

    const status = String(current.status || '').toUpperCase();
    if (!['SUBMITTED', 'APPROVED'].includes(status)) {
      throw new BadRequestException(
        `Only SUBMITTED/APPROVED reports can be held. Current status: ${status}`,
      );
    }

    if (
      remarks != null &&
      (typeof remarks !== 'string' || remarks.length > 2000)
    ) {
      throw new BadRequestException(
        'Hold notes must be at most 2000 characters',
      );
    }
    const changed = await this.dataSource.query(
      `WITH changed AS (UPDATE audit_reports
       SET held_at = COALESCE(held_at, NOW()), held_by_user_id = $2,
           hold_remarks = $3, updated_at = NOW()
       WHERE id = $1 AND status IN ('SUBMITTED', 'APPROVED')
       RETURNING id) SELECT id FROM changed`,
      [current.id, user.userId || user.id, remarks?.trim() || null],
    );
    if (!changed.length)
      throw new BadRequestException('Report changed; reload before continuing');
    return {
      auditId: audit.id,
      reportId: current.id,
      status,
      held: true,
      remarks: remarks?.trim() || null,
    };
  }

  async releaseReportHoldForCrm(user: ReqUser, auditId: string) {
    await this.getForCrm(user, auditId);
    await this.dataSource.query(
      `UPDATE audit_reports
       SET held_at = NULL, held_by_user_id = NULL, hold_remarks = NULL, updated_at = NOW()
       WHERE id = (
         SELECT id FROM audit_reports WHERE audit_id = $1
         ORDER BY updated_at DESC, created_at DESC LIMIT 1
       ) AND held_at IS NOT NULL AND status IN ('SUBMITTED', 'APPROVED')`,
      [auditId],
    );
    return this.getReportStatusForCrm(user, auditId);
  }

  async getReportForAuditor(user: ReqUser, auditId: string) {
    const audit = await this.ensureAuditorAuditAccess(user, auditId);
    const availableCols = await this.getAuditReportColumnsAvailability();

    const scopeSelect = availableCols.scope
      ? 'ar.scope AS "scope",'
      : 'NULL::text AS "scope",';
    const methodologySelect = availableCols.methodology
      ? 'ar.methodology AS "methodology",'
      : 'NULL::text AS "methodology",';
    const selectedObsSelect = availableCols.selectedObservationIds
      ? 'ar.selected_observation_ids AS "selectedObservationIds",'
      : 'NULL::jsonb AS "selectedObservationIds",';
    const finalizedAtSelect = availableCols.finalizedAt
      ? 'ar.finalized_at AS "finalizedAt",'
      : 'NULL::timestamp AS "finalizedAt",';

    const rows = await this.dataSource.query(
      `SELECT
         ar.id AS "reportId",
         ar.audit_id AS "auditId",
         ar.report_type AS "reportType",
         ar.status AS "status",
         ar.version_no AS "revision",
         ar.approved_date AS "approvedAt",
         ar.published_date AS "publishedAt",
         ar.held_at AS "heldAt",
         ar.hold_remarks AS "holdRemarks",
         ar.executive_summary AS "executiveSummary",
         ${scopeSelect}
         ${methodologySelect}
         ar.findings AS "findings",
         ar.recommendations AS "recommendations",
         ${selectedObsSelect}
         ${finalizedAtSelect}
         ar.updated_at AS "updatedAt"
       FROM audit_reports ar
       WHERE ar.audit_id = $1
       ORDER BY ar.updated_at DESC, ar.created_at DESC
       LIMIT 1`,
      [auditId],
    );

    return {
      ...this.mapReportRow(audit.id, rows[0] ?? null, audit.updatedAt || null),
      returnFeedback: await this.getReturnFeedback(audit.id),
      reviewHistory: rows[0]?.reportId
        ? await this.getReviewHistory(audit.id, rows[0].reportId)
        : [],
    };
  }

  async saveReportDraftForAuditor(
    user: ReqUser,
    auditId: string,
    dto: {
      version?: 'INTERNAL' | 'CLIENT';
      executiveSummary?: string;
      scope?: string;
      methodology?: string;
      findings?: string;
      recommendations?: string;
      selectedObservationIds?: string[];
    },
  ) {
    const audit = await this.ensureAuditorAuditAccess(user, auditId);
    if (
      ['COMPLETED', 'CLOSED', 'CANCELLED'].includes(
        String(audit.status || '').toUpperCase(),
      )
    ) {
      throw new BadRequestException(
        'Cannot edit report after audit completion or closure',
      );
    }

    const selectedObservationIds = Array.isArray(dto.selectedObservationIds)
      ? [
          ...new Set(
            dto.selectedObservationIds
              .map((x) => String(x).trim())
              .filter(Boolean),
          ),
        ]
      : [];
    const version = dto.version === 'CLIENT' ? 'CLIENT' : 'INTERNAL';
    const availableCols = await this.getAuditReportColumnsAvailability();

    const existingRows = await this.dataSource.query(
      `SELECT id, status, held_at
       FROM audit_reports
       WHERE audit_id = $1
       ORDER BY updated_at DESC, created_at DESC
       LIMIT 1`,
      [auditId],
    );
    const existing = existingRows[0] || null;
    const userId = user.userId || user.id;

    if (!existing) {
      const insertColumns = [
        'audit_id',
        'report_type',
        'executive_summary',
        'findings',
        'recommendations',
      ];
      const insertValues: unknown[] = [
        auditId,
        version,
        dto.executiveSummary || null,
        dto.findings || null,
        dto.recommendations || null,
      ];

      if (availableCols.scope) {
        insertColumns.splice(3, 0, 'scope');
        insertValues.splice(3, 0, dto.scope || null);
      }

      if (availableCols.methodology) {
        const idx = 4 + Number(availableCols.scope);
        insertColumns.splice(idx, 0, 'methodology');
        insertValues.splice(idx, 0, dto.methodology || null);
      }

      if (availableCols.selectedObservationIds) {
        const idx =
          5 + Number(availableCols.scope) + Number(availableCols.methodology);
        insertColumns.splice(idx, 0, 'selected_observation_ids');
        insertValues.splice(idx, 0, JSON.stringify(selectedObservationIds));
      }

      insertColumns.push(
        'status',
        'prepared_by_user_id',
        'prepared_date',
        'updated_at',
      );
      insertValues.push('DRAFT', userId || null);

      const placeholders = insertColumns.map((col, i) => {
        if (col === 'prepared_date') return 'CURRENT_DATE';
        if (col === 'updated_at') return 'NOW()';
        if (col === 'selected_observation_ids') return `$${i + 1}::jsonb`;
        return `$${i + 1}`;
      });

      await this.dataSource.query(
        `INSERT INTO audit_reports
          (${insertColumns.join(', ')})
         VALUES
          (${placeholders.join(', ')})`,
        insertValues,
      );
    } else {
      if (existing.held_at)
        throw new BadRequestException('Release the report hold first');
      const status = String(existing.status || '').toUpperCase();
      if (['APPROVED', 'PUBLISHED'].includes(status)) {
        throw new BadRequestException(
          'Cannot edit approved or published report',
        );
      }
      if (status !== 'DRAFT') {
        throw new BadRequestException('Reopen the report before editing');
      }

      const updates: string[] = ['report_type = $1', 'executive_summary = $2'];
      const params: unknown[] = [version, dto.executiveSummary || null];

      if (availableCols.scope) {
        params.push(dto.scope || null);
        updates.push(`scope = $${params.length}`);
      }

      if (availableCols.methodology) {
        params.push(dto.methodology || null);
        updates.push(`methodology = $${params.length}`);
      }

      params.push(dto.findings || null);
      updates.push(`findings = $${params.length}`);

      params.push(dto.recommendations || null);
      updates.push(`recommendations = $${params.length}`);

      if (availableCols.selectedObservationIds) {
        params.push(JSON.stringify(selectedObservationIds));
        updates.push(`selected_observation_ids = $${params.length}::jsonb`);
      }

      params.push(existing.id);

      const changed = await this.dataSource.query(
        `WITH changed AS (UPDATE audit_reports
         SET
           ${updates.join(',\n           ')},
           updated_at = NOW()
         WHERE id = $${params.length} AND status = 'DRAFT' AND held_at IS NULL
         RETURNING id) SELECT id FROM changed`,
        params,
      );
      if (!changed.length)
        throw new BadRequestException(
          'Report changed; reload before continuing',
        );
    }

    return this.getReportForAuditor(user, auditId);
  }

  async finalizeReportForAuditor(user: ReqUser, auditId: string) {
    this.assertAuditor(user);
    const availableCols = await this.getAuditReportColumnsAvailability();
    await this.dataSource.transaction(async (manager) => {
      // Match cancellation's lock order: audit first, then its report. Recheck
      // assignment and terminal state after waiting for any competing action.
      const [audit] = await manager.query(
        'SELECT id, status, assigned_auditor_id FROM audits WHERE id=$1 FOR UPDATE',
        [auditId],
      );
      if (!audit) throw new NotFoundException('Audit not found');
      if (audit.assigned_auditor_id !== (user.userId || user.id))
        throw new ForbiddenException('Not your audit');
      if (
        ['COMPLETED', 'CLOSED', 'CANCELLED'].includes(
          String(audit.status || '').toUpperCase(),
        )
      ) {
        throw new BadRequestException('Audit is already completed or closed');
      }

      const existingRows = await manager.query(
        `SELECT id, status, held_at, to_jsonb(audit_reports) AS content
       FROM audit_reports
       WHERE audit_id = $1
       ORDER BY updated_at DESC, created_at DESC
       LIMIT 1 FOR UPDATE`,
        [auditId],
      );
      const existing = existingRows[0] || null;
      if (!existing)
        throw new BadRequestException('Save a report draft before submitting');
      if (existing.held_at)
        throw new BadRequestException('Release the report hold first');

      const status = String(existing?.status || '').toUpperCase();
      if (['APPROVED', 'PUBLISHED'].includes(status)) {
        throw new BadRequestException(
          'Cannot finalize approved or published report',
        );
      }
      if (status !== 'DRAFT') {
        return;
      }

      const content = existing.content || existing;
      const requiredSections = [
        ['executive_summary', 'Executive summary', 20],
        ['scope', 'Scope', 10],
        ['methodology', 'Methodology', 10],
        ['findings', 'Findings', 20],
        ['recommendations', 'Recommendations', 20],
      ] as const;
      for (const [field, label, minimum] of requiredSections) {
        if (String(content[field] || '').trim().length < minimum) {
          throw new BadRequestException(
            `${label}: add at least ${minimum} characters before submitting the report`,
          );
        }
      }
      const observations: Array<{ id: string }> = await manager.query(
        'SELECT id FROM audit_observations WHERE audit_id = $1',
        [auditId],
      );
      const selected = Array.isArray(content.selected_observation_ids)
        ? content.selected_observation_ids.map(String)
        : [];
      if (observations.length && !selected.length) {
        throw new BadRequestException(
          'Select at least one observation before submitting the report',
        );
      }
      const allowedIds = new Set(observations.map((row) => String(row.id)));
      if (selected.some((id: string) => !allowedIds.has(id))) {
        throw new BadRequestException(
          'Report contains an observation outside this audit. Reload the report and select its observations again.',
        );
      }
      await assertFieldworkReviewed(manager, auditId);

      const finalizeSet = availableCols.finalizedAt
        ? "status = 'SUBMITTED', finalized_at = NOW(), updated_at = NOW()"
        : "status = 'SUBMITTED', updated_at = NOW()";

      const changed = await manager.query(
        `WITH changed AS (UPDATE audit_reports
       SET ${finalizeSet}
       WHERE id = $1 AND status = 'DRAFT' AND held_at IS NULL
       RETURNING id) SELECT id FROM changed`,
        [existing.id],
      );
      if (!changed.length)
        throw new BadRequestException(
          'Report changed; reload before continuing',
        );
    });
    return this.getReportForAuditor(user, auditId);
  }

  async reopenReportForAuditor(user: ReqUser, auditId: string) {
    const audit = await this.ensureAuditorAuditAccess(user, auditId);
    const availableCols = await this.getAuditReportColumnsAvailability();
    if (
      ['COMPLETED', 'CLOSED', 'CANCELLED'].includes(
        String(audit.status || '').toUpperCase(),
      )
    ) {
      throw new BadRequestException(
        'Cannot reopen report after audit completion or closure',
      );
    }

    const existingRows = await this.dataSource.query(
      `SELECT id, status, held_at
       FROM audit_reports
       WHERE audit_id = $1
       ORDER BY updated_at DESC, created_at DESC
       LIMIT 1`,
      [auditId],
    );
    const existing = existingRows[0] || null;
    if (!existing) {
      throw new NotFoundException('Audit report draft not found');
    }

    if (existing.held_at)
      throw new BadRequestException('Release the report hold first');
    const status = String(existing.status || '').toUpperCase();
    if (status === 'DRAFT') {
      return this.getReportForAuditor(user, auditId);
    }
    if (['APPROVED', 'PUBLISHED'].includes(status)) {
      throw new BadRequestException(
        'Cannot reopen approved or published report',
      );
    }
    if (status !== 'SUBMITTED') {
      throw new BadRequestException(`Cannot reopen report in ${status} status`);
    }

    const reopenSet = availableCols.finalizedAt
      ? "status = 'DRAFT', finalized_at = NULL, updated_at = NOW()"
      : "status = 'DRAFT', updated_at = NOW()";

    const changed = await this.dataSource.query(
      `WITH changed AS (UPDATE audit_reports
       SET ${reopenSet}
       WHERE id = $1 AND held_at IS NULL AND status = 'SUBMITTED'
       RETURNING id) SELECT id FROM changed`,
      [existing.id],
    );
    if (!changed.length)
      throw new BadRequestException('Report changed; reload before continuing');

    return this.getReportForAuditor(user, auditId);
  }

  async exportReportPdfForAuditor(
    user: ReqUser,
    auditId: string,
  ): Promise<Buffer> {
    const audit = await this.ensureAuditorAuditAccess(user, auditId);
    const report = await this.getReportForAuditor(user, auditId);
    if (report.stage !== 'FINAL') {
      throw new BadRequestException('Only finalized reports can be exported');
    }

    if (report.status === 'PUBLISHED') {
      return readIssuedReport(this.dataSource, report.reportId!);
    }

    const selectedIds = Array.isArray(report.selectedObservationIds)
      ? report.selectedObservationIds
      : [];

    const obsQb = this.observationRepo
      .createQueryBuilder('obs')
      .leftJoinAndSelect('obs.category', 'category')
      .where('obs.auditId = :auditId', { auditId })
      .orderBy('obs.sequenceNumber', 'ASC')
      .addOrderBy('obs.createdAt', 'ASC');

    if (selectedIds.length) {
      obsQb.andWhere('obs.id IN (:...selectedIds)', { selectedIds });
    }

    const observations = await obsQb.getMany();
    const version = report.version === 'CLIENT' ? 'CLIENT' : 'INTERNAL';

    const fieldwork = await fieldworkAppendix(this.dataSource, auditId);
    const siteVisits = await siteVisitLines(this.dataSource, auditId);
    return generateAuditReportPdfBuffer({
      fieldwork,
      siteVisits,
      auditId: report.auditId,
      auditCode: audit.auditCode || audit.id,
      clientName: audit.client?.clientName || null,
      branchName: audit.branch?.branchName || null,
      contractorName: audit.contractorUser?.name || null,
      auditType: audit.auditType || null,
      periodCode: audit.periodCode || null,
      version,
      stage: 'FINAL',
      updatedAt: report.updatedAt,
      finalizedAt: report.finalizedAt,
      revision: report.revision,
      reportStatus: report.status,
      approvedAt: report.approvedAt,
      publishedAt: report.publishedAt,
      executiveSummary: report.executiveSummary || '',
      scope: report.scope || '',
      methodology: report.methodology || '',
      findings: report.findings || '',
      recommendations: report.recommendations || '',
      observations: observations.map((o) => ({
        sequenceNumber: o.sequenceNumber ?? null,
        observation: o.observation || '',
        clause: o.clause || null,
        risk: o.risk || null,
        status: o.status || 'OPEN',
        recommendation: o.recommendation || null,
        consequences: o.consequences,
        complianceRequirements: o.complianceRequirements,
        elaboration: o.elaboration,
        categoryName: o.category?.name,
        evidenceFilePaths: o.evidenceFilePaths,
      })),
    });
  }

  private async ensureAuditorAuditAccess(
    user: ReqUser,
    auditId: string,
  ): Promise<AuditEntity> {
    this.assertAuditor(user);
    const audit = await this.repo.findOne({
      where: { id: auditId },
      relations: ['client', 'branch', 'contractorUser'],
    });
    if (!audit) throw new NotFoundException('Audit not found');
    const callerId = user?.userId || user?.id;
    if (audit.assignedAuditorId !== callerId) {
      throw new ForbiddenException('Not your audit');
    }
    return audit;
  }

  private mapReportRow(
    auditId: string,
    row: {
      reportId?: string;
      auditId?: string;
      reportType?: string;
      status?: string;
      heldAt?: Date | string | null;
      holdRemarks?: string | null;
      executiveSummary?: string;
      scope?: string;
      methodology?: string;
      findings?: string;
      recommendations?: string;
      selectedObservationIds?: unknown;
      updatedAt?: Date | string | null;
      finalizedAt?: Date | string | null;
      revision?: number | null;
      approvedAt?: Date | string | null;
      publishedAt?: Date | string | null;
    } | null,
    fallbackUpdatedAt: Date | null,
  ) {
    if (!row) {
      return {
        reportId: null,
        auditId,
        stage: 'DRAFT',
        status: 'DRAFT',
        held: false,
        holdRemarks: null,
        version: 'INTERNAL',
        executiveSummary: '',
        scope: '',
        methodology: '',
        findings: '',
        recommendations: '',
        selectedObservationIds: [] as string[],
        updatedAt: fallbackUpdatedAt,
        finalizedAt: null,
        revision: null,
        approvedAt: null,
        publishedAt: null,
      };
    }

    const status = String(row.status || '').toUpperCase();
    const stage = ['SUBMITTED', 'APPROVED', 'PUBLISHED'].includes(status)
      ? 'FINAL'
      : 'DRAFT';
    const version =
      String(row.reportType || '').toUpperCase() === 'CLIENT'
        ? 'CLIENT'
        : 'INTERNAL';

    let selectedObservationIds: string[] = [];
    const rawSelected = row.selectedObservationIds;
    if (Array.isArray(rawSelected)) {
      selectedObservationIds = rawSelected.map((x: unknown) => String(x));
    } else if (typeof rawSelected === 'string') {
      try {
        const parsed = JSON.parse(rawSelected);
        if (Array.isArray(parsed)) {
          selectedObservationIds = parsed.map((x: unknown) => String(x));
        }
      } catch {
        selectedObservationIds = [];
      }
    }

    return {
      reportId: row.reportId || null,
      auditId: row.auditId || auditId,
      stage,
      status,
      held: !!row.heldAt,
      holdRemarks: row.holdRemarks || null,
      version,
      executiveSummary: row.executiveSummary || '',
      scope: row.scope || '',
      methodology: row.methodology || '',
      findings: row.findings || '',
      recommendations: row.recommendations || '',
      selectedObservationIds,
      updatedAt: row.updatedAt || fallbackUpdatedAt,
      finalizedAt: row.finalizedAt || null,
      revision: row.revision ?? null,
      approvedAt: row.approvedAt || null,
      publishedAt: row.publishedAt || null,
    };
  }

  async getLatestReportRow(auditId: string): Promise<{
    id?: string;
    status?: string;
    held_at?: string | null;
    report_type?: string | null;
    hold_remarks?: string | null;
    updated_at?: string | null;
    finalized_at?: string | null;
  } | null> {
    const rows = await this.dataSource.query(
      `SELECT *
       FROM audit_reports
       WHERE audit_id = $1
       ORDER BY updated_at DESC, created_at DESC
       LIMIT 1`,
      [auditId],
    );
    return rows[0] || null;
  }

  private async getReviewHistory(auditId: string, reportId: string) {
    return this.dataSource.query(
      `SELECT l.snapshot->>'decision' AS decision, l.snapshot->>'remarks' AS remarks,
         l.snapshot->>'reportId' AS "reportId", l.snapshot->>'revision' AS revision,
         l.created_at AS "reviewedAt", l.performed_by AS "reviewedById", u.name AS "reviewedBy"
       FROM audit_logs l LEFT JOIN users u ON u.id=l.performed_by
       WHERE l.entity_type='AUDIT' AND l.entity_id=$1 AND l.action='STATUS_CHANGE'
         AND l.snapshot->>'kind'='REPORT_REVIEW' AND l.snapshot->>'reportId'=$2
       ORDER BY l.created_at DESC,l.id DESC`,
      [auditId, reportId],
    );
  }

  private async getReturnFeedback(
    auditId: string,
  ): Promise<
    Array<{ reason: string; returnedAt: string; returnedBy: string | null }>
  > {
    return this.dataSource.query(
      `SELECT l.snapshot->>'reason' AS reason, l.created_at AS "returnedAt",
              u.name AS "returnedBy"
       FROM audit_logs l LEFT JOIN users u ON u.id = l.performed_by
       WHERE l.entity_type = 'AUDIT' AND l.entity_id = $1
         AND l.action = 'RETURNED_FOR_CORRECTION'
         AND l.snapshot->>'reportId' = (
           SELECT id::text FROM audit_reports WHERE audit_id = $1
           ORDER BY updated_at DESC, created_at DESC LIMIT 1)
       ORDER BY l.created_at DESC, l.id DESC`,
      [auditId],
    );
  }

  private async getAuditReportColumnsAvailability(): Promise<{
    scope: boolean;
    methodology: boolean;
    selectedObservationIds: boolean;
    finalizedAt: boolean;
  }> {
    if (this.auditReportColumnsCache) {
      return this.auditReportColumnsCache;
    }

    const rows: Array<{ column_name?: string }> = await this.dataSource.query(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'audit_reports'
         AND column_name IN ('scope', 'methodology', 'selected_observation_ids', 'finalized_at')`,
    );

    const names = new Set(rows.map((r) => String(r.column_name || '')));
    this.auditReportColumnsCache = {
      scope: names.has('scope'),
      methodology: names.has('methodology'),
      selectedObservationIds: names.has('selected_observation_ids'),
      finalizedAt: names.has('finalized_at'),
    };

    return this.auditReportColumnsCache;
  }
}
