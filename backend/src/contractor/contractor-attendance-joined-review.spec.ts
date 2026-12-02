import { ConflictException, ForbiddenException } from '@nestjs/common';
import { ContractorComputationService } from './contractor-computation.service';
import { ContractorPayrollWorkflowService } from './contractor-payroll-workflow.service';

/**
 * Ask StatCo confirms an attendance review inside its own transaction. The
 * review must then write only through that transaction, open none of its own,
 * and hold back everything that needs the commit until the caller says so.
 */
const branch = {
  id: 'reviewer',
  clientId: 'client',
  roleCode: 'BRANCH_DESK',
  branchIds: ['branch'],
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

function setup(batch = record(), computed: any = { matchStatus: 'MATCHED' }) {
  const service: any = new (ContractorComputationService as any)(
    ...new Array(13).fill({}),
  );
  const answer = async (sql: string) =>
    sql.startsWith('SELECT * FROM contractor_attendance') ? [batch] : [];
  // The service's own connection: nothing may be written through it.
  const own: any = { query: jest.fn(answer), transaction: jest.fn() };
  // The caller's transaction.
  const joined: any = { query: jest.fn(answer) };
  service.computationRepo = { manager: own };
  service.scope = { assertBranchAllowed: jest.fn() };
  service.computeOne = jest.fn().mockResolvedValue(computed);
  service.settleCompOff = jest.fn();
  service.notifyCrm = jest.fn();
  service.reconciliation = { checkPeriod: jest.fn().mockResolvedValue({}) };
  service.logger = { warn: jest.fn() };
  service.workflow = {
    lock: jest.fn(),
    precheckQuietly: jest.fn(),
    saveDraft: jest.fn(async (_user, _key, calculate, before, manager) => {
      await before(manager);
      return { saved: await calculate(), version: { id: 'payroll' } };
    }),
  };
  return { service, own, joined };
}
const writes = (manager: any) =>
  manager.query.mock.calls.filter(([sql]: [string]) =>
    /^(UPDATE|INSERT|DELETE)/.test(sql),
  );

describe('contractor attendance review inside a caller transaction', () => {
  it('previews without writing, and locks the batch in the caller transaction', async () => {
    const { service, own, joined } = setup();
    const result = await service.reviewAttendance(
      branch,
      'batch',
      'approve',
      'Checked attendance',
      undefined,
      { manager: joined, previewOnly: true },
    );
    expect(result.batch.period_month).toBe('2026-09');
    expect(result.rows).toEqual([{ employee_code: 'G001', days_worked: 30 }]);
    // Read, then the payroll period lock, then the row lock: the page's order.
    expect(joined.query.mock.calls[0][0]).not.toMatch(/FOR UPDATE/);
    expect(joined.query.mock.calls[1][0]).toMatch(/FOR UPDATE$/);
    expect(service.workflow.lock).toHaveBeenCalledWith(
      joined,
      expect.objectContaining({ period_month: '2026-09' }),
    );
    expect(service.workflow.lock.mock.invocationCallOrder[0]).toBeLessThan(
      joined.query.mock.invocationCallOrder[1],
    );
    expect(writes(joined)).toEqual([]);
    expect(own.query).not.toHaveBeenCalled();
    expect(service.workflow.saveDraft).not.toHaveBeenCalled();
    expect(service.computeOne).not.toHaveBeenCalled();
  });

  it.each([
    { status: 'APPROVED' },
    { status: 'RETURNED' },
    { is_current: false },
  ])(
    'refuses a preview of attendance that is no longer pending %j',
    async (patch) => {
      const { service, joined } = setup({ ...record(), ...patch });
      await expect(
        service.reviewAttendance(
          branch,
          'batch',
          'approve',
          'Checked attendance',
          undefined,
          {
            manager: joined,
            previewOnly: true,
          },
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    },
  );

  it('keeps the page rules: role, branch and remarks are checked before anything is read', async () => {
    const { service, joined } = setup();
    const call = (user: any, remarks = 'Checked attendance') =>
      service.reviewAttendance(user, 'batch', 'approve', remarks, undefined, {
        manager: joined,
        previewOnly: true,
      });
    await expect(
      call({ ...branch, roleCode: 'CLIENT' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(call(branch, 'ok')).rejects.toThrow(/remarks/);
    expect(joined.query).not.toHaveBeenCalled();
    await expect(
      call({ ...branch, branchIds: ['other'] }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    // A batch the user may not review is never locked.
    expect(service.workflow.lock).not.toHaveBeenCalled();
    expect(
      joined.query.mock.calls.every(
        ([sql]: [string]) => !/FOR UPDATE/.test(sql),
      ),
    ).toBe(true);
  });

  it('approves through the caller transaction and holds notifications until it commits', async () => {
    const { service, own, joined } = setup(record(), {
      matchStatus: 'MISMATCH',
    });
    const result = await service.reviewAttendance(
      branch,
      'batch',
      'approve',
      'Checked attendance',
      undefined,
      { manager: joined },
    );
    expect(result).toMatchObject({ id: 'batch', status: 'APPROVED', total: 1 });
    // The draft save was told to join, and the approval was written there.
    expect(service.workflow.saveDraft.mock.calls[0][4]).toBe(joined);
    expect(writes(joined).map(([sql]: [string]) => sql.slice(0, 40))).toEqual([
      'UPDATE contractor_attendance_batches SET',
    ]);
    expect(own.query).not.toHaveBeenCalled();
    expect(own.transaction).not.toHaveBeenCalled();
    expect(service.settleCompOff.mock.calls[0][0]).toBe(joined);
    // Nothing that needs the commit has run yet.
    expect(service.notifyCrm).not.toHaveBeenCalled();
    expect(service.reconciliation.checkPeriod).not.toHaveBeenCalled();
    expect(service.workflow.precheckQuietly).not.toHaveBeenCalled();
    await result.afterCommit();
    expect(service.workflow.precheckQuietly).toHaveBeenCalledWith(
      branch,
      'payroll',
    );
    expect(service.notifyCrm).toHaveBeenCalledTimes(1);
    expect(service.reconciliation.checkPeriod).toHaveBeenCalledTimes(1);
  });

  it('returns attendance through the caller transaction without calculating payroll', async () => {
    const { service, own, joined } = setup();
    const result = await service.reviewAttendance(
      branch,
      'batch',
      'return',
      'Missing payable days',
      undefined,
      { manager: joined },
    );
    expect(result).toEqual({ id: 'batch', status: 'RETURNED' });
    expect(service.workflow.lock).toHaveBeenCalledWith(
      joined,
      expect.anything(),
    );
    expect(writes(joined).length).toBe(1);
    expect(writes(joined)[0][1][1]).toBe('RETURNED');
    expect(own.transaction).not.toHaveBeenCalled();
    expect(service.workflow.saveDraft).not.toHaveBeenCalled();
  });

  it('leaves the approvals page path as it was: own transaction, checks run before it returns', async () => {
    const { service, own } = setup(record(), { matchStatus: 'MISMATCH' });
    own.transaction.mockImplementation((fn: any) => fn(own));
    service.workflow.saveDraft.mockImplementation(
      async (_u: any, _k: any, calculate: any, before: any, manager: any) => {
        expect(manager).toBeUndefined();
        await before(own);
        return { saved: await calculate(), version: { id: 'payroll' } };
      },
    );
    const result = await service.reviewAttendance(
      branch,
      'batch',
      'approve',
      'Checked attendance',
    );
    expect(result).toEqual({
      id: 'batch',
      status: 'APPROVED',
      total: 1,
      version: { id: 'payroll' },
    });
    expect(own.query.mock.calls[0][0]).not.toMatch(/FOR UPDATE$/);
    expect(service.notifyCrm).toHaveBeenCalledTimes(1);
    expect(service.reconciliation.checkPeriod).toHaveBeenCalledTimes(1);
  });
});

describe('contractor payroll draft save', () => {
  function workflow() {
    const service: any = new (ContractorPayrollWorkflowService as any)(
      ...new Array(6).fill({}),
    );
    const rowsRepo = {
      createQueryBuilder: () => ({
        delete: () => ({ where: () => ({ execute: async () => ({}) }) }),
      }),
      save: jest.fn(async (rows: any[]) => rows),
    };
    const make = () => ({
      query: jest.fn(async (sql: string) =>
        sql.startsWith('INSERT INTO contractor_payroll_versions')
          ? [{ id: 'v1', version: 1 }]
          : [],
      ),
      getRepository: () => rowsRepo,
    });
    const own: any = make();
    own.transaction = jest.fn((fn: any) => fn(own));
    const joined: any = make();
    service.repo = { manager: own };
    service.precheck = { checkQuietly: jest.fn() };
    service.event = jest.fn();
    service.summary = (version: any) => ({ id: version.id });
    return { service, own, joined };
  }
  const key = {
    client_id: 'c',
    branch_id: 'b',
    contractor_user_id: 'v',
    period_month: '2026-09',
  };
  const user = { id: 'reviewer' } as any;

  it('joins the caller transaction and leaves the pre-release check to the caller', async () => {
    const { service, own, joined } = workflow();
    const result = await service.saveDraft(
      user,
      key,
      async () => [{ id: 'row' }],
      undefined,
      joined,
    );
    expect(result.version).toEqual({ id: 'v1' });
    expect(own.transaction).not.toHaveBeenCalled();
    expect(own.query).not.toHaveBeenCalled();
    expect(joined.query).toHaveBeenCalled();
    expect(service.precheck.checkQuietly).not.toHaveBeenCalled();
    await service.precheckQuietly(user, 'v1');
    expect(service.precheck.checkQuietly).toHaveBeenCalledWith(
      'CONTRACTOR_VERSION',
      'v1',
      user,
    );
  });

  it('still opens its own transaction and runs the pre-release check when not joined', async () => {
    const { service, own } = workflow();
    await service.saveDraft(user, key, async () => [{ id: 'row' }]);
    expect(own.transaction).toHaveBeenCalledTimes(1);
    expect(service.precheck.checkQuietly).toHaveBeenCalledWith(
      'CONTRACTOR_VERSION',
      'v1',
      user,
    );
  });
});
