import { syncReuploadTask } from './audit-entry-reupload-task';
import { operationalDate } from '../common/operational-date';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { ReqUser } from '../access/access-scope.service';
import { entryPoint } from './statutory-audit-entry.catalogue';
import { AuditFollowUpsService } from './audit-follow-ups.service';
import { AuditEntity } from './entities/audit.entity';
import { AuditDocumentReviewEntity } from './entities/audit-document-review.entity';
import { AuditNonComplianceEntity } from './entities/audit-non-compliance.entity';
import { AuditResubmissionEntity } from './entities/audit-resubmission.entity';

@Injectable()
export class AuditNcService {
  constructor(
    @InjectRepository(AuditEntity)
    private readonly repo: Repository<AuditEntity>,
    @InjectRepository(AuditDocumentReviewEntity)
    private readonly docReviewRepo: Repository<AuditDocumentReviewEntity>,
    @InjectRepository(AuditNonComplianceEntity)
    private readonly ncRepo: Repository<AuditNonComplianceEntity>,
    @InjectRepository(AuditResubmissionEntity)
    private readonly resubRepo: Repository<AuditResubmissionEntity>,
    private readonly dataSource: DataSource,
    private readonly followUps: AuditFollowUpsService,
  ) {}

  private assertAuditor(user: ReqUser) {
    if (!user || user.roleCode !== 'AUDITOR') {
      throw new ForbiddenException('Auditor access only');
    }
  }

  /** List NCs for an audit (auditor view). */
  async listNcsForAudit(user: ReqUser, auditId: string) {
    this.assertAuditor(user);
    const audit = await this.repo.findOne({ where: { id: auditId } });
    if (!audit) throw new NotFoundException('Audit not found');
    if (audit.assignedAuditorId !== user.userId) {
      throw new ForbiddenException('Audit not assigned to you');
    }
    const ncs = await this.ncRepo.find({
      where: { auditId },
      order: { createdAt: 'DESC' },
    });
    const todayStr = operationalDate();
    return {
      auditId,
      preliminaryPublishedAt: audit.preliminaryPublishedAt,
      vendorWindowDays: audit.vendorWindowDays,
      counts: {
        total: ncs.length,
        open: ncs.filter(
          (n) => n.status === 'NC_RAISED' || n.status === 'AWAITING_REUPLOAD',
        ).length,
        reuploaded: ncs.filter(
          (n) =>
            n.status === 'REUPLOADED' || n.status === 'REVERIFICATION_PENDING',
        ).length,
        accepted: ncs.filter(
          (n) => n.status === 'ACCEPTED' || n.status === 'CLOSED',
        ).length,
        recurring: ncs.filter((n) => n.isRecurring).length,
        overdue: ncs.filter(
          (n) =>
            (n.status === 'NC_RAISED' || n.status === 'AWAITING_REUPLOAD') &&
            n.vendorWindowUntil &&
            n.vendorWindowUntil < todayStr,
        ).length,
      },
      items: ncs.map((n) => ({
        id: n.id,
        documentName: n.documentName,
        remark: n.remark,
        status: n.status,
        requestedToRole: n.requestedToRole,
        publishedAt: n.publishedAt,
        vendorWindowUntil: n.vendorWindowUntil,
        dueDate: n.dueDate,
        isRecurring: n.isRecurring,
        recurrenceCount: n.recurrenceCount,
        originalNcId: n.originalNcId,
        raisedAt: n.raisedAt,
        closedAt: n.closedAt,
      })),
    };
  }

