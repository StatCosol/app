import { actualContractorDocumentSql } from '../common/actual-records';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PayrollPrecheckService } from '../payroll/precheck/payroll-precheck.service';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { AccessScopeService, ReqUser } from '../access/access-scope.service';
import { ContractorMcdComputationEntity } from './entities/contractor-mcd-computation.entity';

export interface PayrollVersion {
  id: string;
  client_id: string;
  branch_id: string | null;
  contractor_user_id: string;
  period_month: string;
  version: number;
  is_current: boolean;
  status: string;
  invoice_review?: string;
  declared_bill?: { proof: string; wages: number };
  evidence?: {
    proof: string;
    type: string;
    fileName: string;
    status: string;
    comparison: string | null;
  }[];
  rows_snapshot: ContractorMcdComputationEntity[];
  branch_name?: string;
  contractor_name?: string;
  created_by: string;
  approved_by: string | null;
  verified_by: string | null;
}

export const PUBLISHED_PAYROLL = ['CRM_APPROVED', 'VERIFIED_LOCKED'];
export const DRAFT_PAYROLL_ROLES = [
  'CONTRACTOR',
  'CRM',
  'ADMIN',
  'CLIENT',
  'BRANCH_DESK',
  'AUDITOR',
];
export const auditorPayrollScope = (alias: string, parameter: string) =>
  `EXISTS (SELECT 1 FROM audits pa WHERE pa.assigned_auditor_id=${parameter} AND pa.client_id=${alias}.client_id AND (pa.branch_id IS NULL OR pa.branch_id=${alias}.branch_id) AND (pa.contractor_user_id IS NULL OR pa.contractor_user_id=${alias}.contractor_user_id))`;

@Injectable()
export class ContractorPayrollWorkflowService {
  constructor(
    @InjectRepository(ContractorMcdComputationEntity)
    private readonly repo: Repository<ContractorMcdComputationEntity>,
    private readonly scope: AccessScopeService,
    @Optional() private readonly precheck?: PayrollPrecheckService,
  ) {}

