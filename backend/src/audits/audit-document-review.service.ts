import { syncReuploadTask } from './audit-entry-reupload-task';
import { carriedForwardDocumentSql } from './carried-forward-document';
import { branchCorrectionRecipient } from './audit-correction-recipient';
import { PayrollDocumentReconciliationService } from '../payroll-reconciliation/payroll-document-reconciliation.service';
import {
  isTestAudit,
  isTestContractorDocument,
} from '../common/actual-records';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { ReqUser } from '../access/access-scope.service';
import { NonComplianceEngineService } from '../automation/services/non-compliance-engine.service';
import { AuditEntity } from './entities/audit.entity';
import { AuditObservationEntity } from './entities/audit-observation.entity';
import { AuditChecklistItemEntity } from './entities/audit-checklist-item.entity';
import { AuditDocumentReviewEntity } from './entities/audit-document-review.entity';
import { AuditNonComplianceEntity } from './entities/audit-non-compliance.entity';
import { RejectionMailService } from '../email/rejection-mail.service';
import { AuditListingService } from './audit-listing.service';
import { auditContentWritable } from './audit-content-writable';

@Injectable()
export class AuditDocumentReviewService {
  constructor(
    @InjectRepository(AuditEntity)
    private readonly repo: Repository<AuditEntity>,
    @InjectRepository(AuditObservationEntity)
    private readonly observationRepo: Repository<AuditObservationEntity>,
    @InjectRepository(AuditChecklistItemEntity)
    private readonly checklistRepo: Repository<AuditChecklistItemEntity>,
    @InjectRepository(AuditDocumentReviewEntity)
    private readonly docReviewRepo: Repository<AuditDocumentReviewEntity>,
    @InjectRepository(AuditNonComplianceEntity)
    private readonly ncRepo: Repository<AuditNonComplianceEntity>,
    private readonly dataSource: DataSource,
    private readonly ncEngine: NonComplianceEngineService,
    private readonly listingService: AuditListingService,
    private readonly rejectionMail: RejectionMailService,
    private readonly reconciliation: PayrollDocumentReconciliationService,
  ) {}

  async reconcileDocument(user: ReqUser, auditId: string, documentId: string) {
    const documents = await this.listDocumentsForAudit(user, auditId);
    if (!documents.contractorDocuments.some((doc) => doc.id === documentId))
      throw new ForbiddenException('Document is not in this assigned audit');
    return this.reconciliation.check(documentId, { ocr: true });
  }

  private assertAuditor(user: ReqUser) {
    if (!user || user.roleCode !== 'AUDITOR') {
      throw new ForbiddenException('Auditor access only');
    }
  }