  /** List NCs assigned to the calling vendor/contractor. */
  async listNcsForVendor(user: ReqUser, auditId: string) {
    if (!user) throw new ForbiddenException('Auth required');
    const audit = await this.repo.findOne({ where: { id: auditId } });
    if (!audit) throw new NotFoundException('Audit not found');
    // Vendor must either be the contractor on this audit, or a CLIENT user for the same client
    const isContractor = audit.contractorUserId === user.userId;
    let isClientUser = false;
    if (!isContractor && user.roleCode === 'CLIENT') {
      const rows = await this.dataSource.query(
        `SELECT 1 FROM users WHERE id = $1 AND client_id = $2 AND deleted_at IS NULL LIMIT 1`,
        [user.userId, audit.clientId],
      );
      isClientUser = rows.length > 0;
    }
    if (!isContractor && !isClientUser) {
      throw new ForbiddenException('You do not have access to this audit');
    }

    if (audit.status === 'CANCELLED') {
      return {
        auditId,
        publishedAt: audit.preliminaryPublishedAt,
        message: 'This audit was cancelled; no corrections are required.',
        counts: { total: 0, open: 0, overdue: 0 },
        items: [],
      };
    }

    const ncs = await this.ncRepo.find({
      where: { auditId },
      order: { createdAt: 'DESC' },
    });
    // Each finding carries its own publication date: submitting a statutory
    // checklist sends its findings without a separate preliminary publication.
    // A contractor can answer only what was asked of them, so that is all they see.
    const visible = ncs.filter(
      (n) =>
        !!n.publishedAt &&
        (!isContractor || n.requestedToUserId === user.userId),
    );
    if (!visible.length && !audit.preliminaryPublishedAt) {
      return {
        auditId,
        publishedAt: null,
        message: 'Preliminary findings have not been published yet.',
        items: [],
      };
    }
    const todayStr = operationalDate();
    const linked: Array<{ id: string; itemId: string }> =
      (await this.dataSource.query(
        `SELECT id, entry_item_id AS "itemId" FROM audit_non_compliances
          WHERE audit_id = $1 AND entry_item_id IS NOT NULL`,
        [auditId],
      )) || [];
    const pointOf = new Map(linked.map((row) => [row.id, row.itemId]));
    return {
      auditId,
      publishedAt:
        audit.preliminaryPublishedAt ||
        visible.reduce(
          (first, n) => (n.publishedAt! < first ? n.publishedAt! : first),
          visible[0].publishedAt!,
        ),
      vendorWindowDays: audit.vendorWindowDays,
      counts: {
        total: visible.length,
        open: visible.filter(
          (n) => n.status === 'NC_RAISED' || n.status === 'AWAITING_REUPLOAD',
        ).length,
        overdue: visible.filter(
          (n) =>
            (n.status === 'NC_RAISED' || n.status === 'AWAITING_REUPLOAD') &&
            n.vendorWindowUntil &&
            n.vendorWindowUntil < todayStr,
        ).length,
      },
      items: visible.map((n) => ({
        id: n.id,
        point: entryPoint(pointOf.get(n.id)),
        documentName: n.documentName,
        remark: n.remark,
        status: n.status,
        vendorWindowUntil: n.vendorWindowUntil,
        isOverdue:
          (n.status === 'NC_RAISED' || n.status === 'AWAITING_REUPLOAD') &&
          !!n.vendorWindowUntil &&
          n.vendorWindowUntil < todayStr,
        publishedAt: n.publishedAt,
      })),
    };
  }

