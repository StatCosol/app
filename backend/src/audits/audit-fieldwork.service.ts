import { syncCheckpointTask } from './audit-checkpoint-task';
import { resolveStoredUploadPath } from '../common/stored-upload-path';
import { AuditDocumentReviewService } from './audit-document-review.service';
import {
  documentsForItem,
  CopilotDocument,
  mappedEvidenceToken,
} from './copilot/audit-copilot-rules';
import {
  isTestAudit,
  isTestContractorDocument,
} from '../common/actual-records';
import { auditContentWritable } from './audit-content-writable';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { mkdir, unlink, writeFile, readFile } from 'fs/promises';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { ReqUser } from '../access/access-scope.service';
import { assertClientRecord } from '../common/portal-client-scope';
import { assertSafeFile } from '../common/safe-upload';
import {
  ensureAuditChecklist,
  auditChecklistEntries,
  missingChecklistEntries,
  appendMissingAuditChecklist,
} from './audit-checklist-template.helpers';
import {
  AddFieldworkItemDto,
  ReviewFieldworkDto,
  UploadFieldworkEvidenceDto,
} from './dto/audit-fieldwork.dto';

const SITE_TYPES = new Set([
  'EMERGENCY_EVACUATION',
  'FIRE_EQUIPMENT',
  'MACHINE_GUARDING',
  'ELECTRICAL_SAFETY',
  'FIRST_AID_BOX',
  'HOUSEKEEPING',
  'CRECHE_FACILITY',
  'LOAD_SAFETY',
  'STORAGE_RACK_INSPECTION',
  'WAREHOUSE_FIRE_SAFETY',
  'MATERIAL_HANDLING',
  'STORAGE_CONDITIONS',
  'WAREHOUSE_SECURITY',
]);
@Injectable()
export class AuditFieldworkService {
  constructor(
    private readonly db: DataSource,
    private readonly documents: AuditDocumentReviewService,
  ) {}
  private async audit(
    user: ReqUser,
    id: string,
    db = this.db.manager,
    lock = false,
  ) {
    const [a] = await db.query(
      `SELECT a.*, c.client_name AS "clientName", b.branchname AS "branchName" FROM audits a JOIN clients c ON c.id=a.client_id LEFT JOIN client_branches b ON b.id=a.branch_id WHERE a.id=$1 ${lock ? 'FOR UPDATE OF a' : ''}`,
      [id],
    );
    if (!a) throw new NotFoundException('Audit not found');
    if (user.roleCode === 'AUDITOR') {
      if (a.assigned_auditor_id !== (user.userId || user.id))
        throw new ForbiddenException('Not your assigned audit');
    } else if (user.roleCode === 'CLIENT') {
      await assertClientRecord(db, user, a.client_id, a.branch_id);
    } else
      throw new ForbiddenException(
        'Client or assigned auditor access required',
      );
    return a;
  }
  private async writable(a: any, db: EntityManager) {
    const [report] = await db.query(
      'SELECT status, held_at FROM audit_reports WHERE audit_id=$1 ORDER BY updated_at DESC, created_at DESC LIMIT 1',
      [a.id],
    );
    return auditContentWritable(a.status, report);
  }
  private async assertWritable(a: any, db: EntityManager) {
    if (!(await this.writable(a, db)))
      throw new BadRequestException(
        'This audit is read-only. Ask the audit manager to reopen it before making changes.',
      );
  }
  async workspace(user: ReqUser, id: string) {
    const a = await this.audit(user, id);
    const canEdit = await this.writable(a, this.db.manager);
    // Existing scheduled audits may predate automatic checklist creation.
    if (canEdit)
      await this.db.transaction(async (db) => {
        const locked = await this.audit(user, id, db, true);
        await this.assertWritable(locked, db);
        await ensureAuditChecklist(db, {
          id,
          clientId: a.client_id,
          auditType: a.audit_type,
          contractorUserId: a.contractor_user_id,
        });
      });
    const items = await this.db.query(
      `SELECT i.id, i.item_label AS "itemLabel", i.doc_type AS "docType", i.status, i.remarks, i.automated_remarks AS "automatedRemarks", i.automation_reviewed AS "automationReviewed", i.linked_doc_id AS "linkedDocId", i.linked_doc_table AS "linkedDocTable", i.evidence_revision AS revision, i.evidence_kind AS kind, i.reviewed_at AS "reviewedAt", u.name AS "reviewedByName" FROM audit_checklist_items i LEFT JOIN users u ON u.id=i.reviewed_by WHERE i.audit_id=$1 ORDER BY i.sort_order,i.created_at,i.id`,
      [id],
    );
    const evidence = await this.db.query(
      `SELECT e.id, e.item_id AS "itemId", e.file_name AS "fileName", e.mime_type AS "mimeType", e.file_size AS "fileSize", e.description,e.location,e.uploaded_role AS "uploadedRole",e.revision,e.created_at AS "createdAt",u.name AS "uploadedByName" FROM audit_item_evidence e JOIN users u ON u.id=e.uploaded_by WHERE e.audit_id=$1 ORDER BY e.created_at DESC,e.id`,
      [id],
    );
    // Reuse the authorized audit/branch/contractor/period listing. Reading a
    // mapped file does not copy it, approve it or change checklist decisions.
    const listed =
      user.roleCode === 'AUDITOR'
        ? await this.documents.listDocumentsForAudit(user, id)
        : { branchDocuments: [], contractorDocuments: [] };
    const test = isTestAudit({
      notes: a.notes,
      auditCode: a.audit_code,
      branchId: a.branch_id,
    });
    const documents = [
      ...listed.branchDocuments,
      ...listed.contractorDocuments,
    ].filter(
      (d: any) => isTestContractorDocument(d.fileName, d.title) === test,
    );
    const history = await this.db.query(
      `SELECT r.id,r.item_id AS "itemId",r.decision,r.remarks,r.evidence_revision AS revision,r.created_at AS "createdAt",u.name AS "reviewedByName" FROM audit_item_reviews r JOIN users u ON u.id=r.reviewed_by WHERE r.audit_id=$1 ORDER BY r.created_at DESC,r.id`,
      [id],
    );
    return {
      audit: {
        id: a.id,
        code: a.audit_code,
        type: a.audit_type,
        status: a.status,
        clientName: a.clientName,
        branchName: a.branchName,
        period: a.period_code,
        dueDate: a.due_date,
      },
      canEdit,
      availablePoints: canEdit
        ? missingChecklistEntries(
            await auditChecklistEntries(
              {
                id,
                clientId: a.client_id,
                auditType: a.audit_type,
                contractorUserId: a.contractor_user_id,
              },
              this.db.manager,
            ),
            items,
          ).length
        : 0,
      items: items.map((i) => {
        // Reviewed points retain the audit-owned snapshot, never a replacement
        // displayed under the earlier decision.
        const mapped = ['PENDING', 'UPLOADED'].includes(i.status)
          ? documentsForItem(i, documents as unknown as CopilotDocument[])
          : [];
        return {
          ...i,
          kind:
            i.kind === 'SITE_INSPECTION' || SITE_TYPES.has(i.docType)
              ? 'SITE_INSPECTION'
              : 'DOCUMENT',
          mappedEvidenceToken: mappedEvidenceToken(mapped),
          evidence: [
            ...mapped.map((d: any) => ({
              id: `${d.sourceTable}:${d.id}`,
              fileName: d.fileName || d.title || d.docType,
              mimeType: d.fileType || 'application/octet-stream',
              fileSize: d.fileSize || 0,
              description:
                'Mapped uploaded document; verify its contents for this checklist point.',
              uploadedRole:
                d.sourceTable === 'contractor_documents'
                  ? 'CONTRACTOR'
                  : 'CLIENT',
              uploadedByName: d.contractorName || d.uploadedByName || '',
              createdAt: d.createdAt,
              revision: i.revision,
              url: `/api/v1/files/download?p=${encodeURIComponent(d.filePath)}`,
            })),
            ...evidence
              .filter((e) => e.itemId === i.id)
              .map((e) => ({
                ...e,
                url: `/api/v1/audit-fieldwork/${id}/evidence/${e.id}/file`,
              })),
          ],
          history: history.filter((h) => h.itemId === i.id),
        };
      }),
    };
  }
  async refreshChecklist(user: ReqUser, id: string) {
    if (user.roleCode !== 'AUDITOR')
      throw new ForbiddenException(
        'Only the assigned auditor can update the checklist',
      );
    return this.db.transaction(async (db) => {
      const a = await this.audit(user, id, db, true);
      await this.assertWritable(a, db);
      return appendMissingAuditChecklist(db, {
        id,
        clientId: a.client_id,
        auditType: a.audit_type,
        contractorUserId: a.contractor_user_id,
      });
    });
  }
  async add(user: ReqUser, id: string, body: AddFieldworkItemDto) {
    if (user.roleCode !== 'AUDITOR')
      throw new ForbiddenException(
        'Only the assigned auditor can add inspection points',
      );
    if (body.label.trim().length < 3)
      throw new BadRequestException('Enter an audit point');
    return this.db.transaction(async (db) => {
      const a = await this.audit(user, id, db, true);
      await this.assertWritable(a, db);
      await ensureAuditChecklist(db, {
        id,
        clientId: a.client_id,
        auditType: a.audit_type,
        contractorUserId: a.contractor_user_id,
      });
      const [item] = await db.query(
        `INSERT INTO audit_checklist_items(audit_id,item_label,evidence_kind,status,is_required,sort_order) SELECT $1,$2,$3,'PENDING',TRUE,COALESCE(MAX(sort_order),0)+1 FROM audit_checklist_items WHERE audit_id=$1 RETURNING id`,
        [id, body.label.trim(), body.kind],
      );
      return item;
    });
  }
  async upload(
    user: ReqUser,
    id: string,
    itemId: string,
    body: UploadFieldworkEvidenceDto,
    file: Express.Multer.File,
  ) {
    assertSafeFile(
      file,
      !['.txt', '.csv'].includes(
        path.extname(file?.originalname || '').toLowerCase(),
      ),
    );
    if (body.description.trim().length < 5)
      throw new BadRequestException(
        'Describe the document or site observation',
      );
    let savedPath: string | null = null;
    try {
      return await this.db.transaction(async (db) => {
        const a = await this.audit(user, id, db, true);
        await this.assertWritable(a, db);
        const [item] = await db.query(
          'SELECT * FROM audit_checklist_items WHERE id=$1 AND audit_id=$2 FOR UPDATE',
          [itemId, id],
        );
        if (!item) throw new NotFoundException('Audit point not found');
        const name =
          randomUUID() + path.extname(file.originalname).toLowerCase();
        const root = path.resolve(process.cwd(), 'uploads', 'audit-evidence');
        await mkdir(root, { recursive: true });
        savedPath = path.join(root, name);
        await writeFile(savedPath, file.buffer, { flag: 'wx' });
        const revision = item.evidence_revision + 1;
        const [e] = await db.query(
          `INSERT INTO audit_item_evidence(audit_id,item_id,file_name,stored_name,mime_type,file_size,description,location,uploaded_by,uploaded_role,revision) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
          [
            id,
            itemId,
            path.basename(file.originalname).slice(0, 255),
            name,
            file.mimetype,
            file.size,
            body.description.trim(),
            body.location?.trim() || null,
            user.userId || user.id,
            user.roleCode,
            revision,
          ],
        );
        await db.query(
          `UPDATE audit_checklist_items SET status='UPLOADED',evidence_revision=$2,reviewed_by=NULL,reviewed_at=NULL,automation_reviewed=FALSE,updated_at=now() WHERE id=$1`,
          [itemId, revision],
        );
        await syncCheckpointTask(db, id);
        return e;
      });
    } catch (error) {
      if (savedPath) await unlink(savedPath).catch(() => {});
      throw error;
    }
  }
  async review(
    user: ReqUser,
    id: string,
    itemId: string,
    body: ReviewFieldworkDto,
  ) {
    if (user.roleCode !== 'AUDITOR')
      throw new ForbiddenException(
        'Only the assigned auditor can verify evidence',
      );
    if (body.remarks.trim().length < 5)
      throw new BadRequestException('Write remarks supporting your decision');
    const listed = await this.documents.listDocumentsForAudit(user, id);
    const savedPaths: string[] = [];
    try {
      return await this.db.transaction(async (db) => {
        const a = await this.audit(user, id, db, true);
        await this.assertWritable(a, db);
        const [item] = await db.query(
          'SELECT * FROM audit_checklist_items WHERE id=$1 AND audit_id=$2 FOR UPDATE',
          [itemId, id],
        );
        if (!item) throw new NotFoundException('Audit point not found');
        if (item.evidence_revision !== body.revision)
          throw new ConflictException(
            'New evidence was uploaded. Refresh and review it before saving your decision.',
          );
        if (
          item.automated_remarks &&
          !body.automationReviewed &&
          body.decision !== 'PENDING'
        )
          throw new BadRequestException(
            'Review the generated remarks before confirming your decision',
          );
        const test = isTestAudit({
          notes: a.notes,
          auditCode: a.audit_code,
          branchId: a.branch_id,
        });
        const docs = [
          ...listed.branchDocuments,
          ...listed.contractorDocuments,
        ].filter(
          (d: any) => isTestContractorDocument(d.fileName, d.title) === test,
        );
        const mapped: any[] = ['PENDING', 'UPLOADED'].includes(item.status)
          ? documentsForItem(
              {
                itemLabel: item.item_label,
                docType: item.doc_type,
                linkedDocId: item.linked_doc_id,
                linkedDocTable: item.linked_doc_table,
              },
              docs as any,
            )
          : [];
        if (mappedEvidenceToken(mapped) !== (body.mappedEvidenceToken || ''))
          throw new ConflictException(
            'Mapped evidence changed. Refresh and review the current documents.',
          );
        for (const doc of mapped) {
          // The table name comes only from the authorized listing, not the request.
          if (
            !['branch_documents', 'contractor_documents'].includes(
              doc.sourceTable,
            )
          )
            throw new BadRequestException('Invalid document source');
          const [current] = await db.query(
            `SELECT file_path FROM ${doc.sourceTable} WHERE id=$1 FOR SHARE`,
            [doc.id],
          );
          if (
            !current ||
            current.file_path !== (doc.originalFilePath || doc.filePath)
          )
            throw new ConflictException(
              'Mapped evidence changed. Refresh and review the current documents.',
            );
        }
        if (body.decision !== 'PENDING' && mapped.length) {
          const root = path.resolve(process.cwd(), 'uploads', 'audit-evidence');
          await mkdir(root, { recursive: true });
          const revision = item.evidence_revision + 1;
          for (const doc of mapped) {
            const buffer = await readFile(
              resolveStoredUploadPath(doc.filePath),
            );
            const name =
              randomUUID() + path.extname(doc.fileName || '').toLowerCase();
            const target = path.join(root, name);
            await writeFile(target, buffer, { flag: 'wx' });
            savedPaths.push(target);
            await db.query(
              `INSERT INTO audit_item_evidence(audit_id,item_id,file_name,stored_name,mime_type,file_size,description,uploaded_by,uploaded_role,revision) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
              [
                id,
                itemId,
                path
                  .basename(doc.fileName || doc.title || 'document')
                  .slice(0, 255),
                name,
                doc.fileType || 'application/octet-stream',
                buffer.length,
                `Snapshot of mapped ${doc.sourceTable} document ${doc.id}, reviewed by auditor`,
                user.userId || user.id,
                'AUDITOR',
                revision,
              ],
            );
          }
          await db.query(
            'UPDATE audit_checklist_items SET evidence_revision=$2 WHERE id=$1',
            [itemId, revision],
          );
          body = { ...body, revision };
        }
        await db.query(
          `UPDATE audit_checklist_items SET status=$2,remarks=$3,automation_reviewed=$4,reviewed_by=$5,reviewed_at=now(),updated_at=now() WHERE id=$1`,
          [
            itemId,
            body.decision,
            body.remarks.trim(),
            !!body.automationReviewed,
            user.userId || user.id,
          ],
        );
        await db.query(
          `INSERT INTO audit_item_reviews(audit_id,item_id,decision,remarks,evidence_revision,reviewed_by) VALUES($1,$2,$3,$4,$5,$6)`,
          [
            id,
            itemId,
            body.decision,
            body.remarks.trim(),
            body.revision,
            user.userId || user.id,
          ],
        );
        await syncCheckpointTask(db, id);
        return { saved: true };
      });
    } catch (error) {
      await Promise.all(savedPaths.map((p) => unlink(p).catch(() => {})));
      throw error;
    }
  }
  async file(user: ReqUser, id: string, evidenceId: string) {
    await this.audit(user, id);
    const [e] = await this.db.query(
      'SELECT stored_name,file_name FROM audit_item_evidence WHERE id=$1 AND audit_id=$2',
      [evidenceId, id],
    );
    if (!e) throw new NotFoundException('Evidence not found');
    if (path.basename(e.stored_name) !== e.stored_name)
      throw new BadRequestException('Invalid evidence path');
    return {
      path: path.resolve(
        process.cwd(),
        'uploads',
        'audit-evidence',
        e.stored_name,
      ),
      name: e.file_name,
    };
  }
}
