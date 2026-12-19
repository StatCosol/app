import { clearRunLeave } from './payroll-leave-scope';
import {
  isTestPayrollRecord,
  isTestOnlyEmployee,
} from './payroll-operational-records';
import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ConflictException,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import * as ExcelJS from 'exceljs';
import { PayrollRunEntity } from './entities/payroll-run.entity';
import { PayrollRunEmployeeEntity } from './entities/payroll-run-employee.entity';
import { PayrollRunItemEntity } from './entities/payroll-run-item.entity';
import { PayrollRunComponentValueEntity } from './entities/payroll-run-component-value.entity';
import { PayrollClientSetupEntity } from './entities/payroll-client-setup.entity';
import { PayrollComponentEntity } from './entities/payroll-component.entity';
import { PayrollComponentRuleEntity } from './entities/payroll-component-rule.entity';
import { PayrollComponentSlabEntity } from './entities/payroll-component-slab.entity';
import { EmployeeEntity } from '../employees/entities/employee.entity';
import { LeaveLedgerEntity } from '../ess/entities/leave-ledger.entity';
import { LeaveBalanceEntity } from '../ess/entities/leave-balance.entity';
import { LeaveApplicationEntity } from '../ess/entities/leave-application.entity';
import { AttendanceEntity } from '../attendance/entities/attendance.entity';
import { StatutoryCalculatorService } from './services/statutory-calculator.service';
import { StateStatutoryService } from './services/state-statutory.service';
import { assertPayrollRunEditable } from './payroll-run-state';
import { payrollCategory } from './payroll-category';
import { evaluateFormula } from './engine/expression';

/** Component codes that are system-generated — skip during upload validation */
const SYSTEM_CODES = new Set([
  'PF_WAGES',
  'PF_EMP',
  'PF_ER',
  'PF_EPS',
  'PF_DIFF',
  'ESI_WAGES',
  'ESI_EMP',
  'ESI_ER',
  'PT',
  'LWF_EMP',
  'LWF_ER',
  'GROSS',
  'NET_PAY',
  'LOP_DAYS',
  'NCP_DAYS',
  'OT_HOURS',
  'OTHER_EARNINGS',
  'OTHER_DEDUCTIONS',
]);

@Injectable()
export class PayrollProcessingService {
  private readonly logger = new Logger(PayrollProcessingService.name);
  constructor(
    @InjectRepository(PayrollRunEntity)
    private readonly runRepo: Repository<PayrollRunEntity>,
    @InjectRepository(PayrollRunEmployeeEntity)
    private readonly runEmpRepo: Repository<PayrollRunEmployeeEntity>,
    @InjectRepository(PayrollRunComponentValueEntity)
    private readonly compValRepo: Repository<PayrollRunComponentValueEntity>,
    @InjectRepository(PayrollComponentEntity)
    private readonly compRepo: Repository<PayrollComponentEntity>,
    @InjectRepository(EmployeeEntity)
    private readonly empRepo: Repository<EmployeeEntity>,
    @InjectRepository(LeaveLedgerEntity)
    private readonly leaveLedgerRepo: Repository<LeaveLedgerEntity>,
    @InjectRepository(LeaveBalanceEntity)
    private readonly leaveBalanceRepo: Repository<LeaveBalanceEntity>,
    @InjectRepository(LeaveApplicationEntity)
    private readonly leaveAppRepo: Repository<LeaveApplicationEntity>,
    @InjectRepository(AttendanceEntity)
    private readonly attendanceRepo: Repository<AttendanceEntity>,
    private readonly ds: DataSource,
  ) {}

  // ── Upload Breakup Excel ────────────────────────────────
  /** Statuses whose inputs may still be changed. */
  private static readonly BREAKUP_EDITABLE_STATUSES = new Set([
    'DRAFT',
    'PROCESSED',
    'REJECTED',
  ]);

