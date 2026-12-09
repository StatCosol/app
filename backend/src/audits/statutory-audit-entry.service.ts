import { operationalDate } from '../common/operational-date';
import { AuditType } from '../common/enums';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AccessScopeService, ReqUser } from '../access/access-scope.service';
import { AiCoreService } from '../ai/ai-core.service';
import { readDocumentContent } from '../ai/document-reading/document-content';
import { AuditEntity } from './entities/audit.entity';
import { actualAuditSql } from '../common/actual-records';
import {
  AiScrutinyAuditEntryDto,
  ConfigureAuditEntryDto,
  ReviewAuditEntryDocumentDto,
  SaveAuditEntryDto,
} from './dto/statutory-audit-entry.dto';
import {
  CATALOGUE_VERSION,
  ENTRY_CATEGORIES,
  ENTRY_TYPES,
  MISSING_FACTORY_CATEGORIES,
  EntryItem,
  entryScore,
} from './statutory-audit-entry.catalogue';

@Injectable()
export class StatutoryAuditEntryService {
  constructor(
    private readonly ds: DataSource,
    private readonly access: AccessScopeService,
    @Optional() private readonly aiCore?: AiCoreService,
  ) {}

  async assignments(user: ReqUser) {
    if (user.roleCode !== 'AUDITOR')
      throw new ForbiddenException('Auditor access only');
    const audits = await this.ds.manager.find(AuditEntity, {
      where: { assignedAuditorId: user.userId },
      relations: ['client', 'branch', 'contractorUser', 'assignedAuditor'],
      order: { createdAt: 'DESC' },
    });
    return audits.map((a) => ({
      id: a.id,
      auditCode: a.auditCode,
      clientId: a.clientId,
      clientName: a.client?.clientName,
      branchId: a.branchId,
      branchName: a.branch?.branchName,
      contractorId: a.contractorUserId,
      contractorName: a.contractorUser?.name,
      auditType: a.auditType,
      periodCode: a.periodCode,
      status: a.status,
      auditorName: a.assignedAuditor?.name,
    }));
  }

  catalogue() {
    return {
      version: CATALOGUE_VERSION,
      types: ENTRY_TYPES,
      categories: ENTRY_CATEGORIES.map((c) => ({
        name: c.name,
        count: c.items.length,
      })),
      missingCategories: MISSING_FACTORY_CATEGORIES,
    };
  }

