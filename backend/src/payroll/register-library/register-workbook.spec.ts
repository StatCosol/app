import * as ExcelJS from 'exceljs';
import { REGISTER_FORMS } from './register-catalogue';
import {
  definition,
  RegisterInput,
  registerWorkbook,
  validateRegister,
} from './register-workbook';
import { RegisterBuilderService } from './register-builder.service';
import { BranchEntity } from '../../branches/entities/branch.entity';
import { PayrollRunEntity } from '../entities/payroll-run.entity';
import * as fs from 'fs/promises';
import { legalRegisterType, registerIdentity } from './register-identity';

jest.mock('fs/promises', () => ({
  mkdir: jest.fn().mockResolvedValue(undefined),
  writeFile: jest.fn().mockResolvedValue(undefined),
  readFile: jest
    .fn()
    .mockResolvedValue(Buffer.from('existing approved evidence')),
}));

const id = (source: string, number: string) =>
  REGISTER_FORMS.find((f) => f.sourceId === source && f.formNumber === number)!
    .id;
function validSlip(): RegisterInput {
  return {
    branchId: '11111111-1111-4111-8111-111111111111',
    year: 2026,
    month: 9,
    employer: 'Example Employer',
    owner: 'Example Owner',
    employerPan: 'ABCDE1234F',
    registrationNumber: 'SAMPLE-LIN',
    issueDate: '2026-09-30',
    rows: [
      {
        name: 'Sample Employee',
        relativeName: 'Sample Parent',
        designation: 'Guard',
        uan: '001234567890',
        bankAccount: '00012345678901234567890',
        wagePeriod: '2026-09-01 to 2026-09-30',
        basicRate: '16000',
        daRate: '0',
        allowanceRate: '2000',
        daysWorked: '30',
        overtime: '0',
        gross: '18000',
        deductions: '2070',
        pf: '1800',
        esi: '120',
        otherDeductions: '150',
        net: '15930',
      },
    ],
  };
}

function annualLeave(): RegisterInput {
  const input = validSlip();
  input.year = 2027;
  input.month = 12;
  input.issueDate = '2027-12-31';
  input.supportingReference = 'Reviewed fictional annual HR ledger';
  const row: Record<string, string | number> = {
    name: 'Fictional worker',
    workerRegisterNumber: '001',
    joiningDate: '2027-01-01',
    wageRate: 600,
    totalWorkedDays: 40,
    earnedLeave: 2,
    openingLeave: 5,
    availableLeave: 7,
    usedLeave: 3,
    encashedLeave: 1,
    closingLeave: 3,
  };
  for (let m = 1; m <= 12; m++) row['workedMonth' + m] = m <= 2 ? 20 : 0;
  input.rows = [row];
  return input;
}

