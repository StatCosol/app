import { readFile, realpath, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { actualContractorDocumentSql } from '../common/actual-records';
import { GENERIC_WAGE_CLASSIFICATION_SQL } from '../common/minimum-wage-classification';
import { operationalDate } from '../common/operational-date';
import { PayrollDocumentReconciliationService } from '../payroll-reconciliation/payroll-document-reconciliation.service';
import { appliedMinimumWage } from '../common/applied-minimum-wage';
import {
  calculateRateCard,
  calculateRateCardSegments,
  proratedEarningsDayRate,
  rateCardPaysOvertime,
  validateRateCard,
} from './contractor-rate-card';
import {
  applyMonthDivisor,
  workingDaysInMonth,
} from './contractor-working-days';
import {
  checkVendorQuotation,
  listVendorSheets,
  readVendorSheet,
} from './contractor-vendor-sheet';
import {
  ComplianceContext,
  quotationCompliance,
} from './contractor-quotation-compliance';
import {
  addDays,
  allocateCompOff,
  COMP_OFF_VALIDITY_DAYS,
  lastSundayOfMonth,
  sundayDaysFromDated,
  sundayExtraPay,
  sundaysBetween,
} from './contractor-sunday-work';
import { ContractorDaysService } from '../biometric/contractor-days.service';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as ExcelJS from 'exceljs';
import { EntityManager, IsNull, Repository } from 'typeorm';
import { AccessScopeService, ReqUser } from '../access/access-scope.service';
import { BranchContractorEntity } from '../branches/entities/branch-contractor.entity';
import { BranchEntity } from '../branches/entities/branch.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { PayrollClientSetupEntity } from '../payroll/entities/payroll-client-setup.entity';
import { StateSlabService } from '../payroll/services/state-slab.service';
import { UserEntity } from '../users/entities/user.entity';
import { ContractorEmployeeEntity } from './contractor-employees/entities/contractor-employee.entity';
import { MinimumWageEntity } from './contractor-employees/entities/minimum-wage.entity';
import {
  ContractorQuotationWageEntity,
  ContractorWageSkill,
} from './entities/contractor-quotation-wage.entity';
import { ContractorMcdComputationEntity } from './entities/contractor-mcd-computation.entity';

import {
  ContractorPayrollWorkflowService,
  DRAFT_PAYROLL_ROLES,
  auditorPayrollScope,
} from './contractor-payroll-workflow.service';

const SKILLS: ContractorWageSkill[] = [
  'UNSKILLED',
  'SEMI_SKILLED',
  'SKILLED',
  'HIGHLY_SKILLED',
];

type AttendanceComputeRow = Record<string, unknown>;

@Injectable()
export class ContractorComputationService {
  private readonly logger = new Logger(ContractorComputationService.name);
  constructor(
    @InjectRepository(ContractorQuotationWageEntity)
    private readonly quotationRepo: Repository<ContractorQuotationWageEntity>,
    @InjectRepository(ContractorMcdComputationEntity)
    private readonly computationRepo: Repository<ContractorMcdComputationEntity>,
    @InjectRepository(BranchContractorEntity)
    private readonly branchContractorRepo: Repository<BranchContractorEntity>,
    @InjectRepository(UserEntity)
    private readonly userRepo: Repository<UserEntity>,
    @InjectRepository(ContractorEmployeeEntity)
    private readonly employeeRepo: Repository<ContractorEmployeeEntity>,
    @InjectRepository(BranchEntity)
    private readonly branchRepo: Repository<BranchEntity>,
    @InjectRepository(MinimumWageEntity)
    private readonly minimumWageRepo: Repository<MinimumWageEntity>,
    @InjectRepository(PayrollClientSetupEntity)
    private readonly payrollSetupRepo: Repository<PayrollClientSetupEntity>,
    private readonly stateSlab: StateSlabService,
    private readonly scope: AccessScopeService,
    private readonly notifications: NotificationsService,
    private readonly workflow: ContractorPayrollWorkflowService,
    private readonly contractorDays: ContractorDaysService,
    private readonly reconciliation?: PayrollDocumentReconciliationService,
  ) {}

  async listQuotations(user: ReqUser, q: Record<string, string>) {
    const clientId = await this.resolveCrmClient(user, q.clientId);
    const where: any = { clientId };
    if (q.contractorUserId) where.contractorUserId = q.contractorUserId;
    const data = await this.quotationRepo.find({
      where,
      order: {
        contractorUserId: 'ASC',
        skillCategory: 'ASC',
        effectiveFrom: 'DESC',
      },
    });
    return { data, total: data.length };
  }

  /**
   * Every quotation in force on a date, worked out per head for one full month
   * of that month's working days, so contractors quoting in different ways can
   * be compared on what the worker is paid, what the client is billed and the
   * gap between them. With a branch, a branch's own quotation replaces the
   * contractor's all-sites one, as it does in payroll.
   */
  async compareQuotations(user: ReqUser, q: Record<string, string>) {
    const clientId = await this.resolveCrmClient(user, q.clientId);
    const onDate =
      q.onDate && this.validDate(q.onDate) ? q.onDate : operationalDate();
    const branchId = q.branchId || null;
    const qb = this.quotationRepo
      .createQueryBuilder('q')
      .where('q.client_id = :clientId', { clientId })
      .andWhere('q.effective_from <= :onDate', { onDate })
      .andWhere('(q.effective_to IS NULL OR q.effective_to >= :onDate)', {
        onDate,
      });
    if (branchId)
      qb.andWhere('(q.branch_id = :branchId OR q.branch_id IS NULL)', {
        branchId,
      });
    if (q.skillCategory)
      qb.andWhere('q.skill_category = :skill', {
        skill: this.normalizeSkill(q.skillCategory),
      });
    const found = await qb
      .orderBy('q.effective_from', 'DESC')
      .addOrderBy('q.created_at', 'DESC')
      .getMany();
    // The rate in force for each contractor, role and site.
    const current = new Map<string, ContractorQuotationWageEntity>();
    for (const quote of found) {
      const key = [
        quote.contractorUserId,
        branchId ? '' : quote.branchId || '',
        quote.skillCategory,
        quote.designation,
      ].join('|');
      const held = current.get(key);
      if (!held || (branchId && !held.branchId && quote.branchId))
        current.set(key, quote);
    }
    const quotes = [...current.values()];
    const contractorIds = [...new Set(quotes.map((x) => x.contractorUserId))];
    const branchIds = [
      ...new Set(quotes.map((x) => x.branchId).filter(Boolean)),
    ] as string[];
    const names = new Map<string, string>(
      contractorIds.length
        ? (
            await this.quotationRepo.manager.query(
              'SELECT id, name FROM users WHERE id = ANY($1)',
              [contractorIds],
            )
          ).map((r: any) => [r.id, r.name])
        : [],
    );
    const sites = new Map<string, string>(
      branchIds.length
        ? (
            await this.quotationRepo.manager.query(
              'SELECT id, branchname FROM client_branches WHERE id = ANY($1)',
              [branchIds],
            )
          ).map((r: any) => [r.id, r.branchname])
        : [],
    );
    const payDays = workingDaysInMonth(onDate.slice(0, 7));
    const rows: Array<Record<string, any>> = [];
    for (const quote of quotes) {
      const base = {
        quotationId: quote.id,
        contractorUserId: quote.contractorUserId,
        contractorName: names.get(quote.contractorUserId) ?? null,
        branchId: quote.branchId,
        branchName: quote.branchId ? (sites.get(quote.branchId) ?? null) : null,
        skillCategory: quote.skillCategory,
        designation: quote.designation,
        effectiveFrom: quote.effectiveFrom,
        dailyWage: quote.dailyWage,
      };
      if (!quote.rateCard) {
        rows.push({
          ...base,
          hasBreakup: false,
          basic: this.round(quote.dailyWage * payDays),
        });
        continue;
      }
      const card = { ...quote.rateCard, divisor: payDays };
      let result: ReturnType<typeof calculateRateCard>;
      try {
        result = calculateRateCard(card, payDays);
      } catch (err) {
        rows.push({
          ...base,
          hasBreakup: false,
          error: err instanceof Error ? err.message : 'Could not calculate',
        });
        continue;
      }
      const paid = this.round(result.earnings - result.unbilledEarnings);
      const workerPaid = result.earnings;
      rows.push({
        ...base,
        hasBreakup: true,
        basic: this.round(
          (result.amounts.BASIC_DA || 0) + (result.amounts.DA || 0),
        ),
        workerPaid,
        deductions: result.deductions,
        netPay: result.netPay,
        employerCosts: result.employerCosts,
        fees: result.billingFees,
        billingTotal: result.billingTotal,
        // What the client pays over and above what reaches the worker.
        gap: this.round(result.billingTotal - workerPaid),
        gapPercent: workerPaid
          ? this.round(((result.billingTotal - workerPaid) / workerPaid) * 100)
          : null,
        perDay: this.round(result.billingTotal / payDays),
        billedEarnings: paid,
        lines: card.components
          .filter((c) => c.category !== 'SUBTOTAL')
          .map((c) => ({
            code: c.code,
            label: c.label,
            category: c.category,
            billable: c.category === 'EARNING' ? c.billable !== false : null,
            amount: result.amounts[c.code] ?? 0,
          })),
        compliance: quotationCompliance(
          quote.rateCard,
          await this.complianceContext({
            clientId,
            branchId: quote.branchId ?? branchId,
            contractorUserId: quote.contractorUserId,
            skillCategory: quote.skillCategory,
            onDate,
            payDays,
          }),
        ),
      });
    }
    const order = [
      'UNSKILLED',
      'SEMI_SKILLED',
      'SKILLED',
      'HIGHLY_SKILLED',
    ] as string[];
    rows.sort(
      (a, b) =>
        order.indexOf(a.skillCategory) - order.indexOf(b.skillCategory) ||
        (a.billingTotal ?? Infinity) - (b.billingTotal ?? Infinity),
    );
    return {
      onDate,
      payDays,
      branches: [...sites].map(([id, name]) => ({ id, name })),
      rows,
    };
  }

  async listComputations(user: ReqUser, q: Record<string, string>) {
    const clientId = await this.resolveCrmClient(user, q.clientId);
    return this.listComputationsForScope(user, { ...q, clientId });
  }

  async listComputationsForScope(user: ReqUser, q: Record<string, string>) {
    const clientId = this.scope.resolveClientId(user, q.clientId);
    if (!clientId) throw new BadRequestException('clientId is required');
    await this.scope.assertClientAllowed(user, clientId);
    if (user.roleCode === 'CCO') {
      await this.scope.assertCcoClientAllowed(user, clientId);
      if (q.branchId) await this.scope.assertCcoBranchAllowed(user, q.branchId);
    }
    const qb = this.computationRepo
      .createQueryBuilder('c')
      .leftJoin(UserEntity, 'u', 'u.id = c.contractor_user_id')
      .leftJoin(
        'contractor_payroll_versions',
        'pv',
        'pv.client_id=c.client_id AND pv.contractor_user_id=c.contractor_user_id AND pv.branch_id IS NOT DISTINCT FROM c.branch_id AND pv.period_month=c.period_month AND pv.is_current',
      )
      .leftJoin('client_branches', 'b', 'b.id = c.branch_id')
      .select([
        'c.id AS "id"',
        `COALESCE(pv.status, 'DRAFT') AS "payrollStatus"`,
        'pv.version AS "payrollVersion"',
        'c.upload_id AS "uploadId"',
        'c.client_id AS "clientId"',
        'c.branch_id AS "branchId"',
        'b.branchname AS "branchName"',
        'c.contractor_user_id AS "contractorUserId"',
        'u.name AS "contractorName"',
        'c.period_month AS "periodMonth"',
        'c.row_number AS "rowNumber"',
        'c.employee_code AS "employeeCode"',
        'c.employee_name AS "employeeName"',
        'c.skill_category AS "skillCategory"',
        'c.days_worked AS "daysWorked"',
        'c.quotation_daily_wage AS "quotationDailyWage"',
        'c.mcd_daily_wage AS "mcdDailyWage"',
        'c.minimum_daily_wage AS "minimumDailyWage"',
        'c.employee_daily_wage AS "employeeDailyWage"',
        'c.payable_daily_wage AS "payableDailyWage"',
        'c.basic_wage AS "basicWage"',
        'c.other_earnings AS "otherEarnings"',
        'c.gross_wage AS "grossWage"',
        'c.total_earnings AS "totalEarnings"',
        'c.pf_wage AS "pfWage"',
        'c.pf_deduction AS "pfDeduction"',
        'c.pf_employer_contribution AS "pfEmployerContribution"',
        'c.esi_deduction AS "esiDeduction"',
        'c.esi_employer_contribution AS "esiEmployerContribution"',
        'c.pt_deduction AS "ptDeduction"',
        'c.lwf_employee_deduction AS "lwfEmployeeDeduction"',
        'c.lwf_employer_contribution AS "lwfEmployerContribution"',
        'c.total_employer_contribution AS "totalEmployerContribution"',
        'c.net_salary AS "netSalary"',
        'c.match_status AS "matchStatus"',
        'c.mismatch_reason AS "mismatchReason"',
        'c.calculation_snapshot AS "calculationSnapshot"',
        'c.created_at AS "createdAt"',
      ])
      .where('c.client_id = :clientId', { clientId });

    if (user.roleCode === 'AUDITOR')
      qb.andWhere(auditorPayrollScope('c', ':payrollAuditorId'), {
        payrollAuditorId: user.id,
      });
    if (!DRAFT_PAYROLL_ROLES.includes(user.roleCode)) {
      qb.andWhere("pv.status IN ('CRM_APPROVED','VERIFIED_LOCKED')");
    }
    const scope = await this.scope.getScope(user);
    this.scope.applyToQb(qb, scope, {
      clientPath: 'c.client_id',
      branchPath: 'c.branch_id',
    });

    if (user.roleCode === 'CONTRACTOR') {
      qb.andWhere('c.contractor_user_id = :currentContractorUserId', {
        currentContractorUserId: user.id,
      });
    }

    if (q.contractorUserId) {
      qb.andWhere('c.contractor_user_id = :contractorUserId', {
        contractorUserId: q.contractorUserId,
      });
    }
    if (q.branchId)
      qb.andWhere('c.branch_id = :branchId', { branchId: q.branchId });
    if (q.periodMonth)
      qb.andWhere('c.period_month = :periodMonth', {
        periodMonth: q.periodMonth,
      });
    if (q.matchStatus)
      qb.andWhere('c.match_status = :matchStatus', {
        matchStatus: q.matchStatus,
      });

    const limit = Math.min(Math.max(Number(q.limit ?? 200), 1), 500);
    const offset = Math.max(Number(q.offset ?? 0), 0);
    const totalRow = await qb
      .clone()
      .select('COUNT(*)', 'total')
      .getRawOne<{ total: string }>();
    const total = Number(totalRow?.total ?? 0);
    const data = await qb
      .orderBy('c.created_at', 'DESC')
      .addOrderBy('c.row_number', 'ASC')
      .limit(limit)
      .offset(offset)
      .getRawMany();
    return { data, total, limit, offset };
  }

  async uploadAttendanceExcel(
    user: ReqUser,
    dto: {
      clientId?: string;
      contractorUserId?: string;
      branchId?: string;
      periodMonth?: string;
      uploadId?: string;
      reuseOnly?: string;
    },
    file: Express.Multer.File,
  ) {
    let buffer = file?.buffer;
    let savedPath: string | undefined;
    if (dto.uploadId) {
      if (
        user.roleCode !== 'CONTRACTOR' ||
        !user.clientId ||
        !dto.branchId ||
        !dto.periodMonth
      )
        throw new BadRequestException(
          'Contractor, branch and month are required',
        );
      const [doc] = await this.computationRepo.manager.query(
        `SELECT file_path FROM contractor_documents WHERE id=$1 AND client_id=$2 AND contractor_user_id=$3 AND uploaded_by_user_id=$3
         AND branch_id=$4 AND doc_month=$5 AND doc_type IN ('MUSTER_ROLL','MUSTER_ROLL_REGISTER','WAGE_CUM_MUSTER','ATTENDANCE','ATTENDANCE_REGISTER')
         AND status NOT IN ('REJECTED','EXPIRED') AND lower(file_name) LIKE '%.xlsx' AND ${actualContractorDocumentSql()}`,
        [dto.uploadId, user.clientId, user.id, dto.branchId, dto.periodMonth],
      );
      if (!doc?.file_path)
        throw new BadRequestException(
          'No eligible attendance workbook for this branch and month',
        );
      const root = await realpath(resolve(process.cwd(), 'uploads'));
      const source = await realpath(resolve(root, doc.file_path));
      if (
        !source.startsWith(root + sep) ||
        (await stat(source)).size > 10 * 1024 * 1024
      )
        throw new BadRequestException('Invalid attendance workbook');
      savedPath = doc.file_path;
      buffer = await readFile(source);
    }
    if (!buffer) throw new BadRequestException('Excel file is required');
    if (!dto.periodMonth || !/^\d{4}-\d{2}$/.test(dto.periodMonth)) {
      throw new BadRequestException('periodMonth is required as YYYY-MM');
    }
    const sheet = await this.firstSheet(buffer);
    const headers = this.headers(sheet);
    const rows: AttendanceComputeRow[] = [];
    for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber++) {
      const row = sheet.getRow(rowNumber);
      const employeeName = this.cellString(row, headers, [
        'employee_name',
        'employee',
        'name',
        'worker_name',
      ]);
      const employeeCode = this.cellString(row, headers, [
        'employee_code',
        'worker_code',
        'code',
      ]);
      const daysWorked = this.cellNumber(row, headers, [
        'days_worked',
        'payable_days',
        'present_days',
        'days',
      ]);
      if (!employeeName && !employeeCode && daysWorked == null) continue;
      if (daysWorked == null)
        throw new BadRequestException(
          `Payable days are required on row ${rowNumber}`,
        );
      rows.push({
        employee_code: employeeCode,
        attendance_date: this.cellString(row, headers, [
          'attendance_date',
          'date',
        ]),
        employee_name: employeeName,
        skill_category: this.cellString(row, headers, [
          'skill_category',
          'skill',
          'category',
        ]),
        days_worked: daysWorked ?? 0,
        sunday_days_worked:
          this.cellNumber(row, headers, [
            'sunday_days_worked',
            'sunday_days',
          ]) ?? undefined,
        coff_days_availed:
          this.cellNumber(row, headers, ['coff_days_availed', 'coff_days']) ??
          undefined,
        ot_hours: this.cellString(row, headers, ['ot_hours', 'overtime_hours'])
          ? Number(
              this.cellString(row, headers, ['ot_hours', 'overtime_hours']),
            )
          : 0,
      });
    }
    let submittedRows = rows;
    if (rows.some((row) => row.attendance_date)) {
      const grouped = new Map<string, AttendanceComputeRow>();
      for (const row of rows) {
        const code = this.unknownToString(row.employee_code);
        let group = grouped.get(code);
        if (!group) {
          group = {
            employee_code: code,
            employee_name: row.employee_name,
            days_worked: 0,
            ot_hours: 0,
            daily_attendance: [],
          };
          grouped.set(code, group);
        }
        group.days_worked = Number(group.days_worked) + Number(row.days_worked);
        group.ot_hours = Number(group.ot_hours) + Number(row.ot_hours || 0);
        if (row.sunday_days_worked != null)
          group.sunday_days_worked =
            Number(group.sunday_days_worked || 0) +
            Number(row.sunday_days_worked);
        if (row.coff_days_availed != null)
          group.coff_days_availed =
            Number(group.coff_days_availed || 0) +
            Number(row.coff_days_availed);
        (group.daily_attendance as any[]).push({
          date: row.attendance_date,
          days: Number(row.days_worked),
          hours: Number(row.ot_hours || 0),
        });
      }
      submittedRows = [...grouped.values()];
    }
    return this.computeMcdRows(user, {
      clientId: dto.clientId ?? '',
      contractorUserId: dto.contractorUserId ?? '',
      branchId: dto.branchId ?? null,
      periodMonth: dto.periodMonth,
      uploadId: dto.uploadId ?? null,
      ...(savedPath ? { savedPath, reuseOnly: dto.reuseOnly === 'true' } : {}),
      rows: submittedRows,
    });
  }

  async uploadQuotationExcel(
    user: ReqUser,
    dto: {
      clientId?: string;
      contractorUserId?: string;
      branchId?: string;
      effectiveFrom?: string;
    },
    file: Express.Multer.File,
  ) {
    if (!['CRM', 'ADMIN'].includes(user.roleCode))
      throw new ForbiddenException(
        'Only CRM can maintain contractor wage rates',
      );
    if (!file?.buffer) throw new BadRequestException('Excel file is required');
    if (!dto.clientId) throw new BadRequestException('clientId is required');
    if (!dto.contractorUserId)
      throw new BadRequestException('contractorUserId is required');
    const clientId = await this.resolveCrmClient(user, dto.clientId);
    await this.assertContractorLinked(
      clientId,
      dto.contractorUserId,
      dto.branchId,
    );

    const sheet = this.normalizeQuotationSheet(
      await this.firstSheet(file.buffer),
      dto.effectiveFrom,
    );
    const headers = this.headers(sheet);
    let inserted = 0;
    const updated = 0;
    let errors = 0;
    const results: any[] = [];

    for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber++) {
      const row = sheet.getRow(rowNumber);
      const skillRaw = this.cellString(row, headers, [
        'skill_category',
        'skill',
        'category',
      ]);
      let dailyWage = this.cellNumber(row, headers, [
        'daily_wage',
        'quotation_daily_wage',
        'wage_rate',
        'rate',
      ]);
      if (!skillRaw && dailyWage == null) continue;
      try {
        const skillCategory = this.normalizeSkill(skillRaw);
        const designation = this.cellString(row, headers, ['designation'])
          .trim()
          .toUpperCase();
        if (designation.length > 120)
          throw new BadRequestException('Designation exceeds 120 characters');
        const cardText = this.cellString(row, headers, ['rate_card_json']);
        const rateCard = cardText
          ? validateRateCard(JSON.parse(cardText))
          : null;
        const effectiveFrom =
          this.cellString(row, headers, ['effective_from']) ||
          dto.effectiveFrom;
        if (!effectiveFrom || !this.validDate(effectiveFrom)) {
          throw new BadRequestException(
            'effective_from is required as YYYY-MM-DD',
          );
        }
        if (rateCard) {
          // Reference daily rate: BASIC_DA for the working days of the month the
          // quotation takes effect (calendar days excluding Sundays). The card
          // carries no fixed divisor; payroll runs use each wage month's days.
          // Vendors that quote Basic and DA as separate lines have both paid
          // as the minimum-wage rate.
          const monthDays = workingDaysInMonth(effectiveFrom.slice(0, 7));
          const month = calculateRateCard(
            applyMonthDivisor(rateCard, effectiveFrom.slice(0, 7)),
            monthDays,
          ).amounts;
          dailyWage = ((month.BASIC_DA || 0) + (month.DA || 0)) / monthDays;
        }
        if (!dailyWage || dailyWage <= 0)
          throw new BadRequestException('daily_wage must be greater than zero');
        const effectiveTo =
          this.cellString(row, headers, ['effective_to']) || null;
        if (
          effectiveTo &&
          (!this.validDate(effectiveTo) || effectiveTo < effectiveFrom)
        )
          throw new BadRequestException(
            'effective_to must be a valid date on or after effective_from',
          );
        const where = {
          clientId,
          contractorUserId: dto.contractorUserId,
          branchId: dto.branchId ?? IsNull(),
          skillCategory,
          designation,
          effectiveFrom,
        } as any;
        await this.quotationRepo.manager.transaction(async (manager) => {
          await manager.query(
            'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
            [
              [
                'contractor-rate',
                clientId,
                dto.contractorUserId,
                dto.branchId || '',
                skillCategory,
                designation,
                effectiveFrom,
              ]
                .join(':')
                .toLowerCase(),
            ],
          );
          const rates = manager.getRepository(ContractorQuotationWageEntity);
          const existing = await rates.findOne({ where });
          if (existing)
            throw new BadRequestException(
              'Rate versions cannot be overwritten; use a new effective date',
            );
          const entity =
            existing ??
            rates.create({
              clientId,
              contractorUserId: dto.contractorUserId,
              branchId: dto.branchId ?? null,
              skillCategory,
              designation,
              effectiveFrom,
              createdByUserId: user.id,
            });
          entity.rateCard = rateCard;
          entity.dailyWage = dailyWage!;
          if (!Number.isFinite(entity.dailyWage) || entity.dailyWage <= 0)
            throw new BadRequestException(
              'A positive BASIC_DA earning is required',
            );
          entity.monthlyWage = this.cellNumber(row, headers, [
            'monthly_wage',
            'monthly_rate',
          ]);
          entity.effectiveTo = effectiveTo;
          entity.source =
            this.cellString(row, headers, ['source']) || file.originalname;
          entity.notes =
            this.cellString(row, headers, ['notes', 'remarks']) || null;
          await rates.save(entity);
        });
        inserted++;
        results.push({
          rowNumber,
          skillCategory,
          designation,
          outcome: 'inserted',
          // Saved as quoted; statutory issues are reported, not refused.
          ...(rateCard
            ? {
                compliance: quotationCompliance(
                  rateCard,
                  await this.complianceContext({
                    clientId,
                    branchId: dto.branchId,
                    contractorUserId: dto.contractorUserId,
                    skillCategory,
                    onDate: effectiveFrom,
                    payDays: workingDaysInMonth(effectiveFrom.slice(0, 7)),
                  }),
                ),
              }
            : {}),
        });
      } catch (err) {
        errors++;
        results.push({
          rowNumber,
          skillCategory: skillRaw,
          outcome: 'error',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return {
      total: inserted + updated + errors,
      inserted,
      updated,
      errors,
      results,
    };
  }

  async computeMcdRows(
    user: ReqUser,
    input: {
      clientId: string;
      contractorUserId: string;
      branchId?: string | null;
      periodMonth: string;
      uploadId?: string | null;
      savedPath?: string;
      reuseOnly?: boolean;
      rows: AttendanceComputeRow[];
    },
  ) {
    return this.submitAttendanceRows(user, input);
  }

  async submitSystemAttendance(
    user: ReqUser,
    input: { branchId: string; periodMonth: string },
  ) {
    if (user.roleCode !== 'CONTRACTOR' || !user.clientId)
      throw new ForbiddenException('Contractor access required');
    if (
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(input.periodMonth || '') ||
      !input.branchId
    )
      throw new BadRequestException('Select a branch and payroll month');
    await this.scope.assertBranchAllowed(user, input.branchId);
    await this.assertContractorLinked(user.clientId, user.id, input.branchId);
    return this.submitAttendanceRows(
      user,
      {
        clientId: user.clientId,
        contractorUserId: user.id,
        ...input,
        rows: await this.deviceAttendanceRows(
          user.clientId,
          user.id,
          input.branchId,
          input.periodMonth,
        ),
      },
      'SYSTEM',
    );
  }

  /**
   * Branches and vendors a branch reviewer may pull device attendance for:
   * every vendor linked to a branch the reviewer is assigned to.
   */
  async listDeviceAttendanceSources(user: ReqUser) {
    if (!this.isAttendanceApprover(user)) return { data: [] };
    const clientId = this.scope.resolveClientId(user);
    if (!clientId) throw new BadRequestException('Select a client');
    await this.scope.assertClientAllowed(user, clientId);
    if (!user.branchIds?.length) return { data: [] };
    const data = await this.computationRepo.manager.query(
      `SELECT bc.branch_id AS "branchId", b.branchname AS "branchName",
              bc.contractor_user_id AS "contractorUserId", u.name AS "contractorName"
         FROM branch_contractor bc
         JOIN client_branches b ON b.id = bc.branch_id
         JOIN users u ON u.id = bc.contractor_user_id
        WHERE bc.client_id = $1 AND bc.branch_id = ANY($2::uuid[])
          AND COALESCE(b.isdeleted, false) = false
          AND u.deleted_at IS NULL AND u.is_active
        ORDER BY b.branchname, u.name`,
      [clientId, user.branchIds],
    );
    return { data };
  }

  /**
   * A branch reviewer submits a vendor's device attendance on the vendor's
   * behalf, so the month does not wait for the vendor to log in.
   *
   * It only moves the same device figures into the same approval queue: the
   * batch is still PENDING, records the reviewer as the submitter, and nothing
   * is calculated until the branch approves it.
   */
  async submitDeviceAttendanceForContractor(
    user: ReqUser,
    input: { branchId: string; periodMonth: string; contractorUserId: string },
  ) {
    if (!this.isAttendanceApprover(user))
      throw new ForbiddenException('Branch reviewer access required');
    const clientId = this.scope.resolveClientId(user);
    if (!clientId) throw new BadRequestException('Select a client');
    const isUuid = (v: unknown) =>
      typeof v === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
    if (
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(input?.periodMonth || '') ||
      !isUuid(input?.branchId) ||
      !isUuid(input?.contractorUserId)
    )
      throw new BadRequestException(
        'Select a vendor, a branch and a payroll month',
      );
    await this.scope.assertClientAllowed(user, clientId);
    await this.scope.assertBranchAllowed(user, input.branchId);
    await this.assertContractorLinked(
      clientId,
      input.contractorUserId,
      input.branchId,
    );
    return this.submitAttendanceRows(
      user,
      {
        clientId,
        contractorUserId: input.contractorUserId,
        branchId: input.branchId,
        periodMonth: input.periodMonth,
        rows: await this.deviceAttendanceRows(
          clientId,
          input.contractorUserId,
          input.branchId,
          input.periodMonth,
        ),
      },
      'SYSTEM',
      true,
    );
  }

  /** Accepted device punches of one vendor at one branch, as attendance rows. */
  private async deviceAttendanceRows(
    clientId: string,
    contractorUserId: string,
    branchId: string,
    periodMonth: string,
  ): Promise<AttendanceComputeRow[]> {
    const from = periodMonth + '-01';
    const day = new Date(
      Number(periodMonth.slice(0, 4)),
      Number(periodMonth.slice(5)),
      0,
    ).getDate();
    const summary = await this.contractorDays.summarise(
      clientId,
      from,
      periodMonth + '-' + day,
      contractorUserId,
      branchId,
    );
    if (summary.unpayable.length)
      throw new BadRequestException(
        'Assign employee IDs to all workers before submitting device attendance',
      );
    if (!summary.rows.length)
      throw new BadRequestException(
        'No accepted device punches for this vendor, branch and month',
      );
    return summary.rows.map((row) => ({
      employee_code: row.employeeCode,
      days_worked: row.daysWorked,
      ot_hours: row.otHours ?? 0,
      ...(row.attendanceDates
        ? {
            daily_attendance:
              row.dailyAttendance ??
              row.attendanceDates.map((date) => ({
                date,
                days: 1,
                hours: 0,
              })),
          }
        : {}),
    }));
  }

  private async submitAttendanceRows(
    user: ReqUser,
    input: {
      clientId: string;
      contractorUserId: string;
      branchId?: string | null;
      periodMonth: string;
      uploadId?: string | null;
      savedPath?: string;
      reuseOnly?: boolean;
      rows: Array<AttendanceComputeRow>;
    },
    source: 'EXCEL' | 'SYSTEM' = 'EXCEL',
    /** A branch reviewer submitting device attendance for the vendor. */
    onBehalfOfContractor = false,
  ) {
    if (
      user.roleCode !== 'CONTRACTOR' &&
      !(
        onBehalfOfContractor &&
        source === 'SYSTEM' &&
        this.isAttendanceApprover(user)
      )
    )
      throw new ForbiddenException(
        'Only the contractor can submit Excel attendance',
      );
    const clientId =
      user.roleCode === 'CONTRACTOR' ? user.clientId : input.clientId;
    if (!clientId) throw new BadRequestException('clientId is required');
    await this.scope.assertClientAllowed(user, clientId);
    const contractorUserId =
      user.roleCode === 'CONTRACTOR' ? user.id : input.contractorUserId;
    if (!contractorUserId)
      throw new BadRequestException('contractorUserId is required');
    await this.assertContractorLinked(
      clientId,
      contractorUserId,
      input.branchId ?? undefined,
    );
    if (input.branchId)
      await this.scope.assertBranchAllowed(user, input.branchId);

    if (!Array.isArray(input.rows)) {
      throw new BadRequestException('rows must be an array');
    }
    const MAX_ROWS = 1000;
    if (input.rows.length > MAX_ROWS) {
      throw new BadRequestException(`rows must not exceed ${MAX_ROWS} items`);
    }
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.periodMonth || ''))
      throw new BadRequestException('periodMonth must be YYYY-MM');
    if (!input.branchId)
      throw new BadRequestException(
        'Select the deployment branch before calculating payroll',
      );
    if (!input.rows.length)
      throw new BadRequestException('Attendance must contain employees');
    const seen = new Set<string>();
    const daysInMonth = new Date(
      Number(input.periodMonth.slice(0, 4)),
      Number(input.periodMonth.slice(5)),
      0,
    ).getDate();
    for (const row of input.rows) {
      if (!row || typeof row !== 'object')
        throw new BadRequestException('Invalid attendance row');
      const code = this.unknownToString(
        row.employee_code ?? row.worker_code ?? row.code ?? '',
      )
        .trim()
        .toLowerCase();
      if (!code || seen.has(code))
        throw new BadRequestException(
          'Each attendance row needs a unique employee code',
        );
      seen.add(code);
      const days = Number(row.days_worked ?? row.days);
      if (!Number.isFinite(days) || days < 0 || days > daysInMonth)
        throw new BadRequestException(
          'Payable days must be within the selected month',
        );
      // Contractor input is attendance, not a source of wage or deduction authority.
      for (const field of [
        'daily_wage',
        'wage_rate',
        'basic_wage',
        'basic',
        'da',
        'dearness_allowance',
        'hra',
        'ot',
        'ot_amount',
        'arrears',
        'attendance_bonus',
        'attn_bonus',
        'bonus',
        'incentive',
        'other_earnings',
        'other_deductions',
        'special_allowance',
        'other_allowance',
        'regular_allowance',
        'universal_allowance',
        'conveyance',
      ]) {
        if (row[field] != null && row[field] !== '' && Number(row[field]) !== 0)
          throw new BadRequestException(
            'Upload attendance only. Wage components, overtime and adjustments require an approved rate/adjustment workflow.',
          );
        delete row[field];
      }
      const hours = Number(row.ot_hours || 0);
      if (!Number.isFinite(hours) || hours < 0 || hours > daysInMonth * 24)
        throw new BadRequestException('Invalid overtime hours');
      if (row.daily_attendance)
        this.validateDatedAttendance(
          row.daily_attendance,
          input.periodMonth,
          days,
          hours,
        );
      delete row.pf_ceiling_enabled;
      // The branch decides C-off at approval; conversions are computed by the
      // server. Neither can come from the contractor.
      delete row.sunday_coff_days;
      delete row.coff_converted_days;
      const monthEndIso =
        input.periodMonth + '-' + String(daysInMonth).padStart(2, '0');
      const derivedSundays = row.daily_attendance
        ? sundayDaysFromDated(
            row.daily_attendance as Array<{ date: string; days: number }>,
          )
        : null;
      const suppliedSundays =
        row.sunday_days_worked == null || row.sunday_days_worked === ''
          ? null
          : Number(row.sunday_days_worked);
      if (
        derivedSundays != null &&
        suppliedSundays != null &&
        Math.abs(derivedSundays - suppliedSundays) > 0.0001
      )
        throw new BadRequestException(
          'sunday_days_worked must match the Sunday dates in dated attendance',
        );
      const sundayDays = derivedSundays ?? suppliedSundays ?? 0;
      if (
        !Number.isFinite(sundayDays) ||
        sundayDays < 0 ||
        sundayDays > days ||
        sundayDays > sundaysBetween(input.periodMonth + '-01', monthEndIso)
      )
        throw new BadRequestException(
          'Sunday days worked must be within the Sundays of the month and not more than payable days',
        );
      const coffTaken =
        row.coff_days_availed == null || row.coff_days_availed === ''
          ? 0
          : Number(row.coff_days_availed);
      if (
        !Number.isFinite(coffTaken) ||
        coffTaken < 0 ||
        days + coffTaken > daysInMonth
      )
        throw new BadRequestException(
          'C-off days taken must be 0 or more, and payable days plus C-off days cannot exceed the days in the month',
        );
      row.sunday_days_worked = sundayDays;
      row.coff_days_availed = coffTaken;
    }
    // Store only attendance fields; wages in vendor documents are reconciliation evidence.
    const attendanceRows: AttendanceComputeRow[] = [];
    for (const row of input.rows) {
      const code = this.unknownToString(
        row.employee_code ?? row.worker_code ?? row.code,
      ).trim();
      const employee = await this.findEmployee(
        clientId,
        contractorUserId,
        input.branchId,
        code,
        '',
      );
      if (!employee)
        throw new BadRequestException(
          'Register and assign every attendance employee before submission',
        );
      attendanceRows.push({
        employee_code: employee.employeeCode,
        employee_name: employee.name,
        days_worked: Number(row.days_worked ?? row.days),
        ...(Number(row.ot_hours) ? { ot_hours: Number(row.ot_hours) } : {}),
        ...(Number(row.sunday_days_worked)
          ? { sunday_days_worked: Number(row.sunday_days_worked) }
          : {}),
        ...(Number(row.coff_days_availed)
          ? { coff_days_availed: Number(row.coff_days_availed) }
          : {}),
        ...(row.daily_attendance
          ? { daily_attendance: row.daily_attendance }
          : {}),
      });
    }
    if (input.uploadId) {
      const [document] = await this.computationRepo.manager.query(
        'SELECT id FROM contractor_documents WHERE id=$1 AND client_id=$2 AND contractor_user_id=$3 AND branch_id=$4 AND doc_month=$5',
        [
          input.uploadId,
          clientId,
          contractorUserId,
          input.branchId,
          input.periodMonth,
        ],
      );
      if (!document)
        throw new BadRequestException(
          'Attendance document does not match this contractor, branch and month',
        );
    }
    const key = {
      client_id: clientId,
      contractor_user_id: contractorUserId,
      branch_id: input.branchId,
      period_month: input.periodMonth,
    };
    return this.computationRepo.manager.transaction(async (manager) => {
      await this.workflow.lock(manager, key);
      if (input.uploadId && input.savedPath) {
        const [current] = await manager.query(
          `SELECT id FROM contractor_documents WHERE id=$1 AND client_id=$2 AND contractor_user_id=$3 AND branch_id=$4 AND doc_month=$5 AND file_path=$6 AND status NOT IN ('REJECTED','EXPIRED') FOR SHARE`,
          [
            input.uploadId,
            clientId,
            contractorUserId,
            input.branchId,
            input.periodMonth,
            input.savedPath,
          ],
        );
        if (!current)
          throw new ConflictException(
            'Attendance changed. Refresh the monthly checklist.',
          );
        const [existing] = await manager.query(
          `SELECT id,status,jsonb_array_length(rows_snapshot::jsonb) AS total FROM contractor_attendance_batches WHERE client_id=$1 AND contractor_user_id=$2 AND branch_id=$3 AND period_month=$4 AND source_document_id=$5 AND is_current AND status <> 'RETURNED'`,
          [
            clientId,
            contractorUserId,
            input.branchId,
            input.periodMonth,
            input.uploadId,
          ],
        );
        if (existing) return { ...existing, reused: true };
        // Monthly inspection copies must not replace a device batch or its payroll.
        const [device] = await manager.query(
          "SELECT id,status,jsonb_array_length(rows_snapshot) AS total FROM contractor_attendance_batches WHERE client_id=$1 AND contractor_user_id=$2 AND branch_id=$3 AND period_month=$4 AND is_current AND source='SYSTEM' AND status IN ('PENDING','APPROVED')",
          [clientId, contractorUserId, input.branchId, input.periodMonth],
        );
        if (device) return { ...device, reused: true, retainedDevice: true };
        if (input.reuseOnly) {
          const [active] = await manager.query(
            "SELECT id FROM contractor_attendance_batches WHERE client_id=$1 AND contractor_user_id=$2 AND branch_id=$3 AND period_month=$4 AND is_current AND status IN ('PENDING','APPROVED')",
            [clientId, contractorUserId, input.branchId, input.periodMonth],
          );
          if (active)
            throw new ConflictException(
              'Attendance is already pending or approved. Review it in payroll before changing the source.',
            );
        }
      }
      const [previous] = await manager.query(
        'SELECT status FROM contractor_payroll_versions WHERE client_id=$1 AND contractor_user_id=$2 AND branch_id=$3 AND period_month=$4 AND is_current',
        [clientId, contractorUserId, input.branchId, input.periodMonth],
      );
      if (
        previous &&
        !['DRAFT', 'RETURNED', 'REOPENED'].includes(previous.status)
      )
        throw new ConflictException(
          'Return or reopen payroll before replacing attendance',
        );
      if (onBehalfOfContractor) {
        // Never replace what is already waiting for review: it may be the
        // vendor's own sheet, with corrections the device does not know.
        const [waiting] = await manager.query(
          "SELECT id FROM contractor_attendance_batches WHERE client_id=$1 AND contractor_user_id=$2 AND branch_id=$3 AND period_month=$4 AND is_current AND status='PENDING' LIMIT 1",
          [clientId, contractorUserId, input.branchId, input.periodMonth],
        );
        if (waiting)
          throw new ConflictException(
            'Attendance for this vendor and month is already waiting for review. Approve or return it first.',
          );
      }
      await manager.query(
        'UPDATE contractor_attendance_batches SET is_current=false WHERE client_id=$1 AND contractor_user_id=$2 AND branch_id=$3 AND period_month=$4 AND is_current',
        [clientId, contractorUserId, input.branchId, input.periodMonth],
      );
      const [batch] = await manager.query(
        `INSERT INTO contractor_attendance_batches(client_id,contractor_user_id,branch_id,period_month,rows_snapshot,submitted_by,source,source_document_id)
         VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8) RETURNING id,status`,
        [
          clientId,
          contractorUserId,
          input.branchId,
          input.periodMonth,
          JSON.stringify(attendanceRows),
          user.id,
          source,
          input.uploadId || null,
        ],
      );
      return {
        ...batch,
        total: attendanceRows.length,
        message: 'Attendance submitted for branch approval',
      };
    });
  }

  /**
   * Records C-off for an approved month and settles earlier C-off.
   *
   * Re-approving a month first removes what the previous approval of that month
   * recorded, so figures are never counted twice. Refuses when C-off earned in
   * this month was already used in a later month.
   */
  private async settleCompOff(
    manager: import('typeorm').EntityManager,
    user: ReqUser,
    batch: {
      id: string;
      client_id: string;
      branch_id: string;
      contractor_user_id: string;
      period_month: string;
    },
    rows: AttendanceComputeRow[],
    converted: Map<string, number>,
  ) {
    const owner = [batch.client_id, batch.contractor_user_id, batch.branch_id];
    const period = batch.period_month;
    const [usedLater] = await manager.query(
      `SELECT 1 FROM contractor_comp_off_usages u
         JOIN contractor_comp_off_lots l ON l.id = u.lot_id
        WHERE l.client_id = $1 AND l.contractor_user_id = $2 AND l.branch_id = $3
          AND l.earned_period_month = $4 AND u.period_month > $4
        LIMIT 1`,
      [...owner, period],
    );
    if (usedLater)
      throw new ConflictException(
        `C-off earned in ${period} was already used in a later month. Reopen that month first.`,
      );
    await manager.query(
      `DELETE FROM contractor_comp_off_usages u USING contractor_comp_off_lots l
        WHERE l.id = u.lot_id AND l.client_id = $1 AND l.contractor_user_id = $2
          AND l.branch_id = $3 AND u.period_month = $4`,
      [...owner, period],
    );
    await manager.query(
      `DELETE FROM contractor_comp_off_lots
        WHERE client_id = $1 AND contractor_user_id = $2 AND branch_id = $3
          AND earned_period_month = $4`,
      [...owner, period],
    );
    const earnedOn = lastSundayOfMonth(period);
    const expiresOn = addDays(earnedOn, COMP_OFF_VALIDITY_DAYS);
    for (const row of rows) {
      const code = this.unknownToString(row.employee_code);
      const coffDays = Number(row.sunday_coff_days || 0);
      if (coffDays > 0)
        await manager.query(
          `INSERT INTO contractor_comp_off_lots
             (client_id, branch_id, contractor_user_id, employee_code, earned_period_month,
              earned_on, expires_on, days, source_batch_id, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            batch.client_id,
            batch.branch_id,
            batch.contractor_user_id,
            code,
            period,
            earnedOn,
            expiresOn,
            coffDays,
            batch.id,
            user.id,
          ],
        );
      await manager.query(
        `SELECT id FROM contractor_comp_off_lots
          WHERE client_id = $1 AND contractor_user_id = $2 AND branch_id = $3
            AND employee_code = $4 FOR UPDATE`,
        [...owner, code],
      );
      const lots = await manager.query(
        `SELECT l.id, l.earned_period_month AS "earnedPeriodMonth",
                l.expires_on::text AS "expiresOn",
                (l.days - COALESCE(SUM(u.days), 0))::float AS balance
           FROM contractor_comp_off_lots l
           LEFT JOIN contractor_comp_off_usages u ON u.lot_id = l.id
          WHERE l.client_id = $1 AND l.contractor_user_id = $2 AND l.branch_id = $3
            AND l.employee_code = $4
          GROUP BY l.id`,
        [...owner, code],
      );
      const result = allocateCompOff(
        lots,
        period,
        Number(row.coff_days_availed || 0),
      );
      if (result.shortfall > 0)
        throw new BadRequestException(
          `${code}: C-off days taken exceed the available C-off balance by ${result.shortfall}`,
        );
      for (const [kind, usages] of [
        ['AVAILED', result.availed],
        ['CONVERTED', result.converted],
      ] as const)
        for (const usage of usages)
          await manager.query(
            `INSERT INTO contractor_comp_off_usages (lot_id, period_month, kind, days, source_batch_id)
             VALUES ($1, $2, $3, $4, $5)`,
            [usage.lotId, period, kind, usage.days, batch.id],
          );
      const convertedDays = result.converted.reduce((n, c) => n + c.days, 0);
      if (convertedDays > 0) converted.set(code, convertedDays);
    }
  }

  private isAttendanceApprover(user: ReqUser) {
    return (
      user.roleCode === 'BRANCH_DESK' ||
      (user.roleCode === 'CLIENT' && user.userType === 'BRANCH')
    );
  }

  async listAttendance(user: ReqUser, query: Record<string, string>) {
    if (user.roleCode !== 'CONTRACTOR' && !this.isAttendanceApprover(user))
      return { data: [] };
    const clientId = this.scope.resolveClientId(user, query.clientId);
    if (!clientId) throw new BadRequestException('Select a client');
    await this.scope.assertClientAllowed(user, clientId);
    const offset = Number(query.offset || 0);
    if (!Number.isSafeInteger(offset) || offset < 0)
      throw new BadRequestException('Invalid page offset');
    const params: unknown[] = [clientId];
    const where = ['a.client_id=$1', 'a.is_current'];
    if (user.roleCode === 'CONTRACTOR') {
      params.push(user.id);
      where.push('a.contractor_user_id=$' + params.length);
    } else {
      params.push(user.branchIds || []);
      where.push('a.branch_id=ANY($' + params.length + '::uuid[])');
    }
    if (query.branchId) {
      params.push(query.branchId);
      where.push('a.branch_id=$' + params.length);
    }
    if (query.periodMonth) {
      params.push(query.periodMonth);
      where.push('a.period_month=$' + params.length);
    }
    const data = await this.computationRepo.manager.query(
      `SELECT a.*, b.branchname AS branch_name, u.name AS contractor_name
       FROM contractor_attendance_batches a JOIN client_branches b ON b.id=a.branch_id
       JOIN users u ON u.id=a.contractor_user_id WHERE ${where.join(' AND ')}
       ORDER BY a.created_at DESC, a.id DESC LIMIT 51 OFFSET ${offset}`,
      params,
    );
    const page = data.slice(0, 50);
    // Unexpired C-off still available to each worker, shown to the branch when
    // it records C-off days taken.
    const balances: Array<{
      contractor_user_id: string;
      branch_id: string;
      employee_code: string;
      balance: number;
    }> = page.length
      ? await this.computationRepo.manager
          .query(
            `SELECT l.contractor_user_id, l.branch_id, l.employee_code,
                    SUM(l.days - COALESCE(u.used, 0))::float AS balance
               FROM contractor_comp_off_lots l
               LEFT JOIN (SELECT lot_id, SUM(days) AS used
                            FROM contractor_comp_off_usages GROUP BY lot_id) u
                 ON u.lot_id = l.id
              WHERE l.client_id = $1 AND l.expires_on >= CURRENT_DATE
              GROUP BY 1, 2, 3
             HAVING SUM(l.days - COALESCE(u.used, 0)) > 0`,
            [clientId],
          )
          .catch(() => [])
      : [];
    const balanceOf = (batch: any, code: string) =>
      balances.find(
        (b) =>
          b.contractor_user_id === batch.contractor_user_id &&
          b.branch_id === batch.branch_id &&
          b.employee_code === code,
      )?.balance ?? 0;
    return {
      hasMore: data.length > 50,
      data: page.map((row) => ({
        ...row,
        rows_snapshot: (row.approved_rows_snapshot || row.rows_snapshot).map(
          (r: any) => ({ ...r, coff_balance: balanceOf(row, r.employee_code) }),
        ),
        canReview: this.isAttendanceApprover(user) && row.status === 'PENDING',
      })),
    };
  }

  async reviewAttendance(
    user: ReqUser,
    id: string,
    decision: string,
    remarks: string,
    adjustments?: Array<{
      employee_code: string;
      days_worked: number;
      ot_hours?: number;
      sunday_days_worked?: number;
      sunday_coff_days?: number;
      coff_days_availed?: number;
    }>,
    /**
     * Ask StatCo's confirmed action: run inside its transaction, or only
     * check and describe the decision. The approvals page passes neither.
     */
    joined: { manager?: EntityManager; previewOnly?: boolean } = {},
  ) {
    if (!this.isAttendanceApprover(user))
      throw new ForbiddenException(
        'Only the assigned branch user can approve attendance',
      );
    if (!['approve', 'return'].includes(decision))
      throw new BadRequestException('Invalid attendance decision');
    if (
      typeof remarks !== 'string' ||
      remarks.trim().length < 5 ||
      remarks.length > 2000
    )
      throw new BadRequestException(
        'Provide review remarks (5 to 2000 characters)',
      );
    let [batch] = await (joined.manager ?? this.computationRepo.manager).query(
      'SELECT * FROM contractor_attendance_batches WHERE id=$1',
      [id],
    );
    if (!batch) throw new NotFoundException('Attendance batch not found');
    if (
      user.clientId !== batch.client_id ||
      !user.branchIds?.includes(batch.branch_id)
    )
      throw new ForbiddenException(
        'Attendance is outside your assigned branch',
      );
    await this.scope.assertBranchAllowed(user, batch.branch_id);
    if (joined.manager) {
      // Lock in the order the approvals page does: the payroll period first,
      // then the attendance row. The other order lets a confirmation and a
      // page review of the same batch each hold what the other needs, and
      // PostgreSQL aborts one as a deadlock instead of "already reviewed".
      await this.workflow.lock(joined.manager, batch);
      [batch] = await joined.manager.query(
        'SELECT * FROM contractor_attendance_batches WHERE id=$1 FOR UPDATE',
        [id],
      );
      if (!batch) throw new NotFoundException('Attendance batch not found');
    }
    let approvedRows = batch.rows_snapshot;
    if (decision === 'approve' && adjustments !== undefined) {
      if (
        !Array.isArray(adjustments) ||
        adjustments.length !== batch.rows_snapshot.length
      )
        throw new BadRequestException(
          'Review must contain every submitted employee',
        );
      const seen = new Set<string>(),
        daysInMonth = new Date(
          Number(batch.period_month.slice(0, 4)),
          Number(batch.period_month.slice(5)),
          0,
        ).getDate();
      approvedRows = adjustments.map((row) => {
        const original = batch.rows_snapshot.find(
          (item) => item.employee_code === row.employee_code,
        );
        if (
          !original ||
          seen.has(row.employee_code) ||
          typeof row.days_worked !== 'number' ||
          !Number.isFinite(row.days_worked) ||
          row.days_worked < 0 ||
          row.days_worked > daysInMonth ||
          !Number.isFinite(Number(row.ot_hours || 0)) ||
          Number(row.ot_hours || 0) < 0 ||
          Number(row.ot_hours || 0) > daysInMonth * 24
        )
          throw new BadRequestException('Invalid branch attendance correction');
        seen.add(row.employee_code);
        const sundayDays = Number(
          row.sunday_days_worked ?? original.sunday_days_worked ?? 0,
        );
        const coffDays = Number(row.sunday_coff_days ?? 0);
        const coffTaken = Number(
          row.coff_days_availed ?? original.coff_days_availed ?? 0,
        );
        const sundaysInMonth = sundaysBetween(
          batch.period_month + '-01',
          batch.period_month + '-' + String(daysInMonth).padStart(2, '0'),
        );
        if (
          [sundayDays, coffDays, coffTaken].some(
            (n) => !Number.isFinite(n) || n < 0 || (n * 2) % 1 !== 0,
          ) ||
          sundayDays > sundaysInMonth ||
          sundayDays > row.days_worked ||
          coffDays > sundayDays ||
          row.days_worked + coffTaken > daysInMonth
        )
          throw new BadRequestException(
            'Sundays worked, Sundays as C-off and C-off days taken must fit the month and payable days',
          );
        const changed =
          Number(original.days_worked) !== row.days_worked ||
          Number(original.ot_hours || 0) !== Number(row.ot_hours || 0);
        return {
          ...original,
          days_worked: row.days_worked,
          ot_hours: Number(row.ot_hours || 0),
          sunday_days_worked: sundayDays,
          sunday_coff_days: coffDays,
          coff_days_availed: coffTaken,
          ...(changed ? { daily_attendance: undefined } : {}),
        };
      });
    }
    if (joined.manager || joined.previewOnly) {
      if (!batch.is_current || batch.status !== 'PENDING')
        throw new ConflictException(
          'Attendance was already reviewed or replaced. Refresh the queue.',
        );
      if (joined.previewOnly)
        return {
          id,
          status: batch.status as string,
          batch,
          rows: approvedRows,
        };
    }
    // Expired C-off converted to double wages, per employee code, filled while
    // settling the C-off ledger inside the approval transaction.
    const convertedCoff = new Map<string, number>();
    const review = async (manager: import('typeorm').EntityManager) => {
      const [current] = await manager.query(
        'SELECT * FROM contractor_attendance_batches WHERE id=$1 FOR UPDATE',
        [id],
      );
      if (!current?.is_current || current.status !== 'PENDING')
        throw new ConflictException(
          'Attendance was already reviewed or replaced. Refresh the queue.',
        );
      await manager.query(
        'UPDATE contractor_attendance_batches SET status=$2,reviewed_by=$3,reviewed_at=now(),remarks=$4,approved_rows_snapshot=$5::jsonb WHERE id=$1',
        [
          id,
          decision === 'approve' ? 'APPROVED' : 'RETURNED',
          user.id,
          remarks.trim(),
          decision === 'approve' ? JSON.stringify(approvedRows) : null,
        ],
      );
      if (decision === 'approve')
        await this.settleCompOff(
          manager,
          user,
          batch,
          approvedRows,
          convertedCoff,
        );
    };
    if (decision === 'return') {
      const sendBack = async (manager: EntityManager) => {
        await this.workflow.lock(manager, batch);
        await review(manager);
      };
      if (joined.manager) await sendBack(joined.manager);
      else await this.computationRepo.manager.transaction(sendBack);
      return { id, status: 'RETURNED' };
    }
    const result = await this.workflow.saveDraft(
      user,
      batch,
      async () => {
        const output: ContractorMcdComputationEntity[] = [];
        for (let i = 0; i < approvedRows.length; i++) {
          output.push(
            await this.computeOne(
              batch.client_id,
              batch.contractor_user_id,
              batch.branch_id,
              batch.period_month,
              batch.source_document_id || null,
              i + 1,
              convertedCoff.get(String(approvedRows[i].employee_code))
                ? {
                    ...approvedRows[i],
                    coff_converted_days: convertedCoff.get(
                      String(approvedRows[i].employee_code),
                    ),
                  }
                : approvedRows[i],
            ),
          );
        }
        return output;
      },
      review,
      joined.manager,
    );
    // Everything below needs the approval and payroll rows committed.
    const afterCommit = async () => {
      const mismatches = result.saved.filter(
        (row) => row.matchStatus !== 'MATCHED',
      );
      if (mismatches.length) {
        await this.notifyCrm(
          batch.client_id,
          batch.branch_id,
          batch.contractor_user_id,
          batch.period_month,
          mismatches,
        );
      }
      await this.reconciliation
        ?.checkPeriod(
          batch.client_id,
          batch.branch_id,
          batch.contractor_user_id,
          batch.period_month,
        )
        .catch(() =>
          this.logger.warn(
            'Payroll document checks need a retry from the auditor portal',
          ),
        );
    };
    if (joined.manager)
      // The caller commits, then runs this.
      return {
        id,
        status: 'APPROVED',
        total: result.saved.length,
        version: result.version,
        afterCommit: async () => {
          await this.workflow.precheckQuietly(user, result.version?.id);
          await afterCommit();
        },
      };
    // saveDraft resolved after the approval and payroll transaction committed.
    await afterCommit();
    return {
      id,
      status: 'APPROVED',
      total: result.saved.length,
      version: result.version,
    };
  }

  private async computeOne(
    clientId: string,
    contractorUserId: string,
    branchId: string | null,
    periodMonth: string,
    uploadId: string | null,
    rowNumber: number,
    raw: AttendanceComputeRow,
  ) {
    const employeeCode =
      this.unknownToString(
        raw['employee_code'] ?? raw['worker_code'] ?? raw['code'],
      ) || null;
    const rawEmployeeName = this.unknownToString(
      raw['employee_name'] ?? raw['worker_name'] ?? raw['name'],
    );
    const employee = await this.findEmployee(
      clientId,
      contractorUserId,
      branchId,
      employeeCode,
      rawEmployeeName,
    );
    if (!employee)
      throw new BadRequestException(
        'Attendance employee is not active in this contractor deployment',
      );
    const skillCategory = this.normalizeSkill(employee.skillCategory ?? '');
    const suppliedSkill = raw['skill_category'] ?? raw['skill'];
    if (
      suppliedSkill &&
      this.normalizeSkill(this.unknownToString(suppliedSkill)) !== skillCategory
    )
      throw new BadRequestException(
        'Attendance skill must match the employee master',
      );
    const daysWorked = this.num(raw['days_worked'] ?? raw['days']);
    const monthStart = new Date(`${periodMonth}-01T00:00:00Z`);
    const monthEnd = new Date(
      Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 0),
    );
    const start = employee.dateOfJoining
      ? new Date(
          Math.max(
            monthStart.getTime(),
            new Date(employee.dateOfJoining).getTime(),
          ),
        )
      : monthStart;
    const end = employee.dateOfExit
      ? new Date(
          Math.min(monthEnd.getTime(), new Date(employee.dateOfExit).getTime()),
        )
      : monthEnd;
    const eligibleDays = Math.max(
      0,
      Math.floor((end.getTime() - start.getTime()) / 86400000) + 1,
    );
    const sundayDaysWorked = this.num(raw['sunday_days_worked']);
    const sundayCoffDays = this.num(raw['sunday_coff_days']);
    const coffAvailedDays = this.num(raw['coff_days_availed']);
    const coffConvertedDays = this.num(raw['coff_converted_days']);
    if (daysWorked + coffAvailedDays > eligibleDays)
      throw new BadRequestException(
        'Payable days exceed the employee employment dates',
      );
    if (
      [
        sundayDaysWorked,
        sundayCoffDays,
        coffAvailedDays,
        coffConvertedDays,
      ].some((n) => n < 0) ||
      sundayDaysWorked > daysWorked ||
      sundayCoffDays > sundayDaysWorked ||
      sundayDaysWorked >
        sundaysBetween(
          start.toISOString().slice(0, 10),
          end.toISOString().slice(0, 10),
        )
    )
      throw new BadRequestException(
        'Sunday days worked must fit the Sundays in the employment period and payable days',
      );
    const mcdDailyWage = this.optionalNum(
      raw['daily_wage'] ?? raw['wage_rate'],
    );
    const otherEarnings =
      this.num(raw['ot']) +
      this.num(raw['arrears']) +
      this.num(raw['attendance_bonus'] ?? raw['attn_bonus']) +
      this.num(raw['bonus']) +
      this.num(raw['incentive']) +
      this.num(raw['other_earnings']);
    const branch = branchId
      ? await this.branchRepo.findOne({
          where: { id: branchId },
          select: ['id', 'stateCode', 'clientId'],
        })
      : null;
    const stateCode = branch?.stateCode ?? employee?.stateCode ?? null;
    const [initialQuote, setup, minimumDailyWage] = await Promise.all([
      this.findQuotation(
        clientId,
        contractorUserId,
        branchId,
        skillCategory,
        `${periodMonth}-01`,
        employee.designation || '',
      ),
      this.findPayrollSetup(clientId),
      this.findMinimumDailyWage(
        stateCode,
        skillCategory,
        `${periodMonth}-01`,
        clientId,
        branchId,
        contractorUserId,
      ),
    ]);
    const candidates = await this.quotationRepo
      .createQueryBuilder('q')
      .where(
        'q.client_id = :clientId AND q.contractor_user_id = :contractorUserId',
        { clientId, contractorUserId },
      )
      .andWhere('q.skill_category = :skillCategory', { skillCategory })
      .andWhere("(q.designation = '' OR q.designation = :designation)", {
        designation: (employee.designation || '').trim().toUpperCase(),
      })
      .andWhere('(q.branch_id IS NULL OR q.branch_id = :branchId)', {
        branchId,
      })
      .andWhere(
        'q.effective_from <= :end AND (q.effective_to IS NULL OR q.effective_to >= :start)',
        {
          start: periodMonth + '-01',
          end: monthEnd.toISOString().slice(0, 10),
        },
      )
      .orderBy('CASE WHEN q.branch_id IS NOT NULL THEN 1 ELSE 0 END', 'DESC')
      .addOrderBy('q.designation', 'DESC')
      .addOrderBy('q.effective_from', 'DESC')
      .getMany();
    const quoteForDate = (date: string) =>
      candidates.find(
        (q) =>
          q.effectiveFrom <= date && (!q.effectiveTo || q.effectiveTo >= date),
      );
    const selectedIds = new Set<string | undefined>();
    for (let day = 1; day <= monthEnd.getUTCDate(); day++)
      selectedIds.add(
        quoteForDate(periodMonth + '-' + String(day).padStart(2, '0'))?.id,
      );
    const dated = raw.daily_attendance as
      | Array<{ date: string; days: number; hours: number }>
      | undefined;
    if (dated) {
      this.validateDatedAttendance(
        dated,
        periodMonth,
        daysWorked,
        Number(raw.ot_hours || 0),
      );
      if (
        dated.some(
          (r) =>
            (r.days > 0 || r.hours > 0) &&
            (new Date(r.date).getTime() < start.getTime() ||
              new Date(r.date).getTime() > end.getTime()),
        )
      )
        throw new BadRequestException(
          'Dated attendance falls outside employee employment dates',
        );
    }
    if (selectedIds.size > 1 && !dated)
      throw new BadRequestException(
        'Quotation changes within this month. Upload attendance with attendance_date, days_worked and ot_hours so each date uses its applicable rate',
      );
    const segments: Array<{
      quote: ContractorQuotationWageEntity;
      days: number;
      hours: number;
    }> = [];
    if (dated && selectedIds.size > 1) {
      for (const entry of dated) {
        if (!entry.days && !entry.hours) continue;
        const applicable = quoteForDate(entry.date);
        if (!applicable?.rateCard)
          throw new BadRequestException(
            'CRM must configure component rate cards covering every payable date before approving revised-rate attendance',
          );
        let segment = segments.find((x) => x.quote.id === applicable.id);
        if (!segment) {
          segment = { quote: applicable, days: 0, hours: 0 };
          segments.push(segment);
        }
        segment.days += entry.days;
        segment.hours += Number(entry.hours || 0);
      }
      segments.sort((a, b) =>
        a.quote.effectiveFrom.localeCompare(b.quote.effectiveFrom),
      );
    }
    const quote = segments[segments.length - 1]?.quote || initialQuote;
    const employeeDailyWage = this.resolveEmployeeDailyWage(
      employee,
      periodMonth,
    );
    const payableDailyWage = this.round(quote?.dailyWage ?? 0);
    // Sunday work: each Sunday not taken as C-off, and each expired unused
    // C-off, earns one extra day's wage (the Sunday is already a payable day,
    // so the extra makes it double); each C-off taken is a paid day. A day's
    // wage is the prorated monthly earnings (excluding bonus and leave) / the
    // month's working days — the basis regular payroll uses for holiday work.
    const sundayDayRate = quote?.rateCard
      ? this.round(
          proratedEarningsDayRate(
            applyMonthDivisor(quote.rateCard, periodMonth),
          ),
        )
      : payableDailyWage;
    const sundayPay = sundayExtraPay({
      sundayDaysWorked,
      sundayCoffDays,
      coffAvailedDays,
      coffConvertedDays,
      dayRate: sundayDayRate,
    });
    const basicWage = this.round(
      this.optionalNum(raw['basic_wage'] ?? raw['basic']) ??
        payableDailyWage * daysWorked,
    );
    const daWage = this.round(this.num(raw['da'] ?? raw['dearness_allowance']));
    const hraWage = this.round(this.num(raw['hra']));
    const regularAllowance = this.round(
      this.num(raw['special_allowance']) +
        this.num(raw['other_allowance']) +
        this.num(raw['regular_allowance']) +
        this.num(raw['universal_allowance']),
    );
    const conveyance = this.round(this.num(raw['conveyance']));
    const basicDaWage = this.round(basicWage + daWage);
    // Sunday/C-off pay counts towards gross (ESI, PT, LWF) but not PF wages,
    // like holiday-work double wages in regular payroll.
    const grossWage = this.round(
      basicDaWage +
        hraWage +
        regularAllowance +
        conveyance +
        otherEarnings +
        sundayPay.amount,
    );
    const pf = this.computePf({
      basicDaWage,
      hraWage,
      regularAllowance,
      ceilingEnabled: this.bool(raw['pf_ceiling_enabled'], true),
      employeeRate: Number(setup.pfEmployeeRate) || 12,
      employerRate: Number(setup.pfEmployerRate) || 12,
      ceiling: Number(setup.pfWageCeiling) || 15000,
      applicable: employee?.pfApplicable !== false && setup.pfEnabled,
    });
    const pfDeduction = pf.employee;
    const pfEmployerContribution = pf.employer;
    const esi = this.computeEsi({
      grossWage,
      setup,
      applicable: employee?.esiApplicable !== false && setup.esiEnabled,
    });
    const ptDeduction = await this.resolveSlabAmount({
      clientId,
      stateCode,
      componentCode: 'PT',
      baseAmount: grossWage,
      enabled: setup.ptEnabled,
      asOfDate: `${periodMonth}-01`,
    });
    const lwfEmployeeDeduction = await this.resolveSlabAmount({
      clientId,
      stateCode,
      componentCode: 'LWF_EMP',
      baseAmount: grossWage,
      enabled: setup.lwfEnabled,
      asOfDate: `${periodMonth}-01`,
    });
    const lwfEmployerContribution = await this.resolveSlabAmount({
      clientId,
      stateCode,
      componentCode: 'LWF_ER',
      baseAmount: grossWage,
      enabled: setup.lwfEnabled,
      asOfDate: `${periodMonth}-01`,
    });
    const netSalary = this.round(
      grossWage -
        pfDeduction -
        esi.employee -
        ptDeduction -
        lwfEmployeeDeduction -
        this.num(raw['other_deductions']),
    );
    const totalEmployerContribution = this.round(
      pfEmployerContribution + esi.employer + lwfEmployerContribution,
    );
    const reasons: string[] = [];
    if (!employee) reasons.push('Employee master not found');
    if (!quote) reasons.push('No CRM quotation wage configured');
    if (quote && mcdDailyWage != null && mcdDailyWage !== quote.dailyWage)
      reasons.push(
        `MCD daily wage ${mcdDailyWage} does not match quotation ${quote.dailyWage}`,
      );
    if (!minimumDailyWage && stateCode)
      reasons.push(
        `No minimum wage configured for ${stateCode}/${skillCategory}`,
      );
    if (
      minimumDailyWage &&
      (payableDailyWage < minimumDailyWage ||
        segments.some((s) => s.quote.dailyWage < minimumDailyWage))
    )
      reasons.push('Payable wage is below state minimum wage');
    if (!stateCode) reasons.push('Branch/employee state is missing');
    const excluded = [
      ...(employee.pfApplicable === false ? ['PF_EMP', 'PF_ER'] : []),
      ...(employee.esiApplicable === false ? ['ESI_EMP', 'ESI_ER'] : []),
    ];
    const calculationSegments = segments.length
      ? segments
      : quote?.rateCard
        ? [{ quote, days: daysWorked, hours: Number(raw.ot_hours || 0) }]
        : [];
    if (
      calculationSegments.some(
        (s) => s.hours > 0 && !rateCardPaysOvertime(s.quote.rateCard),
      ) ||
      (!calculationSegments.length && Number(raw.ot_hours) > 0)
    )
      throw new BadRequestException(
        'CRM must configure an hourly overtime component before approving overtime',
      );
    const cardResult = calculationSegments.length
      ? calculateRateCardSegments(
          calculationSegments.map((s) => ({
            // Prorated components: payable days / working days of the wage
            // month (calendar days excluding Sundays), not the card's stored
            // divisor.
            card: applyMonthDivisor(s.quote.rateCard!, periodMonth),
            days: s.days,
            hours: s.hours,
          })),
          excluded,
        )
      : null;
    if (cardResult) {
      for (const code of [
        'BASIC_DA',
        ...(employee.pfApplicable ? ['PF_EMP', 'PF_ER'] : []),
        ...(employee.esiApplicable ? ['ESI_EMP', 'ESI_ER'] : []),
      ]) {
        if (
          calculationSegments.some(
            (s) => !s.quote.rateCard!.components.some((c) => c.code === code),
          )
        )
          reasons.push('Rate card missing required component ' + code);
      }
    }
    return this.computationRepo.create({
      calculationSnapshot: {
        quotationId: quote?.id || null,
        effectiveFrom: quote?.effectiveFrom || null,
        designation: employee.designation,
        uan: employee.uan,
        esic: employee.esic,
        pfApplicable: employee.pfApplicable,
        esiApplicable: employee.esiApplicable,
        rateCard: quote?.rateCard || null,
        result: cardResult,
        overtimeHours: Number(raw.ot_hours || 0),
        monthDivisor: workingDaysInMonth(periodMonth),
        sundayWork: {
          sundayDaysWorked,
          sundayCoffDays,
          coffAvailedDays,
          coffConvertedDays,
          doubleDays: sundayPay.doubleDays,
          paidDays: sundayPay.paidDays,
          dayRate: sundayDayRate,
          amount: sundayPay.amount,
        },
        segments: calculationSegments.map((s) => ({
          quotationId: s.quote.id,
          effectiveFrom: s.quote.effectiveFrom,
          days: s.days,
          hours: s.hours,
          rateCard: s.quote.rateCard,
        })),
      },
      uploadId,
      clientId,
      branchId,
      contractorUserId,
      periodMonth,
      rowNumber,
      employeeCode,
      employeeName: employee?.name ?? rawEmployeeName,
      skillCategory,
      daysWorked,
      quotationDailyWage: quote?.dailyWage ?? null,
      mcdDailyWage,
      minimumDailyWage,
      employeeDailyWage,
      payableDailyWage,
      basicWage: cardResult?.amounts.BASIC_DA ?? basicWage,
      otherEarnings: cardResult
        ? this.round(
            cardResult.earnings -
              (cardResult.amounts.BASIC_DA || 0) +
              sundayPay.amount,
          )
        : this.round(otherEarnings + sundayPay.amount),
      // Gross leaves out bonus and leave only where the quotation pays them;
      // a vendor that bills them as employer costs never put them in earnings.
      grossWage: cardResult
        ? this.round(
            cardResult.earnings -
              ['BONUS', 'LEAVE']
                .filter((code) =>
                  calculationSegments.some((s) =>
                    s.quote.rateCard!.components.some(
                      (c) => c.code === code && c.category === 'EARNING',
                    ),
                  ),
                )
                .reduce((n, code) => n + (cardResult.amounts[code] || 0), 0) +
              sundayPay.amount,
          )
        : grossWage,
      totalEarnings: cardResult
        ? this.round(cardResult.earnings + sundayPay.amount)
        : grossWage,
      pfWage: cardResult ? cardResult.bases.PF_EMP || 0 : pf.wage,
      pfDeduction: cardResult ? cardResult.amounts.PF_EMP || 0 : pfDeduction,
      pfEmployerContribution: cardResult
        ? cardResult.amounts.PF_ER || 0
        : pfEmployerContribution,
      esiDeduction: cardResult ? cardResult.amounts.ESI_EMP || 0 : esi.employee,
      esiEmployerContribution: cardResult
        ? cardResult.amounts.ESI_ER || 0
        : esi.employer,
      ptDeduction: cardResult ? cardResult.amounts.PT || 0 : ptDeduction,
      lwfEmployeeDeduction: cardResult
        ? cardResult.amounts.LWF_EMP || 0
        : lwfEmployeeDeduction,
      lwfEmployerContribution: cardResult
        ? cardResult.amounts.LWF_ER || 0
        : lwfEmployerContribution,
      totalEmployerContribution:
        cardResult?.employerCosts ?? totalEmployerContribution,
      netSalary: cardResult
        ? this.round(cardResult.netPay + sundayPay.amount)
        : netSalary,
      matchStatus: !quote
        ? 'NO_QUOTATION'
        : reasons.length
          ? 'MISMATCH'
          : 'MATCHED',
      mismatchReason: reasons.join('; ') || null,
    });
  }

  private async findQuotation(
    clientId: string,
    contractorUserId: string,
    branchId: string | null,
    skillCategory: ContractorWageSkill,
    onDate: string,
    designation = '',
  ) {
    const qb = this.quotationRepo
      .createQueryBuilder('q')
      .where('q.client_id = :clientId', { clientId })
      .andWhere('q.contractor_user_id = :contractorUserId', {
        contractorUserId,
      })
      .andWhere('q.skill_category = :skillCategory', { skillCategory })
      .andWhere("(q.designation='' OR q.designation=:designation)", {
        designation: designation.trim().toUpperCase(),
      })
      .andWhere('q.effective_from <= :onDate', { onDate })
      .andWhere('(q.effective_to IS NULL OR q.effective_to >= :onDate)', {
        onDate,
      });
    if (branchId)
      qb.andWhere('(q.branch_id = :branchId OR q.branch_id IS NULL)', {
        branchId,
      });
    else qb.andWhere('q.branch_id IS NULL');
    return qb
      .orderBy('CASE WHEN q.branch_id IS NOT NULL THEN 1 ELSE 0 END', 'DESC')
      .addOrderBy('q.designation', 'DESC')
      .addOrderBy('q.effective_from', 'DESC')
      .getOne();
  }

  private async findEmployee(
    clientId: string,
    contractorUserId: string,
    branchId: string | null,
    employeeCode: string | null,
    employeeName: string,
  ) {
    if (employeeCode) {
      const byCode = await this.employeeRepo.findOne({
        where: {
          clientId,
          contractorUserId,
          employeeCode,
          ...(branchId ? { branchId } : {}),
        } as any,
      });
      return byCode?.isActive &&
        !['LEFT', 'INACTIVE', 'PENDING_DELETE'].includes(byCode.status)
        ? byCode
        : null;
    }
    if (!employeeName) return null;
    const qb = this.employeeRepo
      .createQueryBuilder('e')
      .where('e.client_id = :clientId', { clientId })
      .andWhere('e.contractor_user_id = :contractorUserId', {
        contractorUserId,
      })
      .andWhere('LOWER(TRIM(e.name)) = LOWER(TRIM(:employeeName))', {
        employeeName,
      })
      .andWhere('e.is_active = true')
      .andWhere("e.status NOT IN ('LEFT', 'INACTIVE', 'PENDING_DELETE')");
    if (branchId) qb.andWhere('e.branch_id = :branchId', { branchId });
    return qb.getOne();
  }

  private resolveEmployeeDailyWage(
    employee: ContractorEmployeeEntity | null,
    periodMonth: string,
  ): number | null {
    if (!employee) return null;
    if (employee.dailyWage != null && employee.dailyWage > 0) {
      return employee.dailyWage;
    }
    if (employee.monthlySalary != null && employee.monthlySalary > 0) {
      // Divide by the wage month's working days (calendar days excluding
      // Sundays), not a fixed 26.
      return this.round(
        employee.monthlySalary / workingDaysInMonth(periodMonth),
      );
    }
    return null;
  }

  private async findMinimumDailyWage(
    stateCode: string | null,
    skillCategory: ContractorWageSkill,
    onDate: string,
    clientId?: string,
    branchId?: string | null,
    contractorUserId?: string,
  ): Promise<number | null> {
    if (!stateCode) return null;
    const [contractor] = contractorUserId
      ? await this.quotationRepo.manager.query(
          'SELECT scheduled_employment FROM users WHERE id=$1',
          [contractorUserId],
        )
      : [];
    const applied = await appliedMinimumWage(
      (sql, params) => this.quotationRepo.manager.query(sql, params),
      {
        clientId,
        branchId,
        stateCode,
        skillCategory,
        scheduledEmployment: contractor?.scheduled_employment,
        onDate,
      },
    );
    if (applied)
      return applied.daily_wage != null
        ? Number(applied.daily_wage)
        : this.round(
            Number(applied.monthly_wage) /
              workingDaysInMonth(onDate.slice(0, 7)),
          );
    const row = await this.minimumWageRepo
      .createQueryBuilder('mw')
      .where('mw.state_code = :stateCode', { stateCode })
      .andWhere('mw.skill_category = :skillCategory', { skillCategory })
      .andWhere('1=1 ' + GENERIC_WAGE_CLASSIFICATION_SQL)
      .andWhere('mw.effective_from <= :onDate', { onDate })
      .andWhere('(mw.effective_to IS NULL OR mw.effective_to >= :onDate)', {
        onDate,
      })
      .orderBy('mw.scheduled_employment', 'DESC')
      .addOrderBy('mw.effective_from', 'DESC')
      .getOne();
    if (!row) return null;
    // onDate is the first of the wage month; use that month's working days.
    return (
      row.dailyWage ??
      this.round(row.monthlyWage / workingDaysInMonth(onDate.slice(0, 7)))
    );
  }

  private async findPayrollSetup(
    clientId: string,
  ): Promise<PayrollClientSetupEntity> {
    const existing = await this.payrollSetupRepo.findOne({
      where: { clientId },
    });
    return (
      existing ??
      this.payrollSetupRepo.create({
        clientId,
        pfEnabled: true,
        esiEnabled: true,
        ptEnabled: true,
        lwfEnabled: false,
        pfEmployeeRate: '12',
        pfEmployerRate: '12',
        pfWageCeiling: '15000',
        esiEmployeeRate: '0.75',
        esiEmployerRate: '3.25',
        esiWageCeiling: '21000',
      })
    );
  }

  /**
   * PT/LWF for a contractor worker.
   *
   * Delegates to StateSlabService, the same resolution employee payroll uses.
   * This used to be a private copy of that fallback chain and band match, and
   * the two had already drifted: the copy fell through to the next fallback
   * tier when a tier's bands did not cover the amount, where the shared service
   * stops at the first tier that has any slabs at all. The shared behaviour
   * wins — a client who has configured their own PT table is the authority for
   * their own state, and quietly falling back to the shared defaults applies
   * someone else's rates.
   *
   * The rounding stays here: contractor figures are ceil'd at the point of use,
   * and StateSlabService deliberately returns the raw amount so its other
   * callers can round on their own terms.
   */
  private async resolveSlabAmount(input: {
    clientId: string;
    stateCode: string | null;
    componentCode: string;
    baseAmount: number;
    enabled: boolean;
    /** Payroll period as YYYY-MM-DD, so a slab revision applies from its month. */
    asOfDate?: string;
  }): Promise<number> {
    if (!input.enabled || !input.stateCode) return 0;
    const amount = await this.stateSlab.resolveAmount({
      clientId: input.clientId,
      stateCode: input.stateCode,
      componentCode: input.componentCode,
      baseAmount: input.baseAmount,
      asOfDate: input.asOfDate,
    });
    return Math.ceil(amount);
  }

  private async notifyCrm(
    clientId: string,
    branchId: string | null,
    contractorUserId: string,
    periodMonth: string,
    rows: ContractorMcdComputationEntity[],
  ) {
    const contractor = await this.userRepo.findOne({
      where: { id: contractorUserId },
    });
    await this.notifications.createSystemNotification({
      clientId,
      branchId: branchId ?? undefined,
      sourceKey: `contractor-mcd-computation:${contractorUserId}:${periodMonth}:${Date.now()}`,
      queryType: 'COMPLIANCE',
      priority: 1,
      subject: `Contractor MCD wage mismatch - ${contractor?.name ?? 'Contractor'} - ${periodMonth}`,
      message: rows
        .slice(0, 10)
        .map(
          (r) => `Row ${r.rowNumber}: ${r.employeeName} - ${r.mismatchReason}`,
        )
        .join('\n'),
    });
  }

  private async resolveCrmClient(user: ReqUser, clientId?: string) {
    if (!['ADMIN', 'CRM', 'CEO', 'CCO'].includes(user.roleCode))
      throw new ForbiddenException('CRM access required');
    if (!clientId) throw new BadRequestException('clientId is required');
    await this.scope.assertClientAllowed(user, clientId);
    if (user.roleCode === 'CCO')
      await this.scope.assertCcoClientAllowed(user, clientId);
    return clientId;
  }

  private async assertContractorLinked(
    clientId: string,
    contractorUserId: string,
    branchId?: string | null,
  ) {
    const where: any = { clientId, contractorUserId };
    if (branchId) where.branchId = branchId;
    if (!(await this.branchContractorRepo.findOne({ where })))
      throw new BadRequestException(
        'Contractor is not linked to this client/branch',
      );
  }

  private normalizeSkill(value: string): ContractorWageSkill {
    const skill = value
      .trim()
      .toUpperCase()
      .replace(/[\s-]+/g, '_') as ContractorWageSkill;
    if (!SKILLS.includes(skill))
      throw new BadRequestException(`Invalid skill category: ${value}`);
    return skill;
  }

  private validDate(value: string) {
    return (
      /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(value + 'T00:00:00Z')) &&
      new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value
    );
  }

  private validateDatedAttendance(
    value: unknown,
    month: string,
    days: number,
    hours: number,
  ) {
    if (!Array.isArray(value) || value.length > 31)
      throw new BadRequestException(
        'Provide at most one attendance entry per employee per date',
      );
    const dates = new Set<string>();
    let totalDays = 0,
      totalHours = 0;
    for (const row of value) {
      const date = String(row?.date || '');
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        date.slice(0, 7) !== month ||
        !Number.isFinite(Date.parse(date + 'T00:00:00Z')) ||
        new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date ||
        dates.has(date) ||
        typeof row.days !== 'number' ||
        !Number.isFinite(row.days) ||
        row.days < 0 ||
        row.days > 1 ||
        !Number.isFinite(Number(row.hours || 0)) ||
        Number(row.hours || 0) < 0 ||
        Number(row.hours || 0) > 24
      )
        throw new BadRequestException('Invalid or duplicate dated attendance');
      dates.add(date);
      totalDays += row.days;
      totalHours += Number(row.hours || 0);
    }
    if (
      Math.abs(totalDays - days) > 0.0001 ||
      Math.abs(totalHours - hours) > 0.0001
    )
      throw new BadRequestException(
        'Dated attendance must reconcile with payable days and overtime',
      );
  }

  private normalizeQuotationSheet(
    sheet: ExcelJS.Worksheet,
    effectiveFrom?: string,
  ) {
    const headers = this.headers(sheet);
    if (!headers.has('component_code')) return sheet;
    const groups = new Map<
      string,
      {
        skill: string;
        designation: string;
        from: string;
        to: string;
        divisor: number | null;
        rounding: string;
        overtimeRate: string;
        components: unknown[];
      }
    >();
    for (let n = 2; n <= sheet.rowCount; n++) {
      const row = sheet.getRow(n);
      const text = (key: string) => this.cellString(row, headers, [key]);
      const code = text('component_code').toUpperCase();
      if (!code) continue;
      const skill = text('skill_category'),
        designation = text('designation').toUpperCase();
      const from = text('effective_from') || effectiveFrom || '',
        to = text('effective_to');
      // Blank is the expected value: runs divide by the wage month's working
      // days. A number from an older sheet is kept but never used to prorate.
      const divisor = text('divisor') ? Number(text('divisor')) : null,
        rounding = text('rounding').toUpperCase(),
        // Blank is SINGLE, so sheets made before this column still load.
        overtimeRate = text('overtime_rate').toUpperCase() || 'SINGLE';
      if (!['SINGLE', 'DOUBLE'].includes(overtimeRate))
        throw new BadRequestException(
          'Overtime rate must be SINGLE, DOUBLE or blank',
        );
      const key = JSON.stringify([skill, designation, from]);
      let group = groups.get(key);
      if (!group) {
        group = {
          skill,
          designation,
          from,
          to,
          divisor,
          rounding,
          overtimeRate,
          components: [],
        };
        groups.set(key, group);
      }
      if (
        group.divisor !== divisor ||
        group.rounding !== rounding ||
        group.overtimeRate !== overtimeRate ||
        group.to !== to
      )
        throw new BadRequestException(
          'All rows in a rate card must use the same divisor, rounding, overtime rate and end date',
        );
      const prorate = text('prorate').toLowerCase();
      if (!['true', 'false', 'yes', 'no'].includes(prorate))
        throw new BadRequestException('Prorate must be yes or no');
      const method = text('method').toUpperCase(),
        billable = text('billable').toLowerCase();
      if (billable && !['true', 'false', 'yes', 'no'].includes(billable))
        throw new BadRequestException('Billable must be yes, no or blank');
      group.components.push({
        code,
        label: text('label') || code,
        category: text('category').toUpperCase(),
        method,
        value:
          method === 'FORMULA' ? 0 : this.cellNumber(row, headers, ['value']),
        ...(method === 'FORMULA'
          ? { formula: this.formulaCell(row, headers) }
          : {}),
        ...(billable ? { billable: ['true', 'yes'].includes(billable) } : {}),
        basis: text('basis')
          .split(',')
          .map((v) => v.trim().toUpperCase())
          .filter(Boolean),
        ...(text('ceiling') ? { ceiling: Number(text('ceiling')) } : {}),
        prorate: ['true', 'yes'].includes(prorate),
      });
    }
    const normalized = new ExcelJS.Workbook().addWorksheet('Rate cards');
    normalized.addRow([
      'skill_category',
      'designation',
      'effective_from',
      'effective_to',
      'rate_card_json',
    ]);
    for (const g of groups.values())
      normalized.addRow([
        g.skill,
        g.designation,
        g.from,
        g.to,
        JSON.stringify({
          ...(g.divisor != null ? { divisor: g.divisor } : {}),
          rounding: g.rounding,
          ...(g.overtimeRate === 'DOUBLE' ? { overtimeRate: 'DOUBLE' } : {}),
          components: g.components,
        }),
      ]);
    return normalized;
  }

  /**
   * What the statutory checks need for a quotation: the state (the branch's,
   * else the client's), the minimum wage for the skill and the PT slabs in
   * force on the quotation's date.
   */
  private async complianceContext(input: {
    clientId?: string | null;
    branchId?: string | null;
    contractorUserId?: string | null;
    skillCategory?: string | null;
    onDate?: string | null;
    payDays: number;
  }): Promise<ComplianceContext> {
    const onDate =
      input.onDate && this.validDate(input.onDate)
        ? input.onDate
        : operationalDate();
    let stateCode: string | null = null;
    if (input.branchId)
      stateCode =
        (await this.branchRepo.findOne({ where: { id: input.branchId } }))
          ?.stateCode ?? null;
    if (!stateCode && input.clientId) {
      const [client] = await this.quotationRepo.manager.query(
        'SELECT state FROM clients WHERE id = $1',
        [input.clientId],
      );
      stateCode = client?.state ?? null;
    }
    let skill: ContractorWageSkill | null = null;
    try {
      skill = input.skillCategory
        ? this.normalizeSkill(input.skillCategory)
        : null;
    } catch {
      skill = null;
    }
    // Minimum wages differ by schedule of employment (housekeeping, security,
    // packing...). As when a worker is registered: the contractor's schedule
    // first, else the general rate — never another schedule's.
    let scheduledEmployment: string | null = null;
    if (input.contractorUserId && input.clientId) {
      const [contractor] = await this.quotationRepo.manager.query(
        `SELECT u.scheduled_employment FROM users u
          JOIN branch_contractor bc ON bc.contractor_user_id = u.id
         WHERE u.id = $1 AND bc.client_id = $2 LIMIT 1`,
        [input.contractorUserId, input.clientId],
      );
      scheduledEmployment =
        String(contractor?.scheduled_employment ?? '').trim() || null;
    }
    let minimumMonthlyWage: number | null = null;
    const applied = await appliedMinimumWage(
      (sql, params) => this.quotationRepo.manager.query(sql, params),
      {
        clientId: input.clientId,
        branchId: input.branchId,
        stateCode,
        skillCategory: skill,
        scheduledEmployment,
        onDate,
      },
    );
    if (stateCode && skill) {
      const qb = this.minimumWageRepo
        .createQueryBuilder('mw')
        .where('mw.state_code = :stateCode', {
          stateCode: stateCode.toUpperCase(),
        })
        .andWhere('mw.skill_category = :skill', { skill })
        .andWhere('1=1 ' + GENERIC_WAGE_CLASSIFICATION_SQL)
        .andWhere('mw.effective_from <= :onDate', { onDate })
        .andWhere('(mw.effective_to IS NULL OR mw.effective_to >= :onDate)', {
          onDate,
        });
      if (scheduledEmployment)
        qb.andWhere(
          '(mw.scheduled_employment = :sched OR mw.scheduled_employment IS NULL)',
          { sched: scheduledEmployment },
        );
      else qb.andWhere('mw.scheduled_employment IS NULL');
      const row = await qb
        .orderBy(
          'CASE WHEN mw.scheduled_employment IS NULL THEN 1 ELSE 0 END',
          'ASC',
        )
        .addOrderBy('mw.effective_from', 'DESC')
        .getOne();
      if (row)
        minimumMonthlyWage = row.dailyWage
          ? this.round(Number(row.dailyWage) * input.payDays)
          : Number(row.monthlyWage);
    }
    if (applied)
      minimumMonthlyWage =
        applied.daily_wage != null
          ? this.round(Number(applied.daily_wage) * input.payDays)
          : Number(applied.monthly_wage);
    let ptSlabs: ComplianceContext['ptSlabs'] = null;
    if (stateCode && input.clientId) {
      const effective = await this.stateSlab.listEffective({
        clientId: input.clientId,
        stateCode,
        componentCode: 'PT',
        asOfDate: onDate,
      });
      if (effective.source !== 'NONE' && effective.slabs.length)
        ptSlabs = effective.slabs;
    }
    return {
      payDays: input.payDays,
      stateCode,
      skillCategory: skill,
      scheduledEmployment,
      minimumMonthlyWage,
      ptSlabs,
    };
  }

  async readVendorBreakup(
    user: ReqUser,
    file: Express.Multer.File,
    sheetName?: string,
    scope: {
      clientId?: string;
      branchId?: string;
      contractorUserId?: string;
    } = {},
  ) {
    if (!['CRM', 'ADMIN'].includes(user.roleCode))
      throw new ForbiddenException(
        'Only CRM can maintain contractor wage rates',
      );
    const clientId = scope.clientId
      ? await this.resolveCrmClient(user, scope.clientId)
      : null;
    if (!file?.buffer) throw new BadRequestException('Excel file is required');
    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(file.buffer as any);
    } catch {
      throw new BadRequestException(
        'The file could not be read. Save it as .xlsx and try again.',
      );
    }
    const sheets = listVendorSheets(workbook);
    if (!sheets.length) throw new BadRequestException('No worksheet found');
    const sheet =
      sheetName && sheets.includes(sheetName) ? sheetName : sheets[0];
    const read = readVendorSheet(workbook.getWorksheet(sheet)!);
    if (!read.quotations.length)
      throw new BadRequestException(
        'No wage breakup was found on this sheet: expected line labels with one column (or row) of figures per role.',
      );
    const quotations: Array<
      (typeof read.quotations)[number] & {
        compliance: ReturnType<typeof quotationCompliance>;
      }
    > = [];
    for (const q of read.quotations)
      quotations.push({
        ...q,
        compliance: quotationCompliance(
          { rounding: 'PAISE', components: q.components },
          await this.complianceContext({
            clientId,
            branchId: scope.branchId,
            contractorUserId: scope.contractorUserId,
            skillCategory: q.skillCategory,
            onDate: q.effectiveFrom,
            payDays: q.payDays,
          }),
        ),
      });
    return {
      sheets,
      sheet,
      fileName: file.originalname,
      orientation: read.orientation,
      quotations,
    };
  }

  async checkVendorBreakup(
    user: ReqUser,
    body: {
      components?: unknown;
      payDays?: unknown;
      vendorTotals?: unknown;
      clientId?: string;
      branchId?: string;
      contractorUserId?: string;
      skillCategory?: string;
      effectiveFrom?: string;
    },
  ) {
    if (!['CRM', 'ADMIN'].includes(user.roleCode))
      throw new ForbiddenException(
        'Only CRM can maintain contractor wage rates',
      );
    const clientId = body?.clientId
      ? await this.resolveCrmClient(user, body.clientId)
      : null;
    const payDays = Number(body?.payDays);
    if (
      !Array.isArray(body?.components) ||
      body.components.length > 200 ||
      !Number.isInteger(payDays) ||
      payDays < 1 ||
      payDays > 31
    )
      throw new BadRequestException('components and payDays are required');
    const totals = (body.vendorTotals ?? {}) as any;
    const total = (t: any) =>
      t && typeof t === 'object'
        ? {
            label: String(t.label ?? ''),
            value: Number.isFinite(Number(t.value)) ? Number(t.value) : null,
          }
        : null;
    const check = checkVendorQuotation(body.components, payDays, {
      billing: total(totals.billing),
      netPay: total(totals.netPay),
    });
    const compliance = quotationCompliance(
      { rounding: 'PAISE', components: body.components },
      await this.complianceContext({
        clientId,
        branchId: body.branchId,
        contractorUserId: body.contractorUserId,
        skillCategory: body.skillCategory,
        onDate: body.effectiveFrom,
        payDays,
      }),
    );
    return { ...check, compliance };
  }

  async quotationTemplate() {
    const workbook = new ExcelJS.Workbook(),
      sheet = workbook.addWorksheet('Components');
    sheet.addRow([
      'skill_category',
      'designation',
      'effective_from',
      'effective_to',
      'divisor',
      'rounding',
      'component_code',
      'label',
      'category',
      'method',
      'value',
      'basis',
      'ceiling',
      'prorate',
      'formula',
      'billable',
      'overtime_rate',
    ]);
    for (const [designation, basic, site] of [
      ['SECURITY GUARD', 16000, 2000],
      ['ASO', 20000, 2150],
    ] as const) {
      const rows = [
        ['BASIC_DA', 'Basic + DA', 'EARNING', 'FIXED', basic, '', '', 'yes'],
        ['SITE', 'Site allowance', 'EARNING', 'FIXED', site, '', '', 'yes'],
        [
          'BONUS',
          'Monthly bonus',
          'EARNING',
          'FORMULA',
          '',
          '',
          '',
          'no',
          'BASIC_DA * 8.33%',
        ],
        [
          'LEAVE',
          'Monthly leave wages',
          'EARNING',
          'FORMULA',
          '',
          '',
          '',
          'no',
          'BASIC_DA * 4.81%',
        ],
        [
          'PF_EMP',
          'Employee PF',
          'DEDUCTION',
          'PERCENT',
          12,
          'BASIC_DA',
          15000,
          'no',
        ],
        [
          'ESI_EMP',
          'Employee ESI (quotation basis)',
          'DEDUCTION',
          'PERCENT',
          0.75,
          'BASIC_DA',
          '',
          'no',
        ],
        [
          'PT',
          'Professional tax (quotation amount)',
          'DEDUCTION',
          'FIXED',
          150,
          '',
          '',
          'no',
        ],
        [
          'PF_ER',
          'Employer PF quotation cost',
          'EMPLOYER_COST',
          'FIXED',
          1950,
          '',
          '',
          'yes',
        ],
        [
          'ESI_ER',
          'Employer ESI quotation cost',
          'EMPLOYER_COST',
          'PERCENT',
          3.25,
          'BASIC_DA',
          '',
          'no',
        ],
      ];
      for (const r of rows)
        sheet.addRow(['SKILLED', designation, '', '', '', 'RUPEE', ...r]);
    }
    sheet.getRow(1).font = { bold: true };
    sheet.columns.forEach((c) => (c.width = 24));
    // Text, so Excel keeps a formula as written instead of evaluating it.
    sheet.getColumn(15).numFmt = '@';
    sheet.getColumn(15).width = 48;
    const notes = workbook.addWorksheet('Instructions');
    notes.getColumn(1).width = 120;
    notes.addRows([
      [
        'Sample quotation mapping only. Enter effective dates and verify client-specific statutory bases/rates before use.',
      ],
      [
        'Use one row per component. Percentage basis contains preceding component codes, separated by commas.',
      ],
      [
        'EARNING adds employee pay; DEDUCTION reduces take-home; EMPLOYER_COST and BILLING_FEE add billing only.',
      ],
      [
        'Include bonus and leave payouts once as EARNING; do not repeat them as employer costs.',
      ],
      [
        'Add the remaining approved quotation charges. The sample does not represent a complete commercial bill.',
      ],
      [
        'Overtime: use method HOURLY, value as the normal (single) hourly wage and prorate=no. Use code OT. Put DOUBLE in overtime_rate on every row of the designation to pay overtime at twice that rate; blank or SINGLE pays it once.',
      ],
      [
        'Leave divisor empty. Fixed monthly components with prorate=yes are paid as payable days / working days of the wage month (calendar days excluding Sundays). Percentage components must use prorate=no.',
      ],
      [
        "method FORMULA: write the vendor's calculation in the formula column using earlier component codes, e.g. (BASIC_DA + LEAVE) * 8.33%, MIN(BASIC_DA, 15000) * 12%, IF(FULL(GROSS) > 21000, 0, GROSS * 0.75%). Leave value blank.",
      ],
      [
        'Formula functions: IF, MIN, MAX, SUM, ROUND, ROUNDUP, ROUNDDOWN, ABS, AND, OR, NOT, FULL. Variables: DAYS (payable days), WORKING_DAYS (working days of the wage month), OT_HOURS.',
      ],
      [
        'FULL(CODE) is the full-month amount of CODE; use it for eligibility limits such as ESI above 21,000, which depend on the monthly rate rather than a short month.',
      ],
      [
        'A formula built on earlier earned amounts is already attendance-based: use prorate=no. Use prorate=yes only for a monthly figure, e.g. 1.5 * PER_DAY for leave.',
      ],
      [
        'category SUBTOTAL: working lines such as per-day wage, derived wage, Sub Total or manpower cost. They are neither paid nor billed; later lines use them.',
      ],
      [
        'billable (earnings only): no when the worker is paid the line but the client is billed through a separate EMPLOYER_COST line calculated differently. Blank means yes.',
      ],
    ]);
    return Buffer.from(await workbook.xlsx.writeBuffer());
  }

  async attendanceTemplate() {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Attendance');
    sheet.addRow([
      'employee_code',
      'attendance_date',
      'days_worked',
      'ot_hours',
      'sunday_days_worked',
      'coff_days_availed',
    ]);
    sheet.columns.forEach((c) => {
      c.width = 24;
      c.numFmt = '@';
    });
    const instructions = workbook.addWorksheet('Instructions');
    instructions.getColumn(1).width = 120;
    instructions.addRows([
      [
        'Use enrolled employee IDs. Enter dates as YYYY-MM-DD and one row per employee per date.',
      ],
      [
        'Payable days: 0 to 1 per date (for example 0.5 for half day). Overtime hours: 0 to 24.',
      ],
      [
        'Dates are required when the quotation changes within the selected month. Otherwise one monthly total row per employee can leave attendance_date blank.',
      ],
      [
        'Upload the completed XLSX through Monthly Documents. Branch approval is required before calculation.',
      ],
      [
        'Do not enter wages or deductions here. CRM quotations determine pay; upload the wage register separately for comparison.',
      ],
      [
        "sunday_days_worked: payable days that fell on Sundays (monthly total rows). With dated rows, Sundays are read from the dates. The branch marks each worker's Sundays as double wages or C-off at approval.",
      ],
      [
        'coff_days_availed: C-off days the worker took this month. They are paid days and must not also be counted in days_worked. C-off is valid for 90 days; unused C-off is paid as double wages when it expires.',
      ],
    ]);
    return Buffer.from(await workbook.xlsx.writeBuffer());
  }

  private async firstSheet(buffer: Buffer) {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as any);
    const sheet = workbook.worksheets[0];
    if (!sheet) throw new BadRequestException('No worksheet found');
    return sheet;
  }

  private headers(sheet: ExcelJS.Worksheet) {
    const headers = new Map<string, number>();
    sheet.getRow(1).eachCell((cell, col) =>
      headers.set(
        cell.text
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_'),
        col,
      ),
    );
    return headers;
  }

  private cellString(
    row: ExcelJS.Row,
    headers: Map<string, number>,
    names: string[],
  ) {
    for (const name of names) {
      const col = headers.get(name);
      if (col) {
        const value = row.getCell(col).text.trim();
        if (value) return value;
      }
    }
    return '';
  }

  /**
   * A quotation formula typed with a leading "=" becomes an Excel formula whose
   * cached result is #NAME?; read the formula text itself in that case.
   */
  private formulaCell(row: ExcelJS.Row, headers: Map<string, number>) {
    const col = headers.get('formula');
    if (!col) return '';
    const cell = row.getCell(col);
    const value = cell.value as { formula?: string; sharedFormula?: string };
    if (value && typeof value === 'object' && value.formula)
      return String(value.formula);
    // A formula filled down in Excel is stored once, on its first cell; the
    // others only name that cell. Quotation formulas refer to component
    // codes, not cells, so the first cell's text applies unchanged (letting
    // Excel "slide" it would turn a code such as LWF2 into LWF3).
    if (value && typeof value === 'object' && value.sharedFormula) {
      const master = row.worksheet.getCell(value.sharedFormula).value as {
        formula?: string;
      } | null;
      return String(master?.formula ?? '').trim();
    }
    return cell.text.trim();
  }

  private cellNumber(
    row: ExcelJS.Row,
    headers: Map<string, number>,
    names: string[],
  ) {
    const value = this.cellString(row, headers, names).replace(/,/g, '');
    if (!value) return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  private optionalNum(value: unknown) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  private computePf(input: {
    basicDaWage: number;
    hraWage: number;
    regularAllowance: number;
    ceilingEnabled: boolean;
    employeeRate: number;
    employerRate: number;
    ceiling: number;
    applicable: boolean;
  }) {
    if (!input.applicable) return { wage: 0, employee: 0, employer: 0 };
    const genuineHraLimit = this.round(input.basicDaWage * 0.4);
    const excessHra = Math.max(0, input.hraWage - genuineHraLimit);
    const uncappedWage = this.round(
      input.basicDaWage + input.regularAllowance + excessHra,
    );
    const wage = this.round(
      input.ceilingEnabled
        ? Math.min(uncappedWage, input.ceiling)
        : uncappedWage,
    );
    return {
      wage,
      employee: this.round((wage * input.employeeRate) / 100),
      employer: this.round((wage * input.employerRate) / 100),
    };
  }

  private computeEsi(input: {
    grossWage: number;
    setup: PayrollClientSetupEntity;
    applicable: boolean;
  }) {
    const ceiling = Number(input.setup.esiWageCeiling) || 21000;
    if (
      !input.applicable ||
      input.grossWage <= 0 ||
      input.grossWage > ceiling
    ) {
      return { employee: 0, employer: 0 };
    }
    return {
      employee: this.round(
        (input.grossWage * (Number(input.setup.esiEmployeeRate) || 0.75)) / 100,
      ),
      employer: this.round(
        (input.grossWage * (Number(input.setup.esiEmployerRate) || 3.25)) / 100,
      ),
    };
  }

  private summarize(rows: ContractorMcdComputationEntity[]) {
    return rows.reduce(
      (acc, row) => {
        acc.grossWage = this.round(acc.grossWage + row.grossWage);
        acc.netSalary = this.round(acc.netSalary + row.netSalary);
        acc.employeeDeductions = this.round(
          acc.employeeDeductions +
            row.pfDeduction +
            row.esiDeduction +
            row.ptDeduction +
            row.lwfEmployeeDeduction,
        );
        acc.employerContributions = this.round(
          acc.employerContributions + row.totalEmployerContribution,
        );
        return acc;
      },
      {
        grossWage: 0,
        netSalary: 0,
        employeeDeductions: 0,
        employerContributions: 0,
      },
    );
  }

  private bool(value: unknown, fallback: boolean) {
    if (value == null || value === '') return fallback;
    if (typeof value === 'boolean') return value;
    if (
      typeof value !== 'string' &&
      typeof value !== 'number' &&
      typeof value !== 'bigint'
    ) {
      return fallback;
    }
    const s = value.toString().trim().toLowerCase();
    if (['true', 'yes', 'y', '1', 'enabled'].includes(s)) return true;
    if (['false', 'no', 'n', '0', 'disabled'].includes(s)) return false;
    return fallback;
  }

  private num(value: unknown) {
    const n = Number(value ?? 0);
    return Number.isFinite(n) ? n : 0;
  }

  private round(n: number) {
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  private unknownToString(value: unknown) {
    if (value == null) return '';
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      return String(value);
    }
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    return '';
  }
}