  // ─── Auditor: List Documents for Audit ─────────────────────────
  async listDocumentsForAudit(user: ReqUser, auditId: string) {
    const audit = await this.listingService.getForAuditor(user, auditId);

    // Parse period from period_code (e.g. "2026-03" → year=2026, month=3)
    const periodParts = (audit.periodCode || '').split('-');
    const pYear = Number(periodParts[0]) || audit.periodYear;
    const pMonth = periodParts.length >= 2 ? Number(periodParts[1]) : null;

    // ── Branch documents (for branch-scoped audits like FACTORY, S&E, etc.) ──
    let branchDocs: Array<Record<string, unknown>> = [];
    if (audit.branchId) {
      const bp: unknown[] = [audit.clientId, audit.branchId];
      let bWhere = `WHERE bd.client_id = $1 AND bd.branch_id = $2`;

      // Filter by period if available
      if (pYear) {
        bp.push(pYear);
        bWhere += ` AND bd.period_year = $${bp.length}`;
      }
      if (pMonth) {
        bp.push(pMonth);
        bWhere += ` AND bd.period_month = $${bp.length}`;
      }

      branchDocs = await this.dataSource.query(
        `SELECT bd.id, 'branch_documents' AS "sourceTable",
                bd.branch_id AS "branchId",
                bd.doc_type AS "docType", bd.category,
                bd.file_name AS "fileName",
                bd.file_path AS "filePath", bd.mime_type AS "fileType",
                bd.file_size AS "fileSize", bd.status,
                bd.remarks AS "reviewNotes",
                bd.reviewed_by AS "reviewedByUserId",
                bd.reviewed_at AS "reviewedAt",
                bd.period_year AS "periodYear", bd.period_month AS "periodMonth",
                bd.created_at AS "createdAt",
                u.name AS "uploadedByName", u.email AS "uploadedByEmail",
                cb.branchname AS "branchName"
         FROM branch_documents bd
         LEFT JOIN users u ON u.id = bd.uploaded_by
         LEFT JOIN client_branches cb ON cb.id = bd.branch_id
         ${bWhere}
         ORDER BY bd.created_at DESC, bd.id DESC`,
        bp,
      );
    }

    // ── Contractor documents (for contractor-scoped or linked docs) ──
    let contractorDocs: Array<Record<string, unknown>> = [];
    {
      const cp: unknown[] = [audit.clientId];
      let cWhere = `WHERE cd.client_id = $1`;

      if (audit.contractorUserId) {
        cp.push(audit.contractorUserId);
        cWhere += ` AND cd.contractor_user_id = $${cp.length}`;
      }
      if (audit.branchId) {
        cp.push(audit.branchId);
        cWhere += ` AND cd.branch_id = $${cp.length}`;
      }
      // Include docs explicitly linked to this audit OR matching the period
      cp.push(auditId);
      const auditFilter = `cd.audit_id = $${cp.length}`;
      let periodFilter = '';
      if (pYear && pMonth) {
        const monthKey = `${pYear}-${String(pMonth).padStart(2, '0')}`;
        cp.push(monthKey);
        periodFilter = `cd.doc_month = $${cp.length}`;
      }
      if (periodFilter) {
        cWhere += ` AND (${auditFilter} OR ${periodFilter})`;
      } else {
        cWhere += ` AND ${auditFilter}`;
      }

      contractorDocs = await this.dataSource.query(
        `SELECT cd.id, 'contractor_documents' AS "sourceTable",
                cd.contractor_user_id AS "contractorUserId",
                cd.branch_id AS "branchId",
                cd.doc_type AS "docType", cd.title,
                cd.file_name AS "fileName",
                cd.file_path AS "filePath", cd.file_type AS "fileType",
                cd.file_size AS "fileSize", cd.status,
                cd.review_notes AS "reviewNotes",
                (SELECT pc.result FROM payroll_document_checks pc JOIN contractor_payroll_versions pv ON pv.id=pc.payroll_version_id AND pv.is_current
                  WHERE pc.document_id=cd.id AND pc.file_path=cd.file_path ORDER BY pc.created_at DESC LIMIT 1) AS "payrollCheck",
                cd.reviewed_by_user_id AS "reviewedByUserId",
                cd.reviewed_at AS "reviewedAt",
                cd.doc_month AS "docMonth", cd.expiry_date AS "expiryDate",
                ${carriedForwardDocumentSql('cd')} AS "carriedForward",
                cd.created_at AS "createdAt",
                u.name AS "contractorName", u.email AS "contractorEmail",
                cb.branchname AS "branchName"
         FROM contractor_documents cd
         LEFT JOIN users u ON u.id = cd.contractor_user_id
         LEFT JOIN client_branches cb ON cb.id = cd.branch_id
         ${cWhere}
         ORDER BY cb.branchname NULLS LAST, cd.created_at DESC, cd.id DESC`,
        cp,
      );
    }

    // An upstream approval (or a review in another audit) is not this auditor's
    // decision. Restore only the latest review belonging to this audit/file.
    const reviews = await this.docReviewRepo.find({
      where: { auditId },
      order: { version: 'DESC', reviewedAt: 'DESC', id: 'DESC' },
    });
    // The accepted/rejected correction is the reviewed evidence. Preserve the
    // original upload, but do not display it under the corrected file's decision.
    const corrections: Array<Record<string, any>> = await this.dataSource.query(
      `SELECT DISTINCT ON (document_id, source_table)
              document_id, source_table, file_path, file_name, mime_type, file_size
       FROM audit_resubmissions
       WHERE audit_id = $1 AND reviewed_at IS NOT NULL
       ORDER BY document_id, source_table, resubmitted_at DESC, created_at DESC, id DESC`,
      [auditId],
    );
    const withAuditReview = (documents: Array<Record<string, unknown>>) =>
      documents.map((doc) => {
        const review = reviews.find(
          (row) =>
            row.documentId === doc.id && row.sourceTable === doc.sourceTable,
        );
        const corrected = corrections.find(
          (row) =>
            row.document_id === doc.id && row.source_table === doc.sourceTable,
        );
        return {
          ...doc,
          ...(corrected
            ? {
                originalFilePath: doc.filePath,
                filePath: corrected.file_path,
                fileName: corrected.file_name,
                fileType: corrected.mime_type,
                fileSize: corrected.file_size,
                payrollCheck: null,
              }
            : {}),
          id: doc.id,
          uploadStatus: doc.status,
          status: review
            ? review.complianceMark === 'COMPLIED'
              ? 'APPROVED'
              : review.complianceMark === 'NON_COMPLIED'
                ? 'REJECTED'
                : 'NOT_APPLICABLE'
            : 'SUBMITTED',
          reviewNotes: review?.auditorRemark || '',
          reviewId: review?.id || null,
          reviewedAt: review?.reviewedAt || null,
          reviewedByUserId: review?.reviewedBy || null,
        };
      });
    return {
      auditId,
      auditType: audit.auditType,
      branchId: audit.branchId,
      contractorUserId: audit.contractorUserId,
      periodCode: audit.periodCode,
      branchDocuments: withAuditReview(branchDocs),
      contractorDocuments: withAuditReview(contractorDocs),
    };
  }