describe('Act-specific register preparation', () => {
  it('prints the authorised branch address on individual forms and retains fractional attendance as numeric', async () => {
    const input = validSlip();
    input.rows[0].daysWorked = '29.5';
    const address = 'Sample road '.repeat(30);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(
      (await registerWorkbook(id('apw', 'V'), input, {
        establishment: 'Sample Branch',
        address,
      })) as any,
    );
    const sheet = book.getWorksheet('Form V')!;
    expect(sheet.getCell('A3').text).toContain(address);
    expect(sheet.getRow(3).height).toBeGreaterThan(32);
    const field = definition(id('apw', 'V')).layout.fields.findIndex(
      (f) => f.key === 'daysWorked',
    );
    expect(sheet.getCell(field + 7, 2).value).toBe(29.5);
    expect(sheet.getCell(field + 7, 2).numFmt).toBe('0.00');
  });
  it('reconciles annual leave credits, uses, encashment and worked-day totals', async () => {
    const input = annualLeave();
    expect(validateRegister(id('laosh', '19'), input)).toEqual([]);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(
      (await registerWorkbook(id('laosh', '19'), input)) as any,
    );
    expect(
      JSON.stringify(
        book.getWorksheet('Identity and review')!.getSheetValues(),
      ),
    ).toContain('Calendar year 2027 (January–December)');
    input.rows[0].closingLeave = 4;
    expect(validateRegister(id('laosh', '19'), input).join(' ')).toMatch(
      /availableLeave does not match/,
    );
    input.rows[0].closingLeave = 3;
    input.rows[0].totalWorkedDays = 41;
    expect(validateRegister(id('laosh', '19'), input).join(' ')).toMatch(
      /totalWorkedDays does not match/,
    );
    input.month = 9;
    expect(validateRegister(id('laosh', '19'), input).join(' ')).toMatch(
      /year-end/,
    );
  });
  it('does not round away fractional annual leave mismatches or duplicate worker records', () => {
    const input = annualLeave();
    input.rows[0].closingLeave = 3.01;
    expect(validateRegister(id('laosh', '19'), input).join(' ')).toMatch(
      /availableLeave does not match/,
    );
    input.rows[0].closingLeave = 3.001;
    expect(validateRegister(id('laosh', '19'), input).join(' ')).toMatch(
      /two decimal places/,
    );
    input.rows[0].closingLeave = 3;
    input.rows.push({ ...input.rows[0] });
    expect(validateRegister(id('laosh', '19'), input).join(' ')).toMatch(
      /duplicate employee/,
    );
  });
  it('checks calendar and employment boundaries before accepting annual worked days', () => {
    const input = annualLeave();
    input.rows[0].workedMonth2 = 29;
    input.rows[0].totalWorkedDays = 49;
    expect(validateRegister(id('laosh', '19'), input).join(' ')).toMatch(
      /workedMonth2 exceeds/,
    );
    input.year = 2028;
    input.issueDate = '2028-12-31';
    expect(validateRegister(id('laosh', '19'), input)).toEqual([]);
    input.rows[0].joiningDate = '2028-02-10';
    expect(validateRegister(id('laosh', '19'), input).join(' ')).toMatch(
      /workedMonth1 exceeds/,
    );
    input.issueDate = '2028-09-30';
    expect(validateRegister(id('laosh', '19'), input).join(' ')).toMatch(
      /before the reporting year ends/,
    );
  });
  it('retains the Uttar Pradesh accident schedule without importing other states absence units', () => {
    const fields = definition(id('uposh', '16')).layout.fields;
    expect(fields).toHaveLength(20);
    expect(fields.map((f) => f.key)).not.toEqual(
      expect.arrayContaining(['absenceDays', 'lostManHours']),
    );
    expect(fields.find((f) => f.key === 'insuranceOffice')!.label).toMatch(
      /^19\./,
    );
    expect(() => definition(id('uposh', '29'))).toThrow(/reference-only/);
  });
  it('does not issue an incident record before the event or recorded return to duty', () => {
    const input = validSlip();
    input.issueDate = '2026-09-02';
    input.supportingReference = 'Fictional incident';
    input.rows = [
      {
        eventDate: '2026-09-03',
        eventNature: 'Sample incident',
        returnDate: '2026-09-04',
        absenceDays: 1,
      },
    ];
    const errors = validateRegister(id('arosh', 'X'), input).join(' ');
    expect(errors).toMatch(/eventDate cannot be later/);
    expect(errors).toMatch(/returnDate cannot be later/);
  });
  it('records Ladakh lost man-hours without requiring an unprescribed days-absent field', () => {
    const input = validSlip();
    input.month = 10;
    input.issueDate = '2026-10-31';
    input.supportingReference = 'Fictional incident';
    input.rows = [
      {
        eventDate: '2026-10-02',
        reportDate: '2026-10-03',
        eventNature: 'Sample event',
        returnDate: '2026-10-04',
        lostManHours: 12.5,
      },
    ];
    expect(validateRegister(id('laosh', '18'), input)).toEqual([]);
    input.rows[0].lostManHours = -1;
    expect(validateRegister(id('laosh', '18'), input).length).toBeGreaterThan(
      0,
    );
    input.rows[0].lostManHours = 12.5;
    input.rows[0].absenceDays = 2;
    expect(validateRegister(id('laosh', '18'), input).join(' ')).toMatch(
      /another form/,
    );
    expect(() => definition(id('laosh', '29'))).toThrow(/reference-only/);
  });
  it('preserves Arunachal accident column order and Gujarat incident chronology', () => {
    expect(
      definition(id('arosh', 'X'))
        .layout.fields.slice(0, 2)
        .map((f) => f.key),
    ).toEqual(['eventDate', 'injuredName']);
    const input = validSlip();
    input.supportingReference = 'Fictional incident evidence';
    input.rows = [
      {
        serial: 1,
        reportDate: '2026-09-02',
        noticeTime: '09:30',
        eventDate: '2026-09-02',
        eventTime: '09:00',
        eventPlace: 'Sample location',
        eventCause: 'Sample cause',
        eventNature: 'Sample injury',
        notifier: 'Sample notifier',
        witnesses: 'Two fictional witnesses, occupations and addresses',
        entryDate: '2026-09-02',
      },
    ];
    expect(validateRegister(id('gjosh', '22'), input)).toEqual([]);
    input.rows[0].noticeTime = '08:00';
    expect(validateRegister(id('gjosh', '22'), input)).toContain(
      'Record 1: notice time cannot precede the event on the same date',
    );
    input.rows[0].noticeTime = '25:00';
    input.rows[0].entryDate = '2026-09-01';
    expect(validateRegister(id('gjosh', '22'), input).join(' ')).toMatch(
      /HH:mm/,
    );
    expect(validateRegister(id('gjosh', '22'), input).join(' ')).toMatch(
      /entryDate cannot precede/,
    );
  });
  it('offers only implemented form identities, never same-number substitutes', () => {
    expect(() => definition(id('clra', 'XIX'))).toThrow(/reference-only/);
    expect(() => definition(id('osh', 'V'))).toThrow(/reference-only/);
    expect(definition(id('cw', 'V')).layout.payrollPrefill).toBe(true);
    expect(definition(id('cw', 'IX')).layout.payrollPrefill).toBe(false);
    expect(definition(id('cw', 'I')).layout.payrollPrefill).toBe(false);
  });
  it('preserves OSH-specific numbering while using the same data purposes', () => {
    const employee = definition(id('osh', 'XIII')).layout;
    expect(employee.baseFormNumber).toBe('I');
    expect(employee.fields.find((f) => f.key === 'employee_17')!.label).toMatch(
      /^14\./,
    );
    expect(employee.fields.find((f) => f.key === 'employee_15')!.label).toMatch(
      /^21\./,
    );
    expect(
      definition(id('osh', 'XV')).layout.fields.find(
        (f) => f.key === 'paymentDate',
      )!.label,
    ).toMatch(/^29\./);
    expect(
      definition(id('osh', 'XIV')).layout.fields.some(
        (f) => f.key === 'day1Signature',
      ),
    ).toBe(false);
    expect(validateRegister(id('osh', 'XVI'), validSlip())).toEqual([]);
  });
  it('retains differences in AP and Central printed column numbering', () => {
    const ap = definition(id('apw', 'IV')).layout.fields;
    const central = definition(id('cw', 'IV')).layout.fields;
    expect(ap.find((f) => f.key === 'paymentDate')!.label).toMatch(/^29\./);
    expect(central.find((f) => f.key === 'paymentDate')!.label).toMatch(
      /^28\./,
    );
    expect(ap.findIndex((f) => f.key === 'otherDeductions')).toBeLessThan(
      ap.findIndex((f) => f.key === 'deductions'),
    );
    expect(
      central.findIndex((f) => f.key === 'otherDeductions'),
    ).toBeGreaterThan(central.findIndex((f) => f.key === 'deductions'));
  });
  it('validates component totals without silently filling missing amounts', () => {
    const input = validSlip();
    expect(validateRegister(id('apw', 'V'), input)).toEqual([]);
    input.rows[0].net = '15931';
    expect(validateRegister(id('apw', 'V'), input)).toContain(
      'Record 1: gross does not match its component total',
    );
    delete input.rows[0].pf;
    expect(validateRegister(id('apw', 'V'), input).join(' ')).toContain(
      'PF is required',
    );
  });
  it('rejects cross-form fields, numeric identifiers and empty NIL registers', () => {
    const input = validSlip();
    input.rows[0].bankAccount = 123;
    input.rows[0].accidentDate = '2026-09-01';
    expect(validateRegister(id('apw', 'V'), input).join(' ')).toMatch(
      /another form/,
    );
    expect(validateRegister(id('apw', 'V'), input).join(' ')).toMatch(
      /must be text/,
    );
    input.rows = [];
    expect(validateRegister(id('apw', 'V'), input).join(' ')).toMatch(/NIL/);
  });
  it('rejects whitespace required values and impossible dates', () => {
    const input = validSlip();
    input.rows[0].name = '   ';
    input.issueDate = '2026-02-30';
    const errors = validateRegister(id('apw', 'V'), input).join(' ');
    expect(errors).toMatch(/Name of employee is required/);
    expect(errors).toMatch(/Issue date/);
  });
  it('rejects a wage period different from the selected month', () => {
    const input = validSlip();
    input.rows[0].wagePeriod = '2026-08-01 to 2026-08-31';
    expect(validateRegister(id('apw', 'V'), input).join(' ')).toMatch(
      /wage period must match/,
    );
  });
  it('keeps Act identities recoverable from saved record types', () => {
    expect(registerIdentity(legalRegisterType(id('apw', 'V')))).toMatchObject({
      actCode: 'WAGES_2019',
      jurisdiction: 'AP',
      formNumber: 'V',
    });
    expect(legalRegisterType(id('cw', 'V'))).not.toBe(
      legalRegisterType(id('apw', 'V')),
    );
    expect(registerIdentity('WAGE_REGISTER')).toBeNull();
  });
  it('does not reconstruct daily attendance from totals', () => {
    const input = validSlip();
    input.rows = [
      {
        serial: 1,
        employeeCode: 'E1',
        name: 'Employee',
        designation: 'Guard',
        shift: 'General',
        department: 'Gate',
        daysWorked: 30,
        otHours: 0,
      },
    ];
    const errors = validateRegister(id('apw', 'IX'), input);
    expect(errors.join(' ')).toMatch(/day 1 needs attendance/);
    input.rows[0].day31In = '09:00';
    expect(validateRegister(id('apw', 'IX'), input).join(' ')).toMatch(
      /day 31 does not exist/,
    );
  });
  it('renders text identifiers intact and keeps formulas inert with full legal provenance', async () => {
    const input = validSlip();
    input.rows[0].name = '=HYPERLINK("https://example.invalid")';
    const buffer = await registerWorkbook(id('apw', 'V'), input, {
      establishment: 'Sample Branch',
    });
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(buffer as any);
    const cells: string[] = [];
    book
      .getWorksheet('Form V')!
      .eachRow((r) => r.eachCell((c) => cells.push(c.text)));
    expect(cells).toContain('00012345678901234567890');
    expect(cells).toContain(input.rows[0].name);
    expect(book.getWorksheet('Form V')!.getCell('B7').type).not.toBe(
      ExcelJS.ValueType.Formula,
    );
    const provenance: string[] = [];
    book
      .getWorksheet('Identity and review')!
      .eachRow((r) => provenance.push(r.getCell(2).text));
    expect(provenance).toContain(id('apw', 'V'));
    expect(provenance).toContain('Rule 43');
    expect(book.getWorksheet('Form V')!.pageSetup.fitToHeight).toBe(0);
  });
});

