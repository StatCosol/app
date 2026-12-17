import { AuditType } from '../common/enums';
import { operationalDate } from '../common/operational-date';
import { assertContractorAuditScope } from '../audits/contractor-audit-scope';
import { carriedForwardDocumentSql } from '../audits/carried-forward-document';
import {
  actualContractorDocumentSql,
  isTestAudit,
  isTestContractorDocument,
} from '../common/actual-records';
import { PayrollDocumentReconciliationService } from '../payroll-reconciliation/payroll-document-reconciliation.service';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { AiDocumentCheckService } from '../ai/ai-document-check.service';
import { isUUID } from 'class-validator';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ContractorDocumentEntity } from './entities/contractor-document.entity';
import { BranchContractorEntity } from '../branches/entities/branch-contractor.entity';
import { AuditEntity } from '../audits/entities/audit.entity';
import { AuditObservationEntity } from '../audits/entities/audit-observation.entity';
import { AiRiskCacheInvalidatorService } from '../ai/ai-risk-cache-invalidator.service';
import { ReqUser } from '../access/access-scope.service';
import * as path from 'path';

/** Stages at which an audit no longer takes documents from the contractor. */
const AUDIT_UPLOAD_CLOSED = ['SUBMITTED', 'COMPLETED', 'CLOSED', 'CANCELLED'];

/** The upload body is plain-typed, so ids and lengths are checked here, not by the database. */
function assertIds(values: Record<string, unknown>) {
  for (const [name, value] of Object.entries(values))
    if (value && !isUUID(value))
      throw new BadRequestException(`${name} is not valid`);
}

function requiredText(value: unknown, name: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new BadRequestException(`${name} is required`);
  if (text.length > 200)
    throw new BadRequestException(`${name} can have at most 200 characters`);
  return text;
}

export type ContractorDocumentCreateDto = {
  clientId?: string; // optional: will default to logged-in user's clientId
  branchId: string;
  docType: string;
  title: string;
  month?: string | null; // YYYY-MM — which month this document belongs to
  auditId?: string | null;
  observationId?: string | null;
};

export type ContractorDocumentReviewDto = {
  status: 'APPROVED' | 'REJECTED';
  reviewNotes?: string | null;
  expiryDate?: string | null;
};

export type ContractorDocumentReuploadDto = {
  title?: string;
  correctionNotes?: string;
  expectedFilePath?: string;
  expectedStatus?: string;
  expectedReviewedAt?: string | null;
};

@Injectable()
export class ContractorDocumentsService {
  private readonly logger = new Logger(ContractorDocumentsService.name);

  constructor(
    @InjectRepository(ContractorDocumentEntity)
    private readonly repo: Repository<ContractorDocumentEntity>,
    @InjectRepository(BranchContractorEntity)
    private readonly branchContractorRepo: Repository<BranchContractorEntity>,
    @InjectRepository(AuditEntity)
    private readonly auditRepo: Repository<AuditEntity>,
    @InjectRepository(AuditObservationEntity)
    private readonly observationRepo: Repository<AuditObservationEntity>,
    private readonly riskCache: AiRiskCacheInvalidatorService,
    private readonly reconciliation?: PayrollDocumentReconciliationService,
    @Optional() private readonly aiDocCheck?: AiDocumentCheckService,
  ) {}

  /**
   * AI reads the saved file in the background for the reviewer. It never
   * blocks or fails the upload, and never changes the document.
   */
  private queueAiCheck(documentId: string, userId: string) {
    this.aiDocCheck
      ?.checkAfterUpload('CONTRACTOR', documentId, userId)
      .catch((e) =>
        this.logger.warn(`AI document check skipped: ${e?.message}`),
      );
  }