  async reverseApproval(
    user: ReqUser,
    auditId: string,
    docId: string,
    sourceTable: string,
    expectedReviewId: string,
    reason: string,
  ) {
    this.assertAuditor(user);
    if (!['branch_documents', 'contractor_documents'].includes(sourceTable)) {
      throw new BadRequestException('Invalid document source');
    }
    if (
      typeof reason !== 'string' ||
      reason.trim().length < 5 ||
      reason.length > 2000
    ) {
      throw new BadRequestException(
        'Enter a reversal reason of 5 to 2000 characters',
      );
    }
    if (typeof expectedReviewId !== 'string' || !expectedReviewId) {
      throw new BadRequestException(
        'Reload the document before reversing approval',
      );
    }
    const remark = `Approval reversed: ${reason.trim()}`;
    let auditType = '' as AuditEntity['auditType'];
    const result = await this.dataSource.transaction(async (manager) => {
      const [audit] = await manager.query(
        'SELECT * FROM audits WHERE id=$1 FOR UPDATE',
        [auditId],
      );
      if (!audit) throw new NotFoundException('Audit not found');
      if (audit.assigned_auditor_id !== user.userId)
        throw new ForbiddenException('Not your audit');
      auditType = audit.audit_type;
      const [report] = await manager.query(
        'SELECT status,held_at FROM audit_reports WHERE audit_id=$1 ORDER BY updated_at DESC,created_at DESC LIMIT 1',
        [auditId],
      );
      if (!auditContentWritable(audit.status, report)) {
        throw new BadRequestException(
          'Start a new draft revision before changing this approval',
        );
      }
      // Source is whitelisted above; all scope checks use the transaction connection.
      const [doc] = await manager.query(
        `SELECT * FROM ${sourceTable} WHERE id=$1 FOR UPDATE`,
        [docId],
      );
      if (!doc) throw new NotFoundException('Document not found');
      const [year, month] = String(audit.period_code || '')
        .split('-')
        .map(Number);
      const periodYear = year || audit.period_year;
      const periodMatches =
        sourceTable === 'branch_documents'
          ? (!periodYear || Number(doc.period_year) === Number(periodYear)) &&
            (!month || Number(doc.period_month) === month)
          : doc.audit_id === auditId ||
            (!!periodYear &&
              !!month &&
              doc.doc_month ===
                `${periodYear}-${String(month).padStart(2, '0')}`);
      if (
        doc.client_id !== audit.client_id ||
        (audit.branch_id && doc.branch_id !== audit.branch_id) ||
        (sourceTable === 'branch_documents' && !audit.branch_id) ||
        (sourceTable === 'contractor_documents' &&
          audit.contractor_user_id &&
          doc.contractor_user_id !== audit.contractor_user_id) ||
        !periodMatches
      ) {
        throw new ForbiddenException(
          'Document is not in this audit branch, contractor and period',
        );
      }
      const reviews = manager.getRepository(AuditDocumentReviewEntity);
      const previous = await reviews.findOne({
        where: { auditId, documentId: docId, sourceTable },
        order: { version: 'DESC' },
      });
      if (
        !previous ||
        previous.id !== expectedReviewId ||
        previous.complianceMark !== 'COMPLIED' ||
        doc.status !== 'APPROVED'
      ) {
        throw new ConflictException(
          'The document decision changed. Reload before reversing approval',
        );
      }
      const ncs = manager.getRepository(AuditNonComplianceEntity);
      const open = await ncs.findOne({
        where: {
          auditId,
          documentId: docId,
          sourceTable,
          status: In([
            'NC_RAISED',
            'AWAITING_REUPLOAD',
            'REUPLOADED',
            'REVERIFICATION_PENDING',
          ]),
        },
      });
      if (open)
        throw new ConflictException(
          'This document already has an open correction. Review that correction first',
        );
      let requestedToUserId = doc.contractor_user_id;
      if (sourceTable === 'branch_documents') {
        requestedToUserId = await branchCorrectionRecipient(
          manager,
          audit.client_id,
          doc.branch_id,
        );
        if (!requestedToUserId)
          throw new BadRequestException(
            'No client user is available to receive this correction request',
          );
      } else {
        const [recipient] = await manager.query(
          'SELECT id FROM users WHERE id=$1 AND is_active=true AND deleted_at IS NULL',
          [requestedToUserId || null],
        );
        if (!recipient)
          throw new BadRequestException(
            'No active contractor user is available to receive this correction request',
          );
      }
      const review = await reviews.save(
        reviews.create({
          auditId,
          documentId: docId,
          sourceTable,
          complianceMark: 'NON_COMPLIED',
          auditorRemark: remark,
          version: previous.version + 1,
          reviewedBy: user.userId,
          reviewedAt: new Date(),
        }),
      );
      const docName = doc.title || doc.file_name || 'Document';
      // Synthetic corrections raise no task; they wait to be sent as before.
      const synthetic =
        isTestAudit({
          notes: audit.notes,
          branchId: audit.branch_id,
          auditCode: audit.audit_code,
        }) || isTestContractorDocument(null, docName);
      const nc = await ncs.save(
        ncs.create({
          auditId,
          documentId: docId,
          sourceTable,
          documentReviewId: review.id,
          documentName: docName,
          requestedToRole:
            sourceTable === 'contractor_documents' ? 'CONTRACTOR' : 'CLIENT',
          requestedToUserId,
          remark,
          status: 'NC_RAISED',
          // The auditee is asked for this correction at once, by the task raised
          // below, so it must be there to act on. Other findings stay unsent.
          publishedAt:
            audit.preliminary_published_at || !synthetic ? new Date() : null,
        }),
      );
      if (sourceTable === 'branch_documents') {
        await manager.query(
          "UPDATE branch_documents SET status='REJECTED',remarks=$2,reviewed_by=$3,reviewed_at=NOW(),reviewer_role='AUDITOR' WHERE id=$1",
          [docId, remark, user.userId],
        );
      } else {
        await manager.query(
          "UPDATE contractor_documents SET status='REJECTED',review_notes=$2,reviewed_by_user_id=$3,reviewed_at=NOW(),audit_id=$4 WHERE id=$1",
          [docId, remark, user.userId, auditId],
        );
      }
      // Before the first submission fieldwork goes on, as after a plain
      // rejection: the checklist and the auditee's uploads must stay open.
      const inFieldwork =
        ['PLANNED', 'IN_PROGRESS'].includes(audit.status) &&
        !audit.submitted_at;
      if (!inFieldwork) {
        await manager.query(
          "UPDATE audits SET status='CORRECTION_PENDING',updated_at=NOW() WHERE id=$1",
          [auditId],
        );
        await syncReuploadTask(manager, auditId);
      }
      await manager.query(
        `UPDATE audit_checklist_items SET status='NON_COMPLIED',automated_remarks=$4,automation_reviewed=false,updated_at=NOW()
        WHERE audit_id=$1 AND linked_doc_id=$2 AND linked_doc_table=$3 AND status <> 'NOT_APPLICABLE' AND evidence_revision=0
          AND NOT EXISTS (SELECT 1 FROM audit_item_reviews r WHERE r.item_id=audit_checklist_items.id)`,
        [auditId, docId, sourceTable, remark],
      );
      await this.ncEngine.createTaskForNc(nc.id, manager);
      return {
        ncId: nc.id,
        reviewId: review.id,
        docId,
        status: 'REJECTED',
        docName,
      };
    });
    // The same observation a plain rejection leaves. The reversal is saved: a
    // report locked in the meantime may refuse the observation, not undo it.
    try {
      await this.autoCreateObservationFromRejection(
        auditId,
        docId,
        sourceTable,
        reason.trim(),
        user.userId,
        { auditType },
      );
    } catch {
      Logger.warn(
        {
          event: 'AUDIT_DOCUMENT_FOLLOW_UP_FAILED',
          auditId,
          documentId: docId,
          operation: 'Observation creation',
        },
        AuditDocumentReviewService.name,
      );
    }
    return result;
  }

