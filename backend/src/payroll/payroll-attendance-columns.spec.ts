import * as ExcelJS from 'exceljs';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { PayrollProcessingService } from './payroll-processing.service';

/**
 * Characterisation tests for the attendance importer.
 *
 * This path had no tests at all, and it decides LOP — which decides pay. It is
 * also the second of two column parsers in this file, each with its own
 * convention for the header map; F10 was that arithmetic going wrong in the
 * other one. These pin the current behaviour so the two can be brought onto a
 * shared reader without guessing at what they did before.
 */
describe('payroll attendance upload — column handling', () => {
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'payroll-att-'));
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function writeSheet(
    header: string[],
    rows: Array<Array<string | number>>,
  ): Promise<string> {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Attendance');
    ws.addRow(header);
    for (const r of rows) ws.addRow(r);
    const path = join(dir, `att-${Date.now()}-${Math.random()}.xlsx`);
    await wb.xlsx.writeFile(path);
    return path;
  }

  function makeService(category = 'REGULAR', wageBasisDays = 'FIXED_26') {
    const saved: any[] = [];
    const upserts: Array<{ code: string; amount: number }> = [];

    const runEmp = {
      id: 're-1',
      employeeCode: 'E001',
      employeeName: 'Example',
      branchId: 'b1',
    };

    // Bound by name rather than constructor position — see the note in
    // payroll-breakup-columns.spec.ts.
    const svc = new (PayrollProcessingService as any)();
    svc.runRepo = {
      findOne: async () => ({
        id: 'run-1',
        clientId: 'c1',
        branchId: 'b1',
        periodMonth: 4,
        periodYear: 2026,
        status: 'DRAFT',
        payrollCategory: category,
      }),
    };
    svc.runEmpRepo = {
      existsBy: async () => (await svc.runEmpRepo.find()).length > 0,
      find: async () => [runEmp],
      create: (v: any) => v,
      save: async (v: any) => {
        saved.push({ ...v });
        return v;
      },
    };
    // Attendance writes component values straight through the query builder.
    svc.compValRepo = {
      delete: jest.fn(),
      createQueryBuilder: () => ({
        insert: () => ({
          values: (v: any) => {
            upserts.push({ code: v.componentCode, amount: Number(v.amount) });
            return { orUpdate: () => ({ execute: async () => undefined }) };
          },
        }),
      }),
    };
    svc.empRepo = { find: async () => [] };
    const manager = {
      findOne: jest.fn(() => svc.runRepo.findOne()),
      getRepository: (entity: { name: string }) => {
        switch (entity.name) {
          case 'PayrollRunEmployeeEntity':
            return svc.runEmpRepo;
          case 'PayrollRunComponentValueEntity':
            return svc.compValRepo;
          case 'EmployeeEntity':
            return svc.empRepo;
          case 'PayrollClientSetupEntity':
            return { findOne: async () => ({ wageBasisDays }) };
          default:
            throw new Error(entity.name);
        }
      },
    };
    svc.ds = { transaction: jest.fn((write) => write(manager)) };
    return { svc, saved, upserts, runEmp, manager };
  }

  const valueOf = (
    upserts: Array<{ code: string; amount: number }>,
    code: string,
  ) => upserts.find((u) => u.code === code)?.amount;

  it('checks the locked run again after the draft file has been read', async () => {
    const { svc, manager, saved } = makeService();
    const path = await writeSheet(
      ['Employee Code', 'Working Days'],
      [['E001', 22]],
    );
    manager.findOne.mockResolvedValueOnce({ status: 'APPROVED' });
    await expect(
      svc.uploadAttendance('run-1', { path }, { draftOnly: true }),
    ).rejects.toThrow(/locked/);
    expect(manager.findOne).toHaveBeenCalledWith(expect.anything(), {
      where: { id: 'run-1' },
      lock: { mode: 'pessimistic_write' },
    });
    expect(saved).toEqual([]);
  });

  it('uses one transaction for all attendance rows and propagates late leave failures', async () => {
    const { svc, runEmp, manager } = makeService();
    const path = await writeSheet(
      ['Employee Code', 'Working Days'],
      [
        ['E002', 18],
        ['E001', 22],
      ],
    );
    const employees = ['E001', 'E002'].map((code) => ({
      ...runEmp,
      id: 'run-' + code,
      employeeCode: code,
      employeeId: code,
    }));
    const scopedEmployees = { ...svc.runEmpRepo, find: async () => employees };
    const scopedComponents = svc.compValRepo;
    svc.runEmpRepo = {};
    svc.compValRepo = {};
    manager.getRepository = (entity: { name: string }) =>
      entity.name === 'PayrollRunEmployeeEntity'
        ? scopedEmployees
        : scopedComponents;
    svc.syncEmployeePaidLeave = jest.fn(async (em, employeeId) => {
      expect(em).toBe(manager);
      if (employeeId === 'E002') throw new Error('conflicting leave');
    });
    await expect(svc.uploadAttendance('run-1', { path })).rejects.toThrow(
      'conflicting leave',
    );
    expect(svc.ds.transaction).toHaveBeenCalledTimes(1);
    expect(svc.syncEmployeePaidLeave).toHaveBeenCalledTimes(2);
    expect(scopedComponents.delete).toHaveBeenCalledWith({
      runId: 'run-1',
      runEmployeeId: 'run-E001',
      componentCode: 'EL_LV_DISMISSED',
    });
  });

  it('imports draft days, OT and deductions without touching employee leave balances', async () => {
    const path = await writeSheet(
      [
        'Employee Code',
        'Working Days',
        'Payable Days',
        'OT Hours',
        'Other Deductions',
        'PL Days',
        'SL Days',
      ],
      [['E001', 30, 28, 4.5, 250, 1, 1]],
    );
    const { svc, saved, upserts, runEmp } = makeService();
    (runEmp as any).employeeId = 'master-employee';
    svc.syncEmployeePaidLeave = jest.fn(() => {
      throw new Error('must not change balances');
    });
    const result = await svc.uploadAttendance('run-1', { path } as any, {
      draftOnly: true,
    });
    expect(result).toMatchObject({ matched: 1, balanceSync: 'DEFERRED' });
    expect(saved[0]).toMatchObject({
      totalDays: 30,
      daysPresent: 28,
      lopDays: 2,
      otHours: 4.5,
    });
    expect(valueOf(upserts, 'OTHER_DEDUCTIONS')).toBe(250);
    expect(valueOf(upserts, 'PL_DAYS')).toBe(1);
    expect(valueOf(upserts, 'SL_DAYS')).toBe(1);
    expect(svc.syncEmployeePaidLeave).not.toHaveBeenCalled();
  });

  it('keeps the existing leave synchronization for an ordinary attendance upload', async () => {
    const path = await writeSheet(
      ['Employee Code', 'Working Days', 'Payable Days'],
      [['E001', 30, 28]],
    );
    const { svc, runEmp } = makeService();
    (runEmp as any).employeeId = 'master-employee';
    svc.syncEmployeePaidLeave = jest.fn(async () => undefined);
    await svc.uploadAttendance('run-1', { path } as any);
    expect(svc.syncEmployeePaidLeave).toHaveBeenCalledTimes(1);
  });

  it.each(['PROCESSED', 'SUBMITTED', 'APPROVED', 'REJECTED'])(
    'rejects draft-only import into %s before writing anything',
    async (status) => {
      const { svc, saved } = makeService();
      svc.runRepo.findOne = async () => ({ id: 'run-1', status });
      await expect(
        svc.uploadAttendance(
          'run-1',
          { path: 'must-not-read' },
          { draftOnly: true },
        ),
      ).rejects.toThrow('DRAFT');
      expect(saved).toEqual([]);
    },
  );

  it('does not auto-seed unrelated staff into an empty source draft', async () => {
    const { svc, saved } = makeService();
    svc.runEmpRepo.find = async () => [];
    svc.empRepo.find = jest.fn();
    await expect(
      svc.uploadAttendance(
        'run-1',
        { path: 'must-not-read' },
        { draftOnly: true },
      ),
    ).rejects.toThrow('Select the draft employees');
    expect(svc.empRepo.find).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
  });

  it('reads each column under its own header', async () => {
    const path = await writeSheet(
      ['Employee Code', 'Working Days', 'Payable Days', 'OT Hours'],
      [['E001', 26, 24, 10]],
    );
    const { svc, upserts } = makeService();

    const res = await svc.uploadAttendance('run-1', { path } as any);

    expect(res.matched).toBe(1);
    expect(valueOf(upserts, 'WORKED_DAYS')).toBe(26);
    expect(valueOf(upserts, 'PAYABLE_DAYS')).toBe(24);
    expect(valueOf(upserts, 'OT_HOURS')).toBe(10);
  });

  it.each([26, 25.5, 23.5, 0])(
    'accepts the attendance template with %s days and blank optional cells',
    async (days) => {
      const path = await writeSheet(
        [
          'Employee Code',
          'Employee Name',
          'Working Days',
          'Payable Days',
          'Approved Leave Days',
          'PL Days',
          'SL Days',
          'OT Hours',
          'Other Earnings',
          'Arrears Attendance Bonus',
          'Other Deductions',
        ],
        [['E001', 'Example', days, days, '', '', '', '', '', '', '']],
      );
      const { svc, upserts } = makeService();
      const result = await svc.uploadAttendance('run-1', { path } as any);
      expect(result.matched).toBe(1);
      expect(result.unrecognisedHeaders).toEqual([]);
      expect(valueOf(upserts, 'WORKED_DAYS')).toBe(days);
      expect(valueOf(upserts, 'PAYABLE_DAYS')).toBe(days);
      expect(valueOf(upserts, 'EL_PAID_LEAVE_DAYS')).toBe(0);
    },
  );

  it('uses the uploaded working days for total days and LOP when nobody has full attendance', async () => {
    const path = await writeSheet(
      ['Employee Code', 'Working Days', 'Payable Days'],
      [['E001', 31, 28]],
    );
    const { svc, upserts, saved } = makeService();

    await svc.uploadAttendance('run-1', { path } as any);

    expect(saved[0]).toMatchObject({
      totalDays: 31,
      daysPresent: 28,
      lopDays: 3,
    });
    expect(valueOf(upserts, 'LOP_DAYS')).toBe(3);
  });

  it.each([
    ['FIXED_26', 26],
    ['CALENDAR_DAYS', 30],
  ])(
    'uses the configured %s divisor for a partial intern attendance upload',
    async (basis, expected) => {
      const path = await writeSheet(
        ['Employee Code', 'Working Days', 'Payable Days'],
        [['E001', 13, 13]],
      );
      const { svc, saved } = makeService('INTERN', String(basis));
      await svc.uploadAttendance('run-1', { path } as any);
      expect(saved[0]).toMatchObject({
        totalDays: expected,
        daysPresent: 13,
        lopDays: Number(expected) - 13,
      });
    },
  );

  it('rejects invalid intern attendance before saving any input values', async () => {
    const path = await writeSheet(
      ['Employee Code', 'Working Days', 'Payable Days'],
      [['E001', -1, -1]],
    );
    const { svc, saved, upserts } = makeService('INTERN');
    await expect(
      svc.uploadAttendance('run-1', { path } as any),
    ).rejects.toThrow('Intern attendance days');
    expect(saved).toEqual([]);
    expect(upserts).toEqual([]);
  });

  it('imports formatted Excel headers after a title and blank row', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Attendance');
    ws.addRow(['Employee Code and Working Days Report']);
    ws.addRow([]);
    ws.addRow([
      { richText: [{ text: 'Employee ' }, { text: 'Code' }] },
      { richText: [{ text: 'Working ' }, { text: 'Days' }] },
      'Payable Days',
    ]);
    ws.addRow(['E001', 25.5, 25.5]);
    const path = join(dir, 'formatted-headers.xlsx');
    await wb.xlsx.writeFile(path);
    const { svc, upserts } = makeService();
    expect((await svc.uploadAttendance('run-1', { path } as any)).matched).toBe(
      1,
    );
    expect(valueOf(upserts, 'WORKED_DAYS')).toBe(25.5);
  });

  it('ignores invisible characters in header labels', async () => {
    const path = await writeSheet(
      ['Employee\u200B Code', 'Working\u200B Days'],
      [['E001', 26]],
    );
    const { svc } = makeService();
    expect((await svc.uploadAttendance('run-1', { path } as any)).matched).toBe(
      1,
    );
  });

  it('still rejects a sheet without an employee code header', async () => {
    const path = await writeSheet(['Name', 'Working Days'], [['Example', 26]]);
    const { svc } = makeService();
    await expect(
      svc.uploadAttendance('run-1', { path } as any),
    ).rejects.toThrow(
      'Column "Employee Code" / "Employee ID" not found in header',
    );
  });

  it('keeps PL and SL out of the approved-leave column', async () => {
    // The matcher is deliberately ordered so PL/SL are claimed before the
    // generic approved-leave pattern can absorb them.
    const path = await writeSheet(
      ['Employee Code', 'Working Days', 'Payable Days', 'PL Days', 'SL Days'],
      [['E001', 26, 26, 2, 1]],
    );
    const { svc, upserts } = makeService();

    await svc.uploadAttendance('run-1', { path } as any);

    expect(valueOf(upserts, 'PL_DAYS')).toBe(2);
    expect(valueOf(upserts, 'SL_DAYS')).toBe(1);
    expect(valueOf(upserts, 'EL_PAID_LEAVE_DAYS')).toBe(0);
  });

  it('recognises an explicit approved-leave column', async () => {
    const path = await writeSheet(
      ['Employee Code', 'Working Days', 'Payable Days', 'Approved Leaves'],
      [['E001', 26, 26, 3]],
    );
    const { svc, upserts } = makeService();

    await svc.uploadAttendance('run-1', { path } as any);

    expect(valueOf(upserts, 'EL_PAID_LEAVE_DAYS')).toBe(3);
  });

  it('reports an employee code that is not in the run', async () => {
    const path = await writeSheet(
      ['Employee Code', 'Working Days', 'Payable Days'],
      [['E999', 26, 26]],
    );
    const { svc } = makeService();

    const res = await svc.uploadAttendance('run-1', { path } as any);

    expect(res.matched).toBe(0);
    expect(res.skipped).toContain('E999');
  });

  it('carries other earnings and deductions from their own columns', async () => {
    const path = await writeSheet(
      [
        'Employee Code',
        'Working Days',
        'Payable Days',
        'Other Earnings',
        'Other Deductions',
      ],
      [['E001', 26, 26, 1500, 250]],
    );
    const { svc, upserts } = makeService();

    await svc.uploadAttendance('run-1', { path } as any);

    expect(valueOf(upserts, 'OTHER_EARNINGS')).toBe(1500);
    expect(valueOf(upserts, 'OTHER_DEDUCTIONS')).toBe(250);
  });
  it.each([0, '', undefined])(
    'preserves uploaded OT presence through validation: %s',
    async (input) => {
      const { svc, runEmp, upserts } = makeService();
      (runEmp as any).employeeId = 'master-employee';
      (runEmp as any).otHours = 5;
      const header = ['Employee Code', 'Working Days'];
      const cells: Array<string | number> = ['E001', 30];
      if (input !== undefined) {
        header.push('OT Hours');
        cells.push(input);
      }
      const path = await writeSheet(header, [cells]);
      await svc.uploadAttendance('run-1', { path } as any, { draftOnly: true });
      expect(valueOf(upserts, 'OT_HOURS')).toBe(0);
      expect(valueOf(upserts, 'OT_HOURS_PRESENT')).toBe(input === 0 ? 1 : 0);
      const query = (rows: any[]) => {
        const q: any = {
          where: () => q,
          andWhere: () => q,
          getMany: async () => rows,
        };
        return q;
      };
      svc.attendanceRepo = {
        createQueryBuilder: () =>
          query([
            {
              employeeId: 'master-employee',
              selfMarked: true,
              workedHours: 11,
            },
          ]),
      };
      svc.compValRepo.createQueryBuilder = jest
        .fn()
        .mockImplementationOnce(() =>
          query(
            upserts
              .filter((x) => ['OT_HOURS', 'OT_HOURS_PRESENT'].includes(x.code))
              .map((x) => ({
                runEmployeeId: runEmp.id,
                componentCode: x.code,
                amount: x.amount,
              })),
          ),
        )
        .mockImplementationOnce(() => query([]));
      const validation = await svc.otValidation('run-1');
      if (input === 0)
        expect(validation.rows[0]).toMatchObject({
          attendanceSheetOt: 0,
          sheetAvailable: true,
          essOt: 2,
          maxDiff: 2,
        });
      else expect(validation.rows).toEqual([]);
    },
  );
});
