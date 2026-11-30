import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { ReqUser } from '../access/access-scope.service';
import { BranchComplianceService } from '../branch-compliance/branch-compliance.service';
import { UploadComplianceDocDto } from '../branch-compliance/dto/branch-compliance.dto';
import { ContractorDocumentsService } from '../contractor/contractor-documents.service';
import { ContractorRequiredDocumentsService } from '../contractor/contractor-required-documents.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { validateUploadedFile } from '../common/upload-validation';
import {
  AllowedBranch,
  AllowedItem,
  AUTO_SELECT_CONFIDENCE,
  ClassificationOptions,
  Frequency,
  SmartUploadMode,
} from './smart-upload-classifier';
import { SmartUploadClassifierService } from './smart-upload-classifier.service';
import {
  SmartUploadStagingService,
  StagedBatch,
  StagedFile,
} from './smart-upload-staging.service';
import {
  CommitSmartUploadDto,
  SmartUploadDecisionDto,
  StageSmartUploadDto,
} from './dto/smart-upload.dto';

/** Only types every target upload path accepts. */
export const SMART_UPLOAD_EXTS = new Set([
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.xls',
  '.xlsx',
]);
export const SMART_UPLOAD_MIMES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
];
const CONTRACTOR_MIMES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);
const CLASSIFY_CONCURRENCY = 4;
const FREQUENCIES = new Set(['MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY']);

export interface IncomingFile {
  originalname: string;
  mimetype: string;
  size: number;
  /** Disk-storage multer path. */
  path?: string;
  /** Memory-storage buffer (tests). */
  buffer?: Buffer;
}

export interface FilingResult {
  fileId: string;
  originalName: string;
  status: 'FILED' | 'REJECTED' | 'FAILED';
  documentId?: string;
  error?: string;
}

function humanize(code: string): string {
  return code
    .toLowerCase()
    .split('_')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');
}

function errorText(err: unknown): string {
  if (err instanceof HttpException) {
    const res = err.getResponse() as string | { message?: unknown };
    const msg = typeof res === 'string' ? res : res?.message;
    if (Array.isArray(msg)) return msg.join('; ');
    if (typeof msg === 'string') return msg;
    return err.message;
  }
  return 'Upload failed';
}