  /**
   * Read a file BEFORE it is uploaded so the contractor sees what AI found
   * and can choose to upload anyway. Same branch-mapping rule as upload.
   */
  async precheckUpload(
    user: ReqUser,
    dto: { branchId: string; docType: string; title?: string; month?: string },
    file: Express.Multer.File,
  ) {
    if (!user?.id || !user?.clientId)
      throw new BadRequestException('Contractor is not linked to a client');
    if (!file?.buffer) throw new BadRequestException('file is required');
    const link = await this.branchContractorRepo.findOne({
      where: {
        clientId: user.clientId,
        branchId: dto.branchId,
        contractorUserId: user.id,
      },
    });
    if (!link)
      throw new BadRequestException('Contractor is not mapped to this branch');
    if (!this.aiDocCheck) return { aiAvailable: false, result: 'PENDING' };
    return this.aiDocCheck.precheckUpload({
      source: 'CONTRACTOR',
      buffer: file.buffer,
      createdBy: user.id,
      clientId: user.clientId,
      branchId: dto.branchId,
      contractorUserId: user.id,
      docType: dto.docType,
      title: dto.title ?? null,
      periodMonth: dto.month ?? null,
    });
  }

  private toUploadsRelativePath(filePath: string): string {
    const uploadsRoot = path.resolve(process.cwd(), 'uploads');
    const resolved = path.resolve(filePath);
    const relative = path.relative(uploadsRoot, resolved);
    if (!relative.startsWith('..') && !path.isAbsolute(relative)) {
      return relative.replace(/\\/g, '/');
    }
    return filePath.replace(/^\/?uploads[\\/]/i, '').replace(/\\/g, '/');
  }

  /**
   * Validate that an audit (and optional observation) the contractor is
   * attaching a document to actually belongs to the contractor's client +
   * the requested branch (and, when the audit is contractor-scoped, to
   * the same contractor). Prevents UUID-guessing cross-tenant attaches
   * that would otherwise surface in another auditor's review list.
   */
  private async assertAuditScope(params: {
    auditId: string | null | undefined;
    observationId: string | null | undefined;
    clientId: string;
    branchId: string;
    contractorUserId: string;
  }): Promise<AuditEntity | null> {
    const { auditId, observationId, clientId, branchId, contractorUserId } =
      params;
    if (!auditId) {
      if (observationId) {
        throw new BadRequestException(
          'observationId requires a matching auditId',
        );
      }
      return null;
    }
    const audit = await this.auditRepo.findOne({
      where: { id: auditId },
      select: [
        'id',
        'clientId',
        'branchId',
        'contractorUserId',
        'auditType',
        'notes',
        'auditCode',
        'status',
      ],
    });
    if (!audit) throw new BadRequestException('Audit not found');
    if (audit.clientId !== clientId) {
      throw new BadRequestException('Audit does not belong to this client');
    }
    assertContractorAuditScope(
      audit.auditType,
      audit.branchId,
      audit.contractorUserId,
    );
    if (audit.branchId && audit.branchId !== branchId) {
      throw new BadRequestException('Audit does not belong to this branch');
    }
    if (audit.contractorUserId && audit.contractorUserId !== contractorUserId) {
      throw new BadRequestException('Audit is not assigned to this contractor');
    }
    if (AUDIT_UPLOAD_CLOSED.includes(audit.status))
      throw new BadRequestException(
        audit.status === 'CANCELLED'
          ? 'This audit was cancelled. It does not need any more documents.'
          : 'This audit has been submitted. Answer any correction request instead of uploading a new document.',
      );
    if (observationId) {
      const obs = await this.observationRepo.findOne({
        where: { id: observationId },
        select: ['id', 'auditId'],
      });
      if (!obs) throw new BadRequestException('Observation not found');
      if (obs.auditId !== auditId) {
        throw new BadRequestException(
          'Observation does not belong to this audit',
        );
      }
    }
    return audit;
  }

  /**
   * Throws if the audit has an active upload lock window today.
   *
   * @param auditId       Audit the document is tied to (null = no lock check).
   * @param opts.allowRejectedReupload
   *                      If true, the lock is bypassed (item #10:
   *                      contractors may always re-upload a previously
   *                      REJECTED document, even while the audit window
   *                      is locked, so that auditor-flagged corrections
   *                      can be addressed without unlocking everything).
   */
  private async assertUploadNotLocked(
    auditId: string | null | undefined,
    opts?: { allowRejectedReupload?: boolean },
  ): Promise<void> {
    if (!auditId) return;
    if (opts?.allowRejectedReupload) return;
    const audit = await this.auditRepo.findOne({
      where: { id: auditId },
      select: ['id', 'uploadLockFrom', 'uploadLockUntil'],
    });
    if (!audit) return; // unknown audit — let the upload proceed
    const { uploadLockFrom, uploadLockUntil } = audit;
    if (!uploadLockFrom || !uploadLockUntil) return;
    const today = operationalDate();
    if (today >= uploadLockFrom && today <= uploadLockUntil) {
      throw new BadRequestException(
        `Document uploads are locked by the auditor until ${uploadLockUntil}. Please wait for the lock period to end before uploading.`,
      );
    }
  }

