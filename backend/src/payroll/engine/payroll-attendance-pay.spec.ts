import { LeaveLedgerEntity } from '../../ess/entities/leave-ledger.entity';
import { AttendanceService } from '../../attendance/attendance.service';
import { PayrollEngineService } from './payroll-engine.service';
import { RoundingService } from './rounding.service';
import { WageBaseService } from './wage-base.service';
import { StatutoryCalculatorService } from '../services/statutory-calculator.service';
import { EmployeeEntity } from '../../employees/entities/employee.entity';

/**
 * Regular payroll driven by approved attendance.
 *
 * Pins four defects found in the 2026-11 bug hunt:
 *  - an all-absent month paid as a full month (`daysPresent || 26`);
 *  - payable days above the wage divisor paying more than the monthly rate;
 *  - HR-approved holiday double wage never reaching the run;
 *  - the automatic ESI opt-out written outside the run's transaction.
 */
describe('Regular payroll from approved attendance', () => {
  function fixture(opts: {
    present: number;
    holidays?: number;
    calendar?: boolean;
    weekOffs?: number;
    month?: number;
    basic?: number;
    esi?: boolean;
    holidayDoubleDays?: Record<string, number>;
    otHours?: number;
    /** Employee master ESI flag; defaults to `esi`. */
    masterEsi?: boolean;
    esiCeilingExcludedOn?: string | null;
  }) {
    const run = {
      id: 'run',
      clientId: 'client',
      payrollCategory: 'REGULAR',
      periodYear: 2026,
      periodMonth: opts.month ?? 7,
      status: 'DRAFT',
    };
    const emp: Record<string, any> = {
      id: 'run-emp',
      employeeId: 'emp',
      employeeCode: 'E001',
      totalDays: 0,
      daysPresent: 0,
      lopDays: 0,
      ncpDays: 0,
      otHours: 0,
    };
    const basic = opts.basic ?? 26000;
    const master = {
      id: 'emp',
      payrollCategory: 'REGULAR',
      monthlyGross: basic,
      pfApplicable: false,
      esiApplicable: opts.masterEsi ?? !!opts.esi,
      esiCeilingExcludedOn: opts.esiCeilingExcludedOn ?? null,
    };
    const builder: any = {};
    for (const method of ['delete', 'from', 'where', 'andWhere'])
      builder[method] = jest.fn(() => builder);
    builder.execute = jest.fn().mockResolvedValue({});
    const manager = {
      query: jest.fn().mockResolvedValue([]),
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue(null),
      delete: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      create: jest.fn((_entity, data) => data),
      save: jest.fn(async (_entity, data) => data),
      createQueryBuilder: () => builder,
    };
    const qr = {
      manager,
      query: jest.fn().mockResolvedValue([{ acquired: true }]),
      connect: jest.fn(),
      startTransaction: jest.fn(),
      commitTransaction: jest.fn(),
      rollbackTransaction: jest.fn(),
      release: jest.fn(),
    };
    const svc = new (PayrollEngineService as any)();
    Object.assign(svc, {
      runRepo: { findOne: jest.fn().mockResolvedValue(run), save: jest.fn() },
      runEmpRepo: { find: jest.fn().mockResolvedValue([emp]) },
      setupRepo: {
        findOne: jest.fn().mockResolvedValue({
          wageBasisDays: opts.calendar ? 'CALENDAR_DAYS' : 'FIXED_26',
          pfEnabled: false,
          esiEnabled: !!opts.esi,
          esiWageCeiling: 21000,
          esiEmployeeRate: 0.75,
          esiEmployerRate: 3.25,
          ptEnabled: false,
          lwfEnabled: false,
        }),
      },
      compRepo: {
        find: jest.fn().mockResolvedValue([
          {
            code: 'BASIC',
            componentType: 'EARNING',
            affectsEsiWage: true,
          },
        ]),
      },
      compValRepo: {
        // Salary supplied as an uploaded breakup so no structure is needed.
        find: jest
          .fn()
          .mockResolvedValue([
            { componentCode: 'BASIC', amount: basic },
            ...(opts.otHours
              ? [{ componentCode: 'OT_HOURS', amount: opts.otHours }]
              : []),
          ]),
      },
      empRepo: {
        findOne: jest.fn().mockResolvedValue(master),
        update: jest.fn(),
      },
      ds: { createQueryRunner: () => qr },
      attendanceService: {
        getMonthlySummary: jest.fn().mockResolvedValue([
          {
            employeeId: 'emp',
            employeeCode: 'E001',
            totalDays: 31,
            effectivePresent: opts.present,
            lopDays: Math.max(
              0,
              31 - opts.present - (opts.holidays ?? 0) - (opts.weekOffs ?? 0),
            ),
            holidays: opts.holidays ?? 0,
            weekOffs: opts.weekOffs ?? 0,
            daysOnLeave: 0,
          },
        ]),
      },
      holidayCalendar: opts.holidayDoubleDays
        ? {
            getApprovedHolidayWorkDays: jest
              .fn()
              .mockResolvedValue(opts.holidayDoubleDays),
          }
        : undefined,
      structureResolver: { resolve: jest.fn().mockResolvedValue(null) },
      leaveBalanceRepo: { findOne: jest.fn().mockResolvedValue(null) },
      leavePolicyRepo: { count: jest.fn().mockResolvedValue(0) },
      wageBase: new WageBaseService(),
      statutory: new StatutoryCalculatorService(),
      tdsCalc: { calculate: jest.fn().mockReturnValue({ monthlyTds: 0 }) },
      resolveMinWage: jest.fn().mockResolvedValue(0),
      resolveClientScheduledEmployment: jest.fn().mockResolvedValue(null),
      persistComponentValues: jest.fn().mockResolvedValue(undefined),
    });
    const values = () => svc.persistComponentValues.mock.calls[0][3];
    return { svc, emp, manager, values };
  }

  it.each([4, 5])(
    'keeps the single rate on full and individual reruns in month %i',
    async (month) => {
      const { svc, values } = fixture({
        present: month === 4 ? 30 : 31,
        calendar: true,
        basic: 15600,
        otHours: 24.5,
        month,
        esi: true,
      });
      const setup = await svc.setupRepo.findOne();
      Object.assign(setup, {
        otMultiplier: '1.00',
        otHoursPerDay: '8.00',
        otDaysInMonth: '26.00',
      });
      await svc.processWithEngine('run');
      const expected = {
        OT_HOURS: 24.5,
        OT_AMOUNT: 1838,
        ESI_WAGES: 17438,
        GROSS: 17438,
      };
      expect(values()).toMatchObject(expected);
      await svc.processSpecificEmployees('run', ['E001']);
      await svc.processWithEngine('run');
      expect(svc.persistComponentValues).toHaveBeenCalledTimes(3);
      for (const call of svc.persistComponentValues.mock.calls)
        expect(call[3]).toMatchObject(expected);
    },
  );

  it('uses registered monthly gross for overtime even with partial attendance', async () => {
    const { svc, values } = fixture({
      present: 15,
      calendar: true,
      basic: 20800,
      otHours: 10,
      month: 4,
    });
    const setup = await svc.setupRepo.findOne();
    Object.assign(setup, {
      otMultiplier: '1',
      otHoursPerDay: '8',
      otDaysInMonth: '26',
    });
    await svc.processWithEngine('run');
    expect(values()).toMatchObject({
      BASIC: 10400,
      OT_AMOUNT: 1000,
      GROSS: 11400,
    });
  });

  it('counts single-rate overtime once even when OT_AMOUNT is listed as an earning', async () => {
    const { svc, values, emp } = fixture({
      present: 26,
      basic: 15600,
      esi: true,
      otHours: 10,
    });
    Object.assign(await svc.setupRepo.findOne(), {
      otMultiplier: '1',
      otHoursPerDay: '8',
      otDaysInMonth: '26',
    });
    const components = await svc.compRepo.find();
    components.push({
      code: 'OT_AMOUNT',
      componentType: 'EARNING',
      affectsEsiWage: true,
    });
    await svc.processWithEngine('run');
    expect(values()).toMatchObject({
      OT_AMOUNT: 750,
      GROSS: 16350,
      ESI_WAGES: 16350,
    });
    expect(emp.grossEarnings).toBe('16350');
  });

  it.each([26, 13])(
    'keeps mapped overtime out of the balancing allowance for %i payable days',
    async (days) => {
      const { svc, values } = fixture({
        present: days,
        basic: 20800,
        esi: true,
      });
      Object.assign(await svc.setupRepo.findOne(), {
        otMultiplier: '1',
        otDaysInMonth: '26',
        otHoursPerDay: '8',
      });
      svc.compValRepo.find.mockResolvedValue([
        { componentCode: 'OT_HOURS', amount: 10 },
      ]);
      svc.compRepo.find.mockResolvedValue(
        ['BASIC', 'OT_AMOUNT', 'ALLOWANCE'].map((code) => ({
          id: code,
          code,
          componentType: 'EARNING',
          affectsEsiWage: true,
        })),
      );
      svc.structureResolver.resolve.mockResolvedValue({
        structure: { id: 'salary' },
        items: [
          { componentId: 'BASIC', calcMethod: 'FIXED', fixedAmount: 10400 },
          { componentId: 'OT_AMOUNT', calcMethod: 'FIXED', fixedAmount: 1000 },
          { componentId: 'ALLOWANCE', calcMethod: 'BALANCING' },
        ],
      });
      svc.rounding = new RoundingService();
      svc.rulesetResolver = {
        resolveAndLoad: jest.fn().mockResolvedValue(null),
      };
      svc.resolveWorkStateCode = jest.fn().mockResolvedValue('');
      const expected = {
        BASIC: 400 * days,
        ALLOWANCE: 400 * days,
        OT_AMOUNT: 1000,
        GROSS: 800 * days + 1000,
        ESI_WAGES: 800 * days + 1000,
      };
      const preview = await svc.previewEmployee({
        clientId: 'client',
        grossAmount: 20800,
        asOfDate: '2026-07-01',
        payableDays: days,
        workedDays: days,
        otHours: 10,
      });
      await svc.processWithEngine('run');
      expect(values()).toMatchObject(expected);
      expect(preview).toMatchObject(expected);
    },
  );

  function attendanceReader() {
    const processRange = jest.fn();
    const qb: any = {};
    for (const method of [
      'select',
      'addSelect',
      'where',
      'andWhere',
      'groupBy',
      'addGroupBy',
    ]) {
      qb[method] = jest.fn().mockReturnValue(qb);
    }
    qb.getRawMany = jest.fn().mockResolvedValue([
      {
        employeeId: 'emp',
        employeeCode: 'E001',
        daysPresent: '18',
        halfDays: '1',
        daysAbsent: '6',
        daysOnLeave: '0',
        holidays: '1',
        weekOffs: '5',
        totalOvertimeHours: '0',
      },
    ]);
    const service = Object.assign(Object.create(AttendanceService.prototype), {
      biometricService: { processRange },
      repo: { createQueryBuilder: () => qb },
    });
    return { processRange, qb, service };
  }

  it.each(['full', 'employee'])(
    'reads approved branch attendance without processing punches during %s payroll',
    async (mode) => {
      const { svc, values } = fixture({ present: 0 });
      const run = await svc.runRepo.findOne();
      run.branchId = 'branch-a';
      const { processRange, qb, service } = attendanceReader();
      svc.attendanceService = service;
      if (mode === 'full') await svc.processWithEngine('run');
      else await svc.processSpecificEmployees('run', ['E001']);
      expect(processRange).not.toHaveBeenCalled();
      expect(qb.where).toHaveBeenCalledWith('a.client_id = :clientId', {
        clientId: 'client',
      });
      expect(qb.andWhere).toHaveBeenCalledWith('a.branch_id = :branchId', {
        branchId: 'branch-a',
      });
      expect(qb.andWhere).toHaveBeenCalledWith(
        "a.approval_status = 'APPROVED'",
      );
      expect(values()).toMatchObject({ WORKED_DAYS: 18.5, PAYABLE_DAYS: 19.5 });
    },
  );

  it('keeps the consolidated payroll read scoped to the client without forcing a branch', async () => {
    const { svc } = fixture({ present: 0 });
    const { processRange, qb, service } = attendanceReader();
    svc.attendanceService = service;
    await svc.processWithEngine('run');
    expect(processRange).not.toHaveBeenCalled();
    expect(qb.where).toHaveBeenCalledWith('a.client_id = :clientId', {
      clientId: 'client',
    });
    expect(qb.andWhere).not.toHaveBeenCalledWith(
      'a.branch_id = :branchId',
      expect.anything(),
    );
    expect(qb.andWhere).toHaveBeenCalledWith("a.approval_status = 'APPROVED'");
  });

  it('retains ordinary attendance refresh outside the approved payroll read', async () => {
    const { processRange, service } = attendanceReader();
    await service.getMonthlySummary({
      clientId: 'client',
      year: 2026,
      month: 11,
    });
    expect(processRange).toHaveBeenCalledWith(
      'client',
      '2026-11-01',
      '2026-11-30',
      false,
    );
  });

  it('pays nothing for a month of approved absences', async () => {
    const { svc, emp, values } = fixture({ present: 0 });
    expect((await svc.processWithEngine('run')).status).toBe('PROCESSED');
    expect(values().WORKED_DAYS).toBe(0);
    expect(values().PAYABLE_DAYS).toBe(0);
    expect(emp.grossEarnings).toBe('0');
  });

  it.each(['full', 'selected'])(
    'matches approved days by identity across a code change during %s processing',
    async (mode) => {
      const { svc, values } = fixture({ present: 0 });
      const read = svc.attendanceService.getMonthlySummary;
      const [base] = await read();
      read.mockResolvedValue([
        {
          ...base,
          employeeCode: 'OLD',
          effectivePresent: 10,
          holidays: 1,
          totalOvertimeHours: 2,
        },
        { ...base, effectivePresent: 8.5, totalOvertimeHours: 1 },
        { ...base, employeeId: 'other', effectivePresent: 30 },
      ]);
      if (mode === 'full') await svc.processWithEngine('run');
      else await svc.processSpecificEmployees('run', ['E001']);
      expect(values()).toMatchObject({
        WORKED_DAYS: 18.5,
        PAYABLE_DAYS: 19.5,
        LOP_DAYS: 11.5,
        OT_HOURS: 3,
      });
    },
  );

  it('does not use a different employee’s attendance after code reuse', async () => {
    const { svc, values } = fixture({ present: 20 });
    const read = svc.attendanceService.getMonthlySummary;
    const [base] = await read();
    read.mockResolvedValue([{ ...base, employeeId: 'other' }]);
    await svc.processWithEngine('run');
    expect(values()).toMatchObject({ WORKED_DAYS: 0, PAYABLE_DAYS: 0 });
  });

  it('stops before writing when an unlinked payroll code matches two employees', async () => {
    const { svc, emp } = fixture({ present: 20 });
    emp.employeeId = null;
    const read = svc.attendanceService.getMonthlySummary;
    const [base] = await read();
    read.mockResolvedValue([base, { ...base, employeeId: 'other' }]);
    await expect(svc.processWithEngine('run')).rejects.toThrow(
      /ambiguous attendance/i,
    );
    expect(svc.persistComponentValues).not.toHaveBeenCalled();
  });

  it('keeps a unique code match for a payroll row without an employee ID', async () => {
    const { svc, emp, values } = fixture({ present: 12 });
    emp.employeeId = null;
    await svc.processWithEngine('run');
    expect(values()).toMatchObject({ WORKED_DAYS: 12, PAYABLE_DAYS: 12 });
  });

  it('prevents a partial recalculation from claiming the same attendance twice', async () => {
    const { svc, emp } = fixture({ present: 20 });
    svc.runEmpRepo.find.mockResolvedValue([
      { ...emp, id: 'linked', employeeCode: 'NEW' },
      { ...emp, employeeId: null },
    ]);
    await expect(svc.processSpecificEmployees('run', ['E001'])).rejects.toThrow(
      /ambiguous attendance/i,
    );
    expect(svc.persistComponentValues).not.toHaveBeenCalled();
  });

  it('keeps zero days on a second processing pass', async () => {
    const { svc, emp } = fixture({ present: 0 });
    for (let pass = 0; pass < 2; pass++) {
      expect((await svc.processWithEngine('run')).processed).toBe(1);
      expect(emp.grossEarnings).toBe('0');
      expect(svc.persistComponentValues.mock.calls[pass][3].WORKED_DAYS).toBe(
        0,
      );
    }
  });

  it('refreshes approved days on rerun and drops stale pay if the summary disappears', async () => {
    const { svc, emp } = fixture({ present: 11 });
    await svc.processWithEngine('run');
    emp.totalDays = 31;
    emp.daysPresent = 9;
    await svc.processWithEngine('run');
    expect(emp.grossEarnings).toBe('11000');
    svc.attendanceService.getMonthlySummary.mockResolvedValue([]);
    await svc.processWithEngine('run');
    expect(emp.grossEarnings).toBe('0');
    expect(emp.daysPresent).toBe(0);
  });

  it.each([true, false])(
    'uses approved weekly offs only on calendar basis (%s)',
    async (calendar) => {
      const { svc, values } = fixture({
        present: 19,
        weekOffs: 4,
        holidays: 1,
        calendar,
      });
      await svc.processWithEngine('run');
      expect(values().WORKED_DAYS).toBe(19);
      expect(values().PAYABLE_DAYS).toBe(calendar ? 24 : 20);
      expect(values().EL_ACCRUED).toBe(0.95);
    },
  );

  it('respects explicitly supplied zero days over the approved calendar', async () => {
    const { svc, emp, values } = fixture({
      present: 20,
      weekOffs: 4,
      holidays: 1,
      calendar: true,
    });
    emp.totalDays = 31;
    svc.compValRepo.find.mockResolvedValue([
      { componentCode: 'BASIC', amount: 26000 },
      { componentCode: 'WORKED_DAYS', amount: 0 },
      { componentCode: 'PAYABLE_DAYS', amount: 0 },
    ]);
    await svc.processWithEngine('run');
    expect(values().PAYABLE_DAYS).toBe(0);
    expect(emp.grossEarnings).toBe('0');
  });

  it.each(['UPLOADED', 'MANUAL_EDIT'])(
    'preserves %s October day totals before and after approval withdrawal',
    async (source) => {
      const { svc, emp } = fixture({
        month: 10,
        present: 22,
        holidays: 2,
        weekOffs: 4,
        calendar: true,
      });
      Object.assign(emp, {
        totalDays: 31,
        daysPresent: 24.5,
        lopDays: 6.5,
        ncpDays: 6.5,
      });
      svc.compValRepo.find.mockResolvedValue([
        { componentCode: 'BASIC', amount: 31000, source },
        { componentCode: 'WORKED_DAYS', amount: 31, source },
        { componentCode: 'PAYABLE_DAYS', amount: 24.5, source },
        { componentCode: 'LOP_DAYS', amount: 6.5, source },
      ]);
      for (let pass = 0; pass < 2; pass++) {
        await svc.processWithEngine('run');
        expect(emp.grossEarnings).toBe('24500');
        expect(svc.persistComponentValues.mock.calls[pass][3]).toMatchObject({
          WORKED_DAYS: 31,
          PAYABLE_DAYS: 24.5,
          LOP_DAYS: 6.5,
        });
        svc.attendanceService.getMonthlySummary.mockResolvedValue([]);
      }
    },
  );

  it('retains a total-only correction during employee and full reprocessing without inventing attendance', async () => {
    const { svc, emp, values } = fixture({ present: 20, holidays: 2 });
    emp.totalDays = 29;
    svc.compValRepo.find.mockResolvedValue([
      { componentCode: 'BASIC', amount: 26000, source: 'UPLOADED' },
      { componentCode: 'TOTAL_DAYS', amount: '29', source: 'MANUAL_EDIT' },
      { componentCode: 'LOP_DAYS', amount: '7', source: 'MANUAL_EDIT' },
    ]);
    await svc.processSpecificEmployees('run', ['E001']);
    expect(emp.totalDays).toBe(29);
    expect(values()).toMatchObject({
      WORKED_DAYS: 20,
      PAYABLE_DAYS: 22,
      TOTAL_DAYS: 29,
    });
    svc.attendanceService.getMonthlySummary.mockResolvedValue([]);
    await svc.processWithEngine('run');
    expect(emp.totalDays).toBe(29);
    expect(emp.daysPresent).toBe(0);
    expect(emp.grossEarnings).toBe('0');
  });

  it('applies worked-only overrides consistently and drops approved extras on withdrawal', async () => {
    const { svc, emp } = fixture({
      month: 10,
      present: 22,
      holidays: 2,
      weekOffs: 4,
      calendar: true,
    });
    svc.compValRepo.find.mockResolvedValue([
      { componentCode: 'BASIC', amount: 31000, source: 'UPLOADED' },
      { componentCode: 'WORKED_DAYS', amount: 10, source: 'MANUAL_EDIT' },
    ]);
    for (let pass = 0; pass < 2; pass++) {
      await svc.processWithEngine('run');
      expect(emp.grossEarnings).toBe('16000');
    }
    svc.attendanceService.getMonthlySummary.mockResolvedValue([]);
    await svc.processWithEngine('run');
    expect(emp.grossEarnings).toBe('10000');
    expect(emp.daysPresent).toBe(10);
  });

  it('respects payable-only input without inventing worked days or carrying withdrawn overtime', async () => {
    const { svc, emp, values } = fixture({ present: 0 });
    emp.otHours = 6;
    svc.attendanceService.getMonthlySummary.mockResolvedValue([]);
    svc.compValRepo.find.mockResolvedValue([
      { componentCode: 'BASIC', amount: 26000, source: 'UPLOADED' },
      { componentCode: 'PAYABLE_DAYS', amount: 12, source: 'MANUAL_EDIT' },
    ]);
    await svc.processWithEngine('run');
    expect(emp.grossEarnings).toBe('12000');
    expect(emp.otHours).toBe(0);
    expect(values()).toMatchObject({ WORKED_DAYS: 0, EL_ACCRUED: 0 });
  });

  it('does not process positive payable days with an empty resolved salary structure', async () => {
    const { svc } = fixture({ present: 26 });
    svc.compValRepo.find.mockResolvedValue([]);
    svc.rulesetResolver = { resolveAndLoad: jest.fn().mockResolvedValue(null) };
    svc.structureResolver.resolve.mockResolvedValue({
      structure: { id: 'empty' },
      items: [],
    });
    const result = await svc.processWithEngine('run');
    expect(result.status).toBe('DRAFT');
    expect(result.errors.join(' ')).toContain('salary earnings are zero');
    expect(svc.persistComponentValues).not.toHaveBeenCalled();
  });

  it.each(['full', 'selected'])(
    'protects unrelated ledger entries during %s payroll',
    async (mode) => {
      const { svc, manager } = fixture({ present: 20 });
      svc.leavePolicyRepo.count.mockResolvedValue(1);
      if (mode === 'full') await svc.processWithEngine('run');
      else await svc.processSpecificEmployees('run', ['E001']);
      for (const lt of ['EL', 'SL'])
        expect(manager.delete).toHaveBeenCalledWith(
          LeaveLedgerEntity,
          expect.objectContaining({
            employeeId: 'emp',
            clientId: 'client',
            refId: 'run',
            leaveType: lt,
            entryDate: expect.objectContaining({
              _type: 'between',
              _value: ['2026-07-01', '2026-07-31'],
            }),
            refType: expect.objectContaining({
              _type: 'in',
              _value: [lt + '_ACCRUAL', lt + '_PAID_LEAVE'],
            }),
          }),
        );
      expect(manager.createQueryBuilder().andWhere).not.toHaveBeenCalledWith(
        expect.stringMatching(/remarks LIKE/i),
        expect.anything(),
      );
    },
  );

  it('blocks a competing payroll run before replacing leave', async () => {
    const { svc, manager } = fixture({ present: 20 });
    manager.find.mockResolvedValueOnce([{ refId: 'other-run' }]);
    expect(await svc.processWithEngine('run')).toMatchObject({
      status: 'DRAFT',
      processed: 0,
      errors: [expect.stringMatching(/leave/i)],
    });
    expect(manager.delete).not.toHaveBeenCalledWith(
      LeaveLedgerEntity,
      expect.anything(),
    );
    expect(svc.ds.createQueryRunner().rollbackTransaction).toHaveBeenCalled();
  });

  it('restores the prior sick leave debit before recalculating the same employee', async () => {
    const { svc, manager } = fixture({ present: 18 });
    svc.compValRepo.find.mockResolvedValue([
      { componentCode: 'BASIC', amount: 26000, source: 'UPLOADED' },
      { componentCode: 'SL_DAYS', amount: 2, source: 'UPLOADED' },
    ]);
    manager.find
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { refId: 'run', refType: 'SL_ACCRUAL', qty: '0.30' },
        { refId: 'run', refType: 'SL_PAID_LEAVE', qty: '-2' },
      ]);
    manager.findOne.mockResolvedValue({
      available: '0.30',
      opening: '2',
      accrued: '0.30',
      used: '2',
      lapsed: '0',
    });
    expect((await svc.processWithEngine('run')).processed).toBe(1);
    expect(manager.save).toHaveBeenCalledWith(
      LeaveLedgerEntity,
      expect.objectContaining({
        refType: 'SL_PAID_LEAVE',
        qty: '-2',
        refId: 'run',
      }),
    );
  });

  it('uses the posted leave date instead of a month in remarks', async () => {
    const { svc, manager, values } = fixture({ present: 20 });
    manager.find.mockResolvedValueOnce([]).mockResolvedValueOnce([
      {
        entryDate: '2026-06-01',
        remarks: 'Reviewed 2026-07',
        refType: 'EL_ACCRUAL',
        qty: '2',
      },
      {
        entryDate: '2026-08-01',
        remarks: 'Correction 2026-06',
        refType: 'EL_ACCRUAL',
        qty: '5',
      },
    ]);
    expect((await svc.processWithEngine('run')).processed).toBe(1);
    expect(values().EL_BALANCE).toBe(3);
  });

  it('pays part of the month for part attendance', async () => {
    const { svc, emp } = fixture({ present: 13 });
    await svc.processWithEngine('run');
    expect(emp.grossEarnings).toBe('13000');
  });

  it('never pays more than the monthly rate when payable days exceed 26', async () => {
    const { svc, emp, values } = fixture({ present: 27, holidays: 1 });
    await svc.processWithEngine('run');
    expect(values().PAYABLE_DAYS).toBe(26);
    expect(emp.grossEarnings).toBe('26000');
  });

  it('pays the HR-approved holiday double wage on top of salary', async () => {
    const { svc, emp, values } = fixture({
      present: 26,
      holidayDoubleDays: { emp: 1 },
    });
    await svc.processWithEngine('run');
    expect(values().HOLIDAY_DBL_DAYS).toBe(1);
    expect(values().HOLIDAY_DBL_AMOUNT).toBe(1000); // 26,000 / 26
    expect(emp.grossEarnings).toBe('27000');
    expect(emp.netPay).toBe('27000');
  });

  it('records an automatic ESI opt-out inside the run transaction', async () => {
    const { svc, manager } = fixture({
      present: 26,
      basic: 22000,
      esi: true,
      month: 4,
    });
    await svc.processWithEngine('run');
    expect(manager.update).toHaveBeenCalledWith(
      EmployeeEntity,
      { id: 'emp' },
      { esiApplicable: false, esiCeilingExcludedOn: '2026-04-01' },
    );
    expect(svc.empRepo.update).not.toHaveBeenCalled();
  });

  describe("Madan's ESI examples through a full payroll run", () => {
    it('X: ₹20,000 fixed with ₹3,000 OT in December stays in ESI', async () => {
      // 15.6 OT hours × (20,000 / 26 / 8) × 2 = ₹3,000.
      const { svc, manager, values } = fixture({
        present: 26,
        basic: 20000,
        esi: true,
        month: 12,
        otHours: 15.6,
      });
      await svc.processWithEngine('run');
      expect(values().OT_AMOUNT).toBe(3000);
      expect(values().ESI_WAGES).toBe(23000);
      expect(values().ESI_EMP).toBe(173);
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('Y: ₹23,000 fixed working 15 days (₹11,500) is not put into ESI', async () => {
      const { svc, manager, values } = fixture({
        present: 15,
        basic: 23000,
        esi: true,
        masterEsi: false, // kept out when registered above ₹21,000
        month: 12,
      });
      await svc.processWithEngine('run');
      expect(values().BASIC).toBeCloseTo(13269.23, 1); // 23,000 × 15 / 26 days
      expect(values().ESI_EMP).toBe(0);
      expect(values().ESI_ER).toBe(0);
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('Y in October: low earned pay does not bring them back into ESI', async () => {
      const { svc, manager, values } = fixture({
        present: 15,
        basic: 23000,
        esi: true,
        masterEsi: false,
        esiCeilingExcludedOn: '2026-04-01',
        month: 10,
      });
      await svc.processWithEngine('run');
      expect(values().ESI_EMP).toBe(0);
      expect(manager.update).not.toHaveBeenCalled();
    });
  });

  describe('ESI re-check at the next contribution period', () => {
    it('brings a ceiling-excluded employee back into ESI in October at ₹21,000 or less', async () => {
      const { svc, manager, values } = fixture({
        present: 26,
        basic: 20000,
        esi: true,
        masterEsi: false,
        esiCeilingExcludedOn: '2026-04-01',
        month: 10,
      });
      await svc.processWithEngine('run');
      expect(values().ESI_EMP).toBe(150); // 0.75% of 20,000, charged this run
      expect(manager.update).toHaveBeenCalledWith(
        EmployeeEntity,
        { id: 'emp' },
        { esiApplicable: true, esiCeilingExcludedOn: null },
      );
    });

    it('keeps them out in October while fixed gross is still above ₹21,000', async () => {
      const { svc, manager, values } = fixture({
        present: 26,
        basic: 23000,
        esi: true,
        masterEsi: false,
        esiCeilingExcludedOn: '2026-04-01',
        month: 10,
      });
      await svc.processWithEngine('run');
      expect(values().ESI_EMP).toBe(0);
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('never re-includes mid-period, only at a period start', async () => {
      const { svc, manager, values } = fixture({
        present: 26,
        basic: 20000,
        esi: true,
        masterEsi: false,
        esiCeilingExcludedOn: '2026-04-01',
        month: 7,
      });
      await svc.processWithEngine('run');
      expect(values().ESI_EMP).toBe(0);
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('leaves a manual HR exclusion alone', async () => {
      const { svc, manager, values } = fixture({
        present: 26,
        basic: 20000,
        esi: true,
        masterEsi: false,
        esiCeilingExcludedOn: null,
        month: 10,
      });
      await svc.processWithEngine('run');
      expect(values().ESI_EMP).toBe(0);
      expect(manager.update).not.toHaveBeenCalled();
    });
  });

  it('never removes anyone from ESI because of overtime', async () => {
    // ₹20,000 basic + 20 OT hours (₹20,000 / 26 / 8 × 2 × 20 ≈ ₹3,846) in
    // April, the start of a contribution period: wages with OT are above
    // ₹21,000, regular wages are not.
    const { svc, manager, values } = fixture({
      present: 26,
      basic: 20000,
      esi: true,
      month: 4,
      otHours: 20,
    });
    await svc.processWithEngine('run');
    expect(values().OT_AMOUNT).toBeGreaterThan(1000);
    expect(values().ESI_WAGES).toBeGreaterThan(21000);
    expect(values().ESI_EMP).toBeGreaterThan(0); // still charged, on OT too
    expect(manager.update).not.toHaveBeenCalled();
    expect(svc.empRepo.update).not.toHaveBeenCalled();
  });
});