  async getNonCompliancesForAudit(user: ReqUser, auditId: string) {
    this.assertAuditor(user);
    const audit = await this.repo.findOne({ where: { id: auditId } });
    if (!audit) throw new NotFoundException('Audit not found');
    if (audit.assignedAuditorId !== user.userId)
      throw new ForbiddenException('Not your audit');

    const ncs = await this.dataSource.query(
      `SELECT nc.id,
              nc.audit_id AS "auditId",
              nc.document_id AS "documentId",
              nc.source_table AS "sourceTable",
              nc.document_name AS "documentName",
              nc.requested_to_role AS "requestedToRole",
              nc.requested_to_user_id AS "requestedToUserId",
              nc.remark,
              nc.status,
              nc.raised_at AS "raisedAt",
              nc.closed_at AS "closedAt",
              nc.updated_at AS "updatedAt",
              rs.id AS "resubmissionId",
              rs.file_path AS "correctedFilePath",
              rs.file_name AS "correctedFileName",
              rs.mime_type AS "correctedMimeType",
              rs.file_size AS "correctedFileSize",
              rs.resubmitted_at AS "resubmittedAt",
              rs.final_mark AS "finalMark",
              rs.auditor_remark AS "auditorRemark",
              rs.reviewed_at AS "reviewedAt",
              u.name AS "resubmittedByName"
       FROM audit_non_compliances nc
       LEFT JOIN audit_resubmissions rs
         ON rs.non_compliance_id = nc.id
        AND rs.id = (
          SELECT r2.id
          FROM audit_resubmissions r2
          WHERE r2.non_compliance_id = nc.id
          ORDER BY r2.resubmitted_at DESC
          LIMIT 1
        )
       LEFT JOIN users u ON u.id = rs.resubmitted_by
       WHERE nc.audit_id = $1
       ORDER BY COALESCE(rs.resubmitted_at, nc.raised_at) DESC, nc.raised_at DESC`,
      [auditId],
    );
    const summary = {
      total: ncs.length,
      ncRaised: ncs.filter((n) => n.status === 'NC_RAISED').length,
      awaitingReupload: ncs.filter((n) => n.status === 'AWAITING_REUPLOAD')
        .length,
      reuploaded: ncs.filter((n) => n.status === 'REUPLOADED').length,
      reverificationPending: ncs.filter(
        (n) => n.status === 'REVERIFICATION_PENDING',
      ).length,
      accepted: ncs.filter((n) => n.status === 'ACCEPTED').length,
      closed: ncs.filter((n) => n.status === 'CLOSED').length,
    };
    return { items: ncs, summary };
  }

  // ─── Reverification List (all audits for this auditor with reuploaded NC) ──
  async getReverificationList(user: ReqUser) {
    this.assertAuditor(user);
    const rows = await this.dataSource.query(
      `SELECT nc.id AS "ncId", nc.audit_id AS "auditId", nc.document_id AS "documentId",
              nc.source_table AS "sourceTable", nc.document_name AS "documentName",
              nc.remark AS "previousRemark", nc.status,
              nc.raised_at AS "raisedAt", nc.requested_to_role AS "requestedToRole",
              a.audit_code AS "auditCode", a.audit_type AS "auditType",
              a.period_code AS "periodCode",
              c.client_name AS "clientName",
              cb.branchname AS "branchName",
              cu.name AS "contractorName",
              rs.id AS "resubmissionId", rs.file_path AS "correctedFilePath",
              rs.file_name AS "correctedFileName", rs.resubmitted_at AS "resubmittedAt",
              rsu.name AS "resubmittedByName"
       FROM audit_non_compliances nc
       JOIN audits a ON a.id = nc.audit_id
       JOIN clients c ON c.id = a.client_id
       LEFT JOIN client_branches cb ON cb.id = a.branch_id
       LEFT JOIN users cu ON cu.id = a.contractor_user_id
       LEFT JOIN audit_resubmissions rs ON rs.non_compliance_id = nc.id
         AND rs.id = (SELECT r2.id FROM audit_resubmissions r2
                      WHERE r2.non_compliance_id = nc.id ORDER BY r2.resubmitted_at DESC LIMIT 1)
       LEFT JOIN users rsu ON rsu.id = rs.resubmitted_by
       WHERE a.assigned_auditor_id = $1
         AND nc.status IN ('REUPLOADED','REVERIFICATION_PENDING')
       ORDER BY rs.resubmitted_at DESC NULLS LAST, nc.raised_at DESC`,
      [user.userId],
    );
    return rows;
  }

