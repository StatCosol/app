import { ContractorComputationService } from './contractor-computation.service';
import { ConflictException, ForbiddenException } from '@nestjs/common';

const branch = {
  id: 'reviewer',
  clientId: 'client',
  roleCode: 'BRANCH_DESK',
  branchIds: ['branch'],
} as any;
const vendor = {
  id: 'vendor',
  clientId: 'client',
  roleCode: 'CONTRACTOR',
} as any;
const record = () => ({
  id: 'batch',
  client_id: 'client',
  branch_id: 'branch',
  contractor_user_id: 'vendor',
  period_month: '2026-09',
  is_current: true,
  status: 'PENDING',
  rows_snapshot: [{ employee_code: 'G001', days_worked: 30 }],
});
function setup(batch = record()) {
  const service: any = new (ContractorComputationService as any)(
    ...new Array(13).fill({}),
  );
  const query = jest.fn(async (sql: string) => {
    if (sql.startsWith('SELECT * FROM contractor_attendance')) return [batch];
    if (sql.startsWith('INSERT INTO contractor_attendance'))
      return [{ id: 'batch', status: 'PENDING' }];
    return [];
  });
  const manager: any = { query };
  manager.transaction = (fn: any) => fn(manager);
  service.computationRepo = { manager };
  service.scope = {
    assertBranchAllowed: jest.fn(),
    assertClientAllowed: jest.fn(),
    resolveClientId: () => 'client',
  };
  service.assertContractorLinked = jest.fn();
  service.findEmployee = jest
    .fn()
    .mockResolvedValue({ employeeCode: 'G001', name: 'Sample guard' });
  service.computeOne = jest
    .fn()
    .mockResolvedValue({ netSalary: 18033, matchStatus: 'MATCHED' });
  service.userRepo = {
    findOne: jest.fn().mockResolvedValue({ name: 'Sample vendor' }),
  };
  service.notifications = {
    createSystemNotification: jest.fn().mockResolvedValue({}),
  };
  service.workflow = {
    lock: jest.fn(),
    saveDraft: jest.fn(async (_user, _key, calculate, before) => {
      await before(manager);
      return { saved: await calculate(), version: { id: 'payroll' } };
    }),
  };
  return { service, query, manager };
}
describe('branch-approved contractor attendance', () => {
  it('passes device OT and its daily breakdown into the approval submission', async () => {
    const { service } = setup();
    const dailyAttendance = [{ date: '2026-09-01', days: 1, hours: 1.5 }];
    service.contractorDays = {
      summarise: jest.fn().mockResolvedValue({
        unpayable: [],
        rows: [
          {
            employeeCode: 'G001',
            daysWorked: 1,
            otHours: 1.5,
            attendanceDates: ['2026-09-01'],
            dailyAttendance,
          },
        ],
      }),
    };
    service.submitAttendanceRows = jest
      .fn()
      .mockResolvedValue({ status: 'PENDING' });
    await service.submitSystemAttendance(vendor, {
      branchId: 'branch',
      periodMonth: '2026-09',
    });
    expect(service.submitAttendanceRows).toHaveBeenCalledWith(
      vendor,
      expect.objectContaining({
        rows: [
          {
            employee_code: 'G001',
            days_worked: 1,
            ot_hours: 1.5,
            daily_attendance: dailyAttendance,
          },
        ],
      }),
      'SYSTEM',
    );
  });
  it.each(['CONTRACTOR', 'CRM', 'ADMIN', 'AUDITOR', 'CLIENT', 'CCO'])(
    '%s cannot approve attendance',
    async (role) => {
      const { service, query } = setup();
      await expect(
        service.reviewAttendance(
          { ...branch, roleCode: role },
          'batch',
          'approve',
          'Checked attendance',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(query).not.toHaveBeenCalled();
    },
  );
  it('denies another branch even in the same client', async () => {
    const { service } = setup();
    await expect(
      service.reviewAttendance(
        { ...branch, branchIds: ['other'] },
        'batch',
        'approve',
        'Checked attendance',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.computeOne).not.toHaveBeenCalled();
  });
  it.each([
    { status: 'APPROVED' },
    { status: 'RETURNED' },
    { is_current: false },
  ])('rejects stale review %j', async (patch) => {
    const { service } = setup({ ...record(), ...patch });
    await expect(
      service.reviewAttendance(
        branch,
        'batch',
        'approve',
        'Checked attendance',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(service.computeOne).not.toHaveBeenCalled();
  });
  it('calculates the stored snapshot only after branch approval', async () => {
    const { service, query } = setup();
    const result = await service.reviewAttendance(
      branch,
      'batch',
      'approve',
      'Checked attendance',
    );
    expect(result.status).toBe('APPROVED');
    expect(
      query.mock.calls.some(([sql]) =>
        sql.startsWith('UPDATE contractor_attendance'),
      ),
    ).toBe(true);
    expect(service.computeOne).toHaveBeenCalledWith(
      'client',
      'vendor',
      'branch',
      '2026-09',
      null,
      1,
      { employee_code: 'G001', days_worked: 30 },
    );
  });
  it('returns attendance without calculating payroll', async () => {
    const { service } = setup();
    await service.reviewAttendance(
      branch,
      'batch',
      'return',
      'Missing payable days',
    );
    expect(service.workflow.saveDraft).not.toHaveBeenCalled();
  });
  it('submits registered employees for approval without computing wages', async () => {
    const { service, query } = setup();
    const result = await service.computeMcdRows(vendor, {
      branchId: 'branch',
      periodMonth: '2026-09',
      rows: [{ employee_code: 'G001', days_worked: 30 }],
    });
    expect(result.status).toBe('PENDING');
    expect(service.computeOne).not.toHaveBeenCalled();
    const call = query.mock.calls.find(([sql]) =>
      sql.startsWith('INSERT INTO contractor_attendance'),
    ) as any;
    expect(JSON.parse(call[1][4])).toEqual([
      { employee_code: 'G001', employee_name: 'Sample guard', days_worked: 30 },
    ]);
    expect(call[1][6]).toBe('EXCEL');
  });
  it('rejects unregistered workers before persisting', async () => {
    const { service, query } = setup();
    service.findEmployee.mockResolvedValue(null);
    await expect(
      service.computeMcdRows(vendor, {
        branchId: 'branch',
        periodMonth: '2026-09',
        rows: [{ employee_code: 'G001', days_worked: 30 }],
      }),
    ).rejects.toThrow('Register');
    expect(query).not.toHaveBeenCalled();
  });
  it('applies every assigned branch when listing pending attendance', async () => {
    const { service, query } = setup();
    await service.listAttendance(
      { ...branch, branchIds: ['branch', 'branch2'] },
      { periodMonth: '2026-09' },
    );
    expect((query.mock.calls[0] as any)[1]).toEqual([
      'client',
      ['branch', 'branch2'],
      '2026-09',
    ]);
  });
});

describe('CRM alerts after branch approval', () => {
  it.each(['NO_QUOTATION', 'MISMATCH'])(
    'alerts CRM for committed %s rows only',
    async (status) => {
      const { service } = setup();
      const mismatch = {
        rowNumber: 2,
        employeeName: 'Sample guard',
        matchStatus: status,
        mismatchReason: 'Quotation requires CRM review',
      };
      let commit: (result: any) => void;
      service.workflow.saveDraft.mockImplementation(
        () =>
          new Promise((resolve) => {
            commit = resolve;
          }),
      );
      const approval = service.reviewAttendance(
        branch,
        'batch',
        'approve',
        'Attendance checked',
      );
      // Let scope checks finish and the transaction begin without resolving it.
      await new Promise((resolve) => setImmediate(resolve));
      expect(
        service.notifications.createSystemNotification,
      ).not.toHaveBeenCalled();
      commit!({
        saved: [
          {
            rowNumber: 1,
            employeeName: 'Matched worker',
            matchStatus: 'MATCHED',
          },
          mismatch,
        ],
        version: { id: 'payroll' },
      });
      await approval;
      expect(
        service.notifications.createSystemNotification,
      ).toHaveBeenCalledTimes(1);
      expect(
        service.notifications.createSystemNotification,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          clientId: 'client',
          branchId: 'branch',
          priority: 1,
          subject: 'Contractor MCD wage mismatch - Sample vendor - 2026-09',
          message: 'Row 2: Sample guard - Quotation requires CRM review',
        }),
      );
    },
  );
  it('does not alert for matched payroll', async () => {
    const { service } = setup();
    await service.reviewAttendance(
      branch,
      'batch',
      'approve',
      'Attendance checked',
    );
    expect(
      service.notifications.createSystemNotification,
    ).not.toHaveBeenCalled();
  });
  it('does not alert when payroll fails to commit', async () => {
    const { service } = setup();
    service.workflow.saveDraft.mockRejectedValue(
      new Error('Calculation failed'),
    );
    await expect(
      service.reviewAttendance(
        branch,
        'batch',
        'approve',
        'Attendance checked',
      ),
    ).rejects.toThrow('Calculation failed');
    expect(
      service.notifications.createSystemNotification,
    ).not.toHaveBeenCalled();
  });
  it('does not alert when attendance is returned', async () => {
    const { service } = setup();
    await service.reviewAttendance(
      branch,
      'batch',
      'return',
      'Attendance incomplete',
    );
    expect(
      service.notifications.createSystemNotification,
    ).not.toHaveBeenCalled();
  });
});

describe('branch attendance corrections', () => {
  it('retains original attendance and calculates only branch-approved corrections', async () => {
    const batch = record();
    const { service, query } = setup(batch);
    await service.reviewAttendance(
      branch,
      'batch',
      'approve',
      'Corrected verified payable days',
      [{ employee_code: 'G001', days_worked: 28, ot_hours: 2 }],
    );
    expect(batch.rows_snapshot[0].days_worked).toBe(30);
    expect(service.computeOne.mock.calls[0][6]).toMatchObject({
      days_worked: 28,
      ot_hours: 2,
    });
    expect(
      query.mock.calls.some(([sql]) => sql.includes('approved_rows_snapshot')),
    ).toBe(true);
  });
  it('rejects corrections to a worker not in the submitted batch', async () => {
    const { service } = setup();
    await expect(
      service.reviewAttendance(
        branch,
        'batch',
        'approve',
        'Checked attendance',
        [{ employee_code: 'OTHER', days_worked: 28 }],
      ),
    ).rejects.toThrow('correction');
  });
  it('rejects impossible dates and nonreconciling daily ledgers', () => {
    const { service } = setup();
    expect(() =>
      service.validateDatedAttendance(
        [{ date: '2026-09-31', days: 1 }],
        '2026-09',
        1,
        0,
      ),
    ).toThrow('Invalid');
    expect(() =>
      service.validateDatedAttendance(
        [{ date: '2026-09-01', days: 1 }],
        '2026-09',
        2,
        0,
      ),
    ).toThrow('reconcile');
  });
});

describe('branch reviewer pulls device attendance for a vendor', () => {
  const VENDOR = '11111111-1111-4111-8111-111111111111';
  const BRANCH = '22222222-2222-4222-8222-222222222222';
  const reviewer = { ...branch, branchIds: [BRANCH] };
  const input = {
    contractorUserId: VENDOR,
    branchId: BRANCH,
    periodMonth: '2026-09',
  };
  const withPunches = (overrides: Record<string, unknown> = {}) => {
    const built = setup();
    built.service.contractorDays = {
      summarise: jest.fn().mockResolvedValue({
        unpayable: [],
        rows: [
          {
            employeeCode: 'G001',
            daysWorked: 2,
            otHours: 0,
            attendanceDates: ['2026-09-01', '2026-09-02'],
          },
        ],
        ...overrides,
      }),
    };
    return built;
  };

  it('queues the vendor’s device days as pending, recording the reviewer as submitter', async () => {
    const { service, query } = withPunches();
    const result = await service.submitDeviceAttendanceForContractor(
      reviewer,
      input,
    );
    expect(result.status).toBe('PENDING');
    expect(service.computeOne).not.toHaveBeenCalled();
    expect(service.contractorDays.summarise).toHaveBeenCalledWith(
      'client',
      '2026-09-01',
      '2026-09-30',
      VENDOR,
      BRANCH,
    );
    expect(service.scope.assertBranchAllowed).toHaveBeenCalledWith(
      reviewer,
      BRANCH,
    );
    expect(service.assertContractorLinked).toHaveBeenCalledWith(
      'client',
      VENDOR,
      BRANCH,
    );
    const call = query.mock.calls.find(([sql]) =>
      sql.startsWith('INSERT INTO contractor_attendance'),
    ) as any;
    // client, vendor, branch, month, rows, submitted_by, source
    expect(call[1].slice(0, 4)).toEqual(['client', VENDOR, BRANCH, '2026-09']);
    expect(call[1][5]).toBe('reviewer');
    expect(call[1][6]).toBe('SYSTEM');
    expect(JSON.parse(call[1][4])[0]).toMatchObject({
      employee_code: 'G001',
      days_worked: 2,
    });
  });

  it('refuses anyone who is not a branch reviewer', async () => {
    const { service, query } = withPunches();
    for (const user of [
      vendor,
      { ...branch, roleCode: 'CLIENT', userType: 'MASTER' },
      { ...branch, roleCode: 'CRM' },
    ])
      await expect(
        service.submitDeviceAttendanceForContractor(user, input),
      ).rejects.toBeInstanceOf(ForbiddenException);
    expect(query).not.toHaveBeenCalled();
  });

  it('refuses a branch the reviewer is not assigned to', async () => {
    const { service, query } = withPunches();
    service.scope.assertBranchAllowed.mockRejectedValue(
      new ForbiddenException('Branch not allowed'),
    );
    await expect(
      service.submitDeviceAttendanceForContractor(reviewer, input),
    ).rejects.toThrow('Branch not allowed');
    expect(service.contractorDays.summarise).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it('refuses a vendor not linked to that branch', async () => {
    const { service, query } = withPunches();
    service.assertContractorLinked.mockRejectedValue(
      new Error('Contractor is not linked to this client/branch'),
    );
    await expect(
      service.submitDeviceAttendanceForContractor(reviewer, input),
    ).rejects.toThrow('not linked');
    expect(query).not.toHaveBeenCalled();
  });

  it('rejects malformed ids and months before touching anything', async () => {
    const { service } = withPunches();
    for (const bad of [
      { ...input, contractorUserId: 'vendor' },
      { ...input, branchId: '' },
      { ...input, periodMonth: '2026-13' },
    ])
      await expect(
        service.submitDeviceAttendanceForContractor(reviewer, bad),
      ).rejects.toThrow('Select a vendor');
    expect(service.scope.assertBranchAllowed).not.toHaveBeenCalled();
  });

  it('does not replace attendance already waiting for review', async () => {
    const { service, query } = withPunches();
    (query as jest.Mock).mockImplementation(async (sql: string) =>
      sql.includes("status='PENDING'") ? [{ id: 'vendor-sheet' }] : [],
    );
    await expect(
      service.submitDeviceAttendanceForContractor(reviewer, input),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(
      query.mock.calls.some(
        ([sql]) => sql.startsWith('UPDATE') || sql.startsWith('INSERT'),
      ),
    ).toBe(false);
  });

  it('says so when the device has no accepted punches or a worker has no employee ID', async () => {
    const none = withPunches({ rows: [] });
    await expect(
      none.service.submitDeviceAttendanceForContractor(reviewer, input),
    ).rejects.toThrow('No accepted device punches');
    const unpayable = withPunches({ unpayable: [{ employeeCode: null }] });
    await expect(
      unpayable.service.submitDeviceAttendanceForContractor(reviewer, input),
    ).rejects.toThrow('Assign employee IDs');
    expect(none.query).not.toHaveBeenCalled();
    expect(unpayable.query).not.toHaveBeenCalled();
  });

  it('still refuses a reviewer uploading the vendor’s Excel sheet', async () => {
    const { service } = withPunches();
    await expect(
      service.computeMcdRows(reviewer, {
        ...input,
        clientId: 'client',
        rows: [{ employee_code: 'G001', days_worked: 30 }],
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('lists only vendors at the reviewer’s own branches', async () => {
    const { service, query } = setup();
    await service.listDeviceAttendanceSources({
      ...branch,
      branchIds: [BRANCH],
    });
    expect((query.mock.calls[0] as any)[1]).toEqual(['client', [BRANCH]]);
    query.mockClear();
    expect(await service.listDeviceAttendanceSources(vendor)).toEqual({
      data: [],
    });
    expect(
      await service.listDeviceAttendanceSources({ ...branch, branchIds: [] }),
    ).toEqual({ data: [] });
    expect(query).not.toHaveBeenCalled();
  });
});