  async contractorUpload(
    user: ReqUser,
    dto: ContractorDocumentCreateDto,
    file: Express.Multer.File,
  ) {
    if (!user?.id) throw new BadRequestException('Invalid user');
    if (!user?.clientId) {
      throw new BadRequestException('Contractor is not linked to a client');
    }
    if (!dto?.branchId) throw new BadRequestException('branchId is required');
    const docType = requiredText(dto?.docType, 'docType');
    const title = requiredText(dto?.title, 'title');
    if (!file) throw new BadRequestException('file is required');
    assertIds({
      branchId: dto.branchId,
      auditId: dto.auditId,
      observationId: dto.observationId,
    });

    const clientId = dto.clientId ?? user.clientId;
    if (clientId !== user.clientId) {
      throw new BadRequestException('Invalid clientId');
    }

    // Ensure contractor is mapped to the branch (branch_contractor is single source of truth)
    const link = await this.branchContractorRepo.findOne({
      where: {
        clientId,
        branchId: dto.branchId,
        contractorUserId: user.id,
      },
    });
    if (!link) {
      throw new BadRequestException('Contractor is not mapped to this branch');
    }

    // Validate audit/observation scope before any further side-effects.
    const audit = await this.assertAuditScope({
      auditId: dto.auditId ?? null,
      observationId: dto.observationId ?? null,
      clientId,
      branchId: dto.branchId,
      contractorUserId: user.id,
    });

    // Check upload lock window for this audit (if provided)
    await this.assertUploadNotLocked(dto.auditId);

    // Resolve doc_month: use provided month or fall back to current YYYY-MM
    let docMonth: string | null = null;
    if (dto.month?.trim()) {
      const m = dto.month.trim();
      if (/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) {
        docMonth = m;
      }
    }
    if (!docMonth) {
      const now = new Date();
      docMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    }

    const row = this.repo.create({
      contractorUserId: user.id,
      clientId,
      branchId: dto.branchId,
      docType,
      title:
        audit &&
        isTestAudit(audit) &&
        !isTestContractorDocument(file.originalname, title)
          ? `TEST ONLY ${title}`
          : title,
      auditId: dto.auditId ?? null,
      observationId: dto.observationId ?? null,
      docMonth,
      fileName: file.originalname,
      filePath: this.toUploadsRelativePath(file.path),
      fileType: file.mimetype ?? null,
      fileSize: file.size != null ? String(file.size) : null,
      uploadedByUserId: user.id,
      status: 'PENDING_REVIEW',
    });

    const saved = await this.repo.save(row);
    await this.reconciliation
      ?.check(saved.id)
      .catch(() =>
        this.logger.warn('Document payroll comparison needs a retry'),
      );
    this.riskCache
      .invalidateBranch(saved.branchId)
      .catch((e) =>
        this.logger.warn('riskCache invalidation failed', e?.message),
      );
    this.queueAiCheck(saved.id, user.id);
    return {
      id: saved.id,
      contractorUserId: saved.contractorUserId,
      clientId: saved.clientId,
      branchId: saved.branchId,
      docType: saved.docType,
      title: saved.title,
      auditId: saved.auditId,
      observationId: saved.observationId,
      fileName: saved.fileName,
      filePath: saved.filePath,
      fileType: saved.fileType,
      fileSize: saved.fileSize,
      uploadedByUserId: saved.uploadedByUserId,
      createdAt: saved.createdAt,
    };
  }

