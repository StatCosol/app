import {
  GENERATED_REGISTER_SQL,
  registerSourceType,
} from './register-provenance';
import {
  registerIdentity,
  LEGAL_WAGE_REGISTER_TYPES,
} from './register-library/register-identity';
import * as fs from 'fs';
import { createHash } from 'crypto';
import archiver from 'archiver';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Response } from 'express';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ReqUser } from '../access/access-scope.service';
import { AuditEntity } from '../audits/entities/audit.entity';
import { ClientEntity } from '../clients/entities/client.entity';
import { AuditType } from '../common/enums';
import { ClientUploadRegisterRecordDto } from './dto/client-payroll-input.dto';
import { PayrollClientAssignmentEntity } from './entities/payroll-client-assignment.entity';
import { PayrollClientSettings } from './entities/payroll-client-settings.entity';
import { RegistersRecordEntity } from './entities/registers-record.entity';
import { PayrollClientScopeService } from './payroll-client-scope.service';
import {
  clientsWithCrm,
  isPublishedFor,
  needsCrmCheck,
  PUBLISHED_REGISTER_SQL,
  registerDetails,
  syncRegisterTask,
} from './register-review';

@Injectable()
export class PayrollRegistersService {
  constructor(
    @InjectRepository(RegistersRecordEntity)
    private readonly rrRepo: Repository<RegistersRecordEntity>,
    @InjectRepository(ClientEntity)
    private readonly clientRepo: Repository<ClientEntity>,
    @InjectRepository(PayrollClientAssignmentEntity)
    private readonly assignRepo: Repository<PayrollClientAssignmentEntity>,
    @InjectRepository(AuditEntity)
    private readonly auditRepo: Repository<AuditEntity>,
    @InjectRepository(PayrollClientSettings)
    private readonly clientSettingsRepo: Repository<PayrollClientSettings>,
    private readonly scope: PayrollClientScopeService,
  ) {}

  private ensureClientOrBranchUser(user: ReqUser) {
    const isClient =
      !!user?.id && user?.roleCode === 'CLIENT' && !!user?.clientId;
    if (!isClient) {
      throw new BadRequestException(
        'Only client users can access this resource',
      );
    }
  }

  private async ensureClientPayrollAccess(user: ReqUser) {
    this.ensureClientOrBranchUser(user);
    if (user.userType === 'BRANCH') {
      const toggles = await this.getClientAccessToggles(user.clientId!);
      if (!toggles.allowBranchPayrollAccess) {
        throw new ForbiddenException(
          'Payroll access has not been enabled for branch users',
        );
      }
    }
  }

  private async getClientAccessToggles(clientId: string): Promise<{
    allowBranchPayrollAccess: boolean;
    allowBranchWageRegisters: boolean;
    allowBranchSalaryRegisters: boolean;
    payrollBranchScope: 'ALL' | 'SELECTED';
    payrollAllowedBranchIds: string[];
  }> {
    const row = await this.clientSettingsRepo.findOne({ where: { clientId } });
    const s = row?.settings || {};
    return {
      allowBranchPayrollAccess: s.allowBranchPayrollAccess === true,
      allowBranchWageRegisters: s.allowBranchWageRegisters === true,
      allowBranchSalaryRegisters: s.allowBranchSalaryRegisters === true,
      payrollBranchScope:
        s.payrollBranchScope === 'SELECTED' ? 'SELECTED' : 'ALL',
      payrollAllowedBranchIds: Array.isArray(s.payrollAllowedBranchIds)
        ? s.payrollAllowedBranchIds
        : [],
    };
  }