@Injectable()
export class SmartUploadService {
  private readonly logger = new Logger(SmartUploadService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly branchCompliance: BranchComplianceService,
    private readonly contractorDocs: ContractorDocumentsService,
    private readonly contractorRequired: ContractorRequiredDocumentsService,
    private readonly classifier: SmartUploadClassifierService,
    private readonly staging: SmartUploadStagingService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  modeFor(user: ReqUser): SmartUploadMode {
    const role = String(user?.roleCode || '').toUpperCase();
    if (role === 'CRM') return 'CRM';
    if (role === 'CONTRACTOR') return 'CONTRACTOR';
    if (role === 'CLIENT' || role === 'BRANCH' || role === 'BRANCH_DESK')
      return 'BRANCH';
    throw new ForbiddenException('Smart upload is not available for your role');
  }

  // ─── Allowed choices (the caller's own scope) ─────────────

  /**
   * The branches and checklist items this caller may file against. The AI
   * chooses only from these, and filing re-checks against a fresh copy.
   */
  async buildOptions(
    user: ReqUser,
    hint: { companyId?: string | null; branchId?: string | null } = {},
  ): Promise<{ opts: ClassificationOptions; clientId: string }> {
    const mode = this.modeFor(user);
    let clientId: string;
    let branches: Array<AllowedBranch & { stateCode?: string; type?: string }>;

    if (mode === 'CRM') {
      if (!hint.companyId)
        throw new BadRequestException('companyId is required');
      clientId = hint.companyId;
      const assigned = await this.dataSource.query(
        `SELECT 1 FROM client_assignments_current
          WHERE client_id = $1 AND assignment_type = 'CRM'
            AND assigned_to_user_id = $2 LIMIT 1`,
        [clientId, user.userId ?? user.id],
      );
      if (!assigned?.length)
        throw new ForbiddenException('You are not assigned to this client');
      const client = await this.dataSource.query(
        `SELECT crm_on_behalf_enabled FROM clients WHERE id = $1 LIMIT 1`,
        [clientId],
      );
      if (!client?.length || !client[0].crm_on_behalf_enabled)
        throw new ForbiddenException(
          'CRM on-behalf uploads are not enabled for this client',
        );
      branches = await this.dataSource.query(
        `SELECT b.id, b.branchname AS name, b.statecode AS "stateCode", b.branchtype AS type
           FROM client_branches b
          WHERE b.clientid = $1 AND b.isactive = TRUE AND b.isdeleted = FALSE
          ORDER BY b.branchname`,
        [clientId],
      );
    } else if (mode === 'BRANCH') {
      if (!user.clientId)
        throw new ForbiddenException('No company associated with user');
      if (hint.companyId && hint.companyId !== user.clientId)
        throw new ForbiddenException('Not your company');
      clientId = user.clientId;
      // Same predicate as assertClientRecord(): MASTER sees every active
      // branch, everyone else only their user_branches.
      branches = await this.dataSource.query(
        `SELECT b.id, b.branchname AS name, b.statecode AS "stateCode", b.branchtype AS type
           FROM client_branches b
          WHERE b.clientid = $1 AND b.isactive = TRUE AND b.isdeleted = FALSE
            AND ($2::boolean OR EXISTS (
                  SELECT 1 FROM user_branches ub
                   WHERE ub.branch_id = b.id AND ub.user_id = $3))
          ORDER BY b.branchname`,
        [clientId, user.userType === 'MASTER', user.id],
      );
    } else {
      if (!user.clientId)
        throw new ForbiddenException('Contractor is not linked to a client');
      clientId = user.clientId;
      branches = await this.dataSource.query(
        `SELECT DISTINCT b.id, b.branchname AS name
           FROM branch_contractor bc
           JOIN client_branches b ON b.id = bc.branch_id
          WHERE bc.contractor_user_id = $1 AND bc.client_id = $2
            AND b.isdeleted = FALSE
          ORDER BY b.branchname`,
        [user.id, clientId],
      );
    }

    if (hint.branchId) {
      branches = branches.filter((b) => b.id === hint.branchId);
      if (!branches.length)
        throw new ForbiddenException('Branch is outside your scope');
    }
    if (!branches.length)
      throw new ForbiddenException('No branches available for upload');

    const items =
      mode === 'CONTRACTOR'
        ? await this.contractorItems(user, clientId, branches)
        : await this.branchItems(branches);

    let contractor: ClassificationOptions['contractor'] = null;
    if (mode === 'CONTRACTOR') {
      const rows = await this.dataSource.query(
        `SELECT name FROM users WHERE id = $1 LIMIT 1`,
        [user.id],
      );
      contractor = { id: user.id, name: rows?.[0]?.name || user.email || '' };
    }

    return {
      clientId,
      opts: {
        mode,
        items,
        branches: branches.map((b) => ({ id: b.id, name: b.name })),
        contractor,
      },
    };
  }

  private async branchItems(
    branches: Array<AllowedBranch & { stateCode?: string; type?: string }>,
  ): Promise<AllowedItem[]> {
    // Branches with the same state + type share one applicable list.
    const groups = new Map<string, string[]>();
    for (const b of branches) {
      const key = `${String(b.stateCode || '').toUpperCase()}|${String(b.type || '').toUpperCase()}`;
      groups.set(key, [...(groups.get(key) ?? []), b.id]);
    }
    const byCode = new Map<string, AllowedItem>();
    for (const ids of groups.values()) {
      const masters =
        await this.branchCompliance.getApplicableItemsForBranch(ids[0]);
      for (const m of masters) {
        if (m.uploadRequired === false) continue;
        if (!FREQUENCIES.has(m.frequency)) continue;
        const existing = byCode.get(m.returnCode);
        if (existing) existing.branchIds.push(...ids);
        else
          byCode.set(m.returnCode, {
            code: m.returnCode,
            name: m.returnName,
            frequency: m.frequency as Frequency,
            lawArea: m.lawArea,
            branchIds: [...ids],
          });
      }
    }
    return [...byCode.values()];
  }

  private async contractorItems(
    user: ReqUser,
    clientId: string,
    branches: AllowedBranch[],
  ): Promise<AllowedItem[]> {
    const checklist = (await this.contractorRequired.getContractorChecklist(
      user.id,
      clientId,
    )) as { items?: Array<{ docType: string; branchId: string | null }> };
    const allowed = new Set(branches.map((b) => b.id));
    const byType = new Map<string, AllowedItem>();
    for (const entry of checklist.items ?? []) {
      const ids = entry.branchId
        ? allowed.has(entry.branchId)
          ? [entry.branchId]
          : []
        : [...allowed];
      if (!ids.length) continue;
      const existing = byType.get(entry.docType);
      if (existing) {
        for (const id of ids)
          if (!existing.branchIds.includes(id)) existing.branchIds.push(id);
      } else
        byType.set(entry.docType, {
          code: entry.docType,
          name: humanize(entry.docType),
          frequency: 'MONTHLY',
          branchIds: ids,
        });
    }
    return [...byType.values()];
  }

  // ─── Stage + classify ────────────────────────────────────

  async stage(
    user: ReqUser,
    files: IncomingFile[],
    dto: StageSmartUploadDto,
  ) {
    try {
      if (!files?.length)
        throw new BadRequestException('Add at least one file');
      const { opts, clientId } = await this.buildOptions(user, dto);

      this.staging.cleanupExpired();
      const batch = this.staging.createBatch({
        ownerUserId: user.id,
        mode: opts.mode,
        clientId,
      });

      for (const f of files) {
        const name = String(f.originalname || 'upload');
        try {
          if (!SMART_UPLOAD_MIMES.includes(f.mimetype))
            throw new BadRequestException(
              'Only PDF, PNG, JPEG and Excel files can be sorted',
            );
          validateUploadedFile(
            name,
            this.head(f),
            SMART_UPLOAD_EXTS,
            true,
          );
          this.staging.addFile(batch, {
            originalName: name,
            mimetype: f.mimetype,
            size: f.size,
            sourcePath: f.path,
            buffer: f.buffer,
          });
        } catch (err) {
          this.unlinkIncoming(f);
          this.staging.addInvalid(batch, name, errorText(err));
        }
      }

      const aiAvailable = await this.classifier.isAiAvailable();
      batch.aiUsed = aiAvailable;
      const toClassify = batch.files.filter((f) => f.status === 'STAGED');
      let next = 0;
      const worker = async () => {
        while (next < toClassify.length) {
          const file = toClassify[next++];
          file.suggestion = await this.classifier.classify(
            {
              fileName: file.originalName,
              mimetype: file.mimetype,
              buffer: this.staging.readFile(batch, file),
            },
            opts,
            { clientId, userId: user.userId ?? user.id },
            aiAvailable,
          );
        }
      };
      await Promise.all(
        Array.from({ length: CLASSIFY_CONCURRENCY }, () => worker()),
      );

      this.staging.save(batch);
      return this.view(batch, opts);
    } finally {
      // Anything multer wrote that was not moved into a batch.
      for (const f of files ?? []) this.unlinkIncoming(f);
    }
  }

  async getBatch(user: ReqUser, batchId: string) {
    const batch = this.staging.load(batchId, user.id);
    const { opts } = await this.buildOptions(user, {
      companyId: batch.mode === 'CRM' ? batch.clientId : undefined,
    });
    return this.view(batch, opts);
  }

  discardBatch(user: ReqUser, batchId: string) {
    const batch = this.staging.load(batchId, user.id);
    this.staging.deleteBatch(batch.id);
    return { discarded: true };
  }

  // ─── File confirmed rows through the normal upload paths ─

  async commit(user: ReqUser, batchId: string, dto: CommitSmartUploadDto) {
    const batch = this.staging.load(batchId, user.id);
    const mode = this.modeFor(user);
    if (mode !== batch.mode)
      throw new ForbiddenException('Batch belongs to a different portal');
    // Re-read scope now: access may have changed since staging.
    const { opts } = await this.buildOptions(user, {
      companyId: mode === 'CRM' ? batch.clientId : undefined,
    });

    const results: FilingResult[] = [];
    const seen = new Set<string>();
    for (const decision of dto.items) {
      const file = batch.files.find((f) => f.id === decision.fileId);
      if (!file || seen.has(decision.fileId)) {
        results.push({
          fileId: decision.fileId,
          originalName: file?.originalName ?? '',
          status: 'FAILED',
          error: 'File is not in this batch',
        });
        continue;
      }
      seen.add(file.id);
      if (file.status !== 'STAGED') {
        results.push({
          fileId: file.id,
          originalName: file.originalName,
          status: 'FAILED',
          error:
            file.status === 'FILED'
              ? 'Already filed'
              : 'File cannot be filed',
        });
        continue;
      }
      if (decision.action === 'REJECT') {
        this.staging.discardFile(batch, file);
        file.status = 'REJECTED';
        results.push({
          fileId: file.id,
          originalName: file.originalName,
          status: 'REJECTED',
        });
        continue;
      }
      try {
        const documentId = await this.fileOne(user, batch, file, decision, opts);
        this.staging.discardFile(batch, file);
        file.status = 'FILED';
        file.documentId = documentId;
        file.error = null;
        results.push({
          fileId: file.id,
          originalName: file.originalName,
          status: 'FILED',
          documentId,
        });
      } catch (err) {
        file.error = errorText(err);
        results.push({
          fileId: file.id,
          originalName: file.originalName,
          status: 'FAILED',
          error: file.error,
        });
      }
    }

    if (batch.files.some((f) => f.status === 'STAGED')) {
      this.staging.save(batch);
    } else {
      this.staging.deleteBatch(batch.id);
    }
    return {
      batchId: batch.id,
      filed: results.filter((r) => r.status === 'FILED').length,
      rejected: results.filter((r) => r.status === 'REJECTED').length,
      failed: results.filter((r) => r.status === 'FAILED').length,
      results,
    };
  }

  /**
   * Validate one confirmed row against the caller's allowed lists, then hand
   * it to the existing upload path (validation, versioning, locks, review
   * status, notifications all run there). Returns the document id.
   */
  private async fileOne(
    user: ReqUser,
    batch: StagedBatch,
    file: StagedFile,
    d: SmartUploadDecisionDto,
    opts: ClassificationOptions,
  ): Promise<string> {
    const item = opts.items.find((i) => i.code === d.itemCode);
    if (!item)
      throw new BadRequestException('Choose a document type from your list');
    const branch = opts.branches.find((b) => b.id === d.branchId);
    if (!branch) throw new ForbiddenException('Branch is outside your scope');
    if (!item.branchIds.includes(branch.id))
      throw new BadRequestException(
        `${item.name} does not apply to ${branch.name}`,
      );
    if (!d.periodYear) throw new BadRequestException('Choose the year');

    const buffer = this.staging.readFile(batch, file);
    let saved: { id: string };

    if (batch.mode === 'CONTRACTOR') {
      if (!d.periodMonth) throw new BadRequestException('Choose the month');
      if (!CONTRACTOR_MIMES.has(file.mimetype))
        throw new BadRequestException(
          'Contractor documents must be PDF, PNG, JPEG or XLSX',
        );
      const month = `${d.periodYear}-${String(d.periodMonth).padStart(2, '0')}`;
      saved = await this.fileContractorDoc(user, file, buffer, {
        branchId: branch.id,
        docType: item.code,
        title: d.title?.trim() || `${item.name} ${month}`,
        month,
      });
    } else {
      const upload: UploadComplianceDocDto = {
        branchId: branch.id,
        returnCode: item.code,
        frequency: item.frequency,
        periodYear: d.periodYear,
        remarks: d.remarks?.trim() || undefined,
      };
      if (item.frequency === 'MONTHLY') upload.periodMonth = d.periodMonth;
      if (item.frequency === 'QUARTERLY') upload.periodQuarter = d.periodQuarter;
      if (item.frequency === 'HALF_YEARLY') upload.periodHalf = d.periodHalf;
      const payload = {
        originalname: file.originalName,
        buffer,
        mimetype: file.mimetype,
      };
      saved =
        batch.mode === 'CRM'
          ? await this.branchCompliance.crmUploadOnBehalf(
              user,
              { ...upload, companyId: batch.clientId! },
              payload,
            )
          : await this.branchCompliance.uploadDocument(user, upload, payload);
    }

    // CRM on-behalf already writes its own DOCUMENT_UPLOADED entry.
    if (batch.mode !== 'CRM') {
      const s = file.suggestion;
      this.auditLogs
        .log({
          entityType: 'DOCUMENT',
          entityId: saved.id,
          action: 'DOCUMENT_UPLOADED',
          performedBy: user.userId ?? user.id,
          performedRole: user.roleCode,
          afterJson: {
            fileName: file.originalName,
            itemCode: item.code,
            branchId: branch.id,
            periodYear: d.periodYear,
            periodMonth: d.periodMonth ?? null,
            periodQuarter: d.periodQuarter ?? null,
            periodHalf: d.periodHalf ?? null,
          },
          meta: {
            source: 'SMART_UPLOAD',
            batchId: batch.id,
            suggestionSource: s?.source ?? null,
            suggestedItemCode: s?.itemCode ?? null,
            suggestedConfidence: s?.confidence ?? null,
            changedFromSuggestion:
              !!s &&
              (s.itemCode !== item.code ||
                s.branchId !== branch.id ||
                s.periodYear !== d.periodYear),
          },
        })
        .catch(() => {});
    }
    return saved.id;
  }

  private async fileContractorDoc(
    user: ReqUser,
    file: StagedFile,
    buffer: Buffer,
    dto: { branchId: string; docType: string; title: string; month: string },
  ): Promise<{ id: string }> {
    // contractorUpload() expects a multer disk file in the usual folder.
    const dir = path.join(process.cwd(), 'uploads', 'contractor-documents');
    fs.mkdirSync(dir, { recursive: true });
    const ext = path.extname(file.diskName || file.originalName).toLowerCase();
    const diskPath = path.join(dir, `${randomUUID()}${ext}`);
    fs.writeFileSync(diskPath, buffer);
    try {
      return await this.contractorDocs.contractorUpload(user, dto, {
        originalname: file.originalName,
        mimetype: file.mimetype,
        size: buffer.length,
        path: diskPath,
      } as Express.Multer.File);
    } catch (err) {
      try {
        fs.unlinkSync(diskPath);
      } catch {
        /* ignore */
      }
      throw err;
    }
  }

  // ─── Helpers ─────────────────────────────────────────────

  private head(f: IncomingFile): Buffer | undefined {
    if (f.buffer) return f.buffer.subarray(0, 16);
    if (!f.path) return undefined;
    let fd = -1;
    try {
      fd = fs.openSync(f.path, 'r');
      const buf = Buffer.alloc(16);
      const n = fs.readSync(fd, buf, 0, 16, 0);
      return buf.subarray(0, n);
    } catch {
      return undefined;
    } finally {
      if (fd >= 0) fs.closeSync(fd);
    }
  }

  /** Only ever deletes inside the staging "incoming" folder. */
  private unlinkIncoming(f: IncomingFile) {
    if (!f.path) return;
    const resolved = path.resolve(f.path);
    const root = path.resolve(this.staging.incomingDir);
    if (!resolved.startsWith(root + path.sep)) return;
    try {
      if (fs.existsSync(resolved)) fs.unlinkSync(resolved);
    } catch {
      /* ignore */
    }
  }

  private view(batch: StagedBatch, opts: ClassificationOptions) {
    return {
      batchId: batch.id,
      expiresAt: batch.expiresAt,
      mode: batch.mode,
      companyId: batch.clientId,
      aiAvailable: batch.aiUsed,
      autoSelectThreshold: AUTO_SELECT_CONFIDENCE,
      files: batch.files.map((f) => ({
        id: f.id,
        originalName: f.originalName,
        mimetype: f.mimetype,
        size: f.size,
        status: f.status,
        error: f.error ?? null,
        documentId: f.documentId ?? null,
        suggestion: f.suggestion ?? null,
      })),
      options: opts,
    };
  }
}