  private async audit(
    user: ReqUser,
    id: string,
    em = this.ds.manager,
    write = false,
  ) {
    if (user.roleCode !== 'AUDITOR')
      throw new ForbiddenException('Auditor access only');
    const audit = await em.findOne(AuditEntity, {
      where: { id },
      ...(write ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    });
    if (!audit) throw new NotFoundException('Audit not found');
    if (audit.assignedAuditorId !== user.userId)
      throw new ForbiddenException('Not your audit');
    if (write && !['PLANNED', 'IN_PROGRESS'].includes(audit.status))
      throw new ConflictException('This audit is read-only after submission');
    if (write) await this.assertReportEditable(id, em);
    return audit;
  }

  private async assertReportEditable(id: string, em: EntityManager) {
    const [report] = await em.query(
      'SELECT status,held_at FROM audit_reports WHERE audit_id=$1 ORDER BY updated_at DESC LIMIT 1',
      [id],
    );
    if (report && (report.status !== 'DRAFT' || report.held_at))
      throw new ConflictException(
        'The audit report is locked for review; contact the audit manager',
      );
  }

  private async session(id: string, em = this.ds.manager) {
    const [session] = await em.query(
      'SELECT * FROM audit_entry_sessions WHERE audit_id=$1',
      [id],
    );
    if (session && session.catalogue_version !== CATALOGUE_VERSION)
      throw new ConflictException(
        'Checklist version changed; contact your administrator',
      );
    return session;
  }

  private items(session: any): EntryItem[] {
    return ENTRY_CATEGORIES.filter((c) =>
      session.categories.includes(c.name),
    ).flatMap((c) => c.items);
  }

  private async editable(
    user: ReqUser,
    id: string,
    em: EntityManager,
    itemId?: string,
  ) {
    await this.audit(user, id, em, true);
    const session = await this.session(id, em);
    if (!session) throw new BadRequestException('Choose the audit scope first');
    if (session.submitted_at)
      throw new ConflictException('Audit entry already submitted');
    const item = itemId
      ? this.items(session).find((i) => i.id === itemId)
      : undefined;
    if (itemId && !item)
      throw new BadRequestException('Point is outside this audit scope');
    return { session, item };
  }

  async configure(user: ReqUser, id: string, dto: ConfigureAuditEntryDto) {
    return this.ds.transaction(async (em) => {
      const audit = await this.audit(user, id, em, true);
      if (audit.auditType !== AuditType.FACTORY || audit.contractorUserId)
        throw new BadRequestException('This master is for Factory audits only');
      if (!['PHYSICAL', 'ONLINE'].includes(dto.auditMode))
        throw new BadRequestException('Choose Physical or Online/Virtual');
      if (
        dto.unitType !== 'FACTORY' ||
        dto.scopeAcknowledged !== true ||
        !dto.auditeeName?.trim() ||
        !dto.categories?.length ||
        dto.categories.some(
          (n) => !ENTRY_CATEGORIES.some((c) => c.name === n),
        ) ||
        new Set(dto.categories).size !== dto.categories.length
      )
        throw new BadRequestException(
          'Select a valid scope, auditee and scope acknowledgement',
        );
      const existing = await this.session(id, em);
      if (existing)
        throw new ConflictException(
          'Audit scope is already configured and cannot be replaced',
        );
      await em.query(
        `INSERT INTO audit_entry_sessions(audit_id,catalogue_version,unit_type,auditee_name,categories,scope_acknowledged,audit_mode) VALUES($1,$2,$3,$4,$5::jsonb,true,$6)`,
        [
          id,
          CATALOGUE_VERSION,
          dto.unitType,
          dto.auditeeName.trim(),
          JSON.stringify(dto.categories),
          dto.auditMode,
        ],
      );
      await em.update(AuditEntity, id, { status: 'IN_PROGRESS' });
      return { configured: true };
    });
  }

  /**
   * Change the scope of an entry that has been started but not submitted.
   * Categories can always be added. A category can be removed only while
   * nothing is recorded in it (no saved answer, auditor evidence or auditee
   * document), so a change of scope never discards work.
   */
  async changeScope(
    user: ReqUser,
    id: string,
    dto: { categories: string[]; scopeAcknowledged: boolean },
  ) {
    return this.ds.transaction(async (em) => {
      const { session } = await this.editable(user, id, em);
      const wanted = dto.categories;
      if (
        dto.scopeAcknowledged !== true ||
        !Array.isArray(wanted) ||
        !wanted.length ||
        wanted.some((n) => !ENTRY_CATEGORIES.some((c) => c.name === n)) ||
        new Set(wanted).size !== wanted.length
      )
        throw new BadRequestException(
          'Select a valid scope and scope acknowledgement',
        );
      const current: string[] = session.categories;
      const removed = current.filter((n) => !wanted.includes(n));
      const added = wanted.filter((n) => !current.includes(n));
      if (removed.length) {
        const removedCategories = ENTRY_CATEGORIES.filter((c) =>
          removed.includes(c.name),
        );
        const itemIds = removedCategories.flatMap((c) =>
          c.items.map((i) => i.id),
        );
        const used: Array<{ item_id: string }> = await em.query(
          `SELECT item_id::text AS item_id FROM audit_entry_answers WHERE audit_id=$1 AND item_id::text=ANY($2::text[])
           UNION SELECT item_id::text FROM audit_entry_evidence WHERE audit_id=$1 AND item_id::text=ANY($2::text[])
           UNION SELECT item_id::text FROM audit_entry_documents WHERE audit_id=$1 AND item_id::text=ANY($2::text[])`,
          [id, itemIds],
        );
        if (used.length) {
          const usedIds = new Set(used.map((u) => u.item_id));
          const names = removedCategories
            .filter((c) => c.items.some((i) => usedIds.has(String(i.id))))
            .map((c) => c.name);
          throw new ConflictException(
            `Answers, evidence or documents are already recorded in: ${names.join(', ')}. These categories cannot be removed from the scope.`,
          );
        }
      }
      // Stored in catalogue order, whatever order the browser sent.
      const categories = ENTRY_CATEGORIES.map((c) => c.name).filter((n) =>
        wanted.includes(n),
      );
      await em.query(
        'UPDATE audit_entry_sessions SET categories=$2::jsonb,updated_at=now() WHERE audit_id=$1',
        [id, JSON.stringify(categories)],
      );
      return { categories, added, removed };
    });
  }

  async read(user: ReqUser, id: string) {
    const audit = await this.audit(user, id);
    const session = await this.session(id);
    if (!session)
      return {
        session: null,
        items: [],
        answers: [],
        evidence: [],
        documents: [],
        auditStatus: audit.status,
      };
    const answers = await this.ds.query(
      'SELECT * FROM audit_entry_answers WHERE audit_id=$1 ORDER BY item_id',
      [id],
    );
    const evidence = await this.ds.query(
      'SELECT item_id,filename,mime_type,artifact_brief,uploaded_at FROM audit_entry_evidence WHERE audit_id=$1',
      [id],
    );
    const items = this.items(session).map((item) => ({
      ...item,
      category: ENTRY_CATEGORIES.find((c) =>
        c.items.some((i) => i.id === item.id),
      )!.name,
    }));
    const documents = await this.latestDocuments(id);
    const markedAnswers = answers.map((a) => ({
      ...a,
      stale:
        session.audit_mode === 'ONLINE' &&
        a.document_token !==
          this.documentToken(documents.find((d) => d.item_id === a.item_id)),
    }));
    return {
      session,
      items,
      answers: markedAnswers,
      evidence,
      documents,
      auditStatus: audit.status,
      score: entryScore(
        items,
        markedAnswers.filter((a) => !a.stale),
      ),
    };
  }

  async save(
    user: ReqUser,
    id: string,
    itemId: string,
    dto: SaveAuditEntryDto,
  ) {
    return this.ds.transaction(async (em) => {
      const { item, session } = await this.editable(user, id, em, itemId);
      if (
        !dto.answer?.trim() ||
        !['COMPLIED', 'NON_COMPLIED', 'NOT_APPLICABLE'].includes(dto.status) ||
        !Number.isInteger(dto.version) ||
        dto.version < 0
      )
        throw new BadRequestException(
          'Answer and compliance status are required',
        );
      if (dto.status !== 'COMPLIED' && !dto.remarks?.trim())
        throw new BadRequestException(
          'Explain non-compliance or non-applicability in remarks',
        );
      if (
        item!.answerOptions?.length &&
        !item!.answerOptions.includes(dto.answer.trim())
      )
        throw new BadRequestException('Select a listed answer');
      const document = (await this.latestDocuments(id, em)).find(
        (d) => d.item_id === itemId,
      );
      if (session.audit_mode === 'ONLINE')
        this.validateDocument(dto.status, document);
      const [existing] = await em.query(
        'SELECT version FROM audit_entry_answers WHERE audit_id=$1 AND item_id=$2',
        [id, itemId],
      );
      if ((existing?.version || 0) !== dto.version)
        throw new ConflictException(
          'This point changed in another session. Reload before saving',
        );
      const [answer] = await em.query(
        `INSERT INTO audit_entry_answers(audit_id,item_id,answer,status,remarks,updated_by,document_token) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(audit_id,item_id) DO UPDATE SET answer=EXCLUDED.answer,status=EXCLUDED.status,remarks=EXCLUDED.remarks,updated_by=EXCLUDED.updated_by,document_token=EXCLUDED.document_token,updated_at=now(),version=audit_entry_answers.version+1 RETURNING *`,
        [
          id,
          itemId,
          dto.answer.trim(),
          dto.status,
          dto.remarks.trim(),
          user.userId,
          session.audit_mode === 'ONLINE' ? this.documentToken(document) : '',
        ],
      );
      return answer;
    });
  }

  async upload(
    user: ReqUser,
    id: string,
    itemId: string,
    file: Express.Multer.File,
    artifactBrief = '',
  ) {
    return this.ds.transaction(async (em) => {
      await this.editable(user, id, em, itemId);
      const filename = file.originalname
        .replace(/[^a-zA-Z0-9._ -]/g, '_')
        .slice(0, 200);
      const brief = String(artifactBrief || '')
        .trim()
        .slice(0, 4000);
      await em.query(
        `INSERT INTO audit_entry_evidence(audit_id,item_id,filename,mime_type,content,uploaded_by,artifact_brief) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(audit_id,item_id) DO UPDATE SET filename=EXCLUDED.filename,mime_type=EXCLUDED.mime_type,content=EXCLUDED.content,uploaded_by=EXCLUDED.uploaded_by,artifact_brief=CASE WHEN EXCLUDED.artifact_brief <> '' THEN EXCLUDED.artifact_brief ELSE audit_entry_evidence.artifact_brief END,uploaded_at=now()`,
        [id, itemId, filename, file.mimetype, file.buffer, user.userId, brief],
      );
      const [row] = await em.query(
        'SELECT artifact_brief FROM audit_entry_evidence WHERE audit_id=$1 AND item_id=$2',
        [id, itemId],
      );
      return {
        item_id: itemId,
        filename,
        artifact_brief: row?.artifact_brief || '',
      };
    });
  }

  async saveArtifactBrief(
    user: ReqUser,
    id: string,
    itemId: string,
    artifactBrief: string,
  ) {
    return this.ds.transaction(async (em) => {
      await this.editable(user, id, em, itemId);
      const brief = String(artifactBrief || '')
        .trim()
        .slice(0, 4000);
      const rows = await em.query(
        `UPDATE audit_entry_evidence SET artifact_brief=$3 WHERE audit_id=$1 AND item_id=$2 RETURNING item_id, filename, artifact_brief`,
        [id, itemId, brief],
      );
      if (!rows.length) {
        throw new BadRequestException(
          'Upload an onsite artifact for this point before saving its brief',
        );
      }
      return rows[0];
    });
  }

  async scrutinizePoint(
    user: ReqUser,
    id: string,
    itemId: string,
    dto: AiScrutinyAuditEntryDto = {},
  ) {
    if (!this.aiCore) {
      throw new BadRequestException(
        'AI scrutiny service is not configured on this server',
      );
    }
    // editable() takes a row lock, which TypeORM only allows inside a
    // transaction. Keep it short: the lock is released before the document is
    // read and the model is called, neither of which writes anything.
    const { session, item } = await this.ds.transaction((em) =>
      this.editable(user, id, em, itemId),
    );
    const mode: 'ONLINE' | 'PHYSICAL' =
      session.audit_mode === 'ONLINE' ? 'ONLINE' : 'PHYSICAL';

    let extractedText = '';
    let images: string[] | undefined;
    let limitation =
      'AI draft remarks require auditor verification before saving and submitting.';
    let sourceFile: string | null = null;
    let artifactBrief = String(dto.artifactBrief || '').trim();

    if (mode === 'ONLINE') {
      const [doc] = await this.ds.query(
        `SELECT id, filename, mime_type, content, revision, review_status
           FROM audit_entry_documents
          WHERE audit_id=$1 AND item_id=$2
          ORDER BY revision DESC
          LIMIT 1`,
        [id, itemId],
      );
      if (!doc) {
        throw new BadRequestException(
          'Wait for the auditee to upload a document for this point before running AI scrutiny',
        );
      }
      sourceFile = doc.filename;
      const read = await readDocumentContent(doc.content as Buffer);
      if (read.mode === 'NONE') {
        limitation = `${read.reason} Verify the original document manually.`;
      } else if (read.mode === 'VISION') {
        images = read.images;
        limitation =
          'Image/scan interpretation requires auditor verification against the original uploaded document.';
      } else {
        extractedText = read.text.slice(0, 12000);
        if (read.partial) {
          limitation = `Only part of the document was read (${read.partial}). Verify all pages before saving.`;
        }
      }
    } else {
      const [ev] = await this.ds.query(
        `SELECT filename, mime_type, content, artifact_brief
           FROM audit_entry_evidence
          WHERE audit_id=$1 AND item_id=$2`,
        [id, itemId],
      );
      if (!artifactBrief && ev?.artifact_brief) {
        artifactBrief = String(ev.artifact_brief).trim();
      }
      const obs = String(dto.answer || '').trim();
      const rem = String(dto.remarks || '').trim();
      if (!ev && !artifactBrief && !obs && !rem) {
        throw new BadRequestException(
          'Upload an onsite artifact or enter your artifact brief / observation before running AI scrutiny',
        );
      }
      if (ev) {
        sourceFile = ev.filename;
        const read = await readDocumentContent(ev.content as Buffer);
        if (read.mode === 'NONE') {
          limitation = `${read.reason} AI reviewed your artifact brief and onsite notes only.`;
        } else if (read.mode === 'VISION') {
          images = read.images;
          limitation =
            'Onsite artifact image interpretation requires auditor verification before saving.';
        } else {
          extractedText = read.text.slice(0, 12000);
          if (read.partial) {
            limitation = `Only part of the artifact was read (${read.partial}). Verify the full physical record.`;
          }
        }
      } else {
        limitation =
          'No artifact file uploaded; AI reviewed your onsite notes and brief only.';
      }
    }

    const systemPrompt =
      mode === 'ONLINE'
        ? [
            'You are a senior Indian statutory compliance auditor scrutinizing an auditee-uploaded document for an ONLINE audit.',
            'Evaluate strictly against the statutory requirement and the extracted document evidence provided.',
            'Do not invent facts, license numbers, or dates that are not present in the document.',
            'Return ONLY valid JSON with keys:',
            '  "suggestedStatus": "COMPLIED" | "NON_COMPLIED" | "NOT_APPLICABLE",',
            '  "suggestedAnswer": string (concise 1-2 sentence observed check result),',
            '  "suggestedRemarks": string (clear statutory audit remark citing what was verified or missing),',
            '  "documentFeedback": string (concise feedback for the auditee document review),',
            '  "confidence": "HIGH" | "MEDIUM" | "LOW"',
          ].join('\n')
        : [
            'You are a senior Indian statutory compliance auditor assisting with a PHYSICAL / MANUAL onsite audit.',
            'Review the auditor onsite observations, the brief of the physical artifacts inspected, and any uploaded artifact content against the statutory requirement.',
            'Do not invent facts not supported by the artifact or auditor brief. Flag gaps clearly.',
            'Return ONLY valid JSON with keys:',
            '  "suggestedStatus": "COMPLIED" | "NON_COMPLIED" | "NOT_APPLICABLE",',
            '  "suggestedAnswer": string (concise 1-2 sentence observed check result),',
            '  "suggestedRemarks": string (clear statutory audit remark refining the onsite findings and artifact details),',
            '  "confidence": "HIGH" | "MEDIUM" | "LOW"',
          ].join('\n');

    const userPrompt = [
      `Audit Mode: ${mode === 'ONLINE' ? 'Online / Virtual Document Audit' : 'Physical / Manual Onsite Audit'}`,
      `Statute: ${item!.statute}`,
      `Item Head: ${item!.head}`,
      `Requirement: ${item!.description}`,
      `Legal Provision: ${item!.legalProvision || 'Not supplied'}`,
      `Audit Parameter: ${item!.auditParameter || 'Not supplied'}`,
      `Relevant Form: ${item!.relevantForm || 'Not supplied'}`,
      `Due Date / Frequency: ${item!.dueDate || 'Not supplied'}`,
      `Risk Type: ${item!.riskType} (Max Marks: ${item!.maxMarks})`,
      sourceFile ? `Uploaded File: ${sourceFile}` : 'Uploaded File: None',
      mode === 'PHYSICAL' && artifactBrief
        ? `Auditor Artifact Brief:\n${artifactBrief}`
        : '',
      dto.answer?.trim()
        ? `Auditor Current Observation:\n${dto.answer.trim()}`
        : '',
      dto.remarks?.trim()
        ? `Auditor Current Remarks:\n${dto.remarks.trim()}`
        : '',
      extractedText
        ? `Extracted Document/Artifact Text:\n${extractedText}`
        : images?.length
          ? 'Document/Artifact attached as vision image(s).'
          : 'No readable text extracted from file.',
    ]
      .filter(Boolean)
      .join('\n\n');

    const report: { failure?: string } = {};
    const completion = await this.aiCore.complete(systemPrompt, userPrompt, {
      images,
      maxTokens: 900,
      report: report as any,
    });
    if (!completion) {
      throw new BadRequestException(
        report.failure
          ? `AI scrutiny could not complete (${report.failure}). Review manually or retry.`
          : 'AI scrutiny is not configured yet. Configure the AI API key in AI Settings or enter remarks manually.',
      );
    }

    let parsed: Record<string, any> = {};
    try {
      parsed = JSON.parse(completion.content || '{}');
    } catch {
      parsed = {};
    }
    // An unreadable reply must not turn into a "Non-complied" suggestion.
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      (!String(parsed.suggestedAnswer || '').trim() &&
        !String(parsed.suggestedRemarks || '').trim())
    ) {
      throw new BadRequestException(
        'AI scrutiny returned no usable draft. Review manually or retry.',
      );
    }
    const validStatuses = ['COMPLIED', 'NON_COMPLIED', 'NOT_APPLICABLE'];
    const suggestedStatus = validStatuses.includes(parsed.suggestedStatus)
      ? parsed.suggestedStatus
      : 'NON_COMPLIED';
    const validConfidence = ['HIGH', 'MEDIUM', 'LOW'];
    const confidence = validConfidence.includes(parsed.confidence)
      ? parsed.confidence
      : 'MEDIUM';

    return {
      mode,
      itemId,
      sourceFile,
      suggestedStatus,
      suggestedAnswer: String(parsed.suggestedAnswer || '')
        .trim()
        .slice(0, 4000),
      suggestedRemarks: String(parsed.suggestedRemarks || '')
        .trim()
        .slice(0, 10000),
      documentFeedback:
        mode === 'ONLINE'
          ? String(parsed.documentFeedback || '')
              .trim()
              .slice(0, 4000)
          : '',
      confidence,
      limitation,
      model: completion.model,
    };
  }

