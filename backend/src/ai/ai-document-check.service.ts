import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, IsNull, MoreThan } from 'typeorm';
import { createHash } from 'crypto';
import { promises as fsp } from 'fs';
import {
  AiDocumentCheckEntity,
  DocCheckResult,
  DocCheckSource,
} from './entities/ai-document-check.entity';
import { AiRequestLogService } from './ai-request-log.service';
import { AiCoreService } from './ai-core.service';
import { AiFailureKind } from './ai-failure';
import { resolveStoredUploadPath } from '../common/stored-upload-path';
import {
  CheckIssue,
  EXTRACTION_SYSTEM_PROMPT,
  ExpectedDocument,
  ExtractedDocumentFields,
  buildExtractionPrompt,
  compareExtraction,
  normaliseDate,
  parseExtraction,
  resultFor,
  todayIso,
} from './document-reading/document-extraction';
import {
  ContentReaders,
  DocumentContent,
  ExtractionMode,
  defaultReaders,
  readDocumentContent,
} from './document-reading/document-content';

/** A contractor or branch document, joined with the names it should carry. */
export interface DocumentRecord {
  id: string;
  source: DocCheckSource;
  clientId: string | null;
  branchId: string | null;
  contractorUserId: string | null;
  docType: string;
  title: string | null;
  fileName: string | null;
  filePath: string | null;
  expiryDate: string | null;
  periodMonth: string | null;
  clientName: string | null;
  branchName: string | null;
  contractorName: string | null;
}

interface SuggestedFix {
  action: string;
  description: string;
}

export interface DocumentCheckOutput {
  checkId: string | null;
  aiRequestId: string | null;
  source: DocCheckSource;
  documentId: string | null;
  documentName: string;
  documentType: string;
  result: DocCheckResult;
  issues: CheckIssue[];
  suggestedFixes: SuggestedFix[];
  /** One-line summary of what the AI read, when it read the file. */
  aiAnalysis?: string;
  /** false: AI is off/unconfigured; only rule checks ran (or nothing, for a pre-check). */
  aiAvailable: boolean;
  /** true when the file's content actually reached the model. */
  contentRead: boolean;
  extractionMode: ExtractionMode;
  extracted: ExtractedDocumentFields | null;
  notReadReason?: string;
}

/** A pre-upload check is attached to the saved document within this window. */
const PRECHECK_REUSE_MS = 2 * 60 * 60 * 1000;
const EXTRACTION_MAX_TOKENS = 900;

/**
 * AI document check: reads the uploaded file (text, OCR or image), asks the
 * model what the document is, and compares that with the record.
 *
 * It only SUGGESTS. It never changes a document's status or fields; a
 * reviewer acts on it. With AI off or unconfigured it falls back to the
 * rule checks (explicit checks) or does nothing (upload-time checks).
 */