  // ─── Review corrected document (reverification) ────────────────
  async reviewCorrectedDocument(
    user: ReqUser,
    ncId: string,
    decision: 'COMPLIED' | 'NON_COMPLIED',
    remark?: string,
  ) {
    this.assertAuditor(user);
    if (!['COMPLIED', 'NON_COMPLIED'].includes(decision)) {
      throw new BadRequestException('Invalid review decision');
    }
    if (
      remark != null &&
      (typeof remark !== 'string' || remark.length > 2000)
    ) {
      throw new BadRequestException(
        'Review remarks must be at most 2000 characters',
      );
    }
    if (decision === 'NON_COMPLIED' && (!remark || remark.trim().length < 5)) {
      throw new BadRequestException(
        'Remarks of at least 5 characters are required when rejecting a corrected document',
      );
    }
    const { nc, jobId } = await this.dataSource.transaction(async (manager) => {
      const { nc, audit } = await this.lockNcForUpdate(manager, ncId);
      if (audit.assignedAuditorId !== (user.userId || user.id)) {
        throw new ForbiddenException('Not your audit');
      }
      this.assertCorrectionOpen(audit);
      if (!['REUPLOADED', 'REVERIFICATION_PENDING'].includes(nc.status)) {
        throw new BadRequestException(
          'A corrected upload is required before review',
        );
      }
      const ncRepo = manager.getRepository(AuditNonComplianceEntity);
      const auditRepo = manager.getRepository(AuditEntity);
      const resubRepo = manager.getRepository(AuditResubmissionEntity);
      const docReviewRepo = manager.getRepository(AuditDocumentReviewEntity);
      const latestResub = await resubRepo.findOne({
        where: { nonComplianceId: ncId },
        order: { resubmittedAt: 'DESC', createdAt: 'DESC', id: 'DESC' },
      });
      if (
        !latestResub?.filePath ||
        latestResub.finalMark ||
        latestResub.reviewedAt
      ) {
        throw new BadRequestException(
          'An unreviewed corrected upload is required',
        );
      }
      if (
        nc.sourceTable &&
        !['branch_documents', 'contractor_documents'].includes(nc.sourceTable)
      ) {
        throw new BadRequestException('Invalid document source');
      }
      if (decision === 'COMPLIED') {
        nc.status = 'ACCEPTED';
        nc.closedAt = new Date();
      } else {
        nc.status = 'NC_RAISED'; // re-raise
        nc.closedAt = null;
        // Before the first submission fieldwork goes on: the checklist and the
        // auditee's uploads must stay open while this file is corrected again.
        const inFieldwork =
          ['PLANNED', 'IN_PROGRESS'].includes(audit.status) &&
          !audit.submittedAt;
        if (!inFieldwork) {
          audit.status = 'CORRECTION_PENDING';
          await auditRepo.save(audit);
        }
      }
      nc.remark = remark || nc.remark;
      await ncRepo.save(nc);

      // Update the latest resubmission record
      if (latestResub) {
        latestResub.finalMark = decision;
        latestResub.auditorRemark = remark || null;
        latestResub.reviewedBy = user.userId;
        latestResub.reviewedAt = new Date();
        await resubRepo.save(latestResub);
      }

      // Also update the original document status
      if (nc.documentId && nc.sourceTable) {
        const statusMap: Record<string, string> = {
          COMPLIED: 'APPROVED',
          NON_COMPLIED: 'REJECTED',
        };
        if (nc.sourceTable === 'branch_documents') {
          await manager.query(
            `UPDATE branch_documents SET status = $1, remarks = $2, reviewed_by = $3, reviewed_at = NOW() WHERE id = $4`,
            [statusMap[decision], remark || null, user.userId, nc.documentId],
          );
        } else {
          await manager.query(
            `UPDATE contractor_documents SET status = $1, review_notes = $2, reviewed_by_user_id = $3, reviewed_at = NOW() WHERE id = $4`,
            [statusMap[decision], remark || null, user.userId, nc.documentId],
          );
        }
      }

      // Create a new review record for the corrected version
      if (nc.documentId) {
        const tbl = nc.sourceTable || 'contractor_documents';
        const prevReview = await docReviewRepo.findOne({
          where: {
            auditId: nc.auditId,
            documentId: nc.documentId,
            sourceTable: tbl,
          },
          order: { version: 'DESC' },
        });
        const reviewRecord = docReviewRepo.create({
          auditId: nc.auditId,
          documentId: nc.documentId,
          sourceTable: tbl,
          complianceMark: decision,
          auditorRemark: remark || null,
          version: prevReview ? prevReview.version + 1 : 1,
          reviewedBy: user.userId,
          reviewedAt: new Date(),
        });
        await docReviewRepo.save(reviewRecord);
      }

      // Update only checkpoints explicitly linked to this document. Keep manual
      // remarks and require the auditor to verify the changed suggestion.
      if (nc.documentId && nc.sourceTable) {
        await manager.query(
          `UPDATE audit_checklist_items
           SET status = $1, automated_remarks = $2, automation_reviewed = false,
               reviewed_by = $3, reviewed_at = NOW(), updated_at = NOW()
           WHERE audit_id = $4 AND linked_doc_id = $5 AND linked_doc_table = $6
             AND status <> 'NOT_APPLICABLE' AND evidence_revision = 0
             AND NOT EXISTS (SELECT 1 FROM audit_item_reviews r WHERE r.item_id = audit_checklist_items.id)`,
          [
            decision,
            remark ||
              (decision === 'COMPLIED'
                ? 'Corrected document approved by auditor'
                : 'Corrected document rejected by auditor'),
            user.userId,
            nc.auditId,
            nc.documentId,
            nc.sourceTable,
          ],
        );
      }

      // A file decision must not bypass checklist verification and final submission.
      const openNcs = await ncRepo.count({
        where: { auditId: nc.auditId },
      });
      const closedNcs = await ncRepo.count({
        where: [
          { auditId: nc.auditId, status: 'ACCEPTED' },
          { auditId: nc.auditId, status: 'CLOSED' },
        ],
      });
      if (
        openNcs > 0 &&
        openNcs === closedNcs &&
        ['CORRECTION_PENDING', 'REVERIFICATION_PENDING'].includes(audit.status)
      ) {
        audit.status = 'IN_PROGRESS';
        await auditRepo.save(audit);
        await syncReuploadTask(manager, nc.auditId);
      }
      const event = decision === 'COMPLIED' ? 'NC_ACCEPTED' : 'NC_REJECTED';
      const jobId = await this.followUps.enqueue(manager, {
        auditId: nc.auditId,
        ncId,
        resubmissionId: latestResub.id,
        event,
        log: {
          entityType: 'AUDIT_NC',
          entityId: ncId,
          action: event,
          performedBy: user.userId,
          performedRole: user.roleCode || null,
          reason: remark || null,
          meta: { auditId: nc.auditId },
        },
      });
      return { nc, jobId };
    });
    const warnings = await this.finishFollowUp(jobId);

    return {
      ncId,
      status: nc.status,
      decision,
      ...(warnings.length ? { warnings } : {}),
    };
  }