describe('Register preparation branch and Act eligibility', () => {
  const branchId = '11111111-1111-4111-8111-111111111111';
  let run: any,
    branch: any,
    decision: any,
    ds: any,
    access: any,
    builder: RegisterBuilderService,
    employeeRepo: any;
  beforeEach(() => {
    branch = {
      id: branchId,
      clientId: 'CLIENT1',
      stateCode: 'AP',
      branchName: 'Sample',
      address: 'Sample address',
    };
    run = {
      id: 'RUN1',
      clientId: 'CLIENT1',
      branchId,
      periodYear: 2026,
      periodMonth: 9,
      status: 'APPROVED',
      approvedAt: new Date(),
    };
    decision = {
      applicable: true,
      government: 'STATE',
      factState: 'AP',
      computedAt: '2026-09-02',
      factsUpdatedAt: '2026-09-01',
    };
    employeeRepo = {
      find: jest.fn().mockResolvedValue([
        {
          employeeCode: 'E1',
          employeeName: 'Sample',
          daysPresent: 30,
          otHours: 0,
          grossEarnings: '18000',
          totalDeductions: '2070',
          netPay: '15930',
          pfEmployee: '1800.00',
          esiEmployee: '120.00',
        },
      ]),
    };
    ds = {
      getRepository: jest.fn((entity: any) =>
        entity === BranchEntity
          ? { findOneBy: async () => branch }
          : entity === PayrollRunEntity
            ? { findOneBy: async () => run }
            : employeeRepo,
      ),
      query: jest.fn(async () => [decision]),
    };
    access = {
      assertBranchAllowed: jest.fn(),
      assertClientAllowed: jest.fn(),
      assertCcoBranchAllowed: jest.fn(),
    };
    builder = new RegisterBuilderService(ds, access);
  });
  it('keeps annual ledgers separate from monthly sources and rule-transition years', async () => {
    branch.stateCode = decision.factState = 'LA';
    await expect(
      builder.context(id('laosh', '19'), branchId, 2027, 9, {} as any),
    ).rejects.toThrow(/year-end/);
    await expect(
      builder.context(id('laosh', '19'), branchId, 2026, 12, {} as any),
    ).rejects.toThrow(/full selected year/);
    await expect(
      builder.prefill(id('laosh', '19'), branchId, 'RUN1', 2027, 12, {} as any),
    ).rejects.toThrow(/full-year HR/);
    expect(employeeRepo.find).not.toHaveBeenCalled();
  });
  it('does not backdate Ladakh preparation to the notification signature date', async () => {
    branch.stateCode = decision.factState = 'LA';
    await expect(
      builder.context(id('laosh', '18'), branchId, 2026, 9, {} as any),
    ).rejects.toThrow(/full selected month/);
    await expect(
      builder.context(id('laosh', '18'), branchId, 2026, 10, {} as any),
    ).resolves.toBeDefined();
  });
  it('restricts Gujarat accident records to reviewed factory or construction facts', async () => {
    branch.stateCode = decision.factState = 'GJ';
    decision.establishmentType = 'ESTABLISHMENT';
    decision.isBocwProject = false;
    await expect(
      builder.context(id('gjosh', '22'), branchId, 2026, 9, {} as any),
    ).rejects.toThrow(/factories or building/);
    for (const type of ['FACTORY', 'BOTH']) {
      decision.establishmentType = type;
      const context = await builder.context(
        id('gjosh', '22'),
        branchId,
        2026,
        9,
        {} as any,
      );
      expect(context.applicabilityEvidence[0].establishmentType).toBe(type);
    }
    decision.establishmentType = 'ESTABLISHMENT';
    decision.isBocwProject = true;
    await expect(
      builder.context(id('gjosh', '22'), branchId, 2026, 9, {} as any),
    ).resolves.toBeDefined();
    decision.isBocwProject = false;
    await expect(
      builder.context(id('gjosh', '13'), branchId, 2026, 9, {} as any),
    ).resolves.toBeDefined();
  });
  it.each([
    ['arosh', 'VIII', 'AR'],
    ['gjosh', '13', 'GJ'],
  ])(
    'does not fill composite designation/department with partial payroll data for %s',
    async (source, form, state) => {
      branch.stateCode = decision.factState = state;
      const result = await builder.prefill(
        id(source, form),
        branchId,
        'RUN1',
        2026,
        9,
        {} as any,
      );
      expect(result.rows[0].name).toBe('Sample');
      expect(result.rows[0]).not.toHaveProperty('designation');
    },
  );
  it('restricts a client-wide payroll run to employees of the selected branch', async () => {
    run.branchId = null;
    await builder.prefill(id('apw', 'V'), branchId, run.id, 2026, 9, {} as any);
    expect(employeeRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { runId: run.id, clientId: branch.clientId, branchId },
      }),
    );
    run.branchId = '44444444-4444-4444-8444-444444444444';
    await expect(
      builder.prefill(id('apw', 'V'), branchId, run.id, 2026, 9, {} as any),
    ).rejects.toThrow(/does not belong/);
  });
  it('fills approved component deductions for historical runs without employee-row copies', async () => {
    employeeRepo.find.mockResolvedValueOnce([
      {
        id: 'EMP1',
        employeeCode: 'E1',
        employeeName: 'Sample',
        daysPresent: 30,
        otHours: 0,
        grossEarnings: '18000',
        totalDeductions: '2070',
        netPay: '15930',
        pfEmployee: null,
        esiEmployee: null,
      },
    ]);
    ds.query.mockResolvedValueOnce([decision]).mockResolvedValueOnce([
      { employeeId: 'EMP1', code: 'PF_EMP', amount: '1800.00' },
      { employeeId: 'EMP1', code: 'ESI_EMP', amount: '120.00' },
    ]);
    const result = await builder.prefill(
      id('apw', 'V'),
      branchId,
      run.id,
      2026,
      9,
      {} as any,
    );
    expect(result.rows[0]).toMatchObject({ pf: '1800.00', esi: '120.00' });
    expect(ds.query).toHaveBeenLastCalledWith(
      expect.stringContaining('re.branch_id=$3'),
      [run.id, run.clientId, branchId],
    );
  });
  it.each(['24', '0'])(
    'uses stored worked days %s instead of payable days',
    async (worked) => {
      employeeRepo.find.mockResolvedValueOnce([
        {
          id: 'EMP1',
          employeeCode: 'E1',
          employeeName: 'Sample',
          daysPresent: 30,
          otHours: 0,
          grossEarnings: '1000',
          netPay: '1000',
        },
      ]);
      ds.query
        .mockResolvedValueOnce([decision])
        .mockResolvedValueOnce([
          { employeeId: 'EMP1', code: 'WORKED_DAYS', amount: worked },
        ]);
      const result = await builder.prefill(
        id('apw', 'V'),
        branchId,
        run.id,
        2026,
        9,
        {} as any,
      );
      expect(result.rows[0].daysWorked).toBe(worked);
    },
  );
  it('does not substitute payable days when worked-day evidence is absent', async () => {
    const result = await builder.prefill(
      id('apw', 'V'),
      branchId,
      run.id,
      2026,
      9,
      {} as any,
    );
    expect(result.rows[0]).not.toHaveProperty('daysWorked');
  });
  it('requires confirmed Act applicability and the appropriate government', async () => {
    decision.applicable = false;
    await expect(
      builder.context(id('apw', 'V'), branchId, 2026, 9, {} as any),
    ).rejects.toThrow(/applicability/);
    decision.applicable = true;
    decision.government = 'CENTRAL';
    await expect(
      builder.context(id('apw', 'V'), branchId, 2026, 9, {} as any),
    ).rejects.toThrow(/appropriate government/);
  });
  it('checks the selected OSH Act rather than borrowing wage applicability', async () => {
    decision.government = 'CENTRAL';
    await builder.context(id('osh', 'XVI'), branchId, 2026, 9, {} as any);
    expect(ds.query).toHaveBeenCalledWith(
      expect.stringContaining('cm.code=$2'),
      [branchId, 'OSH_2020'],
    );
  });
  it('rejects state mismatches, partial effective months and stale facts', async () => {
    branch.stateCode = 'TS';
    await expect(
      builder.context(id('apw', 'V'), branchId, 2026, 9, {} as any),
    ).rejects.toThrow(/different state/);
    branch.stateCode = 'AP';
    await expect(
      builder.context(id('apw', 'V'), branchId, 2026, 6, {} as any),
    ).rejects.toThrow(/full selected month/);
    decision.factsUpdatedAt = '2026-09-03';
    await expect(
      builder.context(id('apw', 'V'), branchId, 2026, 9, {} as any),
    ).rejects.toThrow(/facts changed/);
  });
  it('rejects another client, branch, period and unapproved payroll before reading employees', async () => {
    for (const change of [
      { clientId: 'OTHER' },
      { branchId: 'OTHER' },
      { periodMonth: 8 },
      { status: 'DRAFT' },
    ]) {
      const original = { ...run };
      Object.assign(run, change);
      await expect(
        builder.prefill(id('apw', 'V'), branchId, 'RUN1', 2026, 9, {} as any),
      ).rejects.toThrow();
      run = original;
    }
    expect(employeeRepo.find).not.toHaveBeenCalled();
  });
  it('filters company-wide payroll to the requested branch and invokes scope checks', async () => {
    run.branchId = null;
    const result = await builder.prefill(
      id('apw', 'V'),
      branchId,
      'RUN1',
      2026,
      9,
      {} as any,
    );
    expect(result.rows).toHaveLength(1);
    expect(employeeRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { runId: 'RUN1', clientId: 'CLIENT1', branchId },
      }),
    );
    expect(access.assertBranchAllowed).toHaveBeenCalled();
    expect(access.assertCcoBranchAllowed).toHaveBeenCalled();
    expect(result.rows[0].basicRate).toBeUndefined();
    expect(result.rows[0]).toMatchObject({ pf: '1800.00', esi: '120.00' });
  });
  it('preserves zero statutory deductions and leaves unknown amounts for review', async () => {
    employeeRepo.find.mockResolvedValueOnce([
      {
        employeeCode: 'E1',
        employeeName: 'Sample',
        daysPresent: 30,
        otHours: 0,
        grossEarnings: '18000',
        totalDeductions: '0',
        netPay: '18000',
        pfEmployee: '0.00',
        esiEmployee: null,
      },
    ]);
    const result = await builder.prefill(
      id('apw', 'V'),
      branchId,
      run.id,
      2026,
      9,
      {} as any,
    );
    expect(result.rows[0].pf).toBe('0.00');
    expect(result.rows[0]).not.toHaveProperty('esi');
  });
  it('routes master and muster forms to operational records, not payroll totals', async () => {
    ds.query.mockResolvedValueOnce([decision]).mockResolvedValueOnce([]);
    await expect(
      builder.prefill(id('apw', 'I'), branchId, 'RUN1', 2026, 9, {} as any),
    ).rejects.toThrow(/approved employee records/);
    ds.query.mockResolvedValueOnce([decision]).mockResolvedValueOnce([]);
    await expect(
      builder.prefill(id('apw', 'IX'), branchId, 'RUN1', 2026, 9, {} as any),
    ).rejects.toThrow(/approved daily attendance/);
    expect(employeeRepo.find).not.toHaveBeenCalled();
  });
  it.each(['ENOENT', 'ENOTDIR'])(
    'repairs missing register evidence (%s) on the same record and requires approval again',
    async (code) => {
      const existing = {
        id: 'record-1',
        filePath: '/missing.xlsx',
        createdAt: new Date('2026-09-01T00:00:00Z'),
        generatedAt: new Date('2026-09-01T00:00:00Z'),
        approvalStatus: 'APPROVED',
      };
      const repo = {
        findOneBy: jest.fn(async () => existing),
        create: jest.fn((row) => row),
        save: jest.fn(async (row) => row),
      };
      const manager = {
        query: jest.fn(async () => []),
        getRepository: () => repo,
      };
      ds.transaction = async (fn: any) => fn(manager);
      jest
        .mocked(fs.readFile)
        .mockRejectedValueOnce(Object.assign(new Error('Missing'), { code }));
      const before = Date.now();
      const result = await builder.generate(id('apw', 'V'), validSlip(), {
        id: 'preparer',
      } as any);
      expect(result.recordId).toBe(existing.id);
      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: existing.id,
          approvalStatus: 'PENDING',
          approvedAt: null,
          approvedByUserId: null,
        }),
      );
      const replacement = repo.save.mock.calls[0][0];
      expect(replacement.filePath).not.toBe(existing.filePath);
      expect(replacement.generatedAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(replacement.generatedAt.getTime()).toBeLessThanOrEqual(Date.now());
      expect(replacement).not.toHaveProperty('createdAt');
      expect(existing.createdAt.toISOString()).toBe('2026-09-01T00:00:00.000Z');
      expect(manager.query).not.toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO register_preparation_scopes'),
        expect.anything(),
      );
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(result.buffer as any);
      expect(workbook.worksheets.length).toBeGreaterThan(0);
    },
  );
  it('does not overwrite inaccessible evidence on a permission error', async () => {
    const repo = {
      findOneBy: jest.fn(async () => ({
        id: 'existing',
        filePath: '/denied.xlsx',
      })),
      save: jest.fn(),
    };
    ds.transaction = async (fn: any) =>
      fn({ query: jest.fn(), getRepository: () => repo });
    const error = Object.assign(new Error('Denied'), { code: 'EACCES' });
    jest.mocked(fs.readFile).mockRejectedValueOnce(error);
    await expect(
      builder.generate(id('apw', 'V'), validSlip(), { id: 'preparer' } as any),
    ).rejects.toBe(error);
    expect(repo.save).not.toHaveBeenCalled();
  });
  it('saves new content for approval and reuses identical approved evidence without overwriting it', async () => {
    const records: any[] = [];
    const repo = {
      findOneBy: jest.fn(async (q) =>
        records.find((r) => r.fileName === q.fileName),
      ),
      create: jest.fn((r) => r),
      save: jest.fn(async (r) => {
        const saved = { ...r, id: 'record-' + records.length };
        records.push(saved);
        return saved;
      }),
    };
    const manager = {
      query: jest.fn(async () => []),
      getRepository: () => repo,
    };
    ds.transaction = async (fn: any) => fn(manager);
    jest.mocked(fs.writeFile).mockClear();
    const first = await builder.generate(id('apw', 'V'), validSlip(), {
      id: 'preparer',
    } as any);
    expect(records[0]).toMatchObject({
      approvalStatus: 'PENDING',
      branchId,
      registerType: legalRegisterType(id('apw', 'V')),
    });
    expect(records[0].generatedAt).toBeInstanceOf(Date);
    const generatedAt = records[0].generatedAt;
    records[0].approvalStatus = 'APPROVED';
    const sameNumbers = validSlip();
    sameNumbers.rows[0].gross = 18000;
    const second = await builder.generate(id('apw', 'V'), sameNumbers, {
      id: 'preparer',
    } as any);
    expect(second.recordId).toBe(first.recordId);
    expect(second.buffer.toString()).toBe('existing approved evidence');
    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(records[0].generatedAt).toBe(generatedAt);
    expect(fs.writeFile).toHaveBeenCalledTimes(1);
    const revised = validSlip();
    revised.rows[0].designation = 'Supervisor';
    await builder.generate(id('apw', 'V'), revised, { id: 'preparer' } as any);
    expect(records).toHaveLength(2);
    expect(records[0].approvalStatus).toBe('APPROVED');
    expect(records[1].approvalStatus).toBe('PENDING');
    expect(records[1].filePath).not.toBe(records[0].filePath);
    branch.address = 'Corrected registered address';
    await builder.generate(id('apw', 'V'), revised, { id: 'preparer' } as any);
    expect(records).toHaveLength(3);
    expect(records[2].fileName).not.toBe(records[1].fileName);
    expect(records[0].approvalStatus).toBe('APPROVED');
    expect(manager.query).toHaveBeenCalledWith(
      expect.stringContaining('pg_advisory_xact_lock'),
      expect.any(Array),
    );
  });
});

