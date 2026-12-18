import { PayrollProcessingService } from './payroll-processing.service';

describe('OT validation source presence', () => {
  const emp = {
    id: 'run-employee',
    employeeId: 'employee',
    employeeCode: 'TEST-OT',
    employeeName: 'Test',
    otHours: 2,
  };
  function setup(records: any[], sheet: number | null = 2, dismissed = false) {
    const service: any = Object.create(PayrollProcessingService.prototype);
    const query = (rows: any[]) => {
      const q: any = {
        where: jest.fn(() => q),
        andWhere: jest.fn(() => q),
        getMany: jest.fn(async () => rows),
      };
      return q;
    };
    const values =
      sheet === null
        ? [
            {
              runEmployeeId: emp.id,
              componentCode: 'OT_HOURS_PRESENT',
              amount: '0',
            },
          ]
        : [{ runEmployeeId: emp.id, amount: String(sheet) }];
    Object.assign(service, {
      runRepo: {
        findOne: jest.fn(async () => ({
          id: 'run',
          periodYear: 2026,
          periodMonth: 9,
        })),
      },
      runEmpRepo: {
        find: jest.fn(async () => [emp]),
        findOne: jest.fn(async () => emp),
        save: jest.fn(),
      },
      attendanceRepo: { createQueryBuilder: jest.fn(() => query(records)) },
      compValRepo: {
        createQueryBuilder: jest
          .fn()
          .mockImplementationOnce(() => query(values))
          .mockImplementationOnce(() =>
            query(dismissed ? [{ runEmployeeId: emp.id }] : []),
          ),
      },
    });
    return service;
  }
  const record = (selfMarked: boolean, workedHours: number) => ({
    employeeId: emp.employeeId,
    selfMarked,
    workedHours,
  });
  it.each([false, true])(
    'does not compare an absent source with a matching source (%s)',
    async (selfMarked) => {
      expect(
        (await setup([record(selfMarked, 11)]).otValidation('run')).rows,
      ).toEqual([]);
    },
  );
  it('distinguishes approved stored OT from the independent comparison without clearing the mismatch', async () => {
    const svc = setup([
      {
        ...record(false, 10),
        approvalStatus: 'APPROVED',
        overtimeHours: '1.50',
      },
      {
        ...record(false, 9.5),
        approvalStatus: 'APPROVED',
        overtimeHours: '0.50',
      },
      { ...record(false, 9), approvalStatus: 'PENDING', overtimeHours: '4' },
      { ...record(false, 9), approvalStatus: 'REJECTED', overtimeHours: '5' },
    ]);
    svc.runRepo.findOne.mockResolvedValue({
      id: 'run',
      clientId: 'tenant',
      branchId: 'site',
      periodYear: 2026,
      periodMonth: 11,
    });
    const { rows } = await svc.otValidation('run');
    const qb = svc.attendanceRepo.createQueryBuilder.mock.results[0].value;
    expect(qb.andWhere).toHaveBeenCalledWith('a.client_id = :clientId', {
      clientId: 'tenant',
    });
    expect(qb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('a.branch_id = :branchId'),
      { branchId: 'site' },
    );
    expect(rows[0]).toMatchObject({
      approvedAttendanceOt: 2,
      attendanceSheetOt: 2,
      branchClientOt: 1,
      maxDiff: 1,
      status: 'MISMATCH',
    });
    expect(svc.runEmpRepo.save).not.toHaveBeenCalled();
  });
  it('distinguishes a recorded approved zero from unavailable hours', async () => {
    const approved = {
      ...record(true, 9),
      approvalStatus: 'APPROVED',
      overtimeHours: '0',
    };
    expect(
      (await setup([approved]).otValidation('run')).rows[0]
        .approvedAttendanceOt,
    ).toBe(0);
    expect(
      (
        await setup([{ ...approved, approvalStatus: 'PENDING' }]).otValidation(
          'run',
        )
      ).rows[0].approvedAttendanceOt,
    ).toBeNull();
  });
  it('keeps an actual zero-hour source in the comparison', async () => {
    expect(
      (await setup([record(false, 9), record(true, 11)]).otValidation('run'))
        .rows[0],
    ).toMatchObject({
      branchClientOt: 0,
      branchAvailable: true,
      essAvailable: true,
      maxDiff: 2,
    });
  });
  it('keeps a recorded zero in the sheet', async () => {
    expect(
      (await setup([record(true, 11)], 0).otValidation('run')).rows[0],
    ).toMatchObject({
      sheetAvailable: true,
      branchAvailable: false,
      essAvailable: true,
      maxDiff: 2,
    });
  });
  it('does not manufacture a missing sheet as zero', async () => {
    expect(
      (await setup([record(false, 11)], null).otValidation('run')).rows,
    ).toEqual([]);
  });
  it('compares two disagreeing attendance sources without a sheet', async () => {
    expect(
      (
        await setup([record(false, 10), record(true, 11)], null).otValidation(
          'run',
        )
      ).rows[0],
    ).toMatchObject({ sheetAvailable: false, maxDiff: 1 });
  });
  it('keeps genuine differences and existing daily thresholds', async () => {
    expect(
      (await setup([record(true, 10), record(true, 9.5)]).otValidation('run'))
        .rows[0],
    ).toMatchObject({ essOt: 1, maxDiff: 1, branchAvailable: false });
  });
  it('does not invent a mismatch with no independent evidence', async () => {
    expect((await setup([]).otValidation('run')).rows).toEqual([]);
  });
  it('preserves explicit resolutions', async () => {
    expect(
      (await setup([record(false, 9)], 2, true).otValidation('run')).rows,
    ).toEqual([]);
  });
  it('rejects an absent resolution source before any writes', async () => {
    const service = setup([record(true, 10)]);
    await expect(
      service.resolveOtValidation('run', emp.employeeCode, 'BRANCH'),
    ).rejects.toThrow('no records');
    expect(service.runEmpRepo.save).not.toHaveBeenCalled();
    expect(service.compValRepo.createQueryBuilder).toHaveBeenCalledTimes(2);
  });
  it('retains legacy zero input when no presence marker or OT component exists', async () => {
    const service = setup([record(true, 11)]);
    const q: any = {
      where: () => q,
      andWhere: () => q,
      getMany: async () => [],
    };
    service.compValRepo.createQueryBuilder = jest.fn(() => q);
    expect((await service.otValidation('run')).rows[0]).toMatchObject({
      attendanceSheetOt: 0,
      sheetAvailable: true,
      maxDiff: 2,
    });
  });
  it.each(['MANUAL_EDIT', 'OVERRIDE'])(
    'recognizes an explicit %s after a blank upload',
    async (source) => {
      const service = setup([record(true, 10)]);
      const query = (rows: any[]) => {
        const q: any = {
          where: () => q,
          andWhere: () => q,
          getMany: async () => rows,
        };
        return q;
      };
      service.compValRepo.createQueryBuilder = jest
        .fn()
        .mockImplementationOnce(() =>
          query([
            {
              runEmployeeId: emp.id,
              componentCode: 'OT_HOURS',
              amount: '0',
              source,
            },
            {
              runEmployeeId: emp.id,
              componentCode: 'OT_HOURS_PRESENT',
              amount: '0',
              source: 'UPLOADED',
            },
          ]),
        )
        .mockImplementationOnce(() => query([]));
      expect((await service.otValidation('run')).rows[0]).toMatchObject({
        attendanceSheetOt: 0,
        sheetAvailable: true,
        maxDiff: 1,
      });
    },
  );
});