  // ─── Auditor: Review Document (COMPLIED / NON_COMPLIED) ───────
  async reviewDocumentForAudit(
    user: ReqUser,
    auditId: string,
    docId: string,
    decision: 'COMPLIED' | 'NON_COMPLIED',
    remarks?: string,
    sourceTable?: string,
  ) {
    this.assertAuditor(user);
    const audit = await this.repo.findOne({ where: { id: auditId } });
    if (!audit) throw new NotFoundException('Audit not found');
    if (audit.assignedAuditorId !== user.userId) {
      throw new ForbiddenException('Not your audit');
    }
    if (
      ![
        'PLANNED',
        'IN_PROGRESS',
        'CORRECTION_PENDING',
        'REVERIFICATION_PENDING',
      ].includes(audit.status)
    ) {
      throw new BadRequestException(
        'This audit is read-only at its current stage',
      );
    }
    if (
      sourceTable &&
      !['branch_documents', 'contractor_documents'].includes(sourceTable)
    ) {
      throw new BadRequestException('Invalid document source');
    }
    const [report] = await this.dataSource.query(
      'SELECT status,held_at FROM audit_reports WHERE audit_id=$1 ORDER BY updated_at DESC,created_at DESC LIMIT 1',
      [auditId],
    );
    if (!auditContentWritable(audit.status, report)) {
      throw new BadRequestException(
        'Start a new draft revision before changing document decisions',
      );
    }
    const documents = await this.listDocumentsForAudit(user, auditId);
    const scopedDocuments =
      sourceTable === 'branch_documents'
        ? documents.branchDocuments
        : documents.contractorDocuments;
    if (!scopedDocuments.some((doc) => doc.id === docId)) {
      throw new ForbiddenException(
        'Document is not in this audit branch, contractor and period',
      );
    }
    if (
      scopedDocuments.some(
        (doc) => doc.id === docId && doc.status === 'APPROVED',
      )
    ) {
      throw new ConflictException(
        'Use Reverse approval with a reason to change an approved document',
      );
    }

    const statusMap: Record<string, string> = {
      COMPLIED: 'APPROVED',
      NON_COMPLIED: 'REJECTED',
    };

    const newStatus = statusMap[decision];
    if (!newStatus) throw new BadRequestException('Invalid decision');
    if (
      decision === 'NON_COMPLIED' &&
      (!remarks || remarks.trim().length < 5)
    ) {
      throw new BadRequestException(
        'Remarks of at least 5 characters are required when rejecting a document',
      );
    }

    let requestedToUserId: string | null = null;
    if (sourceTable === 'branch_documents') {
      // AX-H2: ensure the branch document is actually scoped to this audit by
      // client and branch. branch_documents has no audit_id column.
      const docRows = await this.dataSource.query(
        `SELECT client_id, branch_id
         FROM branch_documents WHERE id = $1`,
        [docId],
      );
      if (!docRows.length) {
        throw new NotFoundException('Document not found');
      }
      const d = docRows[0] as {
        client_id?: string | null;
        branch_id?: string | null;
      };
      const matchesAudit =
        d.client_id === audit.clientId &&
        (audit.branchId ? d.branch_id === audit.branchId : true);
      if (!matchesAudit) {
        throw new ForbiddenException('Document does not belong to this audit');
      }
      if (decision === 'NON_COMPLIED') {
        requestedToUserId = await branchCorrectionRecipient(
          this.dataSource,
          audit.clientId,
          d.branch_id,
        );
        if (!requestedToUserId)
          throw new BadRequestException(
            'No client user is available to receive this correction request',
          );
      }
      await this.dataSource.query(
        `UPDATE branch_documents
         SET status = $1,
             remarks = $2,
             reviewed_by = $3,
             reviewed_at = NOW(),
             reviewer_role = 'AUDITOR'
         WHERE id = $4`,
        [newStatus, remarks || null, user.userId, docId],
      );
    } else {
      // AX-H2: ensure the contractor document is in scope of this audit.
      const docRows = await this.dataSource.query(
        `SELECT audit_id, client_id, branch_id, contractor_user_id
         FROM contractor_documents WHERE id = $1`,
        [docId],
      );
      if (!docRows.length) {
        throw new NotFoundException('Document not found');
      }
      const d = docRows[0] as {
        audit_id?: string | null;
        client_id?: string | null;
        branch_id?: string | null;
        contractor_user_id?: string | null;
      };
      const matchesAudit =
        (d.audit_id && d.audit_id === auditId) ||
        (d.client_id === audit.clientId &&
          (audit.branchId ? d.branch_id === audit.branchId : true) &&
          (audit.contractorUserId
            ? d.contractor_user_id === audit.contractorUserId
            : true));
      if (!matchesAudit) {
        throw new ForbiddenException('Document does not belong to this audit');
      }
      if (decision === 'NON_COMPLIED') {
        requestedToUserId = d.contractor_user_id || null;
        if (!requestedToUserId)
          throw new BadRequestException(
            'No contractor user is available to receive this correction request',
          );
        const [recipient] = await this.dataSource.query(
          'SELECT id FROM users WHERE id=$1 AND is_active=true AND deleted_at IS NULL',
          [requestedToUserId],
        );
        if (!recipient)
          throw new BadRequestException(
            'No active contractor user is available to receive this correction request',
          );
      }
      await this.dataSource.query(
        `UPDATE contractor_documents
         SET status = $1,
             review_notes = $2,
             reviewed_by_user_id = $3,
             reviewed_at = NOW(),
             audit_id = $4
         WHERE id = $5`,
        [newStatus, remarks || null, user.userId, auditId, docId],
      );
    }

    // Create formal review record
    const tbl = sourceTable || 'contractor_documents';
    const existingReview = await this.docReviewRepo.findOne({
      where: { auditId, documentId: docId, sourceTable: tbl },
      order: { version: 'DESC' },
    });
    const version = existingReview ? existingReview.version + 1 : 1;
    const reviewRecord = this.docReviewRepo.create({
      auditId,
      documentId: docId,
      sourceTable: tbl,
      complianceMark: decision,
      auditorRemark: remarks || null,
      version,
      reviewedBy: user.userId,
      reviewedAt: new Date(),
    });
    await this.docReviewRepo.save(reviewRecord);

    // Auto-create NC entry if NON_COMPLIED
    if (decision === 'NON_COMPLIED') {
      // Get document name for display
      const docNameQuery =
        tbl === 'branch_documents'
          ? `SELECT file_name AS name FROM branch_documents WHERE id = $1`
          : `SELECT COALESCE(title, file_name) AS name FROM contractor_documents WHERE id = $1`;
      const docNameRows = await this.dataSource.query(docNameQuery, [docId]);
      const docName = docNameRows[0]?.name || 'Unknown document';

      const requestedToRole =
        tbl === 'contractor_documents' ? 'CONTRACTOR' : 'CLIENT';

      const nc = this.ncRepo.create({
        auditId,
        documentId: docId,
        sourceTable: tbl,
        documentReviewId: reviewRecord.id,
        documentName: docName,
        requestedToRole,
        requestedToUserId,
        remark: remarks || null,
        status: 'NC_RAISED',
        // Findings already sent: a later one must not stay hidden.
        publishedAt: audit.preliminaryPublishedAt ? new Date() : null,
      });
      await this.ncRepo.save(nc);

      // Create a system task for the NC so it shows in the task center
      try {
        await this.ncEngine.createTaskForNc(nc.id);
      } catch {
        Logger.warn(
          {
            event: 'AUDIT_DOCUMENT_FOLLOW_UP_FAILED',
            auditId,
            ncId: nc.id,
            operation: 'NC task creation',
          },
          AuditDocumentReviewService.name,
        );
      }

      // Item #7: notify the contractor with NC + Solution mail (best-effort).
      void this.notifyAuditRejection(
        audit,
        docName,
        remarks,
        tbl === 'contractor_documents' ? requestedToUserId : null,
      );
    }

    // If previously NON_COMPLIED and now COMPLIED, close the NC + task
    if (decision === 'COMPLIED') {
      const openNcs = await this.ncRepo.find({
        where: {
          auditId,
          documentId: docId,
          sourceTable: tbl,
          status: 'NC_RAISED',
        },
      });
      for (const openNc of openNcs) {
        try {
          await this.ncEngine.closeNc(openNc.id);
        } catch {
          Logger.warn(
            {
              event: 'AUDIT_DOCUMENT_FOLLOW_UP_FAILED',
              auditId,
              ncId: openNc.id,
              operation: 'NC task closure',
            },
            AuditDocumentReviewService.name,
          );
        }
      }
      // Fallback: also do the direct update for any missed rows
      await this.ncRepo.update(
        {
          auditId,
          documentId: docId,
          sourceTable: tbl,
          status: 'NC_RAISED',
        },
        { status: 'CLOSED', closedAt: new Date() },
      );
    }

    // ── Auto-link checklist item ──────────────────────────────────
    try {
      await this.autoLinkChecklistItem(
        auditId,
        docId,
        tbl,
        decision,
        remarks,
        user.userId,
      );
    } catch {
      Logger.warn(
        {
          event: 'AUDIT_DOCUMENT_FOLLOW_UP_FAILED',
          auditId,
          documentId: docId,
          operation: 'Checklist sync',
        },
        AuditDocumentReviewService.name,
      );
    }

    // ── Auto-create observation when rejecting a document ─────────
    if (decision === 'NON_COMPLIED') {
      try {
        await this.autoCreateObservationFromRejection(
          auditId,
          docId,
          tbl,
          remarks || '',
          user.userId,
          audit,
        );
      } catch {
        Logger.warn(
          {
            event: 'AUDIT_DOCUMENT_FOLLOW_UP_FAILED',
            auditId,
            documentId: docId,
            operation: 'Observation creation',
          },
          AuditDocumentReviewService.name,
        );
      }
    }

    return {
      docId,
      status: newStatus,
      decision,
      sourceTable: tbl,
      reviewId: reviewRecord.id,
    };
  }

