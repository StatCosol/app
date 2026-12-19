import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resubmitUnchanged } from './register-review';
import { PayrollRegistersService } from './payroll-registers.service';

describe('CRM check before a register is published', () => {
  const file = path.join(os.tmpdir(), `register-review-${process.pid}.xlsx`);
  beforeAll(() => fs.writeFileSync(file, 'evidence'));
  afterAll(() => fs.unlinkSync(file));
  const as = (roleCode: string, over: object = {}) =>
    ({ id: roleCode.toLowerCase(), roleCode, ...over }) as any;

  function setup(over: object = {}, hasCrm = true) {
    const row: any = {
      id: 'r1',
      clientId: 'c1',
      branchId: 'b1',
      category: 'REGISTER',
      approvalStatus: 'PENDING',
      preparedByUserId: 'payroll',
      title: 'Muster roll',
      fileName: 'm.xlsx',
      filePath: file,
      periodYear: 2026,
      periodMonth: 11,
      ...over,
    };
    const qb: any = { getMany: jest.fn(async () => [row]) };
    for (const name of ['where', 'andWhere', 'orderBy'])
      qb[name] = jest.fn(() => qb);
    const repo: any = {
      findOne: jest.fn(async () => row),
      update: jest.fn(async () => ({ affected: 1 })),
      createQueryBuilder: () => qb,
    };
    repo.manager = {
      query: jest.fn(async (sql: string) =>
        /unnest/.test(sql) && hasCrm ? [{ id: 'c1' }] : [],
      ),
      getRepository: () => repo,
      transaction: (run: any) => run(repo.manager),
    };
    const scope = {
      assertPayrollAccessToClient: jest.fn(),
      getAssignedClientIds: jest.fn(async () => ['c1']),
    };
    const service = new PayrollRegistersService(
      repo,
      {} as any,
      {} as any,
      {} as any,
      { findOne: jest.fn(async () => null) } as any,
      scope as any,
    );
    const listed = async (user: any) =>
      (await service.payrollListRegistersFormatted(user, {
        clientId: 'c1',
      })) as any[];
    const version = async () => (await listed(as('CRM')))[0].reviewVersion;
    const tasks = () =>
      repo.manager.query.mock.calls.filter(([sql]: string[]) =>
        /INSERT INTO system_tasks|UPDATE system_tasks/.test(sql),
      );
    return { row, service, repo, scope, qb, listed, version, tasks };
  }

  it('lets the assigned CRM publish, and closes the task', async () => {
    const t = setup();
    await t.service.approveRegister(as('CRM'), 'r1', await t.version());
    expect(t.repo.update.mock.calls[0][1]).toMatchObject({
      approvalStatus: 'APPROVED',
      approvedByUserId: 'crm',
    });
    expect(t.tasks()[0][0]).toMatch(/'CLOSED'/);
  });

  it('refuses a CRM of another company', async () => {
    const t = setup();
    const v = await t.version();
    t.scope.assertPayrollAccessToClient.mockRejectedValue(
      new ForbiddenException(),
    );
    await expect(
      t.service.approveRegister(as('CRM'), 'r1', v),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(t.repo.update).not.toHaveBeenCalled();
  });

  it.each([
    ['PAYROLL', true],
    ['PAYROLL', false],
    ['ADMIN', true],
  ])('%s cannot publish (company has a CRM: %s)', async (role, hasCrm) => {
    const t = setup({}, hasCrm);
    const v = await t.version();
    await expect(
      t.service.approveRegister(as(role), 'r1', v),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      t.service.rejectRegister(as(role), 'r1', 'x', v),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect((await t.listed(as(role)))[0].canReview).toBe(false);
    expect(t.repo.update).not.toHaveBeenCalled();
  });

  it('lets Admin publish for a company without a CRM', async () => {
    const t = setup({}, false);
    expect((await t.listed(as('ADMIN')))[0].canReview).toBe(true);
    await t.service.approveRegister(as('ADMIN'), 'r1', await t.version());
    expect(t.repo.update).toHaveBeenCalled();
  });

  it('keeps Payroll approval for other saved files, and the CRM out of it', async () => {
    const t = setup({ category: 'RECORD' });
    const v = await t.version();
    await expect(
      t.service.approveRegister(as('CRM'), 'r1', v),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await t.service.approveRegister(as('PAYROLL'), 'r1', v);
    expect(t.repo.update).toHaveBeenCalled();
    expect(t.tasks()).toEqual([]);
  });

  it('returns a register to Payroll only with a reason, which the task keeps', async () => {
    const t = setup();
    const v = await t.version();
    await expect(
      t.service.rejectRegister(as('CRM'), 'r1', '  ', v),
    ).rejects.toBeInstanceOf(BadRequestException);
    await t.service.rejectRegister(as('CRM'), 'r1', ' OT missing ', v);
    const [, values] = t.tasks()[0];
    expect(values.slice(0, 5)).toEqual([
      'r1',
      'PAYROLL',
      'Correct register: Muster roll (11/2026)',
      'OT missing',
      'PAYROLL',
    ]);
  });

  it.each([
    ['PENDING', false, true],
    ['REJECTED', true, true],
    ['APPROVED', false, false],
  ])(
    'preparing an unchanged %s register: reset %s, task %s',
    async (status, reset, task) => {
      const query = jest.fn(async (sql: string) =>
        /FOR UPDATE/.test(sql) ? [{ status }] : [],
      );
      await resubmitUnchanged({ query } as any, { ...setup().row });
      const ran = (pattern: RegExp) =>
        query.mock.calls.some(([sql]) => pattern.test(sql));
      expect(ran(/UPDATE registers_records/)).toBe(reset);
      expect(ran(/INSERT INTO system_tasks/)).toBe(task);
    },
  );

  it('changes no task when the file changed during the check', async () => {
    const t = setup();
    const v = await t.version();
    t.repo.update.mockResolvedValue({ affected: 0 });
    await expect(
      t.service.approveRegister(as('CRM'), 'r1', v),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(t.tasks()).toEqual([]);
  });

  it.each([
    ['PENDING', {}, false],
    ['REJECTED', {}, false],
    ['APPROVED', {}, true],
    ['PENDING', { category: 'RECORD' }, true],
    ['PENDING', { preparedByUserId: 'client' }, true],
  ])('company download of a %s file %j: %s', async (status, over, allowed) => {
    const t = setup({ approvalStatus: status, ...over });
    const owner = as('CLIENT', { clientId: 'c1', userType: 'MASTER' });
    const download = t.service.downloadRegisterForClient(owner, 'r1');
    if (allowed) expect((await download).buffer.toString()).toBe('evidence');
    else await expect(download).rejects.toBeInstanceOf(ForbiddenException);
    await t.service.clientListRegistersRecords(owner, {});
    expect(t.qb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining("r.approval_status = 'APPROVED'"),
      { viewerId: 'client' },
    );
  });
});
