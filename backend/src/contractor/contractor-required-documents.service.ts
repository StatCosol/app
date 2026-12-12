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
      status: string;
      created_at: Date;
      branch_id: string | null;
      review_notes: string | null;
    }> = hasDocMonthCol
      ? await this.repo.manager.query(
          `SELECT doc_type, id, file_name, status, created_at, branch_id, review_notes
           FROM contractor_documents
           WHERE ${actualContractorDocumentSql()} AND contractor_user_id = $1 AND client_id = $2
             AND (
               doc_month = $3
               OR (doc_month IS NULL AND created_at >= $4 AND created_at < $5)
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
          `SELECT doc_type, id, file_name, status, created_at, branch_id, review_notes
           FROM contractor_documents
           WHERE ${actualContractorDocumentSql()} AND contractor_user_id = $1 AND client_id = $2
             AND created_at >= $3 AND created_at < $4
             ${branchId ? 'AND branch_id = $5' : ''}
           ORDER BY created_at DESC`,
          branchId
            ? [contractorUserId, clientId, start, gracePeriodEnd, branchId]
            : [contractorUserId, clientId, start, gracePeriodEnd],
        );

    const uploadedMap = new Map<string, (typeof uploaded)[number][]>();
    for (const doc of uploaded) {
      const key = JSON.stringify([
        includeLibrary && doc.doc_type === 'MUSTER_ROLL_REGISTER'
          ? 'MUSTER_ROLL'
          : doc.doc_type,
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
    const canonical = (code: string) =>
      code === 'MUSTER_ROLL_REGISTER' ? 'MUSTER_ROLL' : code;
    const makeItem = (entry: (typeof allDocTypes)[number]) => {
      const docs =
        uploadedMap.get(
          JSON.stringify([
            includeLibrary ? canonical(entry.docType) : entry.docType,
            entry.branchId,
          ]),
        ) ?? [];
      const approvedOrPending = docs.filter(
        (d) => d.status !== 'REJECTED' && d.status !== 'EXPIRED',
      );
      return {
        id: `${entry.dbId ?? entry.docType}:${entry.branchId ?? 'global'}`,
        docType: entry.docType,
        branchId: entry.branchId,
        isRequired: true,
        uploaded: approvedOrPending.length > 0,
        uploadedDocs: docs.map((d) => ({
          id: d.id,
          fileName: d.file_name,
          status: d.status,
          uploadedAt: d.created_at,
          branchId: d.branch_id,
          reviewNotes: d.review_notes,
        })),
      };
    };
    const items = allDocTypes.map(makeItem);

    if (!includeLibrary) return { month: resolvedMonth, items };
    // A locally configured point may be absent from the standard catalogue.
    const scheduled: Array<{
      branch_id: string;
      doc_type: string;
      item_label: string;
    }> = await this.repo.manager.query(
      `SELECT DISTINCT a.branch_id,i.doc_type,i.item_label FROM audits a JOIN audit_checklist_items i ON i.audit_id=a.id
       WHERE a.contractor_user_id=$1 AND a.client_id=$2 AND a.branch_id=ANY($3::uuid[])
       AND a.audit_type='CONTRACTOR' AND a.period_code IN ($4,$5)
       AND a.status::text NOT IN ('COMPLETED','CLOSED','CANCELLED') AND ${actualAuditSql('a')}
       AND i.evidence_kind='DOCUMENT' AND i.status <> 'NOT_APPLICABLE' AND i.doc_type IS NOT NULL
       ORDER BY a.branch_id,i.doc_type,i.item_label`,
      [
        contractorUserId,
        clientId,
        branches.filter(Boolean),
        resolvedMonth,
        `${y}-${m}`,
      ],
    );
    const additional: typeof allDocTypes = [];
    for (const branch of branches) {
      if (!branch) continue;
      const required = items.filter((i) => i.branchId === branch);
      const codes = new Set(required.map((i) => canonical(i.docType)));
      const available = [
        ...scheduled
          .filter((row) => row.branch_id === branch)
          .map((row) => row.doc_type),
        ...labels.keys(),
        ...uploaded
          .filter((d) => d.branch_id === branch)
          .map((d) => d.doc_type),
      ];
      for (const docType of available) {
        if (!docType || codes.has(canonical(docType))) continue;
        codes.add(canonical(docType));
        additional.push({ docType, branchId: branch, dbId: null });
      }
    }
    return {
      month: resolvedMonth,
      items,
      additional: additional.map((entry) => ({
        ...makeItem(entry),
        isRequired: false,
        label:
          scheduled.find(
            (row) =>
              row.branch_id === entry.branchId &&
              row.doc_type === entry.docType,
          )?.item_label || labels.get(entry.docType),
      })),
    };
  }
}