  /**
   * When a document is reviewed, find a matching checklist item by docType or
   * label similarity and auto-update its status to COMPLIED or NON_COMPLIED.
   */
  private async autoLinkChecklistItem(
    auditId: string,
    docId: string,
    sourceTable: string,
    decision: 'COMPLIED' | 'NON_COMPLIED',
    remarks: string | undefined,
    reviewerUserId: string,
  ): Promise<void> {
    // Fetch the document's docType / fileName for matching
    const docQuery =
      sourceTable === 'branch_documents'
        ? `SELECT doc_type AS "docType", file_name AS "fileName", category FROM branch_documents WHERE id = $1`
        : `SELECT doc_type AS "docType", COALESCE(title, file_name) AS "fileName", NULL AS category FROM contractor_documents WHERE id = $1`;
    const docRows = await this.dataSource.query(docQuery, [docId]);
    if (!docRows.length) return;
    const { docType, fileName } = docRows[0];

    // Find checklist items eligible for linking (include NON_COMPLIED when re-reviewing as COMPLIED)
    const eligibleStatuses =
      decision === 'COMPLIED'
        ? ['PENDING', 'UPLOADED', 'NON_COMPLIED']
        : ['PENDING', 'UPLOADED'];
    const pendingItems = await this.checklistRepo.find({
      where: { auditId, status: In(eligibleStatuses) },
      order: { sortOrder: 'ASC', createdAt: 'ASC', id: 'ASC' },
    });
    if (!pendingItems.length) return;

    const normalize = (s: string) =>
      String(s || '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, ' ')
        .trim();
    const wordsOf = (s: string) => s.split(/\s+/).filter((w) => w.length > 1);
    const stem = (w: string) =>
      w.endsWith('s') && w.length > 3 ? w.slice(0, -1) : w;
    const docTypeNorm = normalize(docType);
    const fileNameNorm = normalize(fileName);

    // Match: for NON_COMPLIED items, only recover the item explicitly linked to THIS document;
    // otherwise match by exact docType, word-by-word overlap, or filename.
    const linkedRecovery = pendingItems.find(
      (item) =>
        item.evidenceRevision <= 0 &&
        item.status === 'NON_COMPLIED' &&
        item.linkedDocId === docId &&
        item.linkedDocTable === sourceTable,
    );
    const matched =
      linkedRecovery ||
      pendingItems.find((item) => {
        if (item.evidenceRevision > 0) return false;
        if (item.status === 'NON_COMPLIED') return false;
        const labelNorm = normalize(item.itemLabel);
        const itemDocTypeNorm = normalize(item.docType ?? '');
        // 1. Exact docType match (works when checklist item has docType set)
        if (itemDocTypeNorm && docTypeNorm && itemDocTypeNorm === docTypeNorm)
          return true;
        // 2. All words of docType found individually in label words (e.g. "pf challan" ⊆ words of "pf monthly challan")
        const dtWords = wordsOf(docTypeNorm).map(stem);
        const lblWordSet = new Set(wordsOf(labelNorm).map(stem));
        if (dtWords.length > 0 && dtWords.every((w) => lblWordSet.has(w)))
          return true;
        // 3. All words of label found in docType words (handles short labels that are subsets of docType)
        const lblWords = wordsOf(labelNorm).map(stem);
        const dtWordSet = new Set(wordsOf(docTypeNorm).map(stem));
        if (lblWords.length > 0 && lblWords.every((w) => dtWordSet.has(w)))
          return true;
        // 4. All significant label words appear in the uploaded filename
        if (
          fileNameNorm &&
          wordsOf(labelNorm)
            .filter((w) => w.length > 3)
            .every((w) => fileNameNorm.includes(w))
        )
          return true;
        return false;
      });

    if (!matched) return;

    const checklistStatus =
      decision === 'COMPLIED' ? 'COMPLIED' : 'NON_COMPLIED';
    matched.status = checklistStatus;
    const suggestion =
      remarks ||
      (decision === 'COMPLIED'
        ? 'Document approved by auditor'
        : 'Document marked non-compliant');
    if (matched.automatedRemarks !== suggestion)
      matched.automationReviewed = false;
    matched.automatedRemarks = suggestion;
    matched.reviewedBy = reviewerUserId;
    matched.reviewedAt = new Date();
    matched.linkedDocId = docId;
    matched.linkedDocTable = sourceTable;
    await this.checklistRepo.save(matched);
  }

  /**
   * When a document is rejected, auto-create a structured observation so the
   * auditor doesn't have to re-enter the same finding in the Observation Builder.
   * Skips creation if an identical observation already exists for this audit+document.
   */
  private async autoCreateObservationFromRejection(
    auditId: string,
    docId: string,
    sourceTable: string,
    remarks: string,
    auditorUserId: string,
    audit: Pick<AuditEntity, 'auditType'>,
  ): Promise<void> {
    // Fetch doc name and docType for the observation text
    const docQuery =
      sourceTable === 'branch_documents'
        ? `SELECT doc_type AS "docType", file_name AS "fileName", category FROM branch_documents WHERE id = $1`
        : `SELECT doc_type AS "docType", COALESCE(title, file_name) AS "fileName", NULL AS category FROM contractor_documents WHERE id = $1`;
    const docRows = await this.dataSource.query(docQuery, [docId]);
    if (!docRows.length) return;
    const { docType, fileName } = docRows[0];

    // Derive a brief, meaningful observation text
    const docLabel = docType || fileName || 'Document';
    const lead = `${docLabel} found Non-Compliant.`;
    const observationText = `${lead} ${remarks}`.trim();

    // The checklist point this document was matched to, if any.
    const [point] = await this.dataSource.query(
      `SELECT id FROM audit_checklist_items
        WHERE audit_id = $1 AND linked_doc_id = $2 AND linked_doc_table = $3
        ORDER BY updated_at DESC LIMIT 1`,
      [auditId, docId, sourceTable],
    );
    const checklistItemId: string | null = point?.id || null;

    // One observation per checklist point. Without a point, skip only when this
    // document type already has its own generated observation; matching the type
    // anywhere in any observation text hid unrelated findings.
    const existing = await this.dataSource.query(
      checklistItemId
        ? `SELECT id FROM audit_observations WHERE audit_id = $1 AND checklist_item_id = $2 LIMIT 1`
        : `SELECT id FROM audit_observations WHERE audit_id = $1 AND left(observation, length($2)) = $2 LIMIT 1`,
      [auditId, checklistItemId || lead],
    );
    if (existing.length) return;

    // Map audit type → likely act reference for context
    const actMap: Record<string, string> = {
      CONTRACTOR: 'CLRA Act, 1970',
      FACTORY: 'Factories Act, 1948',
      SHOPS_ESTABLISHMENT: 'Shops & Establishments Act',
      LABOUR_EMPLOYMENT: 'Labour Laws',
      PAYROLL: 'PF Act / ESI Act',
      FSSAI: 'Food Safety and Standards Act, 2006',
      HR: 'Industrial Employment (Standing Orders) Act',
    };
    const actRef = actMap[audit.auditType] || 'Applicable Labour Laws';

    const seqRows: Array<{ max_seq: number | null }> =
      await this.dataSource.query(
        `SELECT COALESCE(MAX(sequence_number), 0)::int AS max_seq
           FROM audit_observations
          WHERE audit_id = $1`,
        [auditId],
      );
    const sequenceNumber = Number(seqRows?.[0]?.max_seq || 0) + 1;

    const obs = this.observationRepo.create({
      auditId,
      checklistItemId,
      sequenceNumber,
      observation: observationText,
      complianceRequirements: actRef,
      recommendation: `Ensure ${docLabel} is obtained, renewed, and maintained as required.`,
      risk: 'LOW',
      status: 'OPEN',
      recordedByUserId: auditorUserId,
    });
    await this.observationRepo.save(obs);
  }

  /**
   * Item #7: notify the contractor when an audit doc is marked NON_COMPLIED.
   * Best-effort; never throws.
   */
  private async notifyAuditRejection(
    audit: AuditEntity,
    docName: string,
    remarks: string | null | undefined,
    contractorUserId: string | null = audit.contractorUserId,
  ): Promise<void> {
    if (isTestAudit(audit) || isTestContractorDocument(null, docName)) return;
    try {
      if (!contractorUserId) return;
      const rows = await this.dataSource.query(
        `SELECT u.email AS email,
                b.branchname AS branch_name
           FROM users u
           LEFT JOIN client_branches b ON b.id = $2::uuid
          WHERE u.id = $1::uuid AND u.deleted_at IS NULL
          LIMIT 1`,
        [contractorUserId, audit.branchId || null],
      );
      const email = rows?.[0]?.email as string | undefined;
      if (!email) return;

      let auditorCc: string[] = [];
      if (audit.assignedAuditorId) {
        try {
          const aRows = await this.dataSource.query(
            `SELECT email FROM users WHERE id = $1::uuid AND deleted_at IS NULL LIMIT 1`,
            [audit.assignedAuditorId],
          );
          const aEmail = aRows?.[0]?.email as string | undefined;
          if (aEmail && aEmail.toLowerCase() !== email.toLowerCase()) {
            auditorCc = [aEmail];
          }
        } catch {
          Logger.warn(
            {
              event: 'AUDIT_DOCUMENT_FOLLOW_UP_FAILED',
              auditId: audit.id,
              operation: 'Auditor notification recipient lookup',
            },
            AuditDocumentReviewService.name,
          );
        }
      }

      const period = audit.periodCode || null;
      await this.rejectionMail.sendAuditRejection({
        to: email,
        cc: auditorCc.length ? auditorCc : undefined,
        docName,
        branchName: rows?.[0]?.branch_name ?? null,
        auditPeriod: period,
        nonCompliance: remarks ?? null,
        applicableLaw: null,
        impact: null,
        solution: remarks ?? null,
      });
    } catch {
      Logger.warn(
        {
          event: 'AUDIT_DOCUMENT_FOLLOW_UP_FAILED',
          auditId: audit.id,
          operation: 'Rejection notification',
        },
        AuditDocumentReviewService.name,
      );
    }
  }
}