  async evidence(user: ReqUser, id: string, itemId: string) {
    await this.audit(user, id);
    const [file] = await this.ds.query(
      'SELECT filename,mime_type,content FROM audit_entry_evidence WHERE audit_id=$1 AND item_id=$2',
      [id, itemId],
    );
    if (!file) throw new NotFoundException('Evidence not found');
    return file;
  }

  async hasSession(id: string) {
    return !!(await this.session(id));
  }

  async submit(user: ReqUser, id: string, finalRemark?: string) {
    return this.ds.transaction(async (em) => {
      const { session } = await this.editable(user, id, em);
      const audit = await em.findOneByOrFail(AuditEntity, { id });
      const items = this.items(session);
      const answers = await em.query(
        'SELECT * FROM audit_entry_answers WHERE audit_id=$1',
        [id],
      );
      if (
        !items.length ||
        items.some((i) => !answers.some((a) => a.item_id === i.id))
      )
        throw new BadRequestException(
          'Save every point in the selected scope before submitting',
        );
      if (session.audit_mode === 'ONLINE') {
        const documents = await this.latestDocuments(id, em);
        for (const answer of answers) {
          const doc = documents.find((d) => d.item_id === answer.item_id);
          this.validateDocument(answer.status, doc);
          if (answer.document_token !== this.documentToken(doc))
            throw new ConflictException(
              'Auditee documents changed. Review and save affected points again',
            );
        }
      }
      const pendingWorkspace = await em.query(
        "SELECT 1 FROM audit_checklist_items WHERE audit_id=$1 AND (status IN ('PENDING','UPLOADED') OR (automated_remarks IS NOT NULL AND NOT automation_reviewed)) LIMIT 1",
        [id],
      );
      if (pendingWorkspace.length)
        throw new BadRequestException(
          'Review the existing workspace checklist and documents before submitting this audit',
        );
      const score = entryScore(items, answers);
      const nonCompliedAnswers = answers.filter(
        (a) => a.status === 'NON_COMPLIED',
      );
      let recipientUserId: string | null = audit.contractorUserId || null;
      if (!recipientUserId && nonCompliedAnswers.length > 0) {
        const branchRecipients: Array<{ id: string }> = audit.branchId
          ? await em.query(
              `SELECT u.id
                 FROM users u
                 JOIN user_branches ub ON ub.user_id = u.id
                WHERE ub.branch_id = $1
                  AND u.client_id = $2
                  AND u.is_active = true
                  AND u.deleted_at IS NULL
                ORDER BY u.created_at ASC
                LIMIT 1`,
              [audit.branchId, audit.clientId],
            )
          : [];
        if (branchRecipients[0]?.id) {
          recipientUserId = branchRecipients[0].id;
        } else {
          const clientRecipients: Array<{ id: string }> = await em.query(
            `SELECT u.id
               FROM users u
               JOIN roles r ON r.id = u.role_id
              WHERE u.client_id = $1
                AND r.code = 'CLIENT'
                AND u.is_active = true
                AND u.deleted_at IS NULL
                AND NOT EXISTS (
                  SELECT 1 FROM user_branches ub WHERE ub.user_id = u.id
                )
              ORDER BY u.created_at ASC
              LIMIT 1`,
            [audit.clientId],
          );
          recipientUserId = clientRecipients[0]?.id || null;
        }
      }
      for (const answer of nonCompliedAnswers) {
        const item = items.find((i) => i.id === answer.item_id)!;
        await em.query(
          `INSERT INTO audit_non_compliances(audit_id,entry_item_id,document_name,remark,requested_to_role,requested_to_user_id,status,published_at) VALUES($1,$2,$3,$4,$5,$6,'NC_RAISED',now()) ON CONFLICT(audit_id,entry_item_id) WHERE entry_item_id IS NOT NULL DO NOTHING`,
          [
            id,
            item.id,
            item.description.slice(0, 512),
            [item.statute, item.legalProvision, answer.answer, answer.remarks]
              .filter(Boolean)
              .join('\n'),
            audit.contractorUserId ? 'CONTRACTOR' : 'BRANCH',
            recipientUserId,
          ],
        );
      }
      const [nc] = await em.query(
        `SELECT count(*)::int AS count FROM audit_non_compliances WHERE audit_id=$1 AND status NOT IN ('ACCEPTED','CLOSED')`,
        [id],
      );
      const workspaceNcs = await em.query(
        "SELECT 1 FROM audit_checklist_items WHERE audit_id=$1 AND status='NON_COMPLIED' LIMIT 1",
        [id],
      );
      const status =
        nc.count > 0 || workspaceNcs.length > 0
          ? 'CORRECTION_PENDING'
          : 'SUBMITTED';
      await em.query(
        'UPDATE audit_entry_sessions SET submitted_at=now(),updated_at=now() WHERE audit_id=$1',
        [id],
      );
      await em.update(AuditEntity, id, {
        status,
        score: score.percentage,
        scoreCalculatedAt: new Date(),
        submittedAt: new Date(),
        finalRemark: finalRemark?.trim() || null,
      });
      return {
        auditId: id,
        status,
        score: score.percentage,
        completed: answers.length,
        total: items.length,
      };
    });
  }