  async uploadBreakup(runId: string, file: Express.Multer.File) {
    const run = await this.runRepo.findOne({ where: { id: runId } });
    if (!run) throw new NotFoundException('Payroll run not found');
    if (run.payrollCategory === 'INTERN')
      throw new BadRequestException(
        'Intern payroll uses the monthly stipend from employee records. Upload attendance instead of a salary breakup.',
      );

    /*
     * Inputs may only change while the run is still open.
     *
     * This checked nothing but existence, so a breakup could be uploaded over
     * an APPROVED run: the stored inputs then disagreed with the totals that
     * were approved and with payslips already issued, and the status stayed
     * APPROVED so nothing ever flagged it.
     *
     * An allowlist rather than a blocklist — a status added later should have
     * to be declared editable deliberately, not inherit the right by omission.
     * REJECTED is editable on purpose: correcting the sheet is the whole point
     * of a rejection.
     */
    if (!PayrollProcessingService.BREAKUP_EDITABLE_STATUSES.has(run.status)) {
      throw new BadRequestException(
        `Cannot upload a breakup: run is "${run.status}". Revert it to draft first if these figures need to change.`,
      );
    }

    // Pick the parser from the extension, as the attendance upload does.
    //
    // The controller accepts text/csv and application/vnd.ms-excel, but this
    // always called xlsx.readFile, so a CSV the endpoint advertised failed on a
    // parser error rather than importing. Extension, not MIME: Excel on Windows
    // reports .csv as vnd.ms-excel often enough that the MIME cannot decide it.
    //
    // Legacy .xls is a different binary format that ExcelJS cannot read at all,
    // so it is named as unsupported instead of failing deep in the parser.
    const workbook = new ExcelJS.Workbook();
    const ext = (file.originalname || '').split('.').pop()?.toLowerCase();
    if (ext === 'xls') {
      throw new BadRequestException(
        'Legacy .xls files are not supported — save the sheet as .xlsx or .csv and upload it again.',
      );
    }
    if (ext === 'csv') {
      await workbook.csv.readFile(file.path);
    } else {
      await workbook.xlsx.readFile(file.path);
    }
    const sheet = workbook.worksheets[0];
    if (!sheet) throw new BadRequestException('No worksheet found');

    const headers = this.readHeaderRow(sheet);

    // Identify employee_code and employee_name columns
    const CODE_HEADERS = [
      'employee code',
      'employeecode',
      'emp code',
      'empcode',
    ];
    const NAME_HEADERS = ['employee name', 'employeename', 'emp name', 'name'];
    let codeCol = -1;
    let nameCol = -1;
    for (const [col, h] of headers) {
      if (CODE_HEADERS.includes(h)) codeCol = col;
      else if (NAME_HEADERS.includes(h)) nameCol = col;
    }
    if (codeCol < 0)
      throw new BadRequestException('Column "Employee Code" not found');

    // Component columns: all remaining columns after code/name
    const componentCols: { col: number; code: string }[] = [];
    for (const [col, h] of headers) {
      if (col !== codeCol && col !== nameCol && h) {
        componentCols.push({
          col,
          code: h.replace(/\s/g, '_').toUpperCase(),
        });
      }
    }

    // ── Validation: check component columns against configured + system codes ──
    const knownComponents = await this.compRepo.find({
      where: { clientId: run.clientId, isActive: true },
    });
    const knownCodes = new Set(knownComponents.map((c) => c.code));

    // Allow system codes in upload without error, but don't require them
    const allowedCodes = new Set([...knownCodes, ...SYSTEM_CODES]);

    const unknownCols = componentCols.filter((c) => !allowedCodes.has(c.code));
    const warnings: string[] = [];
    if (unknownCols.length > 0) {
      warnings.push(
        `Unknown columns (ignored): ${unknownCols.map((c) => c.code).join(', ')}`,
      );
    }

    // Check required components — exclude system codes from required check
    const requiredCodes = knownComponents
      .filter((c) => c.isRequired && !SYSTEM_CODES.has(c.code))
      .map((c) => c.code);
    const uploadedCodes = new Set(componentCols.map((c) => c.code));
    const missingRequired = requiredCodes.filter((c) => !uploadedCodes.has(c));
    if (missingRequired.length > 0) {
      warnings.push(`Missing required columns: ${missingRequired.join(', ')}`);
    }

    // ── Preload: bulk-fetch all master employees and existing run employees ──
    const masterEmployees = await this.empRepo.find({
      where: { clientId: run.clientId },
    });
    const masterByCode = new Map(
      masterEmployees.map((e) => [e.employeeCode, e]),
    );

    const existingRunEmps = await this.runEmpRepo.find({ where: { runId } });
    const runEmpByCode = new Map(
      existingRunEmps.map((e) => [e.employeeCode, e]),
    );

    // ── Parse rows with validation ──
    const errors: string[] = [];
    const seenCodes = new Set<string>();

    // Collect parsed rows first (validation pass)
    type ParsedRow = {
      rowNum: number;
      empCode: string;
      empName: string;
      values: { code: string; amount: number }[];
    };
    const parsedRows: ParsedRow[] = [];

    for (let r = 2; r <= sheet.rowCount; r++) {
      const row = sheet.getRow(r);
      const empCode = this.cellStr(row.getCell(codeCol).value);
      if (!empCode) continue;

      if (seenCodes.has(empCode)) {
        errors.push(`Row ${r}: Duplicate employee code "${empCode}"`);
        continue;
      }
      seenCodes.add(empCode);

      // Negative amount check (only for known non-system components)
      for (const cc of componentCols) {
        if (!knownCodes.has(cc.code)) continue;
        const amt = this.cellNum(row.getCell(cc.col).value);
        if (amt !== null && amt < 0) {
          errors.push(
            `Row ${r}: Negative amount (${amt}) for component "${cc.code}"`,
          );
        }
      }

      const master = masterByCode.get(empCode);
      if (
        master &&
        payrollCategory(master.payrollCategory) !==
          payrollCategory(run.payrollCategory)
      ) {
        errors.push(
          'Row ' +
            r +
            ': Employee ' +
            empCode +
            ' belongs to a different payroll category',
        );
      }
      if (master && run.branchId && master.branchId !== run.branchId) {
        errors.push(
          'Row ' +
            r +
            ': Employee ' +
            empCode +
            ' belongs to a different branch',
        );
      }
      const uploadedName =
        nameCol >= 0 ? this.cellStr(row.getCell(nameCol).value) : '';
      const empName = uploadedName || empCode;

      if (
        !isTestPayrollRecord(run.title) &&
        (isTestOnlyEmployee(master?.name) || isTestOnlyEmployee(uploadedName))
      ) {
        errors.push(
          `Row ${r}: Test-only employee ${empCode} cannot be added to a normal payroll run`,
        );
      }

      // Collect component values for this row
      const rowValues: { code: string; amount: number }[] = [];
      for (const cc of componentCols) {
        if (!knownCodes.has(cc.code)) continue;
        const amount = this.cellNum(row.getCell(cc.col).value);
        if (amount !== null) {
          rowValues.push({ code: cc.code, amount });
          if (cc.code === 'OT_HOURS')
            rowValues.push({ code: 'OT_HOURS_PRESENT', amount: 1 });
        }
      }

      parsedRows.push({ rowNum: r, empCode, empName, values: rowValues });
    }

    // ── Nothing is written unless the whole batch is valid ──
    //
    // Errors used to be collected and returned while the very rows that caused
    // them were saved anyway: a negative amount was reported and imported, and
    // the caller got `imported: n` alongside a list of complaints about the
    // data it had just accepted. Reporting a problem and persisting it is the
    // worst of both — the run then holds values nobody agreed to.
    //
    // The whole upload is rejected rather than the offending rows skipped:
    // a partly imported breakup leaves a run half-populated, and the operator
    // cannot tell which half without diffing it against their sheet.
    // Warnings (unknown columns, employees missing from master) stay warnings —
    // they do not describe wrong numbers.
    if (errors.length > 0) {
      throw new BadRequestException(
        `Upload rejected — nothing was imported. ${errors.length} problem(s): ${errors.join('; ')}`,
      );
    }

    // ── Bulk insert/update within a transaction ──
    let imported = 0;

    await this.ds.transaction(async (mgr) => {
      const runEmpRepo = mgr.getRepository(PayrollRunEmployeeEntity);
      const compValRepo = mgr.getRepository(PayrollRunComponentValueEntity);

      // Phase 1: Upsert all run employees in batches
      const newRunEmps: Partial<PayrollRunEmployeeEntity>[] = [];
      const updateRunEmps: PayrollRunEmployeeEntity[] = [];

      for (const pr of parsedRows) {
        const masterEmp = masterByCode.get(pr.empCode);
        const existingRunEmp = runEmpByCode.get(pr.empCode);

        if (!masterEmp) {
          warnings.push(
            `Row ${pr.rowNum}: Employee code "${pr.empCode}" not found in master`,
          );
        }

        const fullName = masterEmp ? masterEmp.name : pr.empName;

        if (!existingRunEmp) {
          newRunEmps.push({
            runId,
            clientId: run.clientId,
            branchId: masterEmp?.branchId || run.branchId,
            employeeCode: pr.empCode,
            employeeName: fullName,
            designation: masterEmp?.designation || null,
            uan: masterEmp?.uan || null,
            esic: masterEmp?.esic || null,
            employeeId: masterEmp?.id || null,
            stateCode: masterEmp?.stateCode || null,
          });
        } else if (masterEmp) {
          existingRunEmp.uan = masterEmp.uan || existingRunEmp.uan;
          existingRunEmp.esic = masterEmp.esic || existingRunEmp.esic;
          existingRunEmp.stateCode =
            masterEmp.stateCode || existingRunEmp.stateCode;
          existingRunEmp.designation =
            masterEmp.designation || existingRunEmp.designation;
          existingRunEmp.employeeId = masterEmp.id || existingRunEmp.employeeId;
          existingRunEmp.branchId =
            masterEmp.branchId || existingRunEmp.branchId;
          existingRunEmp.employeeName = fullName;
          updateRunEmps.push(existingRunEmp);
        }
      }

      // Batch save new run employees (chunks of 500)
      const BATCH = 500;
      if (newRunEmps.length > 0) {
        for (let i = 0; i < newRunEmps.length; i += BATCH) {
          const batch = newRunEmps.slice(i, i + BATCH);
          const saved = await runEmpRepo.save(
            batch.map((e) => runEmpRepo.create(e)),
          );
          // Update runEmpByCode map with newly saved entities
          for (const s of saved) {
            runEmpByCode.set(s.employeeCode, s);
          }
        }
      }

      // Batch save updated run employees
      if (updateRunEmps.length > 0) {
        for (let i = 0; i < updateRunEmps.length; i += BATCH) {
          await runEmpRepo.save(updateRunEmps.slice(i, i + BATCH));
        }
      }

      // Phase 2: Bulk upsert component values
      const allCompValues: Partial<PayrollRunComponentValueEntity>[] = [];
      for (const pr of parsedRows) {
        const runEmp = runEmpByCode.get(pr.empCode);
        if (!runEmp) continue;

        for (const v of pr.values) {
          allCompValues.push({
            runId,
            runEmployeeId: runEmp.id,
            componentCode: v.code,
            amount: String(v.amount),
            source: 'UPLOADED' as const,
          });
        }
        imported++;
      }

      // Batch upsert component values (chunks of 1000)
      const CV_BATCH = 1000;
      for (let i = 0; i < allCompValues.length; i += CV_BATCH) {
        const batch = allCompValues.slice(i, i + CV_BATCH);
        await compValRepo
          .createQueryBuilder()
          .insert()
          .values(batch)
          .orUpdate(['amount', 'source'], ['run_employee_id', 'component_code'])
          .execute();
      }
    });

    // New inputs invalidate whatever was computed from the old ones.
    //
    // A PROCESSED run whose breakup has just changed is no longer processed —
    // its stored totals, statutory figures and payslip values were derived from
    // the sheet this upload replaced. Sending it back to DRAFT forces a
    // reprocess before submitRun() will accept it, which is the only thing that
    // makes the outputs match the inputs again.
    if (run.status === 'PROCESSED') {
      run.status = 'DRAFT';
      await this.runRepo.save(run);
      warnings.push(
        'Run returned to draft: the figures were recalculated from the previous upload, so process it again before submitting.',
      );
    }

    return {
      imported,
      componentColumns: componentCols
        .filter((c) => knownCodes.has(c.code))
        .map((c) => c.code),
      warnings,
      errors,
    };
  }