describe('Purpose-specific register validation', () => {
  it('requires accident evidence and consistent incident dates', () => {
    const data = validSlip();
    data.rows = [
      { eventDate: '2026-09-10', eventNature: 'Sample dangerous occurrence' },
    ];
    const form = id('osh', 'XIX');
    expect(validateRegister(form, data).join(' ')).toMatch(
      /evidence reference/,
    );
    data.supportingReference = 'Fictional incident report 1';
    expect(validateRegister(form, data)).toEqual([]);
    data.rows[0].returnDate = '2026-09-09';
    expect(validateRegister(form, data).join(' ')).toMatch(/cannot precede/);
    data.rows[0].eventDate = '2026-08-10';
    expect(validateRegister(form, data).join(' ')).toMatch(/selected month/);
  });
  it('keeps worker-register serial distinct from the employee identifier in leave forms', () => {
    const data = validSlip();
    const form = id('osh', 'XX');
    const row: any = {};
    for (const f of definition(form).layout.fields) {
      if (f.required)
        row[f.key] =
          f.type === 'date'
            ? '2026-09-01'
            : f.type === 'number' || f.type === 'money'
              ? 0
              : 'Sample';
    }
    row.part = 'ADULT';
    row.serial = 1;
    data.rows = [row];
    expect(validateRegister(form, data)).toEqual([]);
    delete row.workerRegisterSerial;
    expect(validateRegister(form, data).join(' ')).toMatch(/workers register/);
    row.part = 'UNKNOWN';
    expect(validateRegister(form, data).join(' ')).toMatch(
      /ADULT or ADOLESCENT/,
    );
  });
});