  // Both recalculation and state changes take this lock, including the first
  // version where no row exists yet. Snapshot and live rows commit together.
  async lock(
    manager: EntityManager,
    key: Pick<
      PayrollVersion,
      'client_id' | 'branch_id' | 'contractor_user_id' | 'period_month'
    >,
  ) {
    await manager.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      [
        [
          key.client_id,
          key.contractor_user_id,
          key.branch_id || '',
          key.period_month,
        ]
          .join(':')
          .toLowerCase(),
      ],
    );
  }

  async saveDraft(
    user: ReqUser,
    key: Pick<
      PayrollVersion,
      'client_id' | 'branch_id' | 'contractor_user_id' | 'period_month'
    >,
    calculate: () => Promise<ContractorMcdComputationEntity[]>,
    beforeCalculate?: (manager: EntityManager) => Promise<void>,
    /**
     * Join the caller's transaction instead of opening one. The caller then
     * owns the commit and must run precheckQuietly once it has committed.
     */
    joined?: EntityManager,
  ) {
    const work = async (manager: EntityManager) => {
      await this.lock(manager, key);
      const [previous]: PayrollVersion[] = await manager.query(
        `SELECT * FROM contractor_payroll_versions WHERE client_id=$1 AND contractor_user_id=$2
         AND branch_id IS NOT DISTINCT FROM $3::uuid AND period_month=$4 AND is_current FOR UPDATE`,
        [
          key.client_id,
          key.contractor_user_id,
          key.branch_id,
          key.period_month,
        ],
      );
      if (
        previous &&
        !['DRAFT', 'RETURNED', 'REOPENED'].includes(previous.status)
      ) {
        throw new ConflictException(
          'Payroll is under review or approved. Return or reopen it before recalculating.',
        );
      }
      if (beforeCalculate) await beforeCalculate(manager);
      const output = await calculate();
      const rowsRepo = manager.getRepository(ContractorMcdComputationEntity);
      await rowsRepo
        .createQueryBuilder()
        .delete()
        .where(
          'client_id=:client AND contractor_user_id=:contractor AND branch_id IS NOT DISTINCT FROM :branch::uuid AND period_month=:period',
          {
            client: key.client_id,
            contractor: key.contractor_user_id,
            branch: key.branch_id,
            period: key.period_month,
          },
        )
        .execute();
      const saved = await rowsRepo.save(output);
      if (previous)
        await manager.query(
          'UPDATE contractor_payroll_versions SET is_current=false WHERE id=$1',
          [previous.id],
        );
      const [version]: PayrollVersion[] = await manager.query(
        `INSERT INTO contractor_payroll_versions (client_id,branch_id,contractor_user_id,period_month,version,rows_snapshot,created_by)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7) RETURNING *`,
        [
          key.client_id,
          key.branch_id,
          key.contractor_user_id,
          key.period_month,
          (previous?.version || 0) + 1,
          JSON.stringify(saved),
          user.id,
        ],
      );
      await this.event(
        manager,
        version.id,
        user,
        'GENERATED',
        'Attendance calculated into a new draft version',
      );
      return { saved, version: this.summary(version, user) };
    };
    if (joined) return work(joined);
    const result = await this.repo.manager.transaction(work);
    await this.precheckQuietly(user, result.version?.id);
    return result;
  }

  /** Pre-release check on a freshly computed version (never fails compute). */
  async precheckQuietly(user: ReqUser, versionId?: string | null) {
    if (this.precheck && versionId)
      await this.precheck.checkQuietly('CONTRACTOR_VERSION', versionId, user);
  }

  /** Load a version the caller may see (same scope rules as the workflow). */
  async findAccessible(user: ReqUser, id: string): Promise<PayrollVersion> {
    const [version]: PayrollVersion[] = await this.repo.manager.query(
      'SELECT * FROM contractor_payroll_versions WHERE id=$1',
      [id],
    );
    if (!version) throw new NotFoundException('Payroll version not found');
    await this.assertAccess(user, version);
    return version;
  }

  async clients(user: ReqUser) {
    if (user.roleCode !== 'CCO') return this.scope.listAllowedClients(user);
    const allowed = new Set(
      await this.scope.getCcoClientIds(user.userId ?? user.id),
    );
    if (!allowed.size) return [];
    return (await this.scope.listAllowedClients(user)).filter((client) =>
      allowed.has(client.id),
    );
  }

  async list(user: ReqUser, query: Record<string, string>) {
    const clientId = this.scope.resolveClientId(user, query.clientId);
    if (!clientId) throw new BadRequestException('Select a client');
    await this.scope.assertClientAllowed(user, clientId);
    if (user.roleCode === 'CCO') {
      await this.scope.assertCcoClientAllowed(user, clientId);
      if (query.branchId)
        await this.scope.assertCcoBranchAllowed(user, query.branchId);
    }
    const scope = await this.scope.getScope(user);
    const params: unknown[] = [clientId];
    const where = ['client_id=$1', 'is_current'];
    if (user.roleCode === 'AUDITOR') {
      params.push(user.id);
      where.push(auditorPayrollScope('v', '$' + params.length));
    }
    if (scope.level === 'branches') {
      params.push(scope.branchIds || []);
      where.push(`branch_id=ANY($${params.length}::uuid[])`);
    }
    if (user.roleCode === 'CONTRACTOR') {
      params.push(user.id);
      where.push(`contractor_user_id=$${params.length}`);
    }
    for (const [field, column] of [
      ['periodMonth', 'period_month'],
      ['branchId', 'branch_id'],
      ['contractorUserId', 'contractor_user_id'],
    ]) {
      if (query[field]) {
        params.push(query[field]);
        where.push(`${column}=$${params.length}`);
      }
    }
    if (!DRAFT_PAYROLL_ROLES.includes(user.roleCode))
      where.push("status IN ('CRM_APPROVED','VERIFIED_LOCKED')");
    const offset = Number(query.offset || 0);
    if (!Number.isSafeInteger(offset) || offset < 0)
      throw new BadRequestException('Invalid page offset');
    params.push(offset);
    const versions: PayrollVersion[] = await this.repo.manager.query(
      `SELECT v.*, (SELECT branchname FROM client_branches WHERE id=v.branch_id) AS branch_name, (SELECT name FROM users WHERE id=v.contractor_user_id) AS contractor_name,
        (SELECT reason FROM contractor_payroll_events WHERE version_id=v.id AND action='INVOICE_CHECK' ORDER BY created_at DESC LIMIT 1) AS invoice_review,
        (SELECT CASE WHEN action <> 'BILL_RETURNED' THEN json_build_object('proof',reason::jsonb->>'billProof','wages',reason::jsonb->'wages') END FROM contractor_payroll_events WHERE version_id=v.id AND action IN ('BILL_SUBMITTED','BILL_RETURNED','BILL_APPROVED') ORDER BY created_at DESC,id DESC LIMIT 1) AS declared_bill,
        (SELECT json_agg(json_build_object('proof',md5(d.id::text || ':' || d.file_path),'type',d.doc_type,'fileName',d.file_name,'status',d.status,
        'comparison',(SELECT pc.result->>'status' FROM payroll_document_checks pc WHERE pc.document_id=d.id AND pc.file_path=d.file_path AND pc.payroll_version_id=v.id ORDER BY pc.created_at DESC LIMIT 1)) ORDER BY d.created_at DESC,d.id DESC)
        FROM contractor_documents d WHERE d.client_id=v.client_id AND d.contractor_user_id=v.contractor_user_id
        AND d.uploaded_by_user_id=v.contractor_user_id AND d.branch_id=v.branch_id AND d.doc_month=v.period_month AND ${actualContractorDocumentSql('d')}
        AND d.doc_type IN ('CONTRACTOR_BILL','INVOICE','CONTRACTOR_INVOICE','BANK_PAYMENT_PROOF','PAYMENT_PROOF','PF_ECR','PF_CHALLAN','ESI_CHALLAN','PT_CHALLAN','ESI_CONTRIBUTION','WAGE_REGISTER','MUSTER_ROLL','MUSTER_ROLL_REGISTER','ATTENDANCE','ATTENDANCE_REGISTER','WAGE_CUM_MUSTER','OT_REGISTER','CREDIT_NOTE','DEBIT_NOTE')) AS evidence
        FROM contractor_payroll_versions v WHERE ${where.join(' AND ')} ORDER BY period_month DESC, created_at DESC, id DESC LIMIT 101 OFFSET $${params.length}`,
      params,
    );
    return {
      data: versions.slice(0, 100).map((v) => this.summary(v, user)),
      hasMore: versions.length > 100,
    };
  }

  private async assertAccess(user: ReqUser, version: PayrollVersion) {
    await this.scope.assertClientAllowed(user, version.client_id);
    if (user.roleCode === 'CCO') {
      await this.scope.assertCcoClientAllowed(user, version.client_id);
      if (version.branch_id)
        await this.scope.assertCcoBranchAllowed(user, version.branch_id);
    }
    if (version.branch_id)
      await this.scope.assertBranchAllowed(user, version.branch_id);
    if (user.roleCode === 'AUDITOR') {
      const [allowed] = await this.repo.manager.query(
        'SELECT 1 FROM contractor_payroll_versions v WHERE v.id=$1 AND ' +
          auditorPayrollScope('v', '$2'),
        [version.id, user.id],
      );
      if (!allowed)
        throw new ForbiddenException('Payroll is outside your assigned audit');
    }
    const scope = await this.scope.getScope(user);
    if (
      scope.level === 'branches' &&
      (!version.branch_id || !scope.branchIds?.includes(version.branch_id))
    ) {
      throw new ForbiddenException('Payroll is outside your assigned branches');
    }
    if (
      user.roleCode === 'CONTRACTOR' &&
      version.contractor_user_id !== user.id
    ) {
      throw new ForbiddenException('Payroll belongs to another contractor');
    }
  }

  allowedActions(version: PayrollVersion, user: ReqUser): string[] {
    if (!version.is_current) return [];
    const role = user.roleCode;
    const actions: string[] = [];
    if (role === 'CONTRACTOR' && version.status === 'DRAFT')
      actions.push('submit');
    if (role === 'CRM' && version.status === 'SUBMITTED')
      actions.push('approve', 'return');
    if (
      role === 'AUDITOR' &&
      version.status === 'CRM_APPROVED' &&
      version.approved_by !== user.id &&
      version.created_by !== user.id
    )
      actions.push('verify', 'return');
    if (
      ['ADMIN', 'CCO'].includes(role) &&
      PUBLISHED_PAYROLL.includes(version.status)
    )
      actions.push('reopen');
    return actions;
  }

  // Independent of the audit calendar. Never calculate, approve or pay from invoice values.
  private async monthlyCheck(
    manager: EntityManager,
    version: PayrollVersion,
    action: string,
    check?: { invoice?: string; wages?: number },
  ) {
    const scope = [
      version.client_id,
      version.contractor_user_id,
      version.branch_id,
      version.period_month,
    ];
    const [batch] = await manager.query(
      'SELECT id,status,source,source_document_id FROM contractor_attendance_batches WHERE client_id=$1 AND contractor_user_id=$2 AND branch_id=$3 AND period_month=$4 AND is_current FOR SHARE',
      scope,
    );
    if (batch?.status !== 'APPROVED')
      throw new ConflictException(
        'Branch-approved attendance is required before submitting payroll',
      );
    const docs: Array<{
      id: string;
      proof: string;
      bill: boolean;
      status: string;
      file_name: string;
    }> = await manager.query(
      `SELECT d.id,d.status,d.file_name,md5(d.id::text || ':' || d.file_path) AS proof,
       d.doc_type IN ('CONTRACTOR_BILL','INVOICE','CONTRACTOR_INVOICE') AS bill
       FROM contractor_documents d WHERE d.client_id=$1 AND d.contractor_user_id=$2 AND d.uploaded_by_user_id=$2
       AND d.branch_id=$3 AND d.doc_month=$4 AND ${actualContractorDocumentSql('d')}
       AND d.doc_type IN ('CONTRACTOR_BILL','INVOICE','CONTRACTOR_INVOICE','MUSTER_ROLL','MUSTER_ROLL_REGISTER','ATTENDANCE','ATTENDANCE_REGISTER','WAGE_CUM_MUSTER')
       ORDER BY d.created_at DESC,d.id DESC FOR SHARE`,
      scope,
    );
    const attendance = docs.find(
      (d) =>
        !d.bill &&
        (batch.source === 'SYSTEM' || batch.source_document_id === d.id),
    );
    const invoice = docs.find((d) => d.bill);
    const usable = (d: { status: string; proof: string }) =>
      !!d.proof &&
      ['APPROVED', 'PENDING_REVIEW', 'UPLOADED', 'PENDING'].includes(d.status);
    if (!attendance || !usable(attendance))
      throw new ConflictException(
        'Upload the contractor attendance register for this branch and month. Excel attendance must use the branch-approved workbook.',
      );
    if (!invoice || !usable(invoice))
      throw new ConflictException(
        'Upload or correct the monthly contractor invoice before continuing.',
      );
    const identity = `Invoice ${invoice.proof} / Attendance ${attendance.proof} / Batch ${batch.id}`;
    if (action !== 'submit') {
      const [event] = await manager.query(
        "SELECT reason FROM contractor_payroll_events WHERE version_id=$1 AND action='INVOICE_CHECK' ORDER BY created_at DESC LIMIT 1",
        [version.id],
      );
      if (!event?.reason?.startsWith(identity + ' | '))
        throw new ConflictException(
          'Invoice check missing or evidence changed. Return for a fresh monthly check.',
        );
      return;
    }
    if (check?.invoice !== invoice.proof)
      throw new ConflictException(
        'Review the latest invoice for this branch and month before submitting.',
      );
    const amount = check.wages;
    if (
      typeof amount !== 'number' ||
      amount < 0 ||
      !Number.isSafeInteger(Math.round(amount * 100)) ||
      Math.abs(amount * 100 - Math.round(amount * 100)) > 0.00001
    )
      throw new BadRequestException(
        'Enter the invoice gross wage component with up to two decimal places.',
      );
    const gross =
      Math.round(
        version.rows_snapshot.reduce(
          (total, row) => total + Number(row.grossWage ?? 0),
          0,
        ) * 100,
      ) / 100;
    const delta = Math.round(amount * 100) - Math.round(gross * 100);
    if (!Number.isSafeInteger(delta))
      throw new ConflictException('Check the payroll wage total.');
    return (
      identity +
      ' | ' +
      invoice.file_name +
      ' | Invoice wages INR ' +
      amount.toFixed(2) +
      ' | Payroll gross INR ' +
      gross.toFixed(2) +
      ' | Difference INR ' +
      (delta / 100).toFixed(2)
    );
  }

  async transition(
    user: ReqUser,
    id: string,
    action: string,
    reason: string,
    check?: { invoice?: string; wages?: number },
  ) {
    if (
      typeof reason !== 'string' ||
      reason.trim().length < 10 ||
      reason.length > 2000
    ) {
      throw new BadRequestException(
        'Provide a review reason or evidence reference of 10–2000 characters',
      );
    }
    return this.repo.manager.transaction(async (manager) => {
      const [initial]: PayrollVersion[] = await manager.query(
        'SELECT * FROM contractor_payroll_versions WHERE id=$1',
        [id],
      );
      if (!initial) throw new NotFoundException('Payroll version not found');
      await this.assertAccess(user, initial);
      await this.lock(manager, initial);
      const [version]: PayrollVersion[] = await manager.query(
        'SELECT * FROM contractor_payroll_versions WHERE id=$1 FOR UPDATE',
        [id],
      );
      if (!this.allowedActions(version, user).includes(action))
        throw new ForbiddenException(
          'This payroll action is not available for your role or its current state',
        );
      if (
        action === 'approve' &&
        (!version.rows_snapshot.length ||
          version.rows_snapshot.some(
            (r) => r.matchStatus !== 'MATCHED' || Number(r.netSalary) < 0,
          ))
      ) {
        throw new ConflictException(
          'Resolve payroll exceptions and recalculate before approval',
        );
      }
      // Release gate: CRM approval and auditor verification both release
      // contractor payroll, so both re-run the pre-release check.
      if (this.precheck && (action === 'approve' || action === 'verify')) {
        await this.precheck.assertReleasable(
          'CONTRACTOR_VERSION',
          id,
          action === 'approve' ? 'PRE_APPROVE' : 'PRE_RELEASE',
          user,
        );
      }
      if (['submit', 'approve', 'verify'].includes(action)) {
        const record = await this.monthlyCheck(manager, version, action, check);
        if (record)
          await this.event(manager, id, user, 'INVOICE_CHECK', record);
      }
      const status = {
        submit: 'SUBMITTED',
        approve: 'CRM_APPROVED',
        verify: 'VERIFIED_LOCKED',
        return: 'RETURNED',
        reopen: 'REOPENED',
      }[action];
      await manager.query(
        `UPDATE contractor_payroll_versions SET status=$2, updated_at=now(),
         approved_by=CASE WHEN $3='approve' THEN $4::uuid ELSE approved_by END,
         verified_by=CASE WHEN $3='verify' THEN $4::uuid ELSE verified_by END WHERE id=$1`,
        [id, status, action, user.id],
      );
      await this.event(manager, id, user, action.toUpperCase(), reason.trim());
      const [updated]: PayrollVersion[] = await manager.query(
        'SELECT * FROM contractor_payroll_versions WHERE id=$1',
        [id],
      );
      return this.summary(updated, user);
    });
  }

  async history(user: ReqUser, id: string) {
    const [version]: PayrollVersion[] = await this.repo.manager.query(
      'SELECT * FROM contractor_payroll_versions WHERE id=$1',
      [id],
    );
    if (!version) throw new NotFoundException('Payroll version not found');
    await this.assertAccess(user, version);
    if (
      !DRAFT_PAYROLL_ROLES.includes(user.roleCode) &&
      !PUBLISHED_PAYROLL.includes(version.status)
    )
      throw new ForbiddenException('Payroll has not been approved');
    return this.repo.manager.query(
      `SELECT e.action, e.actor_role AS "actorRole", e.reason, e.created_at AS "createdAt", v.version FROM contractor_payroll_events e JOIN contractor_payroll_versions v ON v.id=e.version_id WHERE v.client_id=$1 AND v.contractor_user_id=$2 AND v.branch_id IS NOT DISTINCT FROM $3::uuid AND v.period_month=$4 AND v.version <= $5 AND e.action NOT IN ('BILL_SUBMITTED','BILL_RETURNED','BILL_APPROVED') ORDER BY v.version, e.created_at, e.id`,
      [
        version.client_id,
        version.contractor_user_id,
        version.branch_id,
        version.period_month,
        version.version,
      ],
    );
  }

  async pack(user: ReqUser, id: string) {
    const [version]: PayrollVersion[] = await this.repo.manager.query(
      'SELECT * FROM contractor_payroll_versions WHERE id=$1',
      [id],
    );
    if (!version) throw new NotFoundException('Payroll version not found');
    await this.assertAccess(user, version);
    if (
      !version.is_current ||
      (!PUBLISHED_PAYROLL.includes(version.status) &&
        !DRAFT_PAYROLL_ROLES.includes(user.roleCode))
    )
      throw new ForbiddenException(
        'Only the current payroll pack available to your role can be downloaded',
      );
    return {
      version: this.summary(version, user),
      rows: version.rows_snapshot,
      history: await this.history(user, id),
    };
  }

  private summary(version: PayrollVersion, user: ReqUser) {
    const rows = version.rows_snapshot;
    const total = (key: keyof ContractorMcdComputationEntity) =>
      Math.round(
        rows.reduce((sum, row) => sum + Number(row[key] || 0), 0) * 100,
      ) / 100;
    return {
      id: version.id,
      clientId: version.client_id,
      branchId: version.branch_id,
      branchName: version.branch_name || 'Deployment branch',
      contractorName: version.contractor_name || 'Contractor',
      contractorUserId: version.contractor_user_id,
      periodMonth: version.period_month,
      version: version.version,
      status: version.status,
      declaredBill: version.declared_bill,
      invoiceReview: version.invoice_review?.split(' | ').slice(1).join(' | '),
      evidence: version.evidence ?? [],
      employeeCount: rows.length,
      grossWage: total('grossWage'),
      netSalary: total('netSalary'),
      exceptions: rows.filter((r) => r.matchStatus !== 'MATCHED').length,
      allowedActions: this.allowedActions(version, user),
      canDownload:
        version.is_current &&
        (PUBLISHED_PAYROLL.includes(version.status) ||
          DRAFT_PAYROLL_ROLES.includes(user.roleCode)),
    };
  }

  private event(
    manager: EntityManager,
    id: string,
    user: ReqUser,
    action: string,
    reason: string,
  ) {
    return manager.query(
      'INSERT INTO contractor_payroll_events(version_id,actor_id,actor_role,action,reason) VALUES ($1,$2,$3,$4,$5)',
      [id, user.id, user.roleCode, action, reason],
    );
  }
}