  async clientListRegistersRecords(user: ReqUser, q: Record<string, any>) {
    const qb = await this.buildClientRegistersQuery(user, q);
    const rows = await qb.getMany();
    return rows.map((r) => ({
      id: r.id,
      clientId: r.clientId,
      branchId: r.branchId ?? null,
      payrollInputId: r.payrollInputId ?? null,
      sourceType: this.registerSource(r),
      category: r.category,
      title: r.title,
      registerType: r.registerType ?? null,
      legalIdentity: registerIdentity(r.registerType),
      stateCode: r.stateCode ?? null,
      periodYear: r.periodYear ?? null,
      periodMonth: r.periodMonth ?? null,
      fileName: r.fileName ?? null,
      fileType: r.fileType ?? null,
      fileSize: r.fileSize ?? null,
      approvalStatus: r.approvalStatus,
      approvedAt: r.approvedAt ?? null,
      createdAt: r.createdAt,
      generatedAt: r.generatedAt ?? r.createdAt,
      preparedByUserId: r.preparedByUserId ?? null,
      downloadUrl: `/api/client/payroll/registers-records/${r.id}/download`,
    }));
  }

  async clientRegistersAvailability(user: ReqUser, q: Record<string, any>) {
    // Expose scoped counts only; pending evidence stays out of lists and downloads.
    const qb = await this.buildClientRegistersQuery(user, q, false);
    const counts = await qb
      .select('r.approval_status', 'status')
      .addSelect('COUNT(*)::int', 'count')
      .groupBy('r.approval_status')
      .orderBy()
      .getRawMany<{ status: string; count: number }>();
    const availability = { total: 0, approved: 0, pending: 0, rejected: 0 };
    for (const row of counts) {
      const count = Number(row.count);
      availability.total += count;
      if (row.status === 'APPROVED') availability.approved += count;
      else if (row.status === 'PENDING') availability.pending += count;
      else if (row.status === 'REJECTED') availability.rejected += count;
    }
    return availability;
  }