describe('Bihar, Ladakh and Uttar Pradesh prescribed schedules', () => {
  it('distinguishes the Uttar Pradesh wage slip from same-number muster rolls', () => {
    expect(definition(id('upw', 'IX')).layout.baseFormNumber).toBe('V');
    for (const source of ['brw', 'ldw']) {
      expect(definition(id(source, 'IX')).layout.baseFormNumber).toBe('IX');
      expect(
        definition(id(source, 'IX')).layout.fields.some(
          (f) => f.key === 'day31Signature',
        ),
      ).toBe(true);
    }
    expect(validateRegister(id('upw', 'IX'), validSlip())).toEqual([]);
  });
  it('preserves the Uttar Pradesh employee continuation and wage column numbering', () => {
    const fields = definition(id('upw', 'II')).layout.fields;
    expect(fields).toHaveLength(37);
    expect(fields.find((f) => f.key === 'employee_7')!.label).toMatch(/^31\./);
    expect(fields.find((f) => f.key === 'employee_22')!.label).toMatch(/^37\./);
    const wages = definition(id('upw', 'I')).layout.fields;
    expect(wages).toHaveLength(33);
    expect(wages[0].key).toBe('employeeCode');
    expect(wages.find((f) => f.key === 'paymentDate')!.label).toMatch(/^28\./);
  });
  it.each(['brw', 'ldw'])(
    'validates %s deductions without an invented Advances column',
    (source) => {
      const fields = definition(id(source, 'IV')).layout.fields;
      expect(fields).toHaveLength(33);
      expect(fields.some((f) => f.key === 'advances')).toBe(false);
      expect(fields.find((f) => f.key === 'otherDeductions')!.label).toMatch(
        /^23\./,
      );
      const input = validSlip();
      input.rows = [
        Object.fromEntries(
          fields.map((f) => [
            f.key,
            f.type === 'money' || f.type === 'number'
              ? 0
              : f.type === 'date'
                ? '2026-09-30'
                : 'Sample',
          ]),
        ),
      ];
      Object.assign(input.rows[0], {
        serial: 1,
        frequency: 'Monthly',
        wagePeriod: '2026-09-01 to 2026-09-30',
        basic: 18000,
        gross: 18000,
        pf: 1800,
        esi: 120,
        otherDeductions: 150,
        deductions: 2070,
        net: 15930,
      });
      expect(validateRegister(id(source, 'IV'), input)).toEqual([]);
      input.rows[0].otherDeductions = 149;
      expect(validateRegister(id(source, 'IV'), input).join(' ')).toMatch(
        /deductions does not match/,
      );
    },
  );
  it('uses publication commencement rather than earlier notification dates', () => {
    expect(definition(id('brw', 'I')).form.effectiveFrom).toBe('2026-07-01');
    expect(definition(id('ldw', 'I')).form.effectiveFrom).toBe('2026-08-03');
    expect(definition(id('upw', 'II')).form.effectiveFrom).toBe('2026-08-12');
  });
});