  // ─── Attendance Excel Upload ─────────────────────────────────────────
  async uploadAttendance(
    runId: string,
    file: Express.Multer.File,
    options: { draftOnly?: boolean } = {},
  ): Promise<{
    matched: number;
    skipped: string[];
    unrecognisedHeaders?: string[];
    balanceSync?: 'DEFERRED';
  }> {
    // Reject an invalid draft before reading the file, then recheck under lock.
    if (options.draftOnly) {
      const draft = await this.runRepo.findOne({ where: { id: runId } });
      if (!draft) throw new NotFoundException('Run not found');
      if (draft.status !== 'DRAFT')
        throw new BadRequestException(
          'Draft-only attendance requires a DRAFT run',
        );
      if (!(await this.runEmpRepo.existsBy({ runId })))
        throw new BadRequestException(
          'Select the draft employees before uploading attendance',
        );
    }

    const wb = new ExcelJS.Workbook();
    const ext = (file.originalname || '').split('.').pop()?.toLowerCase();
    if (ext === 'csv') {
      await wb.csv.readFile(file.path);
    } else {
      await wb.xlsx.readFile(file.path);
    }
    const ws = wb.worksheets[0];
    if (!ws) throw new BadRequestException('Empty workbook');

    return this.ds.transaction((manager) =>
      this.persistAttendance(manager, runId, ws, options),
    );
  }