  async streamClientRegistersPack(
    user: ReqUser,
    q: Record<string, any>,
    res: Response,
  ) {
    const qb = await this.buildClientRegistersQuery(user, q);
    const rows = await qb.limit(301).getMany();
    if (!rows.length) {
      throw new BadRequestException('No registers found for selected filters');
    }

    this.assertCompletePack(rows, q.registerIds);

    const now = new Date();
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="registers_pack_${stamp}.zip"`,
    );

    const archive = archiver('zip', { zlib: { level: 9 } });
    archive.on('error', (err) => {
      res.destroy(err);
    });
    // A file lost after preflight must fail the transfer, not produce a partial ZIP.
    archive.on('warning', (err) => res.destroy(err));
    archive.pipe(res);

    const used = new Set<string>();
    for (const row of rows) {
      const period = `${row.periodYear || 'na'}-${row.periodMonth ? String(row.periodMonth).padStart(2, '0') : 'na'}`;
      const source = this.registerSource(row).toLowerCase();
      const rawName = `${period}_${source}_${row.title || 'register'}_${row.fileName || row.id}`;
      const zipName = this.uniqueZipFileName(rawName, used);
      archive.file(row.filePath, { name: zipName });
    }

    await archive.finalize();
  }

  private async buildClientRegistersQuery(
    user: ReqUser,
    q: Record<string, any>,
    approvedOnly = true,
  ) {
    this.ensureClientOrBranchUser(user);
    const qb = this.rrRepo
      .createQueryBuilder('r')
      .where('r.client_id = :cid', { cid: user.clientId })
      .orderBy('r.created_at', 'DESC');
    if (approvedOnly)
      qb.andWhere(PUBLISHED_REGISTER_SQL, { viewerId: user.id });

    if (user.userType === 'BRANCH') {
      const toggles = await this.getClientAccessToggles(user.clientId!);
      if (!toggles.allowBranchPayrollAccess) {
        throw new ForbiddenException(
          'Payroll access has not been enabled for branch users',
        );
      }
      if (!user.branchIds?.length)
        throw new ForbiddenException('Branch assignments are required');
      qb.andWhere('r.branch_id IN (:...userBranches)', {
        userBranches: user.branchIds,
      });
      if (toggles.payrollBranchScope === 'SELECTED') {
        if (!toggles.payrollAllowedBranchIds.length)
          throw new ForbiddenException('No branches enabled for payroll');
        qb.andWhere('r.branch_id IN (:...enabledBranches)', {
          enabledBranches: toggles.payrollAllowedBranchIds,
        });
      }
      if (approvedOnly)
        qb.andWhere('r.approval_status = :approved', { approved: 'APPROVED' });
      if (!toggles.allowBranchWageRegisters) {
        qb.andWhere(
          "COALESCE(r.register_type,'') NOT IN (:...restrictedWageTypes)",
          { restrictedWageTypes: LEGAL_WAGE_REGISTER_TYPES },
        );
        qb.andWhere(
          `NOT (LOWER(r.title) LIKE '%wage%' OR LOWER(COALESCE(r.register_type,'')) LIKE '%wage%')`,
        );
      }
      if (!toggles.allowBranchSalaryRegisters) {
        qb.andWhere(
          `NOT (LOWER(r.title) LIKE '%salary%' OR LOWER(COALESCE(r.register_type,'')) LIKE '%salary%')`,
        );
      }
    }

    if (q?.registerIds)
      qb.andWhere('r.id IN (:...registerIds)', { registerIds: q.registerIds });
    if (q?.branchId) qb.andWhere('r.branch_id = :b', { b: q.branchId });
    if (q?.category) qb.andWhere('r.category = :cat', { cat: q.category });
    if (q?.periodYear)
      qb.andWhere('r.period_year = :y', { y: Number(q.periodYear) });
    if (q?.periodMonth)
      qb.andWhere('r.period_month = :m', { m: Number(q.periodMonth) });
    if (q?.sourceType === 'GENERATED') {
      qb.andWhere(GENERATED_REGISTER_SQL);
    } else if (q?.sourceType === 'MANUAL') {
      qb.andWhere(`NOT ${GENERATED_REGISTER_SQL}`);
    }

    const search = String(q?.search || '').trim();
    if (search) {
      qb.andWhere(
        `(r.title ILIKE :s
          OR COALESCE(r.register_type,'') ILIKE :s
          OR COALESCE(r.file_name,'') ILIKE :s
          OR COALESCE(r.state_code,'') ILIKE :s
          OR COALESCE(r.branch_id::text,'') ILIKE :s)`,
        { s: `%${search}%` },
      );
    }

    return qb;
  }

  private assertCompletePack(
    rows: RegistersRecordEntity[],
    requestedIds?: string[],
  ) {
    if (rows.length > 300)
      throw new BadRequestException(
        'Select a narrower branch or period to download up to 300 registers at once.',
      );
    if (
      requestedIds &&
      new Set(requestedIds.map((id) => id.toLowerCase())).size !== rows.length
    )
      throw new BadRequestException(
        'Some selected registers are no longer available in this scope. Refresh the list and retry.',
      );
    for (const row of rows) this.assertRegisterFileAvailable(row.filePath);
  }

  private assertRegisterFileAvailable(filePath: string) {
    try {
      if (!filePath || !fs.statSync(filePath).isFile())
        throw new NotFoundException(
          'A register file is missing. Regenerate it or upload it again.',
        );
      fs.accessSync(filePath, fs.constants.R_OK);
    } catch (error) {
      if (
        ['ENOENT', 'ENOTDIR'].includes(
          (error as NodeJS.ErrnoException).code || '',
        )
      )
        throw new NotFoundException(
          'A register file is missing. Regenerate it or upload it again.',
        );
      throw error;
    }
  }

  private sanitizeZipName(value: string): string {
    const out = String(value || '')
      .replace(/[\\/:*?"<>|]+/g, '_')
      .replace(/\s+/g, ' ')
      .trim();
    return out || 'register';
  }

  private uniqueZipFileName(rawName: string, used: Set<string>): string {
    const safe = this.sanitizeZipName(rawName);
    const dot = safe.lastIndexOf('.');
    const stem = dot > 0 ? safe.slice(0, dot) : safe;
    const ext = dot > 0 && safe.length - dot <= 12 ? safe.slice(dot) : '';
    const base = ext ? stem : safe;
    const bounded = (suffix: string) =>
      base.slice(0, 140 - ext.length - suffix.length) + suffix + ext;
    let name = bounded('');
    let idx = 2;
    while (used.has(name.toLowerCase())) {
      name = bounded(`_${idx}`);
      idx += 1;
    }
    used.add(name.toLowerCase());
    return name;
  }

  async clientUploadRegisterRecord(
    user: ReqUser,
    dto: ClientUploadRegisterRecordDto,
    file: Express.Multer.File,
  ) {
    await this.ensureClientPayrollAccess(user);
    if (!file) throw new BadRequestException('File is required');
    if (!dto?.category || !dto?.title) {
      throw new BadRequestException('category and title are required');
    }
    const row = this.rrRepo.create({
      clientId: user.clientId!,
      branchId: dto.branchId ?? null,
      payrollInputId: dto.payrollInputId ?? null,
      category: dto.category,
      title: dto.title,
      periodYear: dto.periodYear ?? null,
      periodMonth: dto.periodMonth ?? null,
      preparedByUserId: user.id,
      fileName: file.originalname,
      filePath: file.path,
      fileType: file.mimetype,
      fileSize: String(file.size),
    });
    return this.saveForReview(row);
  }

  async payrollUploadRegisterRecord(
    user: ReqUser,
    dto: any,
    file: Express.Multer.File,
  ) {
    if (!user?.id && !user?.userId)
      throw new BadRequestException('Invalid user');
    if (!['PAYROLL', 'ADMIN', 'CRM'].includes(user.roleCode)) {
      throw new ForbiddenException('Only payroll/admin/CRM allowed');
    }
    if (!file) throw new BadRequestException('File is required');
    if (!dto?.clientId) throw new BadRequestException('clientId is required');
    if (!dto?.title) throw new BadRequestException('title is required');
    await this.scope.assertPayrollAccessToClient(
      user,
      dto.clientId,
      user.roleCode === 'CRM' ? { allowReadOnly: true } : undefined,
    );
    const row = this.rrRepo.create({
      clientId: dto.clientId,
      branchId: dto.branchId ?? null,
      category: dto.category || 'RECORD',
      title: dto.title,
      registerType: dto.registerType ?? null,
      periodYear: dto.periodYear ? Number(dto.periodYear) : null,
      periodMonth: dto.periodMonth ? Number(dto.periodMonth) : null,
      preparedByUserId: user.userId || user.id,
      fileName: file.originalname,
      filePath: file.path,
      fileType: file.mimetype,
      fileSize: String(file.size),
      approvalStatus: 'PENDING',
    });
    return this.saveForReview(row);
  }

  private async saveForReview(row: RegistersRecordEntity) {
    if (!needsCrmCheck(row)) return this.rrRepo.save(row);
    return this.rrRepo.manager.transaction(async (manager) => {
      const saved = await manager
        .getRepository(RegistersRecordEntity)
        .save(row);
      await syncRegisterTask(manager, saved, 'PENDING');
      return saved;
    });
  }

  async payrollListRegistersRecords(user: ReqUser, q: Record<string, any>) {
    if (!user?.id) throw new BadRequestException('Invalid user');
    if (!['PAYROLL', 'ADMIN', 'CRM', 'CEO', 'CCO'].includes(user.roleCode)) {
      throw new ForbiddenException('Only payroll/admin/CRM/CEO/CCO allowed');
    }

    if (['ADMIN', 'CEO', 'CCO'].includes(user.roleCode)) {
      if (q?.clientId) {
        return { ids: [q.clientId], q };
      }
      const ids =
        typeof this.scope?.getAssignedClientIds === 'function'
          ? await this.scope.getAssignedClientIds(user)
          : (
              await this.clientRepo
                .createQueryBuilder('c')
                .select('c.id', 'id')
                .where('c.is_deleted = false')
                .getRawMany<{ id: string }>()
            ).map((r) => r.id);
      if (ids.length === 0) return [];
      return { ids, q };
    }

    // PAYROLL and CRM are strictly assignment-scoped
    const assignedIds = await this.scope.getAssignedClientIds(user);
    if (assignedIds.length === 0) return [];

    if (q?.clientId) {
      if (!assignedIds.includes(q.clientId)) {
        throw new ForbiddenException('Not assigned to this client');
      }
      return { ids: [q.clientId], q };
    }

    return { ids: assignedIds, q };
  }

  private buildPayrollRegistersQb(ids: string[], q: Record<string, any>) {
    const qb = this.rrRepo
      .createQueryBuilder('r')
      .where('r.client_id IN (:...ids)', { ids });

    if (q?.clientId) qb.andWhere('r.client_id = :c', { c: q.clientId });
    if (q?.branchId) qb.andWhere('r.branch_id = :b', { b: q.branchId });
    if (q?.category) qb.andWhere('r.category = :cat', { cat: q.category });
    if (q?.periodYear)
      qb.andWhere('r.period_year = :y', { y: Number(q.periodYear) });
    if (q?.periodMonth)
      qb.andWhere('r.period_month = :m', { m: Number(q.periodMonth) });
    if (q?.registerType)
      qb.andWhere('r.register_type = :rt', { rt: q.registerType });

    if (q?.registerIds)
      qb.andWhere('r.id IN (:...registerIds)', { registerIds: q.registerIds });
    qb.orderBy('r.created_at', 'DESC');
    return qb;
  }

  async streamPayrollRegistersPack(
    user: ReqUser,
    q: Record<string, any>,
    res: Response,
  ) {
    const scope = await this.payrollListRegistersRecords(user, q);
    if (Array.isArray(scope)) {
      throw new BadRequestException('No registers found for selected filters');
    }
    const { ids } = scope;
    const qb = this.buildPayrollRegistersQb(ids, q);
    const rows = await qb.limit(301).getMany();
    if (!rows.length) {
      throw new BadRequestException('No registers found for selected filters');
    }

    this.assertCompletePack(rows, q.registerIds);

    const now = new Date();
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="registers_pack_${stamp}.zip"`,
    );

