import { AUDIT_CHECKLIST_TEMPLATES } from '../audits/audit-checklist-templates';
import {
  actualAuditSql,
  actualContractorDocumentSql,
} from '../common/actual-records';
import { Injectable, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, IsNull } from 'typeorm';
import { ContractorRequiredDocumentEntity } from './entities/contractor-required-document.entity';
import { UserEntity } from '../users/entities/user.entity';
import { BranchContractorEntity } from '../branches/entities/branch-contractor.entity';

export interface AddRequiredDocDto {
  clientId: string;
  contractorUserId: string;
  branchId?: string | null;
  docType: string;
}

/** Checklist lines the auditor works through; never documents a contractor owes. */
const AUDITOR_STEPS = new Set([
  'AUDIT_SCOPE',
  'AX_APPLICABILITY',
  'AX_SAMPLE_PLAN',
  'PREVIOUS_FINDINGS',
  'AX_EVIDENCE_INTEGRITY',
]);

@Injectable()
export class ContractorRequiredDocumentsService {
  constructor(
    @InjectRepository(ContractorRequiredDocumentEntity)
    private readonly repo: Repository<ContractorRequiredDocumentEntity>,
    @InjectRepository(UserEntity)
    private readonly usersRepo: Repository<UserEntity>,
    @InjectRepository(BranchContractorEntity)
    private readonly branchContractorRepo: Repository<BranchContractorEntity>,
  ) {}

  /** List all required doc types for a contractor under a client (optionally filtered by branch). */
  async list(clientId: string, contractorId: string, branchId?: string) {
    const qb = this.repo
      .createQueryBuilder('r')
      .where('r.client_id = :clientId', { clientId })
      .andWhere('r.contractor_user_id = :contractorId', { contractorId })
      .orderBy('r.doc_type', 'ASC');

    if (branchId) {
      qb.andWhere('(r.branch_id = :branchId OR r.branch_id IS NULL)', {
        branchId,
      });
    }

    return qb.getMany();
  }

  /** List all required doc types for a client across all contractors (for overview). */
  async listByClient(clientId: string, branchId?: string) {
    const qb = this.repo
      .createQueryBuilder('r')
      .where('r.client_id = :clientId', { clientId })
      .orderBy('r.contractor_user_id', 'ASC')
      .addOrderBy('r.doc_type', 'ASC');

    if (branchId) {
      qb.andWhere('(r.branch_id = :branchId OR r.branch_id IS NULL)', {
        branchId,
      });
    }

    return qb.getMany();
  }

  /** Add a required doc type for a contractor. */
  async add(dto: AddRequiredDocDto) {
    if (!dto.clientId || !dto.contractorUserId || !dto.docType?.trim()) {
      throw new BadRequestException(
        'clientId, contractorUserId, and docType are required',
      );
    }

    // Validate that the contractorUserId belongs to a CONTRACTOR-role user.
    // UserEntity.role has `select: false`, so we must explicitly request it.
    const contractorUser = await this.usersRepo.findOne({
      where: { id: dto.contractorUserId },
      select: ['id', 'role'],
    });
    if (!contractorUser || contractorUser.role !== 'CONTRACTOR') {
      throw new BadRequestException(
        `User ${dto.contractorUserId} is not a valid CONTRACTOR user`,
      );
    }

    // Validate the contractor is mapped to this client (and branch when set)
    // via branch_contractor; otherwise reject so a CRM/admin cannot create
    // required-doc rows for unrelated tenants/branches.
    const mapping = await this.branchContractorRepo.findOne({
      where: dto.branchId
        ? {
            clientId: dto.clientId,
            branchId: dto.branchId,
            contractorUserId: dto.contractorUserId,
          }
        : {
            clientId: dto.clientId,
            contractorUserId: dto.contractorUserId,
          },
    });
    if (!mapping) {
      throw new BadRequestException(
        'Contractor is not mapped to this client/branch',
      );
    }

    const docType = dto.docType.trim().toUpperCase();

    // Check for duplicate
    const existing = await this.repo.findOne({
      where: {
        clientId: dto.clientId,
        contractorUserId: dto.contractorUserId,
        branchId: dto.branchId || IsNull(),
        docType,
      },
    });

    if (existing) {
      return existing; // idempotent
    }

    const entity = this.repo.create({
      clientId: dto.clientId,
      contractorUserId: dto.contractorUserId,
      branchId: dto.branchId || null,
      docType,
      isRequired: true,
    });

    return this.repo.save(entity);
  }