describe('Sikkim and Arunachal Pradesh source-specific implementation', () => {
  it('uses the complete alternate Arunachal notification for all three schedules', () => {
    expect(definition(id('arw', 'I')).layout.fields).toHaveLength(19);
    expect(validateRegister(id('arw', 'V'), validSlip())).toEqual([]);
    expect(definition(id('arw', 'IV')).layout.fields).toHaveLength(30);
  });
  it('preserves Sikkim wage columns without inventing PF or gross wage columns', () => {
    const fields = definition(id('skw', 'I')).layout.fields;
    expect(fields).toHaveLength(19);
    expect(fields.some((f) => f.key === 'gross' || f.key === 'pf')).toBe(false);
    expect(fields[18].label).toBe('19. Attendance signature');
    expect(definition(id('skw', 'IV')).layout.fields).toHaveLength(30);
    expect(validateRegister(id('skw', 'V'), validSlip())).toEqual([]);
  });
});

describe('Social Security women employees register', () => {
  const sample = (): RegisterInput => ({
    ...validSlip(),
    supportingReference: 'HR register and bank evidence',
    rows: [
      {
        establishmentName: 'Example branch',
        name: 'Example woman; Parent name',
        appointmentDate: '2026-01-01',
        natureOfWork: 'Accounts',
        employmentMonth: '2026-09',
        employedDays: 30,
        laidOffDays: 0,
        notEmployedDays: 0,
        employmentRemarks: 'Employed throughout month',
      },
    ],
  });
  it('allows women employees without inventing a maternity event', () => {
    expect(definition(id('ss', 'XXII')).layout.baseFormNumber).toBe(
      'MATERNITY',
    );
    expect(validateRegister(id('ss', 'XXII'), sample())).toEqual([]);
  });
  it.each([
    ['apss', 'XX', '2026-07-07'],
    ['brss', 'XXI', '2026-07-01'],
  ])(
    'preserves %s state schedule and validates its HR evidence',
    (source, formNumber, effectiveFrom) => {
      const formId = id(source, formNumber);
      const def = definition(formId);
      expect(def.form.effectiveFrom).toBe(effectiveFrom);
      expect(def.form.actCode).toBe('SOCIAL_SECURITY_2020');
      expect(def.layout.payrollPrefill).toBe(false);
      expect(
        def.layout.fields.some((f) =>
          ['esiNumber', 'pfNumber'].includes(f.key),
        ),
      ).toBe(false);
      expect(
        def.layout.fields.find((f) => f.key === 'natureOfWork')?.label,
      ).toBe('4. Nature of work');
      expect(
        def.layout.fields.find((f) => f.key === 'employmentMonth')?.label,
      ).toBe('5(a). Employment month (YYYY-MM)');
      expect(def.layout.fields.at(-1)?.label).toBe(
        '21. Reserved for Inspector-cum-Facilitator',
      );
      expect(validateRegister(formId, sample())).toEqual([]);
      const input = sample();
      input.rows[0].advanceAmount = 1000;
      input.rows[0].inspectorRemarks = 'Approved';
      expect(validateRegister(formId, input).join(' ')).toMatch(
        /advance payment date/,
      );
      expect(validateRegister(formId, input).join(' ')).toMatch(/left blank/);
    },
  );
  it('keeps UP serial identity and excludes unprescribed inspector fields', () => {
    const formId = id('upss', 'XXXVI');
    const def = definition(formId);
    expect(def.form.ruleReference).toBe('Rule 88(3)');
    expect(def.layout.fields[0].label).toBe('Name of establishment');
    expect(def.layout.fields[1].key).toBe('serial');
    expect(
      def.layout.fields.some((f) =>
        ['inspectorRemarks', 'esiNumber', 'pfNumber'].includes(f.key),
      ),
    ).toBe(false);
    const input = sample();
    input.rows[0].serial = 1;
    expect(validateRegister(formId, input)).toEqual([]);
    input.rows.push({ ...input.rows[0], name: 'Another employee' });
    expect(validateRegister(formId, input).join(' ')).toMatch(
      /duplicate register serial/,
    );
    input.rows[1].serial = 0.5;
    expect(validateRegister(formId, input).join(' ')).toMatch(
      /positive whole number/,
    );
  });
  it('requires evidence, consistent month totals and paired payment details', () => {
    const input = sample();
    input.supportingReference = '';
    Object.assign(input.rows[0], { employedDays: 31, advanceAmount: 1000 });
    const errors = validateRegister(id('ss', 'XXII'), input).join(' ');
    expect(errors).toMatch(/evidence reference/);
    expect(errors).toMatch(/without overlap/);
    expect(errors).toMatch(/advance payment date/);
  });
  it.each([
    ['ss', 'XXII'],
    ['apss', 'XX'],
    ['brss', 'XXI'],
  ])(
    'rejects future recorded events and paid benefits in %s',
    (source, formNumber) => {
      const input = sample();
      input.issueDate = '2026-09-30';
      input.rows[0].birthDate = '2026-10-01';
      input.rows[0].advanceDate = '2026-10-02';
      input.rows[0].advanceAmount = 500;
      const errors = validateRegister(id(source, formNumber), input);
      expect(
        errors.filter((e) => e.includes('later than the register issue date')),
      ).toHaveLength(2);
    },
  );
  it('rejects employment totals outside appointment and discharge dates', () => {
    const input = sample();
    input.rows[0].dischargeDate = '2026-09-10';
    expect(validateRegister(id('ss', 'XXII'), input).join(' ')).toMatch(
      /appointment\/discharge period/,
    );
  });
  it('reserves inspector remarks and requires the illness leave period', () => {
    const input = sample();
    Object.assign(input.rows[0], {
      inspectorRemarks: 'Approved',
      section65IllnessAmount: 1000,
      section65IllnessDate: '2026-09-10',
    });
    const errors = validateRegister(id('ss', 'XXII'), input).join(' ');
    expect(errors).toMatch(/left blank/);
    expect(errors).toMatch(/leave period is required/);
  });
});