  /** Phase 5 — Repeat-NC analytics for a client across all audits. */
  async getRepeatNcAnalytics(user: ReqUser, clientId: string) {
    if (!user) throw new ForbiddenException('Auth required');
    if (
      !['AUDITOR', 'ADMIN', 'CRM', 'CCO', 'CEO'].includes(user.roleCode || '')
    ) {
      throw new ForbiddenException('Insufficient role for analytics');
    }
    if (user.roleCode === 'CCO') {
      const rows = await this.dataSource.query(
        `SELECT 1
           FROM clients c
           INNER JOIN users crm ON crm.id = c.assigned_crm_id
          WHERE c.id = $1
            AND crm.owner_cco_id = $2
            AND crm.deleted_at IS NULL
          LIMIT 1`,
        [clientId, user.userId ?? user.id],
      );
      if (!rows.length) throw new ForbiddenException('Client not in CCO scope');
    }
    const rows = await this.dataSource.query(
      `SELECT nc.finding_signature        AS "signature",
              MAX(nc.document_name)       AS "documentName",
              COUNT(*)::int               AS "occurrences",
              COUNT(DISTINCT nc.audit_id)::int AS "audits",
              MAX(nc.created_at)          AS "lastSeenAt",
              MAX(nc.recurrence_count)::int AS "maxRecurrenceCount",
              (array_agg(nc.remark ORDER BY nc.created_at DESC))[1] AS "remark",
              json_agg(DISTINCT jsonb_build_object(
                'auditId', a.id,
                'auditCode', a.audit_code,
                'mine', COALESCE(a.assigned_auditor_id = $2::uuid, false)
              )) AS "auditRefs"
         FROM audit_non_compliances nc
         JOIN audits a ON a.id = nc.audit_id
        WHERE a.client_id = $1
          AND nc.finding_signature IS NOT NULL
        GROUP BY nc.finding_signature
       HAVING COUNT(DISTINCT nc.audit_id) > 1
        ORDER BY COUNT(*) DESC, MAX(nc.created_at) DESC
        LIMIT 100`,
      [clientId, user.userId ?? user.id],
    );
    return {
      clientId,
      totalRepeatGroups: rows.length,
      items: rows,
    };
  }