  /** Bulk-add multiple doc types for a contractor. */
  async addBulk(
    clientId: string,
    contractorId: string,
    docTypes: string[],
    branchId?: string | null,
  ) {
    if (!docTypes?.length) {
      throw new BadRequestException(
        'docTypes array is required and must not be empty',
      );
    }

    const results: ContractorRequiredDocumentEntity[] = [];
    for (const dt of docTypes) {
      const result = await this.add({
        clientId,
        contractorUserId: contractorId,
        branchId: branchId || null,
        docType: dt,
      });
      results.push(result);
    }
    return results;
  }

  /** Remove a required doc type entry by its ID. */
  async remove(id: string, clientId: string) {
    const entity = await this.repo.findOne({ where: { id, clientId } });
    if (!entity) {
      throw new BadRequestException('Required document entry not found');
    }
    await this.repo.remove(entity);
    return { deleted: true };
  }

  /** Toggle is_required flag. */
  async toggle(id: string, clientId: string) {
    const entity = await this.repo.findOne({ where: { id, clientId } });
    if (!entity) {
      throw new BadRequestException('Required document entry not found');
    }
    entity.isRequired = !entity.isRequired;
    return this.repo.save(entity);
  }

  /**
   * Standard monthly statutory compliance documents that every contractor must
   * submit each month for their contract employees.  These are always present
   * in the checklist regardless of what the CRM has configured.
   */
  private static readonly STANDARD_MONTHLY_DOC_TYPES: ReadonlyArray<string> = [
    'WAGE_REGISTER',
    'MUSTER_ROLL',
    'OT_REGISTER',
    'PF_CHALLAN',
    'ESI_CHALLAN',
    'PT_CHALLAN',
  ];