    const archive = archiver('zip', { zlib: { level: 9 } });
    archive.on('error', (err) => {
      res.destroy(err);
    });
    // A file lost after preflight must fail the transfer, not produce a partial ZIP.
    archive.on('warning', (err) => res.destroy(err));
    archive.pipe(res);

    const used = new Set<string>();
    for (const row of rows) {
      const period = `${row.periodYear || 'na'}-${row.periodMonth ? String(row.periodMonth).padStart(2, '0') : 'na'}`;
      const rawName = `${period}_${row.registerType || row.category || 'register'}_${row.fileName || row.id}`;
      const zipName = this.uniqueZipFileName(rawName, used);
      archive.file(row.filePath, { name: zipName });
    }

    await archive.finalize();
  }

  async payrollListRegistersFormatted(user: ReqUser, q: Record<string, any>) {
    const scope = await this.payrollListRegistersRecords(user, q);
    if (Array.isArray(scope)) return scope;
    const { ids } = scope;
    const qb = this.buildPayrollRegistersQb(ids, q);
    const rows = await qb.getMany();
    const db = this.rrRepo.manager;
    const details = await registerDetails(
      db,
      rows.map((r) => r.id),
    );
    const withCrm =
      user.roleCode === 'ADMIN'
        ? await clientsWithCrm(
            db,
            rows.map((r) => r.clientId),
          )
        : new Set<string>();
    return rows.map((r) => ({
      id: r.id,
      clientId: r.clientId,
      clientName: details.get(r.id)?.clientName ?? null,
      branchId: r.branchId ?? null,
      branchName: details.get(r.id)?.branchName ?? null,
      returnReason: details.get(r.id)?.returnReason ?? null,
      canReview: needsCrmCheck(r)
        ? user.roleCode === 'CRM' ||
          (user.roleCode === 'ADMIN' && !withCrm.has(r.clientId))
        : ['PAYROLL', 'ADMIN'].includes(user.roleCode),
      payrollInputId: r.payrollInputId ?? null,
      sourceType: this.registerSource(r),
      category: r.category,
      title: r.title,
      registerType: r.registerType ?? null,
      legalIdentity: registerIdentity(r.registerType),
      stateCode: r.stateCode ?? null,
      periodYear: r.periodYear ?? null,
      periodMonth: r.periodMonth ?? null,
      fileName: r.fileName ?? null,
      fileType: r.fileType ?? null,
      fileSize: r.fileSize ?? null,
      approvalStatus: r.approvalStatus,
      approvedAt: r.approvedAt ?? null,
      createdAt: r.createdAt,
      generatedAt: r.generatedAt ?? r.createdAt,
      preparedByUserId: r.preparedByUserId ?? null,
      reviewVersion: this.registerReviewVersion(r),
      downloadUrl: `/api/payroll/registers-records/${r.id}/download`,
    }));
  }

  async downloadRegisterForPayroll(user: ReqUser, registerId: string) {
    if (!user?.id) throw new BadRequestException('Invalid user');
    const row = await this.rrRepo.findOne({ where: { id: registerId } });
    if (!row) throw new BadRequestException('Register not found');
    await this.scope.assertPayrollAccessToClient(user, row.clientId, {
      allowReadOnly: true,
    });
    const buffer = this.readRegisterFile(row.filePath);
    return { fileName: row.fileName, fileType: row.fileType, buffer };
  }

  /**
   * Download a register/record file for CLIENT.
   * Only approved registers can be downloaded by clients.
   */
  async downloadRegisterForClient(user: ReqUser, registerId: string) {
    this.ensureClientOrBranchUser(user);

    // Enforce top-level payroll access toggle for branch users
    if (user.userType === 'BRANCH') {
      const branchToggles = await this.getClientAccessToggles(user.clientId!);
      if (!branchToggles.allowBranchPayrollAccess) {
        throw new ForbiddenException(
          'Payroll access has not been enabled for branch users',
        );
      }
    }

    const row = await this.rrRepo.findOne({ where: { id: registerId } });
    if (!row) throw new BadRequestException('Register not found');
    if (row.clientId !== user.clientId)
      throw new ForbiddenException('Access denied');
    // Branch users: approved only + same branch
    if (user.userType === 'BRANCH') {
      if (!row.branchId || !user.branchIds?.includes(row.branchId)) {
        throw new ForbiddenException('Not your branch register');
      }
      if (row.approvalStatus !== 'APPROVED') {
        throw new ForbiddenException(
          'Register is not yet approved for download',
        );
      }

      // Enforce wage/salary register download restrictions
      const toggles = await this.getClientAccessToggles(user.clientId);

      if (
        toggles.payrollBranchScope === 'SELECTED' &&
        !toggles.payrollAllowedBranchIds.includes(row.branchId)
      )
        throw new ForbiddenException('This branch is not enabled for payroll');
      const title = String(row.title || '').toLowerCase();
      const rtype = String(row.registerType || '').toLowerCase();

      if (
        !toggles.allowBranchWageRegisters &&
        (title.includes('wage') ||
          rtype.includes('wage') ||
          LEGAL_WAGE_REGISTER_TYPES.includes(row.registerType || ''))
      ) {
        throw new ForbiddenException(
          'Wage registers are restricted for branch users',
        );
      }
      if (
        !toggles.allowBranchSalaryRegisters &&
        (title.includes('salary') || rtype.includes('salary'))
      ) {
        throw new ForbiddenException(
          'Salary registers are restricted for branch users',
        );
      }
    }
    if (!isPublishedFor(row, user.id))
      throw new ForbiddenException(
        'This register is available after your CRM has checked it',
      );
    const buffer = this.readRegisterFile(row.filePath);
    return { fileName: row.fileName, fileType: row.fileType, buffer };
  }

  // ── Register Approval ──────────────────────────────────

  /**
   * Statutory registers are checked by the company's CRM, or by Admin when it has
   * none. Payroll and Admin still approve other saved files.
   */
  private async assertCanReview(user: ReqUser, row: RegistersRecordEntity) {
    if (!needsCrmCheck(row)) {
      if (!['PAYROLL', 'ADMIN'].includes(user.roleCode))
        throw new ForbiddenException(
          'Only payroll or admin users can review this file',
        );
      await this.scope.assertPayrollAccessToClient(user, row.clientId);
      return;
    }
    if (user.roleCode === 'CRM') {
      await this.scope.assertPayrollAccessToClient(user, row.clientId, {
        allowReadOnly: true,
      });
      return;
    }
    if (user.roleCode !== 'ADMIN')
      throw new ForbiddenException(
        'The assigned CRM checks registers before they are published',
      );
    if ((await clientsWithCrm(this.rrRepo.manager, [row.clientId])).size)
      throw new ForbiddenException(
        'This company has an assigned CRM, who must check its registers',
      );
  }

  private async saveDecision(
    user: ReqUser,
    row: RegistersRecordEntity,
    approvalStatus: 'APPROVED' | 'REJECTED',
    reason?: string,
  ): Promise<Date> {
    const approvedAt = new Date();
    // The task carries the return reason, so both are saved or neither is.
    await this.rrRepo.manager.transaction(async (manager) => {
      const result = await manager.getRepository(RegistersRecordEntity).update(
        {
          id: row.id,
          filePath: row.filePath,
          approvalStatus: row.approvalStatus,
        },
        { approvalStatus, approvedByUserId: user.id, approvedAt },
      );
      if (result.affected !== 1)
        throw new ConflictException(
          'Register changed during review. Refresh and review the current file.',
        );
      await syncRegisterTask(manager, row, approvalStatus, reason);
    });
    return approvedAt;
  }

  /** Approve a register, which publishes it to the company. */
  async approveRegister(
    user: ReqUser,
    registerId: string,
    reviewVersion?: string,
  ) {
    if (!user?.id) throw new BadRequestException('Invalid user');
    const row = await this.rrRepo.findOne({ where: { id: registerId } });
    if (!row) throw new BadRequestException('Register not found');
    await this.assertCanReview(user, row);

    this.assertReviewVersion(row, reviewVersion);
    this.assertRegisterFileAvailable(row.filePath);
    const approvedAt = await this.saveDecision(user, row, 'APPROVED');
    row.approvalStatus = 'APPROVED';
    row.approvedAt = approvedAt;
    return {
      id: row.id,
      approvalStatus: row.approvalStatus,
      approvedAt: row.approvedAt,
    };
  }

  /**
   * Return a register to Payroll, with the reason.
   */
  async rejectRegister(
    user: ReqUser,
    registerId: string,
    reason?: string,
    reviewVersion?: string,
  ) {
    if (!user?.id) throw new BadRequestException('Invalid user');
    const row = await this.rrRepo.findOne({ where: { id: registerId } });
    if (!row) throw new BadRequestException('Register not found');
    await this.assertCanReview(user, row);

    this.assertReviewVersion(row, reviewVersion);
    const note = (reason || '').trim().slice(0, 2000);
    if (needsCrmCheck(row) && !note)
      throw new BadRequestException(
        'Enter what Payroll must correct before returning the register',
      );
    const approvedAt = await this.saveDecision(user, row, 'REJECTED', note);
    row.approvalStatus = 'REJECTED';
    row.approvedAt = approvedAt;
    return {
      id: row.id,
      approvalStatus: row.approvalStatus,
      approvedAt: row.approvedAt,
      reason: note || null,
    };
  }

  // ── Auditor Register Access ────────────────────────────

  /**
   * List registers for AUDITOR. Only registers belonging to clients
   * where the auditor has a PAYROLL-type audit assigned (IN_PROGRESS or PLANNED).
   */
  async auditorListRegisters(user: ReqUser, q: Record<string, any>) {
    if (!user?.id) throw new BadRequestException('Invalid user');
    if (user.roleCode !== 'AUDITOR') {
      throw new ForbiddenException('Only auditors can access this resource');
    }

    // Find client IDs where this auditor has a PAYROLL-type audit assigned
    const audits = await this.auditRepo
      .createQueryBuilder('a')
      .select('DISTINCT a.client_id', 'clientId')
      .where('a.assigned_auditor_id = :uid', { uid: user.id })
      .andWhere('a.audit_type = :type', { type: 'PAYROLL' })
      .andWhere('a.status IN (:...statuses)', {
        statuses: ['PLANNED', 'IN_PROGRESS'],
      })
      .getRawMany<{ clientId: string }>();

    const allowedClientIds = audits.map((a) => a.clientId);
    if (allowedClientIds.length === 0) return [];

    // If clientId filter passed, check access
    let clientIds = allowedClientIds;
    if (q?.clientId) {
      if (!allowedClientIds.includes(q.clientId)) {
        throw new ForbiddenException(
          'No payroll audit assigned for this client',
        );
      }
      clientIds = [q.clientId];
    }

    const qb = this.rrRepo
      .createQueryBuilder('r')
      .where('r.client_id IN (:...ids)', { ids: clientIds });

    if (q?.branchId) qb.andWhere('r.branch_id = :b', { b: q.branchId });
    if (q?.periodYear)
      qb.andWhere('r.period_year = :y', { y: Number(q.periodYear) });
    if (q?.periodMonth)
      qb.andWhere('r.period_month = :m', { m: Number(q.periodMonth) });
    if (q?.category) qb.andWhere('r.category = :cat', { cat: q.category });

    qb.orderBy('r.created_at', 'DESC');
    const rows = await qb.getMany();
    return rows.map((r) => ({
      id: r.id,
      clientId: r.clientId,
      branchId: r.branchId ?? null,
      category: r.category,
      title: r.title,
      registerType: r.registerType ?? null,
      legalIdentity: registerIdentity(r.registerType),
      stateCode: r.stateCode ?? null,
      periodYear: r.periodYear ?? null,
      periodMonth: r.periodMonth ?? null,
      fileName: r.fileName ?? null,
      fileType: r.fileType ?? null,
      approvalStatus: r.approvalStatus,
      approvedAt: r.approvedAt ?? null,
      createdAt: r.createdAt,
      generatedAt: r.generatedAt ?? r.createdAt,
      downloadUrl: `/api/auditor/registers/${r.id}/download`,
    }));
  }

  /**
   * Download a register for AUDITOR. Only when auditor has PAYROLL audit for the client.
   */
  async downloadRegisterForAuditor(user: ReqUser, registerId: string) {
    if (!user?.id) throw new BadRequestException('Invalid user');
    if (user.roleCode !== 'AUDITOR') {
      throw new ForbiddenException('Only auditors can access this resource');
    }
    const row = await this.rrRepo.findOne({ where: { id: registerId } });
    if (!row) throw new BadRequestException('Register not found');

    // Check auditor has payroll audit for this client
    const audit = await this.auditRepo.findOne({
      where: {
        assignedAuditorId: user.id,
        clientId: row.clientId,
        auditType: AuditType.PAYROLL,
      },
    });
    if (
      !audit ||
      (audit.status !== 'PLANNED' && audit.status !== 'IN_PROGRESS')
    ) {
      throw new ForbiddenException('No active payroll audit for this client');
    }

    const buffer = this.readRegisterFile(row.filePath);
    return { fileName: row.fileName, fileType: row.fileType, buffer };
  }

  private registerReviewVersion(row: RegistersRecordEntity): string {
    return createHash('sha256')
      .update(
        JSON.stringify([
          row.id,
          row.filePath,
          row.generatedAt || row.createdAt,
          row.approvalStatus,
          row.approvedAt,
        ]),
      )
      .digest('hex');
  }

  private assertReviewVersion(row: RegistersRecordEntity, version?: string) {
    if (!version || version !== this.registerReviewVersion(row))
      throw new ConflictException(
        'Register changed or review details expired. Refresh and review the current file.',
      );
  }

  private registerSource(row: RegistersRecordEntity): 'GENERATED' | 'MANUAL' {
    return registerSourceType(row);
  }

  private readRegisterFile(filePath: string): Buffer {
    try {
      return fs.readFileSync(filePath);
    } catch (error) {
      if (
        ['ENOENT', 'ENOTDIR'].includes(
          (error as NodeJS.ErrnoException).code || '',
        )
      ) {
        throw new NotFoundException(
          'Register file is missing. Regenerate it or upload the file again.',
        );
      }
      throw error;
    }
  }
}