  async contractorList(user: ReqUser, q: Record<string, string>) {
    if (!user?.id) throw new BadRequestException('Invalid user');
    if (!user?.clientId) {
      throw new BadRequestException('Contractor is not linked to a client');
    }

    assertIds({
      branchId: q?.branchId,
      auditId: q?.auditId,
      observationId: q?.observationId,
    });

    const qb = this.repo
      .createQueryBuilder('d')
      .where('d.contractor_user_id = :contractorId', { contractorId: user.id })
      .andWhere('d.client_id = :clientId', { clientId: user.clientId });

    if (q?.month) {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(q.month))
        throw new BadRequestException('Invalid month');
      qb.andWhere(
        "COALESCE(NULLIF(d.doc_month,''),to_char(d.created_at AT TIME ZONE 'UTC','YYYY-MM')) = :month",
        { month: q.month },
      );
    }
    if (q?.branchId)
      qb.andWhere('d.branch_id = :branchId', { branchId: q.branchId });
    if (q?.branchIds && Array.isArray(q.branchIds) && q.branchIds.length)
      qb.andWhere('d.branch_id IN (:...branchIds)', { branchIds: q.branchIds });
    if (q?.auditId) {
      const audit = await this.auditRepo.findOne({
        where: {
          id: q.auditId,
          clientId: user.clientId,
          contractorUserId: user.id,
        },
      });
      const period = /^(\d{4})-(0?[1-9]|1[0-2])$/.exec(audit?.periodCode || '');
      if (
        audit &&
        audit.auditType === AuditType.CONTRACTOR &&
        audit.branchId &&
        period &&
        !isTestAudit(audit)
      ) {
        qb.andWhere(
          `(d.audit_id = :auditId OR (d.audit_id IS NULL AND d.observation_id IS NULL AND d.branch_id = :deployment AND d.doc_month = :auditMonth AND ${actualContractorDocumentSql('d')}))`,
          {
            auditId: q.auditId,
            deployment: audit.branchId,
            auditMonth: period[1] + '-' + period[2].padStart(2, '0'),
          },
        );
      } else qb.andWhere('d.audit_id = :auditId', { auditId: q.auditId });
    }
    if (q?.observationId)
      qb.andWhere('d.observation_id = :observationId', {
        observationId: q.observationId,
      });
    if (q?.docType)
      qb.andWhere('d.doc_type = :docType', { docType: q.docType });

    qb.orderBy('d.created_at', 'DESC');