@Injectable()
export class AiDocumentCheckService {
  private readonly logger = new Logger(AiDocumentCheckService.name);
  /** Swappable in tests; production reads PDFs/OCR/images for real. */
  readers: ContentReaders = defaultReaders;

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(AiDocumentCheckEntity)
    private readonly docCheckRepo: Repository<AiDocumentCheckEntity>,
    private readonly requestLog: AiRequestLogService,
    private readonly aiCore: AiCoreService,
  ) {}

  // ─── Public entry points ────────────────────────────────────────────

  /** Explicit check (reviewer "Run AI check"). Always returns a result. */
  async checkDocument(
    documentId: string,
    createdBy?: string,
    source: DocCheckSource = 'CONTRACTOR',
  ): Promise<DocumentCheckOutput> {
    const doc = await this.loadRecord(source, documentId);
    if (!doc) throw new NotFoundException(`Document ${documentId} not found`);
    const buffer = await this.readStoredFile(doc.filePath);
    return this.runAndSave(doc, buffer, createdBy ?? null);
  }

  /**
   * Called right after an upload is saved. Re-uses the uploader's pre-check
   * of the same file (no second AI call) or runs a fresh check. Does nothing
   * when AI is not available, so uploads behave exactly as before.
   */
  async checkAfterUpload(
    source: DocCheckSource,
    documentId: string,
    userId: string | null,
  ): Promise<DocumentCheckOutput | null> {
    if (!(await this.aiCore.isReady())) return null;
    const doc = await this.loadRecord(source, documentId);
    if (!doc) return null;
    const buffer = await this.readStoredFile(doc.filePath);
    if (!buffer) return this.runAndSave(doc, null, userId);

    const sha = sha256(buffer);
    const pending = userId
      ? await this.docCheckRepo.findOne({
          where: {
            source,
            documentId: IsNull(),
            fileSha256: sha,
            createdBy: userId,
            clientId: doc.clientId ?? IsNull(),
            createdAt: MoreThan(new Date(Date.now() - PRECHECK_REUSE_MS)),
          },
          order: { createdAt: 'DESC' },
        })
      : null;
    const extracted = pending?.extractedFields as
      | ExtractedDocumentFields
      | null
      | undefined;
    if (!pending || !extracted) return this.runAndSave(doc, buffer, userId);

    // Same bytes, already read: compare against the saved record and attach.
    const issues = [
      ...this.ruleIssues(doc, true, extracted),
      ...compareExtraction(extracted, this.expectedFrom(doc)),
    ];
    const result = resultFor(issues);
    pending.documentId = doc.id;
    pending.branchId = doc.branchId;
    pending.documentType = doc.docType;
    pending.documentName = this.nameOf(doc);
    pending.issues = issues;
    pending.result = result;
    pending.suggestedFix = this.fixesFor(issues);
    await this.docCheckRepo.save(pending);
    return this.toOutput(pending, doc.source, extracted, true);
  }

  /**
   * Check a file BEFORE it is saved, so the uploader can see warnings and
   * choose "Upload anyway". Stored unattached (document_id NULL) and linked
   * to the document by checkAfterUpload when the same file is uploaded.
   */
  async precheckUpload(params: {
    source: DocCheckSource;
    buffer: Buffer;
    createdBy: string;
    clientId: string;
    branchId: string | null;
    contractorUserId?: string | null;
    docType: string;
    title?: string | null;
    periodMonth?: string | null;
  }): Promise<DocumentCheckOutput> {
    const names = await this.namesFor(
      params.clientId,
      params.branchId,
      params.contractorUserId ?? null,
    );
    const doc: DocumentRecord = {
      id: '',
      source: params.source,
      clientId: params.clientId,
      branchId: params.branchId,
      contractorUserId: params.contractorUserId ?? null,
      docType: params.docType,
      title: params.title ?? null,
      fileName: null,
      filePath: null,
      expiryDate: null,
      periodMonth: params.periodMonth ?? null,
      ...names,
    };
    if (!(await this.aiCore.isReady())) {
      return {
        checkId: null,
        aiRequestId: null,
        source: params.source,
        documentId: null,
        documentName: this.nameOf(doc),
        documentType: doc.docType,
        result: 'PENDING',
        issues: [],
        suggestedFixes: [],
        aiAvailable: false,
        contentRead: false,
        extractionMode: 'NONE',
        extracted: null,
      };
    }
    return this.runAndSave(doc, params.buffer, params.createdBy, {
      precheck: true,
    });
  }

  /** Latest check of a document, for reviewers. */
  async latestCheck(
    source: DocCheckSource,
    documentId: string,
  ): Promise<AiDocumentCheckEntity | null> {
    return this.docCheckRepo.findOne({
      where: { source, documentId },
      order: { createdAt: 'DESC' },
    });
  }

  /** The client and branch that own a document, for scope checks. */
  async documentOwner(
    documentId: string,
    source: DocCheckSource = 'CONTRACTOR',
  ): Promise<{
    clientId: string | null;
    branchId: string | null;
    contractorUserId: string | null;
  } | null> {
    if (!isUuid(documentId)) return null;
    const table =
      source === 'BRANCH' ? 'branch_documents' : 'contractor_documents';
    const contractor =
      source === 'BRANCH' ? 'NULL::uuid' : 'd.contractor_user_id';
    const rows = await this.dataSource.query(
      `SELECT d.client_id, d.branch_id, ${contractor} AS contractor_user_id
       FROM ${table} d WHERE d.id = $1 LIMIT 1`,
      [documentId],
    );
    const r = rows[0];
    return r
      ? {
          clientId: r.client_id ?? null,
          branchId: r.branch_id ?? null,
          contractorUserId: r.contractor_user_id ?? null,
        }
      : null;
  }

  /** List recent document checks (attached to a document). */
  async listChecks(opts: {
    clientId?: string;
    branchId?: string;
    result?: string;
    limit?: number;
    clientIds?: string[] | null;
  }): Promise<AiDocumentCheckEntity[]> {
    const qb = this.docCheckRepo.createQueryBuilder('dc');
    const clientIds = opts.clientIds ?? null;
    // null = every client (global roles). Otherwise the caller's clients: with
    // no clientId this used to return every client's rows to CRM/AUDITOR.
    if (clientIds) {
      if (!clientIds.length) return [];
      qb.andWhere('dc.clientId IN (:...scopeClientIds)', {
        scopeClientIds: clientIds,
      });
    }
    // Pre-upload checks of files that were never uploaded are not documents.
    qb.andWhere('dc.documentId IS NOT NULL');
    if (opts.clientId)
      qb.andWhere('dc.clientId = :cid', { cid: opts.clientId });
    if (opts.branchId)
      qb.andWhere('dc.branchId = :bid', { bid: opts.branchId });
    if (opts.result) qb.andWhere('dc.result = :r', { r: opts.result });
    return qb
      .orderBy('dc.createdAt', 'DESC')
      .take(Math.min(opts.limit || 50, 200))
      .getMany();
  }

  // ─── Core ───────────────────────────────────────────────────────────

  private async runAndSave(
    doc: DocumentRecord,
    buffer: Buffer | null,
    createdBy: string | null,
    opts: { precheck?: boolean } = {},
  ): Promise<DocumentCheckOutput> {
    const request = await this.requestLog.createRequest({
      module: 'DOCUMENT',
      entityType:
        doc.source === 'BRANCH' ? 'branch_document' : 'contractor_document',
      entityId: doc.id || undefined,
      // Metadata only: the document's content is never written to the log.
      payload: {
        source: doc.source,
        documentId: doc.id || null,
        precheck: !!opts.precheck,
        documentType: doc.docType,
        documentName: this.nameOf(doc),
      },
      createdBy: createdBy ?? undefined,
    });

    try {
      await this.requestLog.updateRequestStatus(request.id, 'RUNNING');

      const aiReady = await this.aiCore.isReady();
      let content: DocumentContent = {
        mode: 'NONE',
        reason: buffer ? 'AI is not configured' : 'File is unavailable',
      };
      if (buffer && aiReady)
        content = await readDocumentContent(buffer, this.readers, {
          maxChars: CHECK_TEXT_CHARS,
          // Unchanged here: this check may be asked about the number itself.
          keepIdentityNumbers: true,
        });
      const partial =
        content.mode === 'TEXT' || content.mode === 'OCR'
          ? content.partial
          : undefined;

      let extracted: ExtractedDocumentFields | null = null;
      let model: string | null = null;
      let tokens = 0;
      // Set when the file reached the AI step but no reading came back.
      let aiProblem: CheckIssue | null = null;
      const report: { failure?: AiFailureKind } = {};
      if (aiReady && content.mode !== 'NONE') {
        const ai = await this.aiCore.completeWithTracking(
          EXTRACTION_SYSTEM_PROMPT,
          buildExtractionPrompt(
            this.expectedFrom(doc),
            content.mode === 'VISION' ? null : content.text,
            partial,
          ),
          {
            clientId: doc.clientId ?? undefined,
            userId: createdBy ?? undefined,
            module: 'document_check',
          },
          {
            images: content.mode === 'VISION' ? content.images : undefined,
            maxTokens: EXTRACTION_MAX_TOKENS,
            report,
          },
        );
        if (ai) {
          model = ai.model;
          tokens = ai.promptTokens + ai.completionTokens;
          extracted = parseExtraction(ai.content);
          if (!extracted) {
            this.logger.warn(
              `AI document check ${request.id}: reply was not the expected JSON`,
            );
            aiProblem = aiDidNotRunIssue('BAD_REPLY');
          }
        } else {
          aiProblem = aiDidNotRunIssue(report.failure ?? 'TEMPORARY');
        }
      }

      const issues = this.ruleIssues(doc, !opts.precheck, extracted);
      if (extracted) {
        issues.push(...compareExtraction(extracted, this.expectedFrom(doc)));
        // A long register or a many-page file is only partly read. Say so,
        // or "nothing to flag" would be taken to cover all of it.
        if (partial)
          issues.push({
            code: 'AI_PARTLY_READ',
            severity: 'LOW',
            message: `AI read only part of this file: ${partial}. Check the rest yourself.`,
          });
      } else if (aiProblem) {
        // The file was readable; the AI service was the problem. Saying
        // "could not read this file" sent reviewers after a clearer scan.
        issues.push(aiProblem);
      } else if (aiReady && content.mode === 'NONE' && buffer) {
        issues.push({
          code: 'AI_NOT_READ',
          severity: 'LOW',
          message: `The file was not read by AI: ${content.reason}.`,
        });
      }
      const ruleResult = resultFor(issues);
      // AI was meant to read this file and nothing was read: PASS would
      // record a check that did not happen. PENDING says "not checked".
      const result: DocCheckResult =
        aiReady && buffer && !extracted && ruleResult === 'PASS'
          ? 'PENDING'
          : ruleResult;
      const mode: ExtractionMode = extracted ? content.mode : 'NONE';

      const entity = this.docCheckRepo.create({
        source: doc.source,
        documentId: doc.id || null,
        clientId: doc.clientId,
        branchId: doc.branchId,
        documentType: doc.docType,
        documentName: this.nameOf(doc),
        issues,
        result,
        suggestedFix: this.fixesFor(issues),
        aiRequestId: request.id,
        extractedFields: extracted as unknown as Record<string, unknown> | null,
        extractionMode: mode,
        summary: extracted?.summary ?? null,
        fileSha256: buffer ? sha256(buffer) : null,
        aiModel: model,
        createdBy,
      });
      const saved = await this.docCheckRepo.save(entity);
      const output = this.toOutput(saved, doc.source, extracted, aiReady);
      if (!extracted && content.mode === 'NONE')
        output.notReadReason = content.reason;
      if (aiProblem) output.notReadReason = aiProblem.message;

      await this.requestLog.completeRequest(
        request.id,
        {
          result,
          issues,
          extractionMode: mode,
          extracted,
        } as never,
        {
          confidence: extracted ? averageConfidence(extracted) : undefined,
          model: model ?? undefined,
          tokensUsed: tokens || undefined,
        },
      );
      return output;
    } catch (err: unknown) {
      await this.requestLog.failRequest(request.id, (err as Error).message);
      throw err;
    }
  }

  private toOutput(
    row: AiDocumentCheckEntity,
    source: DocCheckSource,
    extracted: ExtractedDocumentFields | null,
    aiAvailable: boolean,
  ): DocumentCheckOutput {
    return {
      checkId: row.id,
      aiRequestId: row.aiRequestId,
      source,
      documentId: row.documentId,
      documentName: row.documentName ?? '',
      documentType: row.documentType ?? '',
      result: row.result,
      issues: row.issues as CheckIssue[],
      suggestedFixes: row.suggestedFix as SuggestedFix[],
      aiAnalysis: row.summary ?? undefined,
      aiAvailable,
      contentRead: !!extracted,
      extractionMode: (row.extractionMode as ExtractionMode) || 'NONE',
      extracted,
    };
  }

  /** Rule checks on the record (kept from the metadata-only version). */
  ruleIssues(
    doc: DocumentRecord,
    savedRecord: boolean,
    extracted: ExtractedDocumentFields | null,
    now: Date = new Date(),
  ): CheckIssue[] {
    const issues: CheckIssue[] = [];
    if (!savedRecord) return issues;
    const today = todayIso(now);

    const expiry = normaliseDate(doc.expiryDate);
    if (expiry) {
      const days = Math.round(
        (Date.parse(`${expiry}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) /
          86_400_000,
      );
      if (days < 0) {
        issues.push({
          code: 'DOC_EXPIRED',
          severity: 'HIGH',
          message: `Document expired on ${expiry}`,
        });
      } else if (days <= 30) {
        issues.push({
          code: 'DOC_EXPIRING_SOON',
          severity: 'MEDIUM',
          message: `Document expires in ${days} days (${expiry})`,
        });
      }
    } else if (extracted?.validTo.value) {
      issues.push({
        code: 'MISSING_EXPIRY',
        severity: 'LOW',
        message: `The document shows validity to ${extracted.validTo.value}, but no expiry date is recorded yet.`,
      });
    }

    if (!doc.filePath) {
      issues.push({
        code: 'NO_FILE',
        severity: 'HIGH',
        message: 'Document file has not been uploaded',
      });
    }
    return issues;
  }

  private expectedFrom(doc: DocumentRecord): ExpectedDocument {
    return {
      expectedType: doc.docType,
      title: doc.title,
      clientName: doc.clientName,
      branchName: doc.branchName,
      contractorName: doc.contractorName,
      periodMonth: doc.periodMonth,
      expiryDate: doc.expiryDate,
    };
  }

  private nameOf(doc: DocumentRecord): string {
    return (doc.title || doc.fileName || doc.docType || '').slice(0, 500);
  }

  private fixesFor(issues: CheckIssue[]): SuggestedFix[] {
    return issues.map((issue) => {
      switch (issue.code) {
        case 'DOC_EXPIRED':
        case 'AI_DOC_EXPIRED':
          return {
            action: 'RENEW',
            description:
              'Renew the expired document and upload the new version',
          };
        case 'DOC_EXPIRING_SOON':
        case 'AI_EXPIRING_SOON':
          return {
            action: 'RENEW_SOON',
            description: 'Initiate renewal process before expiry',
          };
        case 'MISSING_EXPIRY':
          return {
            action: 'SET_EXPIRY',
            description: 'Set the expiry date on the document record',
          };
        case 'NO_FILE':
          return { action: 'UPLOAD', description: 'Upload the document file' };
        case 'AI_TYPE_MISMATCH':
          return {
            action: 'CHECK_TYPE',
            description:
              'Confirm the right document was uploaded for this requirement',
          };
        case 'AI_NAME_MISMATCH':
          return {
            action: 'CHECK_NAME',
            description:
              'Confirm the document belongs to this establishment/contractor',
          };
        case 'AI_EXPIRY_DISAGREES':
        case 'AI_DATES_INCONSISTENT':
          return {
            action: 'FIX_DATES',
            description: 'Correct the dates on the record or the document',
          };
        case 'AI_PERIOD_DISAGREES':
          return {
            action: 'CHECK_PERIOD',
            description: 'Upload the document for the right month',
          };
        case 'AI_PARTLY_READ':
          return {
            action: 'CHECK_REST',
            description: 'Check the pages or rows the AI did not read by hand',
          };
        case 'AI_UNREADABLE':
        case 'AI_NOT_READ':
          return {
            action: 'RESCAN',
            description: 'Upload a clearer scan or check the file by hand',
          };
        case 'AI_SERVICE_ACCOUNT':
          return {
            action: 'CHECK_AI_ACCOUNT',
            description:
              'An administrator needs to check the AI service account; the file itself is not the problem',
          };
        case 'AI_SERVICE_FAILED':
        case 'AI_REPLY_UNUSABLE':
          return {
            action: 'RETRY',
            description:
              'Run the AI check again in a few minutes, or check the file by hand',
          };
        case 'AI_NO_SIGNATURE':
          return {
            action: 'CHECK_SIGNATURE',
            description:
              'Check the document is signed/stamped by the authority',
          };
        default:
          return { action: 'REVIEW', description: issue.message };
      }
    });
  }

  // ─── Data access ────────────────────────────────────────────────────

  async loadRecord(
    source: DocCheckSource,
    documentId: string,
  ): Promise<DocumentRecord | null> {
    if (!isUuid(documentId)) return null;
    const rows =
      source === 'BRANCH'
        ? await this.dataSource.query(
            `SELECT d.id, d.client_id, d.branch_id, NULL::uuid AS contractor_user_id,
                    d.doc_type, NULL::text AS title, d.file_name, d.file_path,
                    d.expiry_date::text AS expiry_date,
                    CASE WHEN d.period_year IS NOT NULL AND d.period_month IS NOT NULL
                         THEN d.period_year::text || '-' || lpad(d.period_month::text, 2, '0')
                    END AS period_month,
                    c.client_name, b.branchname AS branch_name, NULL::text AS contractor_name
               FROM branch_documents d
               LEFT JOIN clients c ON c.id = d.client_id
               LEFT JOIN client_branches b ON b.id = d.branch_id
              WHERE d.id = $1
              LIMIT 1`,
            [documentId],
          )
        : await this.dataSource.query(
            `SELECT d.id, d.client_id, d.branch_id, d.contractor_user_id,
                    d.doc_type, d.title, d.file_name, d.file_path,
                    d.expiry_date::text AS expiry_date,
                    d.doc_month AS period_month,
                    c.client_name, b.branchname AS branch_name, u.name AS contractor_name
               FROM contractor_documents d
               LEFT JOIN clients c ON c.id = d.client_id
               LEFT JOIN client_branches b ON b.id = d.branch_id
               LEFT JOIN users u ON u.id = d.contractor_user_id
              WHERE d.id = $1
              LIMIT 1`,
            [documentId],
          );
    const r = rows[0];
    if (!r) return null;
    return {
      id: r.id,
      source,
      clientId: r.client_id ?? null,
      branchId: r.branch_id ?? null,
      contractorUserId: r.contractor_user_id ?? null,
      docType: r.doc_type ?? '',
      title: r.title ?? null,
      fileName: r.file_name ?? null,
      filePath: r.file_path ?? null,
      expiryDate: r.expiry_date ?? null,
      periodMonth: r.period_month ?? null,
      clientName: r.client_name ?? null,
      branchName: r.branch_name ?? null,
      contractorName: r.contractor_name ?? null,
    };
  }

  private async namesFor(
    clientId: string,
    branchId: string | null,
    contractorUserId: string | null,
  ): Promise<
    Pick<DocumentRecord, 'clientName' | 'branchName' | 'contractorName'>
  > {
    const rows = await this.dataSource.query(
      `SELECT (SELECT client_name FROM clients WHERE id = $1) AS client_name,
              (SELECT branchname FROM client_branches WHERE id = $2) AS branch_name,
              (SELECT name FROM users WHERE id = $3) AS contractor_name`,
      [clientId, branchId, contractorUserId],
    );
    const r = rows[0] ?? {};
    return {
      clientName: r.client_name ?? null,
      branchName: r.branch_name ?? null,
      contractorName: r.contractor_name ?? null,
    };
  }

  /** Read a stored upload; null when it is missing (rule checks still run). */
  private async readStoredFile(
    filePath: string | null,
  ): Promise<Buffer | null> {
    if (!filePath) return null;
    try {
      return await fsp.readFile(resolveStoredUploadPath(filePath));
    } catch {
      return null;
    }
  }
}

/** Why AI did not produce a reading of a file it was able to open. */
function aiDidNotRunIssue(kind: AiFailureKind | 'BAD_REPLY'): CheckIssue {
  if (kind === 'ACCOUNT')
    return {
      code: 'AI_SERVICE_ACCOUNT',
      severity: 'LOW',
      message:
        'The AI check is unavailable: the AI service account needs attention (credit or key). This is not a problem with the file.',
    };
  if (kind === 'BAD_REPLY')
    return {
      code: 'AI_REPLY_UNUSABLE',
      severity: 'LOW',
      message:
        'The AI answered but its reply could not be used. This is not a problem with the file; run the check again.',
    };
  return {
    code: 'AI_SERVICE_FAILED',
    severity: 'LOW',
    message:
      'The AI service did not answer. This is not a problem with the file; run the check again in a few minutes.',
  };
}

/**
 * Text budget for one document check. Larger than the shared default so the
 * opening and closing pages of a long document both fit.
 */
const CHECK_TEXT_CHARS = 20_000;

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    v ?? '',
  );
}

function averageConfidence(x: ExtractedDocumentFields): number {
  const values = [
    x.documentType,
    x.entityName,
    x.registrationNumber,
    x.issueDate,
    x.validFrom,
    x.validTo,
    x.periodMonth,
    x.issuingAuthority,
  ]
    .filter((f) => f.value !== null)
    .map((f) => f.confidence);
  if (!values.length) return 0;
  return (
    Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 100) / 100
  );
}