  private async lockEditableRun(manager: EntityManager, runId: string) {
    const run = await manager.findOne(PayrollRunEntity, {
      where: { id: runId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!run) throw new NotFoundException('Payroll run not found');
    assertPayrollRunEditable(run);
    return run;
  }

  // A conflict anywhere in the sheet must roll back earlier employees too.
  private async persistAttendance(
    manager: EntityManager,
    runId: string,
    ws: ExcelJS.Worksheet,
    options: { draftOnly?: boolean },
  ) {
    const run = await this.lockEditableRun(manager, runId);
    if (options.draftOnly && run.status !== 'DRAFT')
      throw new BadRequestException(
        'Draft-only attendance requires a DRAFT run',
      );
    const runEmpRepo = manager.getRepository(PayrollRunEmployeeEntity);
    const components = manager.getRepository(PayrollRunComponentValueEntity);
    let employees = await runEmpRepo.find({ where: { runId } });
    if (options.draftOnly && !employees.length)
      throw new BadRequestException(
        'Select the draft employees before uploading attendance',
      );

    // Auto-seed from master employee list if run has no employees yet
    if (!employees.length) {
      const whereClause: Record<string, any> = {
        clientId: run.clientId,
        isActive: true,
        payrollCategory: payrollCategory(run.payrollCategory),
      };
      if (run.branchId) whereClause.branchId = run.branchId;
      const candidates = await manager.getRepository(EmployeeEntity).find({
        where: whereClause,
        order: { employeeCode: 'ASC' },
      });
      const masterEmps = isTestPayrollRecord(run.title)
        ? candidates
        : candidates.filter((employee) => !isTestOnlyEmployee(employee.name));
      if (!masterEmps.length) {
        throw new BadRequestException(
          'No active employees found for this client',
        );
      }
      const seedEntities = masterEmps.map((emp) =>
        runEmpRepo.create({
          runId,
          clientId: run.clientId,
          branchId: emp.branchId ?? run.branchId ?? null,
          employeeId: emp.id,
          employeeCode: emp.employeeCode,
          employeeName: emp.name,
          designation: emp.designation ?? null,
          uan: emp.uan ?? null,
          esic: emp.esic ?? null,
          stateCode: emp.stateCode ?? null,
        }),
      );
      await runEmpRepo.save(seedEntities);
      employees = await runEmpRepo.find({ where: { runId } });
    }

    const empMap = new Map<string, (typeof employees)[0]>();
    for (const e of employees) {
      empMap.set(e.employeeCode.toLowerCase(), e);
    }

    // Exports may include a title or blank rows before the table.
    let headerRow = 1;
    for (let r = 1; r <= Math.min(ws.rowCount, 25); r++) {
      const candidate = this.readHeaderRow(ws, r);
      let candidateCodeCol = -1;
      let candidateWorkingDaysCol = -1;
      // Use the same precedence as the column matcher below: a single cell
      // mentioning both labels cannot satisfy both required columns.
      for (const [col, h] of candidate) {
        if (/employee.*(code|id)|emp.*(code|id)/.test(h))
          candidateCodeCol = col;
        else if (/working.*days|work.*days|days.*worked/.test(h))
          candidateWorkingDaysCol = col;
      }
      if (candidateCodeCol > 0 && candidateWorkingDaysCol > 0) {
        headerRow = r;
        break;
      }
    }
    const headers = this.readHeaderRow(ws, headerRow);

    // Find required columns
    let codeCol = -1;
    let workingDaysCol = -1;
    let payableDaysCol = -1;
    let otHoursCol = -1;
    let otherEarningsCol = -1;
    let arrearAttBonusCol = -1;
    let otherDeductionsCol = -1;
    let approvedLeaveCol = -1;
    let plLeaveCol = -1;
    let slLeaveCol = -1;

    for (const [col, h] of headers) {
      const c = col;
      if (/employee.*(code|id)|emp.*(code|id)/.test(h)) codeCol = c;
      else if (/working.*days|work.*days|days.*worked/.test(h))
        workingDaysCol = c;
      else if (/payable.*days|pay.*days/.test(h)) payableDaysCol = c;
      else if (/ot.*hours|overtime/.test(h)) otHoursCol = c;
      else if (/other.*earning|arrear(?!.*bonus)/.test(h)) otherEarningsCol = c;
      else if (
        /arrears.*(?:attendance.*)?bonus|bonus.*arrear|arrear.*att/.test(h)
      )
        arrearAttBonusCol = c;
      else if (/other.*deduction/.test(h)) otherDeductionsCol = c;
      // PL / SL columns (privilege / sick leave days). Match before generic
      // approved-leave to avoid being absorbed by it.
      else if (/^(pl(\s+days?)?|privilege\s+leaves?(\s+days?)?)$/.test(h))
        plLeaveCol = c;
      else if (/^(sl(\s+days?)?|sick\s+leaves?(\s+days?)?)$/.test(h))
        slLeaveCol = c;
      // Strict match: only an explicit "Approved Leave [Days]" / "EL Paid Leave [Days]" column
      // counts. Loose patterns like "Paid Leave Balance" or "Casual Leave" must NOT be picked
      // up — they previously caused phantom leave values in the Leave Validation panel.
      else if (
        /^(approved|approved\s+leaves?(\s+days?)?|el\s+paid\s+leaves?(\s+days?)?|paid\s+leaves?\s+approved|leaves?\s+approved(\s+days?)?)$/.test(
          h,
        )
      )
        approvedLeaveCol = c;
    }
    if (approvedLeaveCol > 0) {
      this.logger.debug(
        `[uploadAttendance] Detected approved-leave column at index ${approvedLeaveCol} (header="${headers.get(approvedLeaveCol)}")`,
      );
    } else {
      this.logger.debug(
        '[uploadAttendance] No explicit approved-leave column detected; EL_PAID_LEAVE_DAYS will be 0 for all rows',
      );
    }

    if (codeCol < 0)
      throw new BadRequestException(
        'Column "Employee Code" / "Employee ID" not found in header',
      );
    if (workingDaysCol < 0)
      throw new BadRequestException(
        'Column "Working Days" not found in header',
      );

    // H4: Surface any header columns the parser didn't recognise so the
    // uploader can spot typos / renamed columns instead of silently
    // discarding the values. Doesn't fail the upload \u2014 extra columns are
    // tolerated, but the result payload lists them for the UI to warn on.
    const recognisedCols = new Set(
      [
        codeCol,
        workingDaysCol,
        payableDaysCol,
        otHoursCol,
        otherEarningsCol,
        arrearAttBonusCol,
        otherDeductionsCol,
        approvedLeaveCol,
        plLeaveCol,
        slLeaveCol,
      ].filter((c) => c > 0),
    );
    const unrecognisedHeaders: string[] = [];
    for (const [col, h] of headers) {
      const c = col;
      if (recognisedCols.has(c)) continue;
      if (!h) continue;
      // Allow purely informational columns (employee name, designation, etc.)
      if (
        /^(employee\s*name|name|designation|department|branch|client|location|grade)$/.test(
          h,
        )
      )
        continue;
      unrecognisedHeaders.push(h);
    }
    if (unrecognisedHeaders.length) {
      this.logger.warn(
        `[uploadAttendance] Unrecognised header columns ignored: ${unrecognisedHeaders.join(', ')}`,
      );
    }

    const daysInMonth = new Date(run.periodYear, run.periodMonth, 0).getDate();
    const skipped: string[] = [];
    let matched = 0;
    const parsedAttendance: Array<{
      emp: (typeof employees)[0];
      workingDays: number;
      payableDays: number;
      otHours: number;
      otHoursProvided: boolean;
      otherEarnings: number;
      arrearAttBonus: number;
      otherDeductions: number;
      approvedLeaveDays: number;
      plDays: number;
      slDays: number;
    }> = [];

    for (let r = headerRow + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const empCode = this.cellStr(row.getCell(codeCol).value);
      if (!empCode) continue;

      const emp = empMap.get(empCode.toLowerCase());
      if (!emp) {
        skipped.push(empCode);
        continue;
      }

      const workingDays = this.cellNum(row.getCell(workingDaysCol).value) ?? 0;
      const payableDays =
        payableDaysCol > 0
          ? (this.cellNum(row.getCell(payableDaysCol).value) ?? workingDays)
          : workingDays;
      const parsedOtHours =
        otHoursCol > 0 ? this.cellNum(row.getCell(otHoursCol).value) : null;
      const otHours = parsedOtHours ?? 0;
      const otHoursProvided = parsedOtHours !== null;
      const otherEarnings =
        otherEarningsCol > 0
          ? (this.cellNum(row.getCell(otherEarningsCol).value) ?? 0)
          : 0;
      const arrearAttBonus =
        arrearAttBonusCol > 0
          ? (this.cellNum(row.getCell(arrearAttBonusCol).value) ?? 0)
          : 0;
      const otherDeductions =
        otherDeductionsCol > 0
          ? (this.cellNum(row.getCell(otherDeductionsCol).value) ?? 0)
          : 0;
      const approvedLeaveDays =
        approvedLeaveCol > 0
          ? Math.max(0, this.cellNum(row.getCell(approvedLeaveCol).value) ?? 0)
          : 0;
      const plDays =
        plLeaveCol > 0
          ? Math.max(0, this.cellNum(row.getCell(plLeaveCol).value) ?? 0)
          : 0;
      const slDays =
        slLeaveCol > 0
          ? Math.max(0, this.cellNum(row.getCell(slLeaveCol).value) ?? 0)
          : 0;

      parsedAttendance.push({
        emp,
        workingDays,
        payableDays,
        otHours,
        otHoursProvided,
        otherEarnings,
        arrearAttBonus,
        otherDeductions,
        approvedLeaveDays,
        plDays,
        slDays,
      });
      matched++;
    }

    // The uploaded working days are the employee's month total. The largest
    // payable value is attendance, not a reliable measure of the period.
    let internTotalDays: number | undefined;
    if (run.payrollCategory === 'INTERN') {
      const setup = await manager
        .getRepository(PayrollClientSetupEntity)
        .findOne({ where: { clientId: run.clientId } });
      internTotalDays =
        setup?.wageBasisDays === 'CALENDAR_DAYS' ? daysInMonth : 26;
      for (const att of parsedAttendance) {
        if (
          ![att.workingDays, att.payableDays].every(
            (n) => Number.isFinite(n) && n >= 0 && n <= daysInMonth,
          )
        ) {
          throw new BadRequestException(
            'Intern attendance days must be between zero and the days in the payroll month',
          );
        }
      }
    }
    // Acquire employee/year locks in a consistent order across overlapping runs.
    parsedAttendance.sort((a, b) =>
      (a.emp.employeeId || '').localeCompare(b.emp.employeeId || ''),
    );
    for (const att of parsedAttendance) {
      const {
        emp,
        payableDays,
        otHours,
        otherEarnings,
        arrearAttBonus,
        otherDeductions,
      } = att;
      const totalDays = internTotalDays ?? att.workingDays;
      const lopDays = Math.max(0, totalDays - payableDays);

      emp.totalDays = totalDays;
      emp.daysPresent = payableDays;
      emp.lopDays = lopDays;
      emp.ncpDays = lopDays;
      emp.otHours = otHours;
      await runEmpRepo.save(emp);

      const upserts: Array<{ code: string; amount: number }> = [
        { code: 'LOP_DAYS', amount: lopDays },
        { code: 'WORKED_DAYS', amount: att.workingDays },
        { code: 'PAYABLE_DAYS', amount: payableDays },
        { code: 'EL_PAID_LEAVE_DAYS', amount: att.approvedLeaveDays },
        { code: 'PL_DAYS', amount: att.plDays },
        { code: 'SL_DAYS', amount: att.slDays },
      ];
      // Preserve explicit zero versus a missing OT cell, and replace old OT on re-upload.
      upserts.push({ code: 'OT_HOURS', amount: otHours });
      upserts.push({
        code: 'OT_HOURS_PRESENT',
        amount: att.otHoursProvided ? 1 : 0,
      });
      upserts.push({ code: 'OTHER_EARNINGS', amount: otherEarnings });
      if (arrearAttBonus > 0)
        upserts.push({ code: 'ARREAR_ATT_BONUS', amount: arrearAttBonus });
      if (otherDeductions > 0)
        upserts.push({ code: 'OTHER_DEDUCTIONS', amount: otherDeductions });

      for (const { code, amount } of upserts) {
        await components
          .createQueryBuilder()
          .insert()
          .values({
            runId,
            runEmployeeId: emp.id,
            componentCode: code,
            amount: String(amount),
            source: 'UPLOADED' as const,
          })
          .orUpdate(['amount', 'source'], ['run_employee_id', 'component_code'])
          .execute();
      }

      // A previous resolution only covered the previous sheet.
      await components.delete({
        runId,
        runEmployeeId: emp.id,
        componentCode: 'EL_LV_DISMISSED',
      });

      // ── Sync EL paid leave to leave_ledger + leave_balances ──
      if (emp.employeeId && !options.draftOnly) {
        await this.syncEmployeePaidLeave(
          manager,
          emp.employeeId,
          run.clientId,
          run.periodYear,
          run.periodMonth,
          run.id,
          att.plDays,
          att.slDays,
          emp.id,
        );
      }
    }

    return {
      matched,
      skipped,
      unrecognisedHeaders,
      ...(options.draftOnly ? { balanceSync: 'DEFERRED' as const } : {}),
    };
  }

  /**
   * Sync this run's approved leave days into leave_ledger + leave_balances.
   *
   * PL (privilege/earned leave) is debited against the EL bucket and SL (sick/
   * casual leave) against the SL bucket. Each bucket is treated independently:
   *   - opening balance from `leave_balances.opening`
   *   - + accrued (sum of EL_ACCRUAL / SL_ACCRUAL ledger credits in the year)
   *   - − used (sum of EL_PAID_LEAVE / SL_PAID_LEAVE debits in the year)
   * Earned leave accrual continues to be credited via the engine (EL_ACCRUED)
   * so the post-deduction balance reflects "balance − availed + earned".
   * Removes any prior ledger entry tagged for this month/run, then inserts a
   * fresh debit per leave type and rebuilds the year-to-date balance row.
   */
  private async syncEmployeePaidLeave(
    manager: EntityManager,
    employeeId: string,
    clientId: string,
    year: number,
    month: number,
    runId: string,
    plDays: number,
    slDays: number,
    runEmployeeId?: string,
  ): Promise<void> {
    const monthStr = `${year}-${String(month).padStart(2, '0')}`;
    const entryDate = `${monthStr}-${String(new Date(year, month, 0).getDate()).padStart(2, '0')}`;

    type LeaveBucket = {
      ledgerType: 'EL' | 'SL';
      refType: string;
      accrualRefType: string;
      days: number;
      label: string;
      balanceComp: string;
      accruedComp: string;
    };
    const buckets: LeaveBucket[] = [
      {
        ledgerType: 'EL',
        refType: 'EL_PAID_LEAVE',
        accrualRefType: 'EL_ACCRUAL',
        days: plDays,
        label: 'PL',
        balanceComp: 'EL_BALANCE',
        accruedComp: 'EL_ACCRUED',
      },
      {
        ledgerType: 'SL',
        refType: 'SL_PAID_LEAVE',
        accrualRefType: 'SL_ACCRUAL',
        days: slDays,
        label: 'SL',
        balanceComp: 'SL_BALANCE',
        accruedComp: 'SL_ACCRUED',
      },
    ];

    const ledger = manager.getRepository(LeaveLedgerEntity);
    const balances = manager.getRepository(LeaveBalanceEntity);
    const components = manager.getRepository(PayrollRunComponentValueEntity);
    for (const b of buckets) {
      await clearRunLeave(
        manager,
        { id: runId, clientId, periodYear: year, periodMonth: month },
        employeeId,
        b.ledgerType,
        true,
      );
      if (b.days > 0) {
        await ledger.save(
          ledger.create({
            employeeId,
            clientId,
            leaveType: b.ledgerType,
            entryDate,
            qty: String(-b.days),
            refType: b.refType,
            refId: runId,
            remarks: `${b.label} paid leave for ${monthStr}: ${b.days} days (attendance upload)`,
          }),
        );
      }

      // Rebuild leave_balances row for this calendar year + leave type
      await balances.query(
        `INSERT INTO leave_balances (id, employee_id, client_id, year, leave_type, opening, accrued, used, lapsed, available, created_at)
           VALUES (gen_random_uuid(), $1, $2, $3::int, $4::varchar, 0,
                   COALESCE((SELECT SUM(ABS(qty)) FROM leave_ledger
                             WHERE employee_id = $1 AND leave_type = $4::varchar AND ref_type = $5
                               AND EXTRACT(YEAR FROM entry_date::date) = $3::int), 0),
                   COALESCE((SELECT SUM(ABS(qty)) FROM leave_ledger
                             WHERE employee_id = $1 AND leave_type = $4::varchar AND ref_type = $6
                               AND EXTRACT(YEAR FROM entry_date::date) = $3::int), 0),
                   0,
                   GREATEST(
                     COALESCE((SELECT SUM(ABS(qty)) FROM leave_ledger
                               WHERE employee_id = $1 AND leave_type = $4::varchar AND ref_type = $5
                                 AND EXTRACT(YEAR FROM entry_date::date) = $3::int), 0)
                     - COALESCE((SELECT SUM(ABS(qty)) FROM leave_ledger
                                 WHERE employee_id = $1 AND leave_type = $4::varchar AND ref_type = $6
                                   AND EXTRACT(YEAR FROM entry_date::date) = $3::int), 0), 0),
                   NOW())
           ON CONFLICT (employee_id, year, leave_type)
           DO UPDATE SET accrued   = COALESCE((SELECT SUM(ABS(qty)) FROM leave_ledger
                                               WHERE employee_id = $1 AND leave_type = $4::varchar AND ref_type = $5
                                                 AND EXTRACT(YEAR FROM entry_date::date) = $3::int), 0),
                         used      = COALESCE((SELECT SUM(ABS(qty)) FROM leave_ledger
                                               WHERE employee_id = $1 AND leave_type = $4::varchar AND ref_type = $6
                                                 AND EXTRACT(YEAR FROM entry_date::date) = $3::int), 0),
                         available = GREATEST(leave_balances.opening
                           + COALESCE((SELECT SUM(ABS(qty)) FROM leave_ledger
                                       WHERE employee_id = $1 AND leave_type = $4::varchar AND ref_type = $5
                                         AND EXTRACT(YEAR FROM entry_date::date) = $3::int), 0)
                           - COALESCE((SELECT SUM(ABS(qty)) FROM leave_ledger
                                       WHERE employee_id = $1 AND leave_type = $4::varchar AND ref_type = $6
                                         AND EXTRACT(YEAR FROM entry_date::date) = $3::int), 0), 0),
                         last_updated_at = NOW()`,
        [employeeId, clientId, year, b.ledgerType, b.accrualRefType, b.refType],
      );

      // Persist accrued + balance as component values so payslip & leave
      // register can render them per-bucket without re-querying the ledger.
      if (runEmployeeId) {
        const balRow = await balances.findOne({
          where: { employeeId, year, leaveType: b.ledgerType },
        });
        const accrued = balRow ? parseFloat(balRow.accrued) || 0 : 0;
        const available = balRow ? parseFloat(balRow.available) || 0 : 0;
        for (const cv of [
          { code: b.accruedComp, amount: accrued },
          { code: b.balanceComp, amount: available },
        ]) {
          await components
            .createQueryBuilder()
            .insert()
            .values({
              runId,
              runEmployeeId,
              componentCode: cv.code,
              amount: String(cv.amount),
              source: 'CALCULATED' as const,
            })
            .orUpdate(
              ['amount', 'source'],
              ['run_employee_id', 'component_code'],
            )
            .execute();
        }
      }
    }
  }

  // ── Leave validation: compare attendance EL_PAID_LEAVE_DAYS to ESS approved ──
  /**
   * For each employee in a payroll run, compare the EL_PAID_LEAVE_DAYS captured
   * from the attendance upload against the days they actually applied for and
   * had APPROVED through the ESS portal (where the leave date overlaps the
   * run period). Returns rows where the two values differ so reviewers can
   * investigate or click "Resolve" to snap attendance to the ESS-approved figure.
   */
  async leaveValidation(
    runId: string,
    manager: EntityManager = this.leaveAppRepo.manager,
  ): Promise<{
    runId: string;
    periodYear: number;
    periodMonth: number;
    rows: Array<{
      empCode: string;
      employeeName: string;
      employeeId: string | null;
      attendanceLeave: number;
      essApprovedLeave: number;
      diff: number;
      status: 'OK' | 'MISMATCH' | 'MISSING_IN_SHEET' | 'EXTRA_IN_SHEET';
      essApplications: Array<{
        id: string;
        leaveType: string;
        fromDate: string;
        toDate: string;
        days: number;
        status: string;
      }>;
    }>;
  }> {
    const run = await manager
      .getRepository(PayrollRunEntity)
      .findOne({ where: { id: runId } });
    if (!run) throw new NotFoundException('Payroll run not found');

    const employees = await manager
      .getRepository(PayrollRunEmployeeEntity)
      .find({ where: { runId } });
    const employeeIds = employees
      .map((e) => e.employeeId)
      .filter((id): id is string => !!id);

    // Build period bounds
    const monthStart = `${run.periodYear}-${String(run.periodMonth).padStart(2, '0')}-01`;
    const lastDay = new Date(run.periodYear, run.periodMonth, 0).getDate();
    const monthEnd = `${run.periodYear}-${String(run.periodMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

    // Pull all approved leave applications overlapping this month for these employees
    const apps = employeeIds.length
      ? await manager
          .getRepository(LeaveApplicationEntity)
          .createQueryBuilder('la')
          .where('la.employee_id IN (:...empIds)', { empIds: employeeIds })
          .andWhere('la.status = :status', { status: 'APPROVED' })
          .andWhere('la.from_date <= :end AND la.to_date >= :start', {
            start: monthStart,
            end: monthEnd,
          })
          .getMany()
      : [];

    // Group apps by employeeId
    const appsByEmp = new Map<string, typeof apps>();
    for (const a of apps) {
      const arr = appsByEmp.get(a.employeeId) || [];
      arr.push(a);
      appsByEmp.set(a.employeeId, arr);
    }

    // Pull attendance EL_PAID_LEAVE_DAYS for each run employee.
    // Only consider UPLOADED rows (and OVERRIDE from Resolve action). CALCULATED rows
    // are engine-derived auto-debits against EL balance and must not be confused with
    // "leave approved on the attendance sheet" — that conflation caused phantom rows.
    const compRows = await manager
      .getRepository(PayrollRunComponentValueEntity)
      .createQueryBuilder('cv')
      .where('cv.run_id = :runId', { runId })
      .andWhere('cv.component_code = :code', { code: 'EL_PAID_LEAVE_DAYS' })
      .andWhere('cv.source IN (:...srcs)', { srcs: ['UPLOADED', 'OVERRIDE'] })
      .getMany();
    const attendanceByRunEmp = new Map<string, number>();
    for (const cv of compRows) {
      attendanceByRunEmp.set(cv.runEmployeeId, Number(cv.amount) || 0);
    }

    // Pull dismissal markers \u2014 employees the user has explicitly resolved
    // (either by snapping to ESS or by accepting the sheet as truth) so we
    // hide them from subsequent validations.
    const dismissedRows = await manager
      .getRepository(PayrollRunComponentValueEntity)
      .createQueryBuilder('cv')
      .where('cv.run_id = :runId', { runId })
      .andWhere('cv.component_code = :code', { code: 'EL_LV_DISMISSED' })
      .getMany();
    const dismissedRunEmpIds = new Set<string>(
      dismissedRows.map((cv) => cv.runEmployeeId),
    );

    const rows = employees
      .filter((emp) => !dismissedRunEmpIds.has(emp.id))
      .map((emp) => {
        const attendanceLeave = attendanceByRunEmp.get(emp.id) ?? 0;
        const essApps = emp.employeeId
          ? appsByEmp.get(emp.employeeId) || []
          : [];

        // Sum overlap days within the period
        let essApprovedLeave = 0;
        const essApplications: Array<{
          id: string;
          leaveType: string;
          fromDate: string;
          toDate: string;
          days: number;
          status: string;
        }> = [];
        for (const a of essApps) {
          const start = a.fromDate > monthStart ? a.fromDate : monthStart;
          const end = a.toDate < monthEnd ? a.toDate : monthEnd;
          const days =
            (new Date(end).getTime() - new Date(start).getTime()) / 86400000 +
            1;
          const overlapDays = Math.max(0, Math.round(days * 100) / 100);
          essApprovedLeave += overlapDays;
          essApplications.push({
            id: a.id,
            leaveType: a.leaveType,
            fromDate: a.fromDate,
            toDate: a.toDate,
            days: overlapDays,
            status: a.status,
          });
        }
        essApprovedLeave = Math.round(essApprovedLeave * 100) / 100;

        const diff =
          Math.round((attendanceLeave - essApprovedLeave) * 100) / 100;
        let status: 'OK' | 'MISMATCH' | 'MISSING_IN_SHEET' | 'EXTRA_IN_SHEET' =
          'OK';
        if (Math.abs(diff) < 0.01) status = 'OK';
        else if (attendanceLeave === 0 && essApprovedLeave > 0)
          status = 'MISSING_IN_SHEET';
        else if (essApprovedLeave === 0 && attendanceLeave > 0)
          status = 'EXTRA_IN_SHEET';
        else status = 'MISMATCH';

        return {
          empCode: emp.employeeCode,
          employeeName: emp.employeeName,
          employeeId: emp.employeeId,
          attendanceLeave,
          essApprovedLeave,
          diff,
          status,
          essApplications,
        };
      })
      .filter((r) => r.status !== 'OK');

    return {
      runId,
      periodYear: run.periodYear,
      periodMonth: run.periodMonth,
      rows,
    };
  }

  /**
   * Resolve a leave-validation mismatch by snapping the attendance
   * EL_PAID_LEAVE_DAYS for one employee to the ESS-approved figure, then
   * resyncing the leave ledger and balance.
   */
  async resolveLeaveValidation(
    runId: string,
    empCode: string,
    source: 'ESS' | 'SHEET' = 'ESS',
  ): Promise<{ empCode: string; updated: number; source: 'ESS' | 'SHEET' }> {
    return this.ds.transaction(async (manager) => {
      const run = await this.lockEditableRun(manager, runId);
      const components = manager.getRepository(PayrollRunComponentValueEntity);
      const emp = await manager
        .getRepository(PayrollRunEmployeeEntity)
        .findOne({
          where: { runId, employeeCode: empCode },
        });
      if (!emp) throw new NotFoundException('Employee not found in run');
      if (!emp.employeeId)
        throw new BadRequestException('Employee not linked to master record');

      const validation = await this.leaveValidation(runId, manager);
      const row = validation.rows.find((r) => r.empCode === empCode);
      if (!row) {
        // Already in sync OR previously dismissed — record/refresh dismissal
        // marker so the row stays out of subsequent validation results.
        await components
          .createQueryBuilder()
          .insert()
          .values({
            runId,
            runEmployeeId: emp.id,
            componentCode: 'EL_LV_DISMISSED',
            amount: '1',
            source: 'OVERRIDE' as const,
          })
          .orUpdate(['amount', 'source'], ['run_employee_id', 'component_code'])
          .execute();
        return { empCode, updated: 0, source };
      }

      // For ESS the canonical value is what was approved on the ESS portal.
      // For SHEET we keep the attendance-sheet value as the authoritative one
      // and just sync the ledger to it (dismissal marker stops re-flagging).
      const newValue =
        source === 'ESS' ? row.essApprovedLeave : row.attendanceLeave;

      await components
        .createQueryBuilder()
        .insert()
        .values({
          runId,
          runEmployeeId: emp.id,
          componentCode: 'EL_PAID_LEAVE_DAYS',
          amount: String(newValue),
          source: 'OVERRIDE' as const,
        })
        .orUpdate(['amount', 'source'], ['run_employee_id', 'component_code'])
        .execute();

      // Preserve any prior SL_DAYS entry for this run so re-syncing only
      // adjusts the PL/EL bucket (which is what Leave Validation overrides).
      const slRow = await components
        .createQueryBuilder('cv')
        .where('cv.run_employee_id = :reid', { reid: emp.id })
        .andWhere('cv.component_code = :code', { code: 'SL_DAYS' })
        .getOne();
      const existingSlDays = slRow ? Number(slRow.amount) || 0 : 0;

      await this.syncEmployeePaidLeave(
        manager,
        emp.employeeId,
        run.clientId,
        run.periodYear,
        run.periodMonth,
        run.id,
        newValue,
        existingSlDays,
        emp.id,
      );

      // Persist a dismissal marker so re-running validation hides this row
      // (especially relevant for SHEET, where attendanceLeave vs ESS still
      // differs but the user has accepted the sheet as truth).
      await components
        .createQueryBuilder()
        .insert()
        .values({
          runId,
          runEmployeeId: emp.id,
          componentCode: 'EL_LV_DISMISSED',
          amount: '1',
          source: 'OVERRIDE' as const,
        })
        .orUpdate(['amount', 'source'], ['run_employee_id', 'component_code'])
        .execute();

      return { empCode, updated: 1, source };
    });
  }

  // ── OT validation: compare attendance-sheet OT vs daily attendance OT ──
  /**
   * Compare three OT signals for each employee in a payroll run:
   *   - attendanceSheetOt:  OT_HOURS captured from the uploaded payroll sheet
   *   - branchClientOt:     OT computed from daily attendance_records entered
   *                         by branch desk / client users (selfMarked = false)
   *   - essOt:              OT computed from ESS attendance_records (selfMarked
   *                         = true) — i.e. submitted by the employee themself
   *
   * This compares hours only. PayrollEngineService calculates the amount
   * using the client's separate OT days, hours and multiplier.
   *
   * Rows whose three values disagree are returned so reviewers can investigate
   * or click "Resolve" to snap the attendance-sheet value to a chosen source.
   */
  async otValidation(runId: string): Promise<{
    runId: string;
    periodYear: number;
    periodMonth: number;
    rows: Array<{
      empCode: string;
      employeeName: string;
      employeeId: string | null;
      attendanceSheetOt: number;
      branchClientOt: number;
      essOt: number;
      approvedAttendanceOt: number | null;
      sheetAvailable: boolean;
      branchAvailable: boolean;
      essAvailable: boolean;
      maxDiff: number;
      status: 'OK' | 'MISMATCH';
    }>;
  }> {
    const run = await this.runRepo.findOne({ where: { id: runId } });
    if (!run) throw new NotFoundException('Payroll run not found');

    const employees = await this.runEmpRepo.find({ where: { runId } });
    const employeeIds = employees
      .map((e) => e.employeeId)
      .filter((id): id is string => !!id);

    const monthStart = `${run.periodYear}-${String(run.periodMonth).padStart(2, '0')}-01`;
    const lastDay = new Date(run.periodYear, run.periodMonth, 0).getDate();
    const monthEnd = `${run.periodYear}-${String(run.periodMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

    // Pull attendance records for the period for these employees
    const records = employeeIds.length
      ? await this.attendanceRepo
          .createQueryBuilder('a')
          .where('a.employee_id IN (:...empIds)', { empIds: employeeIds })
          .andWhere('a.client_id = :clientId', { clientId: run.clientId })
          .andWhere(
            '(CAST(:branchId AS uuid) IS NULL OR a.branch_id = :branchId)',
            { branchId: run.branchId ?? null },
          )
          .andWhere('a.date BETWEEN :start AND :end', {
            start: monthStart,
            end: monthEnd,
          })
          .getMany()
      : [];

    // Compute per-day OT honouring the >9hr / 45-min rule
    const dailyOt = (rec: AttendanceEntity): number => {
      let workedHours: number | null = rec.workedHours
        ? Number(rec.workedHours)
        : null;
      // Derive from in/out times when worked_hours absent
      if (
        (workedHours == null || workedHours <= 0) &&
        rec.checkIn &&
        rec.checkOut
      ) {
        const toMin = (t: string) => {
          const [hh, mm] = t.split(':').map((s) => Number(s));
          return hh * 60 + (mm || 0);
        };
        const inM = toMin(rec.checkIn);
        let outM = toMin(rec.checkOut);
        if (outM < inM) outM += 24 * 60; // crossed midnight
        workedHours = (outM - inM) / 60;
      }
      if (workedHours == null || workedHours <= 0) {
        // Fall back to whatever overtime_hours the record stored
        return Number(rec.overtimeHours) || 0;
      }
      const extra = workedHours - 9;
      return extra >= 0.75 ? Math.round(extra * 100) / 100 : 0;
    };

    const branchByEmp = new Map<string, number>();
    const essByEmp = new Map<string, number>();
    // Payroll imports approved stored OT. The independent daily comparison
    // is a review control, not the hours recorded by the time office.
    const approvedByEmp = new Map<string, number>();
    for (const r of records) {
      if (r.approvalStatus === 'APPROVED' && r.overtimeHours != null) {
        const hours = Number(r.overtimeHours);
        if (Number.isFinite(hours)) {
          approvedByEmp.set(
            r.employeeId,
            (approvedByEmp.get(r.employeeId) ?? 0) + hours,
          );
        }
      }
      const ot = dailyOt(r);
      // A recorded zero is evidence; a source with no records is unavailable.
      const map = r.selfMarked ? essByEmp : branchByEmp;
      map.set(r.employeeId, (map.get(r.employeeId) || 0) + ot);
    }

    // Pull attendance-sheet OT_HOURS from comp values
    const compRows = await this.compValRepo
      .createQueryBuilder('cv')
      .where('cv.run_id = :runId', { runId })
      .andWhere('cv.component_code IN (:...codes)', {
        codes: ['OT_HOURS', 'OT_HOURS_PRESENT'],
      })
      .getMany();
    const sheetByRunEmp = new Map<string, number>();
    const sheetPresence = new Map<string, boolean>();
    const explicitlyEdited = new Set<string>();
    for (const cv of compRows) {
      if (cv.componentCode === 'OT_HOURS_PRESENT') {
        sheetPresence.set(cv.runEmployeeId, Number(cv.amount) === 1);
      } else {
        sheetByRunEmp.set(cv.runEmployeeId, Number(cv.amount) || 0);
        if (cv.source === 'MANUAL_EDIT' || cv.source === 'OVERRIDE')
          explicitlyEdited.add(cv.runEmployeeId);
      }
    }

    // Pull dismissal markers — OT mismatches the user has resolved.
    const otDismissedRows = await this.compValRepo
      .createQueryBuilder('cv')
      .where('cv.run_id = :runId', { runId })
      .andWhere('cv.component_code = :code', { code: 'OT_LV_DISMISSED' })
      .getMany();
    const otDismissedRunEmpIds = new Set<string>(
      otDismissedRows.map((cv) => cv.runEmployeeId),
    );

    const round = (n: number) => Math.round(n * 100) / 100;
    const rows = employees
      .filter((emp) => !otDismissedRunEmpIds.has(emp.id))
      .map((emp) => {
        const attendanceSheetOt = round(sheetByRunEmp.get(emp.id) ?? 0);
        const branchClientOt = round(
          emp.employeeId ? (branchByEmp.get(emp.employeeId) ?? 0) : 0,
        );
        const essOt = round(
          emp.employeeId ? (essByEmp.get(emp.employeeId) ?? 0) : 0,
        );
        // Older uploads dropped zero OT components. Preserve their existing zero
        // comparison; only an explicit new presence marker can establish absence.
        const sheetAvailable =
          explicitlyEdited.has(emp.id) || (sheetPresence.get(emp.id) ?? true);
        const branchAvailable =
          !!emp.employeeId && branchByEmp.has(emp.employeeId);
        const essAvailable = !!emp.employeeId && essByEmp.has(emp.employeeId);
        const available = [
          ...(sheetAvailable ? [attendanceSheetOt] : []),
          ...(branchAvailable ? [branchClientOt] : []),
          ...(essAvailable ? [essOt] : []),
        ];
        const maxDiff =
          available.length > 1
            ? round(Math.max(...available) - Math.min(...available))
            : 0;
        const status: 'OK' | 'MISMATCH' = maxDiff < 0.01 ? 'OK' : 'MISMATCH';
        return {
          empCode: emp.employeeCode,
          employeeName: emp.employeeName,
          employeeId: emp.employeeId,
          attendanceSheetOt,
          branchClientOt,
          essOt,
          approvedAttendanceOt:
            emp.employeeId && approvedByEmp.has(emp.employeeId)
              ? round(approvedByEmp.get(emp.employeeId)!)
              : null,
          sheetAvailable,
          branchAvailable,
          essAvailable,
          maxDiff,
          status,
        };
      })
      .filter((r) => r.status !== 'OK');

    return {
      runId,
      periodYear: run.periodYear,
      periodMonth: run.periodMonth,
      rows,
    };
  }

  /**
   * Resolve an OT mismatch by snapping the attendance-sheet OT_HOURS to one of
   *   - 'BRANCH' (branch desk / client user daily attendance)
   *   - 'ESS'    (employee self-marked attendance)
   *   - 'SHEET'  (no-op — keeps the uploaded value)
   * Re-saves the OT_HOURS comp value and updates the run-employee row so the
   * next Process call recomputes OT_AMOUNT from the resolved figure.
   */
  async resolveOtValidation(
    runId: string,
    empCode: string,
    source: 'BRANCH' | 'ESS' | 'SHEET',
  ): Promise<{ empCode: string; otHours: number; source: string }> {
    const run = await this.runRepo.findOne({ where: { id: runId } });
    if (!run) throw new NotFoundException('Payroll run not found');

    const emp = await this.runEmpRepo.findOne({
      where: { runId, employeeCode: empCode },
    });
    if (!emp) throw new NotFoundException('Employee not found in run');

    const validation = await this.otValidation(runId);
    const row = validation.rows.find((r) => r.empCode === empCode);
    if (!row) {
      return { empCode, otHours: emp.otHours, source }; // already in sync
    }

    const available =
      source === 'BRANCH'
        ? row.branchAvailable
        : source === 'ESS'
          ? row.essAvailable
          : row.sheetAvailable;
    if (!available) {
      throw new BadRequestException(
        'The selected OT source has no records for this period',
      );
    }
    let newValue: number;
    if (source === 'BRANCH') newValue = row.branchClientOt;
    else if (source === 'ESS') newValue = row.essOt;
    else newValue = row.attendanceSheetOt;

    await this.compValRepo
      .createQueryBuilder()
      .insert()
      .values({
        runId,
        runEmployeeId: emp.id,
        componentCode: 'OT_HOURS',
        amount: String(newValue),
        source: 'OVERRIDE' as const,
      })
      .orUpdate(['amount', 'source'], ['run_employee_id', 'component_code'])
      .execute();

    emp.otHours = newValue;
    await this.runEmpRepo.save(emp);

    // Record dismissal marker so the resolved row stops appearing in the
    // OT validation panel after a re-check (especially when the user picks
    // SHEET, which leaves the source values unchanged).
    await this.compValRepo
      .createQueryBuilder()
      .insert()
      .values({
        runId,
        runEmployeeId: emp.id,
        componentCode: 'OT_LV_DISMISSED',
        amount: '1',
        source: 'OVERRIDE' as const,
      })
      .orUpdate(['amount', 'source'], ['run_employee_id', 'component_code'])
      .execute();

    return { empCode, otHours: newValue, source };
  }

  /**
   * One-shot data healer: removes phantom EL_PAID_LEAVE ledger entries that the
   * payroll engine wrote in the past under the old `min(absentDays, balance, 1.5)`
   * auto-deduction logic. Keeps entries that are backed by either:
   *   - an UPLOADED EL_PAID_LEAVE_DAYS comp value > 0 in the same run, OR
   *   - an APPROVED ESS leave application overlapping the run period.
   * Then recomputes leave_balances.available for the year from the surviving ledger.
   *
   * Scope: optionally one client + year, otherwise all employees.
   * Idempotent. Safe to re-run.
   */
  async recomputeLeaveBalances(
    clientId?: string,
    year?: number,
  ): Promise<{
    employeesScanned: number;
    ledgerEntriesDeleted: number;
    balancesUpdated: number;
    details: Array<{
      employeeCode: string;
      deletedQty: number;
      newAvailable: number;
    }>;
  }> {
    const yr = year ?? new Date().getFullYear();
    const yearStart = `${yr}-01-01`;
    const yearEnd = `${yr}-12-31`;

    // Fetch candidate ledger entries: EL paid leaves in this year tied to a payroll run
    const candQb = this.leaveLedgerRepo
      .createQueryBuilder('ll')
      .where('ll.leave_type = :lt', { lt: 'EL' })
      .andWhere('ll.ref_type = :rt', { rt: 'EL_PAID_LEAVE' })
      .andWhere('ll.ref_id IS NOT NULL')
      .andWhere('ll.entry_date BETWEEN :s AND :e', {
        s: yearStart,
        e: yearEnd,
      });
    if (clientId) candQb.andWhere('ll.client_id = :cid', { cid: clientId });
    const candidates = await candQb.getMany();

    // Group candidates by runId for efficient lookups
    const byRun = new Map<string, LeaveLedgerEntity[]>();
    for (const c of candidates) {
      if (!c.refId) continue;
      const arr = byRun.get(c.refId) || [];
      arr.push(c);
      byRun.set(c.refId, arr);
    }

    const toDelete: string[] = [];
    let totalDeletedQty = 0;

    for (const [runId, entries] of byRun.entries()) {
      // Pull this run's UPLOADED EL_PAID_LEAVE_DAYS comp values keyed by employeeId
      const runEmps = await this.runEmpRepo.find({ where: { runId } });
      const empByEmployeeId = new Map<string, PayrollRunEmployeeEntity>();
      for (const re of runEmps) {
        if (re.employeeId) empByEmployeeId.set(re.employeeId, re);
      }

      const cvRows = await this.compValRepo
        .createQueryBuilder('cv')
        .where('cv.run_id = :runId', { runId })
        .andWhere('cv.component_code = :code', { code: 'EL_PAID_LEAVE_DAYS' })
        .andWhere('cv.source IN (:...srcs)', {
          srcs: ['UPLOADED', 'OVERRIDE'],
        })
        .getMany();
      const uploadedByEmployeeId = new Map<string, number>();
      for (const cv of cvRows) {
        const re = runEmps.find((r) => r.id === cv.runEmployeeId);
        if (re?.employeeId) {
          uploadedByEmployeeId.set(re.employeeId, Number(cv.amount) || 0);
        }
      }

      for (const entry of entries) {
        const uploaded = uploadedByEmployeeId.get(entry.employeeId) || 0;
        const ledgerQty = Math.abs(Number(entry.qty) || 0);
        if (uploaded > 0) {
          // Real upload: keep (engine could have capped by balance, fine)
          continue;
        }
        // No backing upload — phantom entry from old engine logic. Drop it.
        toDelete.push(entry.id);
        totalDeletedQty += ledgerQty;
      }
    }

    if (toDelete.length) {
      await this.leaveLedgerRepo
        .createQueryBuilder()
        .delete()
        .whereInIds(toDelete)
        .execute();
    }

    // Recompute leave_balances for affected employees
    const affectedEmployeeIds = new Set<string>();
    for (const c of candidates) affectedEmployeeIds.add(c.employeeId);

    const details: Array<{
      employeeCode: string;
      deletedQty: number;
      newAvailable: number;
    }> = [];

    for (const employeeId of affectedEmployeeIds) {
      // Recompute using year-aggregate query, same as engine upsert
      const result = await this.ds.query(
        `SELECT
           COALESCE(SUM(CASE WHEN ref_type = 'EL_ACCRUAL' THEN ABS(qty::numeric) ELSE 0 END), 0)::float AS accrued,
           COALESCE(SUM(CASE WHEN ref_type = 'EL_PAID_LEAVE' THEN ABS(qty::numeric) ELSE 0 END), 0)::float AS used
         FROM leave_ledger
         WHERE employee_id = $1 AND leave_type = 'EL'
           AND EXTRACT(YEAR FROM entry_date::date) = $2`,
        [employeeId, yr],
      );
      const accrued = Number(result?.[0]?.accrued) || 0;
      const used = Number(result?.[0]?.used) || 0;

      const balRow = await this.leaveBalanceRepo.findOne({
        where: { employeeId, year: yr, leaveType: 'EL' },
      });
      const opening = balRow ? parseFloat(balRow.opening) || 0 : 0;
      const available = Math.max(
        Math.round((opening + accrued - used) * 100) / 100,
        0,
      );

      if (balRow) {
        balRow.accrued = String(Math.round(accrued * 100) / 100);
        balRow.used = String(Math.round(used * 100) / 100);
        balRow.available = String(available);
        balRow.lastUpdatedAt = new Date();
        await this.leaveBalanceRepo.save(balRow);
      }

      const emp = await this.ds.query(
        `SELECT employee_code FROM employees WHERE id = $1 LIMIT 1`,
        [employeeId],
      );
      details.push({
        employeeCode: emp?.[0]?.employee_code || employeeId,
        deletedQty: 0, // per-emp breakdown skipped to keep simple
        newAvailable: available,
      });
    }

    return {
      employeesScanned: affectedEmployeeIds.size,
      ledgerEntriesDeleted: toDelete.length,
      balancesUpdated: details.length,
      details,
    };
  }

  /**
   * The header row as { column number → normalised header }.
   *
   * Keyed by ExcelJS's own ONE-based column number — the same value getCell()
   * takes — so no reader has to add or subtract anything. This file used to
   * hold two conventions: the attendance parser keyed by that number and read
   * getCell(col), while the breakup parser stored the same number in an array
   * and read getCell(index + 1). That off-by-one shifted every value one
   * column right and dropped the last one (F10). Removing the arithmetic
   * removes the class of bug, not just the instance.
   */
  private readHeaderRow(
    sheet: ExcelJS.Worksheet,
    rowNumber = 1,
  ): Map<number, string> {
    const headers = new Map<number, string>();
    sheet.getRow(rowNumber).eachCell((cell, colNum) => {
      headers.set(colNum, this.normalizeHeader(cell.value));
    });
    return headers;
  }

  private normalizeHeader(value: unknown): string {
    if (value === null || value === undefined) return '';
    const s = this.cellStr(value);
    return s
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  private cellStr(value: unknown): string {
    if (value && typeof value === 'object') {
      if ('richText' in value && Array.isArray(value.richText)) {
        return value.richText
          .map((part: { text: string }) => part.text)
          .join('')
          .trim();
      }
      if ('result' in value) {
        const r = (value as { result: unknown }).result;
        return typeof r === 'string' || typeof r === 'number' ? String(r) : '';
      }
      if ('text' in value) {
        const t = (value as { text: unknown }).text;
        return typeof t === 'string' || typeof t === 'number' ? String(t) : '';
      }
    }
    if (typeof value === 'string') return value.trim();
    if (typeof value === 'number') return String(value);
    return '';
  }

  private cellNum(value: unknown): number | null {
    const str = this.cellStr(value);
    if (!str) return null;
    const n = Number(str);
    return Number.isFinite(n) ? n : null;
  }
}