    const rows = await qb.getMany();
    // Inside one audit, say which files came from an earlier audit.
    const carried = new Set<string>(
      q?.auditId && rows.length
        ? (
            await this.repo.query(
              `SELECT d.id FROM contractor_documents d WHERE d.id = ANY($1::uuid[]) AND ${carriedForwardDocumentSql('d')}`,
              [rows.map((r) => r.id)],
            )
          ).map((r: { id: string }) => r.id)
        : [],
    );
    return rows.map((r) => ({
      id: r.id,
      contractorUserId: r.contractorUserId,
      clientId: r.clientId,
      branchId: r.branchId,
      docType: r.docType,
      title: r.title,
      auditId: r.auditId,
      observationId: r.observationId,
      fileName: r.fileName,
      filePath: r.filePath,
      fileType: r.fileType,
      fileSize: r.fileSize,
      uploadedByUserId: r.uploadedByUserId,
      status: r.status,
      expiryDate: r.expiryDate,
      reviewedAt: r.reviewedAt,
      reviewedByUserId: r.reviewedByUserId,
      reviewNotes: r.reviewNotes,
      docMonth: r.docMonth,
      carriedForward: carried.has(r.id),
      createdAt: r.createdAt,
    }));
  }

  /** CRM/Admin listing: can list any contractor's documents within a client. */
  async listByClient(_user: ReqUser, q: Record<string, string>) {
    if (!q?.clientId) throw new BadRequestException('clientId is required');

    const qb = this.repo
      .createQueryBuilder('d')
      .where('d.client_id = :clientId', { clientId: q.clientId });

    if (q?.contractorId)
      qb.andWhere('d.contractor_user_id = :contractorId', {
        contractorId: q.contractorId,
      });
    if (q?.month) {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(q.month))
        throw new BadRequestException('Invalid month');
      qb.andWhere(
        "COALESCE(NULLIF(d.doc_month,''),to_char(d.created_at AT TIME ZONE 'UTC','YYYY-MM')) = :month",
        { month: q.month },
      );
    }
    if (q?.branchId)
      qb.andWhere('d.branch_id = :branchId', { branchId: q.branchId });
    if (q?.branchIds && Array.isArray(q.branchIds) && q.branchIds.length)
      qb.andWhere('d.branch_id IN (:...branchIds)', { branchIds: q.branchIds });
    if (q?.auditId)
      qb.andWhere('d.audit_id = :auditId', { auditId: q.auditId });
    if (q?.observationId)
      qb.andWhere('d.observation_id = :observationId', {
        observationId: q.observationId,
      });
    if (q?.docType)
      qb.andWhere('d.doc_type = :docType', { docType: q.docType });

    qb.orderBy('d.created_at', 'DESC');
    const rows = await qb.getMany();
    return rows.map((r) => ({
      id: r.id,
      contractorUserId: r.contractorUserId,
      clientId: r.clientId,
      branchId: r.branchId,
      docType: r.docType,
      title: r.title,
      auditId: r.auditId,
      observationId: r.observationId,
      fileName: r.fileName,
      filePath: r.filePath,
      fileType: r.fileType,
      fileSize: r.fileSize,
      status: r.status,
      expiryDate: r.expiryDate,
      reviewedAt: r.reviewedAt,
      reviewedByUserId: r.reviewedByUserId,
      reviewNotes: r.reviewNotes,
      uploadedByUserId: r.uploadedByUserId,
      createdAt: r.createdAt,
    }));
  }

  async reviewDocument(
    user: ReqUser,
    id: string,
    dto: ContractorDocumentReviewDto,
  ) {
    if (!id) throw new BadRequestException('id is required');
    if (!dto?.status) throw new BadRequestException('status is required');

    const doc = await this.repo.findOne({ where: { id } });
    if (!doc) throw new BadRequestException('Document not found');

    if (!['APPROVED', 'REJECTED'].includes(dto.status)) {
      throw new BadRequestException('Invalid status');
    }

    doc.status = dto.status;
    doc.reviewNotes = dto.reviewNotes ?? null;
    doc.expiryDate = dto.expiryDate ?? null;
    doc.reviewedByUserId = user?.id ?? null;
    doc.reviewedAt = new Date();

    const saved = await this.repo.save(doc);
    this.riskCache
      .invalidateBranch(saved.branchId)
      .catch((e) =>
        this.logger.warn('riskCache invalidation failed', e?.message),
      );
    return {
      id: saved.id,
      status: saved.status,
      reviewNotes: saved.reviewNotes,
      expiryDate: saved.expiryDate,
      reviewedAt: saved.reviewedAt,
      reviewedByUserId: saved.reviewedByUserId,
    };
  }

  async contractorReupload(
    user: ReqUser,
    id: string,
    dto: ContractorDocumentReuploadDto,
    file: Express.Multer.File,
  ) {
    if (!user?.id || !user?.clientId)
      throw new BadRequestException('Contractor is not linked to a client');
    if (!id || !file)
      throw new BadRequestException('Document and corrected file are required');
    const saved = await this.repo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(ContractorDocumentEntity);
      const doc = await repo.findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (
        !doc ||
        doc.contractorUserId !== user.id ||
        doc.clientId !== user.clientId
      )
        throw new BadRequestException('Document not found or not authorized');
      const link = await manager.getRepository(BranchContractorEntity).findOne({
        where: {
          clientId: doc.clientId,
          branchId: doc.branchId,
          contractorUserId: user.id,
        },
      });
      if (!link)
        throw new BadRequestException(
          'Contractor is not mapped to this branch',
        );
      const financial =
        /BANK|PAYMENT_PROOF|CONTRACTOR_BILL|INVOICE|CREDIT_NOTE|DEBIT_NOTE/i.test(
          String(doc.docType).replace(/[^a-z0-9]+/gi, '_'),
        );
      const monthlyStatutory = [
        'WAGE_REGISTER',
        'MUSTER_ROLL',
        'OT_REGISTER',
        'PF_CHALLAN',
        'ESI_CHALLAN',
        'PT_CHALLAN',
      ].includes(String(doc.docType).toUpperCase());
      // New correction clients bind the file they reviewed. Standard monthly
      // documents always require that binding, just like financial evidence.
      const protectedCorrection =
        financial ||
        monthlyStatutory ||
        dto?.expectedFilePath !== undefined ||
        dto?.expectedStatus !== undefined ||
        dto?.expectedReviewedAt !== undefined;
      const correctionNotes =
        typeof dto?.correctionNotes === 'string'
          ? dto.correctionNotes.trim()
          : '';
      if (
        isTestContractorDocument(doc.fileName, doc.title) !==
        isTestContractorDocument(file.originalname, dto.title ?? doc.title)
      )
        throw new BadRequestException(
          'Keep test evidence separate: retain the TEST filename prefix for test corrections',
        );
      if (protectedCorrection) {
        if (
          !dto?.expectedFilePath ||
          !dto.expectedStatus ||
          !Object.prototype.hasOwnProperty.call(dto, 'expectedReviewedAt')
        )
          throw new BadRequestException(
            'Reload the rejected evidence before resubmitting',
          );
        const expected =
          dto.expectedReviewedAt == null || dto.expectedReviewedAt === ''
            ? null
            : Date.parse(dto.expectedReviewedAt);
        const actual =
          doc.reviewedAt == null ? null : new Date(doc.reviewedAt).getTime();
        if (expected !== null && !Number.isFinite(expected))
          throw new BadRequestException('Invalid review timestamp');
        if (
          doc.filePath !== dto.expectedFilePath ||
          doc.status !== dto.expectedStatus ||
          expected !== actual
        )
          throw new ConflictException(
            'This evidence changed. Reload and select the current rejected file.',
          );
        if (doc.status !== 'REJECTED')
          throw new ConflictException(
            'Only rejected documents can be corrected and resubmitted. Ask CRM to return it first.',
          );
        if (correctionNotes.length < 10 || correctionNotes.length > 2000)
          throw new BadRequestException(
            'Describe the correction in 10 to 2000 characters',
          );
      }
      await this.assertUploadNotLocked(doc.auditId, {
        allowRejectedReupload: doc.status === 'REJECTED',
      });
      const previous = {
        filePath: doc.filePath,
        fileName: doc.fileName,
        status: doc.status,
        reviewNotes: doc.reviewNotes,
        reviewedAt: doc.reviewedAt,
        reviewedByUserId: doc.reviewedByUserId,
      };
      doc.fileName = file.originalname;
      doc.filePath = this.toUploadsRelativePath(file.path);
      doc.fileType = file.mimetype ?? null;
      doc.fileSize = file.size != null ? String(file.size) : null;
      doc.title = dto?.title ?? doc.title;
      doc.status = 'PENDING_REVIEW';
      doc.reviewedAt = null;
      doc.reviewedByUserId = null;
      doc.reviewNotes = null;
      doc.expiryDate = null;
      const updated = await repo.save(doc);
      // Carry-forward relies on a replacement marker even for optional, non-monthly uploads.
      await manager.query(
        `INSERT INTO audit_logs(entity_type,entity_id,action,performed_by,snapshot) VALUES('CONTRACTOR_DOCUMENT',$1,'EVIDENCE_RESUBMITTED',$2,$3::jsonb)`,
        [
          id,
          user.id,
          JSON.stringify({
            previous,
            filePath: updated.filePath,
            fileName: updated.fileName,
            status: updated.status,
            correctionNotes,
            period: updated.docMonth,
            submittedAt: new Date().toISOString(),
          }),
        ],
      );
      return updated;
    });
    await this.reconciliation
      ?.check(saved.id)
      .catch(() =>
        this.logger.warn('Document payroll comparison needs a retry'),
      );
    this.riskCache
      .invalidateBranch(saved.branchId)
      .catch((e) =>
        this.logger.warn('riskCache invalidation failed', e?.message),
      );
    this.queueAiCheck(saved.id, user.id);
    return {
      id: saved.id,
      contractorUserId: saved.contractorUserId,
      clientId: saved.clientId,
      branchId: saved.branchId,
      docType: saved.docType,
      title: saved.title,
      status: saved.status,
      fileName: saved.fileName,
      filePath: saved.filePath,
      fileType: saved.fileType,
      fileSize: saved.fileSize,
      createdAt: saved.createdAt,
    };
  }
}