describe('Andhra Pradesh final OSH schedules', () => {
  it('keeps PPF separate and does not add Central attendance signatures or leave carry-forward', () => {
    const employee = definition(id('aposh', 'VIII'));
    expect(employee.form.effectiveFrom).toBe('2026-08-07');
    expect(employee.layout.fields).toHaveLength(37);
    expect(employee.layout.fields[16]).toMatchObject({
      key: 'ppfNumber',
      label: '17. PPF No.',
    });
    expect(employee.layout.fields[21]).toMatchObject({
      key: 'employee_15',
      label: '22. Scale of Pay',
    });
    expect(
      definition(id('aposh', 'VIII(A)')).layout.fields.some((f) =>
        /^day\d+Signature$/.test(f.key),
      ),
    ).toBe(false);
    expect(
      definition(id('aposh', 'X')).layout.fields.some(
        (f) => f.key === 'carryForward',
      ),
    ).toBe(false);
    expect(definition(id('aposh', 'XI')).layout.fields).toHaveLength(6);
    expect(() => definition(id('aposh', 'XIII'))).toThrow();
  });
  it('validates state wage rates, deductions and evidence without a nonexistent advances field', () => {
    const fields = definition(id('aposh', 'IX')).layout.fields;
    const input = validSlip();
    input.rows = [
      Object.fromEntries(
        fields.map((f) => [
          f.key,
          ['number', 'money'].includes(f.type)
            ? 0
            : f.type === 'date'
              ? '2026-09-30'
              : 'Sample',
        ]),
      ),
    ];
    Object.assign(input.rows[0], {
      frequency: 'Monthly',
      wagePeriod: '2026-09-01 to 2026-09-30',
      basicRate: 16000,
      allowanceRate: 2000,
      totalRate: 18000,
      basic: 16000,
      allowances: 2000,
      gross: 18000,
      pf: 1800,
      fineRecovery: 100,
      deductions: 1900,
      net: 16100,
    });
    expect(validateRegister(id('aposh', 'IX'), input).join(' ')).toMatch(
      /deduction evidence/,
    );
    input.supportingReference = 'Authorised deduction order and wage evidence';
    expect(validateRegister(id('aposh', 'IX'), input)).toEqual([]);
    input.rows[0].totalRate = 17000;
    input.rows[0].deductions = 1800;
    const errors = validateRegister(id('aposh', 'IX'), input).join(' ');
    expect(errors).toMatch(/totalRate does not match/);
    expect(errors).toMatch(/deductions does not match/);
  });
});