  private documentToken(document: any) {
    return document ? `${document.id}:${document.review_version}` : '';
  }
  private validateDocument(status: string, document: any) {
    if (document?.review_status === 'PENDING')
      throw new BadRequestException(
        'Review the auditee document before saving this point',
      );
    if (status === 'COMPLIED' && document?.review_status !== 'APPROVED')
      throw new BadRequestException(
        'Online compliance requires an approved auditee document',
      );
  }
  private latestDocuments(id: string, em = this.ds.manager) {
    return em.query(
      `SELECT DISTINCT ON (item_id) id,item_id,revision,filename,mime_type,uploaded_at,review_status,review_remarks,review_version,reviewed_at FROM audit_entry_documents WHERE audit_id=$1 ORDER BY item_id,revision DESC`,
      [id],
    );
  }
  private async auditeeAudit(
    user: ReqUser,
    id: string,
    em = this.ds.manager,
    write = false,
  ) {
    if (!['CLIENT', 'BRANCH_DESK', 'CONTRACTOR'].includes(user.roleCode))
      throw new ForbiddenException('Auditee access only');
    const audit = await em.findOne(AuditEntity, {
      where: { id },
      ...(write ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    });
    if (!audit) throw new NotFoundException('Audit not found');
    if (user.roleCode === 'CONTRACTOR') {
      if (audit.contractorUserId !== user.userId)
        throw new ForbiddenException('Not your audit');
    } else {
      const scope = await this.access.getScope(user);
      if (
        !['client', 'branches'].includes(scope.level) ||
        scope.clientId !== audit.clientId
      )
        throw new ForbiddenException('Audit is outside your company');
      if (
        scope.level === 'branches' &&
        (!audit.branchId || !scope.branchIds?.includes(audit.branchId))
      )
        throw new ForbiddenException('Audit is outside your branch');
    }
    const session = await this.session(id, em);
    if (!session || session.audit_mode !== 'ONLINE')
      throw new ForbiddenException(
        'Auditee document upload is available for Online/Virtual audits only',
      );
    if (write) {
      await this.assertReportEditable(id, em);
      if (
        session.submitted_at ||
        !['PLANNED', 'IN_PROGRESS'].includes(audit.status)
      )
        throw new ConflictException(
          'Audit already submitted; use the correction workflow',
        );
      const today = operationalDate();
      if (
        audit.uploadLockFrom &&
        audit.uploadLockUntil &&
        today >= audit.uploadLockFrom &&
        today <= audit.uploadLockUntil
      )
        throw new ConflictException(
          'Document uploads are locked during auditor review',
        );
    }
    return { audit, session };
  }
  async auditeeAssignments(user: ReqUser) {
    const qb = this.ds
      .getRepository(AuditEntity)
      .createQueryBuilder('a')
      .innerJoin(
        'audit_entry_sessions',
        's',
        "s.audit_id=a.id AND s.audit_mode='ONLINE'",
      )
      .leftJoinAndSelect('a.branch', 'branch');
    if (user.roleCode === 'CONTRACTOR')
      qb.where('a.contractorUserId=:uid', { uid: user.userId }).andWhere(
        actualAuditSql('a'),
      );
    else if (['CLIENT', 'BRANCH_DESK'].includes(user.roleCode)) {
      const scope = await this.access.getScope(user);
      if (!['client', 'branches'].includes(scope.level))
        throw new ForbiddenException('Auditee access only');
      this.access.applyToQb(qb, scope, {
        clientPath: 'a.clientId',
        branchPath: 'a.branchId',
      });
    } else throw new ForbiddenException('Auditee access only');
    return (await qb.orderBy('a.createdAt', 'DESC').getMany()).map((a) => ({
      id: a.id,
      auditCode: a.auditCode,
      periodCode: a.periodCode,
      branchName: a.branch?.branchName,
      status: a.status,
    }));
  }
  async auditeeRead(user: ReqUser, id: string) {
    const { audit, session } = await this.auditeeAudit(user, id);
    // Auditees see requirements and document-review feedback, not unpublished findings.
    const today = operationalDate();
    const uploadLocked = !!(
      audit.uploadLockFrom &&
      audit.uploadLockUntil &&
      today >= audit.uploadLockFrom &&
      today <= audit.uploadLockUntil
    );
    const items = ENTRY_CATEGORIES.filter((c) =>
      session.categories.includes(c.name),
    ).flatMap((c) => c.items.map((item) => ({ ...item, category: c.name })));
    return {
      mode: session.audit_mode,
      auditeeName: session.auditee_name,
      readonly:
        !!session.submitted_at ||
        !['PLANNED', 'IN_PROGRESS'].includes(audit.status),
      uploadLocked,
      items,
      documents: await this.latestDocuments(id),
    };
  }
  async auditeeUpload(
    user: ReqUser,
    id: string,
    itemId: string,
    file: Express.Multer.File,
  ) {
    return this.ds.transaction(async (em) => {
      const { session } = await this.auditeeAudit(user, id, em, true);
      if (!this.items(session).some((i) => i.id === itemId))
        throw new BadRequestException('Point outside audit scope');
      const filename = file.originalname
        .replace(/[^a-zA-Z0-9._ -]/g, '_')
        .slice(0, 200);
      const [row] = await em.query(
        `INSERT INTO audit_entry_documents(audit_id,item_id,revision,filename,mime_type,content,uploaded_by) SELECT $1,$2,COALESCE(MAX(revision),0)+1,$3,$4,$5,$6 FROM audit_entry_documents WHERE audit_id=$1 AND item_id=$2 RETURNING id,item_id,revision,filename,review_status,review_version`,
        [id, itemId, filename, file.mimetype, file.buffer, user.userId],
      );
      return row;
    });
  }
  async reviewDocument(
    user: ReqUser,
    id: string,
    documentId: string,
    dto: ReviewAuditEntryDocumentDto,
  ) {
    return this.ds.transaction(async (em) => {
      await this.editable(user, id, em);
      const document = (await this.latestDocuments(id, em)).find(
        (d) => d.id === documentId,
      );
      if (!document || document.review_version !== dto.version)
        throw new ConflictException(
          'Document changed; refresh before reviewing',
        );
      if (
        !['APPROVED', 'REJECTED'].includes(dto.status) ||
        (dto.status === 'REJECTED' && !dto.remarks?.trim())
      )
        throw new BadRequestException(
          'Explain the reason when requesting re-upload',
        );
      await em.query(
        `UPDATE audit_entry_documents SET review_status=$3,review_remarks=$4,review_version=review_version+1,reviewed_by=$5,reviewed_at=now() WHERE audit_id=$1 AND id=$2`,
        [id, documentId, dto.status, dto.remarks.trim(), user.userId],
      );
      return {
        item_id: document.item_id,
        status: dto.status,
        version: document.review_version + 1,
      };
    });
  }
  async documentFile(user: ReqUser, id: string, documentId: string) {
    if (user.roleCode === 'AUDITOR') await this.audit(user, id);
    else await this.auditeeAudit(user, id);
    const [file] = await this.ds.query(
      'SELECT filename,mime_type,content FROM audit_entry_documents WHERE audit_id=$1 AND id=$2',
      [id, documentId],
    );
    if (!file) throw new NotFoundException('Document not found');
    return file;
  }
}