  /** Phase 5 — list overdue NCs across the calling auditor's audits. */
  async listOverdueNcsForAuditor(user: ReqUser) {
    this.assertAuditor(user);
    const today = operationalDate();
    const rows = await this.dataSource.query(
      `SELECT nc.id                       AS "ncId",
              nc.audit_id                 AS "auditId",
              a.audit_code                AS "auditCode",
              a.client_id                 AS "clientId",
              c.client_name               AS "clientName",
              a.branch_id                 AS "branchId",
              b.branchname                AS "branchName",
              nc.document_name            AS "documentName",
              nc.remark                   AS "remark",
              nc.status                   AS "status",
              nc.vendor_window_until      AS "vendorWindowUntil",
              nc.requested_to_role        AS "requestedToRole",
              nc.requested_to_user_id     AS "requestedToUserId",
              nc.recurrence_count         AS "recurrenceCount",
              nc.created_at               AS "createdAt",
              ($1::date - nc.vendor_window_until)::int AS "daysOverdue"
         FROM audit_non_compliances nc
         JOIN audits a ON a.id = nc.audit_id
         LEFT JOIN clients  c ON c.id = a.client_id
         LEFT JOIN client_branches b ON b.id = a.branch_id
        WHERE a.assigned_auditor_id = $2
          AND nc.status IN ('NC_RAISED','AWAITING_REUPLOAD')
          AND nc.vendor_window_until IS NOT NULL
          AND nc.vendor_window_until < $1::date
          AND nc.closed_at IS NULL
          AND a.status <> 'CANCELLED'
        ORDER BY nc.vendor_window_until ASC
        LIMIT 500`,
      [today, user.userId],
    );
    return { total: rows.length, asOf: today, items: rows };
  }

  async getNonCompliancesForContractor(user: ReqUser) {
    const rows: Array<Record<string, any>> = await this.dataSource.query(
      `SELECT nc.id, nc.audit_id AS "auditId", nc.document_name AS "documentName",
              nc.entry_item_id AS "entryItemId",
              nc.document_id AS "documentId", nc.vendor_window_until::text AS "vendorWindowUntil",
              nc.remark, nc.status, nc.raised_at AS "raisedAt",
              a.audit_code AS "auditCode", a.audit_type AS "auditType",
              cb.branchname AS "branchName"
       FROM audit_non_compliances nc
       JOIN audits a ON a.id = nc.audit_id
       LEFT JOIN client_branches cb ON cb.id = a.branch_id
       WHERE nc.requested_to_user_id = $1
         AND nc.status NOT IN ('CLOSED','ACCEPTED')
         AND (nc.published_at IS NOT NULL OR a.preliminary_published_at IS NOT NULL)
         AND a.status <> 'CANCELLED'
       ORDER BY nc.raised_at DESC`,
      [user.userId],
    );
    return rows.map(({ entryItemId, ...row }) => ({
      ...row,
      point: entryPoint(entryItemId),
    }));
  }