describe('Bihar OSH source identity and reuse', () => {
  it('maps six verified schedules and reserves the annual return identity', () => {
    expect(definition(id('brosh', 'VIII')).layout.fields).toHaveLength(37);
    expect(definition(id('brosh', 'VIII(A)')).layout.baseFormNumber).toBe('IX');
    expect(
      definition(id('brosh', 'VIII(B)')).layout.fields.map((f) => f.key),
    ).toEqual(definition(id('aposh', 'IX')).layout.fields.map((f) => f.key));
    expect(definition(id('brosh', 'X')).layout.baseFormNumber).toBe('EVENT');
    expect(definition(id('brosh', 'XI')).layout.baseFormNumber).toBe('LEAVE');
    expect(definition(id('brosh', 'XI')).leaveCalculationAvailable).toBe(false);
    expect(definition(id('osh', 'XX')).leaveCalculationAvailable).toBe(true);
    expect(definition(id('brosh', 'VIII(B)')).reuseRule).toEqual({
      sourceId: 'brw',
      sourceNumber: 'IV',
      basis: 'Bihar OSH Rules 2026, Rule 27(2)',
    });
    expect(definition(id('aposh', 'IX')).reuseRule).toBeNull();
    const input = validSlip();
    delete input.rows[0].signature;
    expect(validateRegister(id('brosh', 'VIII(C)'), input)).toEqual([]);
  });
});

describe('Rajasthan numeric OSH register identities', () => {
  it('retains district particulars and uses the verified Rajasthan Wages counterparts', () => {
    expect(definition(id('rjosh', '16')).layout.fields[0].key).toBe(
      'establishmentDistrict',
    );
    expect(definition(id('rjosh', '17')).reuseRule?.sourceNumber).toBe('V');
    expect(definition(id('rjosh', '18')).reuseRule?.sourceNumber).toBe('I');
    expect(definition(id('rjosh', '19')).leaveCalculationAvailable).toBe(false);
    expect(definition(id('rjosh', '24')).layout.fields).toHaveLength(6);
    const input = validSlip();
    delete input.rows[0].signature;
    expect(validateRegister(id('rjosh', '20'), input)).toEqual([]);
  });
});