  /**
   * Get the monthly document checklist for a contractor (contractor-facing).
   * Always returns the 6 standard monthly statutory doc types plus any
   * additional ones configured by CRM in contractor_required_documents.
   * When branchId is provided, filters required docs and uploaded docs to that branch.
   */
  async getContractorChecklist(
    contractorUserId: string,
    clientId: string,
    month?: string,
    branchId?: string,
    includeLibrary = false,
  ) {
    const now = new Date();
    const resolvedMonth =
      month?.trim() ||
      `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;

    if (
      includeLibrary &&
      branchId &&
      !(await this.branchContractorRepo.findOne({
        where: { contractorUserId, clientId, branchId },
      }))
    )
      throw new BadRequestException('Select an assigned branch');
    const [y, m] = resolvedMonth.split('-').map(Number);
    if (!y || !m || m < 1 || m > 12) {
      throw new BadRequestException('Invalid month format, expected YYYY-MM');
    }
    const start = new Date(Date.UTC(y, m - 1, 1));
    // Grace period: docs for month M can be submitted up to end of month M+1
    // (deadline is the 20th, but we use end-of-month to avoid edge cases).
    const gracePeriodEnd = new Date(Date.UTC(y, m + 1, 1));

    // DB-configured required docs for this contractor.
    // When branchId is provided: include global (null-branch) AND branch-specific docs.
    // When not provided: include everything across all branches.
    const dbRequired = await this.repo.find({
      where: branchId
        ? [
            { contractorUserId, clientId, isRequired: true, branchId },
            {
              contractorUserId,
              clientId,
              isRequired: true,
              branchId: IsNull(),
            },
          ]
        : { contractorUserId, clientId, isRequired: true },
      order: { docType: 'ASC' },
    });

    // Each branch has its own obligations, including globally configured types.
    const mappings = branchId
      ? []
      : await this.branchContractorRepo.find({
          where: { contractorUserId, clientId },
          select: ['branchId'],
        });
    const branches: Array<string | null> = branchId
      ? [branchId]
      : [...new Set(mappings.map((mapping) => mapping.branchId))];
    if (!branches.length) branches.push(null);
    const allDocTypes: Array<{
      docType: string;
      branchId: string | null;
      dbId: string | null;
    }> = [];

    for (const currentBranch of branches) {
      const requirements = dbRequired.filter(
        (r) => !r.branchId || r.branchId === currentBranch,
      );
      const types = new Set([
        ...ContractorRequiredDocumentsService.STANDARD_MONTHLY_DOC_TYPES,
        ...requirements.map((r) => r.docType),
      ]);
      if (includeLibrary) types.delete('MUSTER_ROLL_REGISTER');
      for (const docType of types) {
        const requirement =
          requirements.find(
            (r) => r.docType === docType && r.branchId === currentBranch,
          ) ?? requirements.find((r) => r.docType === docType);
        allDocTypes.push({
          docType,
          branchId: currentBranch,
          dbId: requirement?.id ?? null,
        });
      }
    }

    // Upload records for this month.
    // Uses doc_month when the column exists (safe DDL probe), otherwise falls
    // back to the created_at grace-period window so the query never fails on
    // databases that haven't had the column migration applied yet.
    const hasDocMonthCol = await this.repo.manager
      .query(
        `SELECT 1 FROM information_schema.columns
         WHERE table_name = 'contractor_documents' AND column_name = 'doc_month'
         LIMIT 1`,
      )
      .then((rows: unknown[]) => rows.length > 0)
      .catch(() => false);

    const uploaded: Array<{
      doc_type: string;
      id: string;
      file_name: string;
      file_path: string;
      status: string;
      created_at: Date;
      branch_id: string | null;
      review_notes: string | null;
    }> = hasDocMonthCol
      ? await this.repo.manager.query(
          `SELECT doc_type, id, file_name, file_path, status, created_at, branch_id, review_notes
           FROM contractor_documents
           WHERE ${actualContractorDocumentSql()} AND contractor_user_id = $1 AND client_id = $2
             AND (
               doc_month = $3
               OR (doc_month IS NULL AND created_at >= $4 AND created_at < $5 AND ${includeLibrary ? 'FALSE' : 'TRUE'})
             )
             ${branchId ? 'AND branch_id = $6' : ''}
           ORDER BY created_at DESC`,
          branchId
            ? [
                contractorUserId,
                clientId,
                resolvedMonth,
                start,
                gracePeriodEnd,
                branchId,
              ]
            : [
                contractorUserId,
                clientId,
                resolvedMonth,
                start,
                gracePeriodEnd,
              ],
        )
      : await this.repo.manager.query(
          `SELECT doc_type, id, file_name, file_path, status, created_at, branch_id, review_notes
           FROM contractor_documents
           WHERE ${actualContractorDocumentSql()} AND contractor_user_id = $1 AND client_id = $2
             AND created_at >= $3 AND created_at < $4
             ${branchId ? 'AND branch_id = $5' : ''}
           ORDER BY created_at DESC`,
          branchId
            ? [contractorUserId, clientId, start, gracePeriodEnd, branchId]
            : [contractorUserId, clientId, start, gracePeriodEnd],
        );

    const canonical = (code: string) => {
      if (
        [
          'MUSTER_ROLL_REGISTER',
          'ATTENDANCE',
          'ATTENDANCE_REGISTER',
          'WAGE_CUM_MUSTER',
        ].includes(code)
      )
        return 'MUSTER_ROLL';
      if (['INVOICE', 'CONTRACTOR_INVOICE'].includes(code))
        return 'CONTRACTOR_BILL';
      return code;
    };
    const uploadedMap = new Map<string, (typeof uploaded)[number][]>();
    for (const doc of uploaded) {
      const key = JSON.stringify([
        includeLibrary ? canonical(doc.doc_type) : doc.doc_type,
        doc.branch_id,
      ]);
      if (!uploadedMap.has(key)) uploadedMap.set(key, []);
      uploadedMap.get(key)!.push(doc);
    }

    // Keep optional evidence out of the compliance denominator and smart-upload obligations.
    const labels = new Map<string, string>();
    if (includeLibrary) {
      for (const [label, type, kind] of AUDIT_CHECKLIST_TEMPLATES.CONTRACTOR) {
        if (type && kind !== 'SITE_INSPECTION') labels.set(type, label);
      }
      for (const code of [
        'CONTRACTOR_BILL',
        'BANK_PAYMENT_PROOF',
        'REGISTER_OF_ADVANCES',
        'FORM_6A',
        'MINIMUM_WAGES_RETURNS',
        'WEEKLY_OFF_RECORD',
        'PF_ALLOTMENT_CODE',
        'PF_INDIVIDUAL_NUMBERS',
        'PF_NOMINATION',
        'ESI_CODE',
        'ESI_EMPLOYEE_CARDS',
        'ESI_FORM7',
        'ACCIDENT_REGISTER',
        'ESI_CARDS_SIGNED',
        'BONUS_FORM_D',
        'FULL_FINAL_SETTLEMENT',
        'WORK_ORDER',
        'PF_ECR',
        'ESI_CONTRIBUTION',
        'CREDIT_NOTE',
        'DEBIT_NOTE',
      ])
        labels.set(code, '');
    }
    const makeItem = (entry: (typeof allDocTypes)[number]) => {
      const docs =
        uploadedMap.get(
          JSON.stringify([
            includeLibrary ? canonical(entry.docType) : entry.docType,
            entry.branchId,
          ]),
        ) ?? [];
      const approvedOrPending = (
        includeLibrary ? docs.slice(0, 1) : docs
      ).filter((d) => d.status !== 'REJECTED' && d.status !== 'EXPIRED');
      return {
        id: `${entry.dbId ?? entry.docType}:${entry.branchId ?? 'global'}`,
        docType: entry.docType,
        branchId: entry.branchId,
        isRequired: true,
        uploaded: approvedOrPending.length > 0,
        uploadedDocs: docs.map((d) => ({
          id: d.id,
          fileName: d.file_name,
          ...(includeLibrary ? { filePath: d.file_path } : {}),
          status: d.status,
          uploadedAt: d.created_at,
          branchId: d.branch_id,
          reviewNotes: d.review_notes,
        })),
      };
    };
    const items = allDocTypes.map(makeItem);

    if (!includeLibrary) return { month: resolvedMonth, items };
    // Monthly obligations exist even if the auditor has no assignment.
    // A saved checklist supersedes the template, including its N/A decisions.
    const assigned: Array<{
      branch_id: string;
      doc_type: string | null;
      item_label: string;
      audit_code: string;
      empty: boolean;
    }> = await this.repo.manager.query(
      `SELECT DISTINCT a.branch_id,a.audit_code,i.doc_type,i.item_label,
         NOT EXISTS(SELECT 1 FROM audit_checklist_items saved WHERE saved.audit_id=a.id) AS empty
       FROM audits a LEFT JOIN audit_checklist_items i ON i.audit_id=a.id
         AND i.evidence_kind='DOCUMENT' AND i.is_required AND i.status <> 'NOT_APPLICABLE' AND i.doc_type IS NOT NULL
       WHERE a.contractor_user_id=$1 AND a.client_id=$2 AND a.branch_id=ANY($3::uuid[])
         AND a.audit_type='CONTRACTOR' AND a.period_code IN ($4,$5)
         AND a.status::text NOT IN ('COMPLETED','CLOSED','CANCELLED') AND ${actualAuditSql('a')}
         -- A statutory checklist replaces these points; its own screen lists them.
         AND NOT EXISTS(SELECT 1 FROM audit_entry_sessions s WHERE s.audit_id=a.id)
       ORDER BY a.branch_id,a.audit_code,i.doc_type`,
      [
        contractorUserId,
        clientId,
        branches.filter(Boolean),
        resolvedMonth,
        `${y}-${m}`,
      ],
    );
    const required: Array<
      ReturnType<typeof makeItem> & {
        monthly: boolean;
        auditCodes: string[];
        label?: string;
      }
    > = [];
    const additional: typeof required = [];
    for (const branchId of branches) {
      if (!branchId) continue;
      const monthly = new Set(
        allDocTypes
          .filter((d) => d.branchId === branchId)
          .map((d) => canonical(d.docType)),
      );
      monthly.add('CONTRACTOR_BILL');
      const points = new Map<string, { label: string; audits: Set<string> }>();
      for (const row of assigned.filter((r) => r.branch_id === branchId)) {
        const add = (code: string, label: string) => {
          const key = canonical(code);
          const point = points.get(key) ?? { label, audits: new Set<string>() };
          point.audits.add(row.audit_code || 'Assigned audit');
          points.set(key, point);
        };
        if (row.empty) {
          for (const [
            label,
            code,
            kind,
          ] of AUDIT_CHECKLIST_TEMPLATES.CONTRACTOR) {
            if (code && kind !== 'SITE_INSPECTION' && !AUDITOR_STEPS.has(code))
              add(code, label);
          }
        } else if (row.doc_type && !AUDITOR_STEPS.has(row.doc_type))
          add(row.doc_type, row.item_label);
      }
      const types = new Set([
        ...monthly,
        ...points.keys(),
        ...[...labels.keys()].map(canonical),
        ...uploaded
          .filter((d) => d.branch_id === branchId)
          .map((d) => canonical(d.doc_type)),
      ]);
      for (const docType of types) {
        const point = points.get(docType);
        const isRequired = monthly.has(docType) || !!point;
        const original = allDocTypes.find(
          (d) => d.branchId === branchId && canonical(d.docType) === docType,
        );
        const row = {
          ...makeItem({ branchId, docType, dbId: original?.dbId ?? null }),
          isRequired,
          monthly: monthly.has(docType),
          auditCodes: [...(point?.audits ?? [])],
          label: monthly.has(docType)
            ? undefined
            : point?.label || labels.get(docType),
        };
        if (isRequired) required.push(row);
        else additional.push(row);
      }
    }
    return { month: resolvedMonth, items: required, additional };
  }
}