  async uploadCorrectedFile(
    user: ReqUser,
    ncId: string,
    file: {
      path: string;
      originalname: string;
      mimetype: string;
      size: number;
    },
  ) {
    const result = await this.dataSource.transaction(async (manager) => {
      const { nc, audit } = await this.lockNcForUpdate(manager, ncId);
      const actorId = user.userId || user.id;
      // The request names one person, but any user of that branch may answer it:
      // the named one can be on leave, or no longer mapped to the branch.
      let isBranchFallback =
        !!actorId &&
        ['BRANCH', 'CLIENT'].includes(nc.requestedToRole || '') &&
        user.roleCode === 'CLIENT' &&
        user.clientId === audit.clientId;
      if (isBranchFallback) {
        const mappedBranches: Array<{ branchId: string }> = await manager.query(
          `SELECT branch_id AS "branchId" FROM user_branches WHERE user_id = $1`,
          [actorId],
        );
        // Master users (0 rows in user_branches) have company-wide access;
        // branch-restricted users must be mapped to this audit's branch.
        if (mappedBranches.length > 0) {
          isBranchFallback =
            !!audit.branchId &&
            mappedBranches.some((row) => row.branchId === audit.branchId);
        }
      }
      if (nc.requestedToUserId !== actorId && !isBranchFallback) {
        throw new ForbiddenException('Not your NC');
      }
      this.assertCorrectionOpen(audit);
      if (!['NC_RAISED', 'AWAITING_REUPLOAD'].includes(nc.status)) {
        throw new BadRequestException(
          'This NC is not awaiting a corrected upload',
        );
      }
      if (!file?.path)
        throw new BadRequestException('A corrected file is required');
      const resubRepo = manager.getRepository(AuditResubmissionEntity);
      const resub = resubRepo.create({
        auditId: nc.auditId,
        nonComplianceId: ncId,
        documentId: nc.documentId,
        sourceTable: nc.sourceTable,
        filePath: file.path,
        fileName: file.originalname,
        mimeType: file.mimetype,
        fileSize: file.size,
        resubmittedBy: user.userId || user.id,
      });
      await resubRepo.save(resub);
      nc.status = 'REUPLOADED';
      await manager.getRepository(AuditNonComplianceEntity).save(nc);
      if (['CORRECTION_PENDING', 'SUBMITTED'].includes(audit.status)) {
        audit.status = 'REVERIFICATION_PENDING';
        await manager.getRepository(AuditEntity).save(audit);
      }
      const jobId = await this.followUps.enqueue(manager, {
        auditId: nc.auditId,
        ncId,
        resubmissionId: resub.id,
        event: 'NC_REUPLOADED',
        log: {
          entityType: 'AUDIT_NC',
          entityId: nc.id,
          action: 'NC_REUPLOADED',
          performedBy: user.userId || user.id,
          performedRole: user.roleCode || null,
          meta: { auditId: nc.auditId, fileName: file.originalname },
        },
      });
      return { nc, resub, jobId };
    });
    const warnings = await this.finishFollowUp(result.jobId);
    return {
      resubmissionId: result.resub.id,
      status: result.nc.status,
      ...(warnings.length ? { warnings } : {}),
    };
  }

  private async finishFollowUp(jobId: string): Promise<string[]> {
    try {
      const status = await this.followUps.run(jobId);
      if (status === 'SUCCEEDED' || status === 'SKIPPED') return [];
    } catch {
      // The correction and its job have committed; the scheduled worker can recover.
    }
    return [
      'The correction was saved. Follow-up work is queued for automatic retry; administrators can track its status.',
    ];
  }

  private assertCorrectionOpen(audit: AuditEntity) {
    if (['COMPLETED', 'CLOSED', 'CANCELLED'].includes(audit.status)) {
      throw new BadRequestException('This audit is closed for corrections');
    }
  }

  private async lockNcForUpdate(manager: EntityManager, ncId: string) {
    const ncRepo = manager.getRepository(AuditNonComplianceEntity);
    const candidate = await ncRepo.findOne({ where: { id: ncId } });
    if (!candidate) throw new NotFoundException('Non-compliance not found');
    // Lock the audit first to serialize decisions across all its NCs.
    const audit = await manager.getRepository(AuditEntity).findOne({
      where: { id: candidate.auditId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!audit) throw new NotFoundException('Audit not found');
    const nc = await ncRepo.findOne({
      where: { id: ncId, auditId: audit.id },
      lock: { mode: 'pessimistic_write' },
    });
    if (!nc) throw new NotFoundException('Non-compliance not found');
    return { nc, audit };
  }
}
