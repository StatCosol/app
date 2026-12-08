import { ForbiddenException, NotFoundException } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PassThrough } from 'stream';
import { PayrollRegistersService } from './payroll-registers.service';
import { ReqUser } from '../access/access-scope.service';
import { REGISTER_FORMS } from './register-library/register-catalogue';
import { legalRegisterType } from './register-library/register-identity';

describe('Register downloads in LegitX and BranchDesk', () => {
  const clientId = 'client-a',
    branchId = 'branch-a';
  const legalType = legalRegisterType(REGISTER_FORMS[0].id);
  let fixtureDir: string, filePath: string;
  const bytes = Buffer.from('prepared register evidence');
  beforeAll(() => {
    fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'register-downloads-'));
    filePath = path.join(fixtureDir, 'register.xlsx');
    fs.writeFileSync(filePath, bytes);
  });
  afterAll(() => {
    fs.unlinkSync(filePath);
    fs.rmdirSync(fixtureDir);
  });
  const user = (userType = 'BRANCH') =>
    ({
      id: 'user-a',
      userId: 'user-a',
      roleCode: 'CLIENT',
      clientId,
      userType,
      branchIds: [branchId],
    }) as ReqUser;
  function setup(changes: any = {}, settings: any = {}) {
    const row = {
      id: 'register-a',
      clientId,
      branchId,
      title: 'Register',
      registerType: legalType,
      payrollInputId: null,
      approvalStatus: 'APPROVED',
      filePath,
      fileName: 'register.xlsx',
      fileType:
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      periodYear: 2026,
      periodMonth: 9,
      ...changes,
    };
    const qb: any = {};
    for (const method of [
      'where',
      'andWhere',
      'orderBy',
      'limit',
      'select',
      'addSelect',
      'groupBy',
    ])
      qb[method] = jest.fn(() => qb);
    qb.getMany = jest.fn(async () => [row]);
    qb.getRawMany = jest.fn(async () => [
      { status: row.approvalStatus, count: 1 },
    ]);
    const repo = {
      findOne: jest.fn(async () => row),
      createQueryBuilder: jest.fn(() => qb),
    };
    const service = new PayrollRegistersService(
      repo as any,
      {} as any,
      {} as any,
      {} as any,
      {
        findOne: jest.fn(async () => ({
          settings: {
            allowBranchPayrollAccess: true,
            allowBranchWageRegisters: true,
            allowBranchSalaryRegisters: true,
            ...settings,
          },
        })),
      } as any,
      {} as any,
    );
    return { service, qb, repo, row };
  }
  it.each(['MASTER', 'BRANCH'])(
    'lists library files as generated and downloads bytes for %s',
    async (userType) => {
      const { service } = setup();
      expect(
        (await service.clientListRegistersRecords(user(userType), {}))[0],
      ).toMatchObject({
        sourceType: 'GENERATED',
        payrollInputId: null,
        legalIdentity: expect.any(Object),
      });
      expect(
        (await service.downloadRegisterForClient(user(userType), 'register-a'))
          .buffer,
      ).toEqual(bytes);
    },
  );
  it.each(['MASTER', 'BRANCH'])(
    'exposes replacement generation time and falls back for legacy files (%s)',
    async (userType) => {
      const createdAt = new Date('2026-09-01T00:00:00Z');
      const generatedAt = new Date('2026-10-01T08:30:00Z');
      const replacement = (
        await setup({
          createdAt,
          generatedAt,
        }).service.clientListRegistersRecords(user(userType), {})
      )[0];
      expect(replacement).toMatchObject({ createdAt, generatedAt });
      const legacy = (
        await setup({
          createdAt,
          generatedAt: null,
        }).service.clientListRegistersRecords(user(userType), {})
      )[0];
      expect(legacy).toMatchObject({ createdAt, generatedAt: createdAt });
    },
  );
  it('distinguishes manual uploads and legacy payroll-generated files', async () => {
    expect(
      (
        await setup({ registerType: null }).service.clientListRegistersRecords(
          user('MASTER'),
          {},
        )
      )[0].sourceType,
    ).toBe('MANUAL');
    expect(
      (
        await setup({
          registerType: null,
          payrollInputId: 'input-a',
        }).service.clientListRegistersRecords(user('MASTER'), {})
      )[0].sourceType,
    ).toBe('GENERATED');
  });
  it('restricts branch lists to the client, assigned and enabled branches, approval and selected source', async () => {
    const { service, qb } = setup(
      {},
      { payrollBranchScope: 'SELECTED', payrollAllowedBranchIds: [branchId] },
    );
    await service.clientListRegistersRecords(user(), {
      sourceType: 'GENERATED',
      periodYear: 2026,
      periodMonth: 9,
    });
    expect(qb.where).toHaveBeenCalledWith('r.client_id = :cid', {
      cid: clientId,
    });
    expect(qb.andWhere).toHaveBeenCalledWith(
      'r.branch_id IN (:...userBranches)',
      { userBranches: [branchId] },
    );
    expect(qb.andWhere).toHaveBeenCalledWith(
      'r.branch_id IN (:...enabledBranches)',
      { enabledBranches: [branchId] },
    );
    expect(qb.andWhere).toHaveBeenCalledWith('r.approval_status = :approved', {
      approved: 'APPROVED',
    });
    expect(qb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining("'LEGAL_'"),
    );
  });
  it.each([
    { clientId: 'other' },
    { branchId: 'other' },
    { branchId: null },
    { approvalStatus: 'PENDING' },
  ])(
    'rejects a register outside the branch download scope: %j',
    async (changes) => {
      await expect(
        setup(changes).service.downloadRegisterForClient(user(), 'register-a'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    },
  );
  it.each([
    { allowBranchPayrollAccess: false },
    { payrollBranchScope: 'SELECTED', payrollAllowedBranchIds: [] },
    { allowBranchWageRegisters: false },
    { allowBranchSalaryRegisters: false },
  ])('enforces download settings: %j', async (settings) => {
    await expect(
      setup(
        { title: 'Wage and salary register' },
        settings,
      ).service.downloadRegisterForClient(user(), 'register-a'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('restricts an integrated legal wage form even when its title omits wage', async () => {
    const integratedType = legalRegisterType(
      REGISTER_FORMS.find((f) => f.actCode === 'TS_SHOPS_1988')!.id,
    );
    const { service, qb } = setup(
      { title: 'Integrated register', registerType: integratedType },
      { allowBranchWageRegisters: false },
    );
    await expect(
      service.downloadRegisterForClient(user(), 'register-a'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await service.clientListRegistersRecords(user(), {});
    expect(qb.andWhere).toHaveBeenCalledWith(
      "COALESCE(r.register_type,'') NOT IN (:...restrictedWageTypes)",
      { restrictedWageTypes: expect.arrayContaining([integratedType]) },
    );
  });
  it('reports a missing file as unavailable, with regeneration instructions', async () => {
    await expect(
      setup({
        filePath: path.join(fixtureDir, 'missing.xlsx'),
      }).service.downloadRegisterForClient(user(), 'register-a'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
  it.each(['MASTER', 'BRANCH'])(
    'returns status counts without pending evidence details for %s',
    async (userType) => {
      const { service, qb } = setup();
      qb.getRawMany.mockResolvedValue([
        { status: 'APPROVED', count: 3 },
        { status: 'PENDING', count: 16 },
        { status: 'REJECTED', count: 2 },
      ]);
      expect(
        await service.clientRegistersAvailability(user(userType), {}),
      ).toEqual({ total: 21, approved: 3, pending: 16, rejected: 2 });
      expect(qb.getMany).not.toHaveBeenCalled();
      expect(qb.andWhere).not.toHaveBeenCalledWith(
        'r.approval_status = :approved',
        expect.anything(),
      );
      expect(qb.orderBy).toHaveBeenLastCalledWith();
    },
  );
  it('keeps status counts within client, assigned/enabled branch and selected period/source', async () => {
    const { service, qb } = setup(
      {},
      { payrollBranchScope: 'SELECTED', payrollAllowedBranchIds: [branchId] },
    );
    await service.clientRegistersAvailability(user(), {
      branchId,
      category: 'REGISTER',
      periodYear: 2026,
      periodMonth: 3,
      sourceType: 'GENERATED',
      search: 'wages',
    });
    expect(qb.where).toHaveBeenCalledWith('r.client_id = :cid', {
      cid: clientId,
    });
    expect(qb.andWhere).toHaveBeenCalledWith(
      'r.branch_id IN (:...userBranches)',
      { userBranches: [branchId] },
    );
    expect(qb.andWhere).toHaveBeenCalledWith(
      'r.branch_id IN (:...enabledBranches)',
      { enabledBranches: [branchId] },
    );
    expect(qb.andWhere).toHaveBeenCalledWith('r.branch_id = :b', {
      b: branchId,
    });
    expect(qb.andWhere).toHaveBeenCalledWith('r.period_month = :m', { m: 3 });
    expect(qb.andWhere).toHaveBeenCalledWith('r.period_year = :y', { y: 2026 });
    expect(qb.andWhere).toHaveBeenCalledWith('r.category = :cat', {
      cat: 'REGISTER',
    });
    expect(qb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining("'LEGAL_'"),
    );
    expect(qb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('ILIKE :s'),
      { s: '%wages%' },
    );
  });
  it('does not allow request flags to disable approval for branch lists', async () => {
    const { service, qb } = setup();
    await service.clientListRegistersRecords(user(), {
      approvedOnly: false,
      includeUnapproved: true,
    });
    expect(qb.andWhere).toHaveBeenCalledWith('r.approval_status = :approved', {
      approved: 'APPROVED',
    });
  });
  it.each([
    { allowBranchPayrollAccess: false },
    { payrollBranchScope: 'SELECTED', payrollAllowedBranchIds: [] },
  ])('enforces branch access for approval counts: %j', async (settings) => {
    await expect(
      setup({}, settings).service.clientRegistersAvailability(user(), {}),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('requires assigned branches for approval counts', async () => {
    await expect(
      setup().service.clientRegistersAvailability(
        { ...user(), branchIds: [] },
        {},
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('produces a readable ZIP with generated source labels and original evidence bytes', async () => {
    const { service } = setup();
    const response = Object.assign(new PassThrough(), { setHeader: jest.fn() });
    const chunks: Buffer[] = [];
    response.on('data', (chunk) => chunks.push(chunk));
    const ended = new Promise<void>((resolve, reject) => {
      response.on('end', resolve);
      response.on('error', reject);
    });
    await service.streamClientRegistersPack(
      user(),
      { sourceType: 'GENERATED' },
      response as any,
    );
    await ended;
    const zip = await require('unzipper').Open.buffer(Buffer.concat(chunks));
    expect(zip.files).toHaveLength(1);
    expect(zip.files[0].path).toContain('_generated_');
    expect(await zip.files[0].buffer()).toEqual(bytes);
  });

  it('enforces client assignment on payrollUploadRegisterRecord and CRM register listing', async () => {
    const assertPayrollAccessToClient = jest
      .fn()
      .mockRejectedValueOnce(
        new ForbiddenException('Payroll user not assigned to this client'),
      );
    const getAssignedClientIds = jest.fn().mockResolvedValue(['client-a']);
    const rrRepo = { create: jest.fn(), save: jest.fn() };
    const svc = new PayrollRegistersService(
      rrRepo as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { assertPayrollAccessToClient, getAssignedClientIds } as any,
    );

    const payrollUser = {
      id: 'p1',
      userId: 'p1',
      roleCode: 'PAYROLL',
    } as ReqUser;
    await expect(
      svc.payrollUploadRegisterRecord(
        payrollUser,
        { clientId: 'foreign-client', title: 'PF Challan' },
        {
          originalname: 'ecr.txt',
          path: '/tmp/ecr.txt',
          mimetype: 'text/plain',
          size: 100,
        } as any,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(rrRepo.save).not.toHaveBeenCalled();

    const crmUser = { id: 'crm1', userId: 'crm1', roleCode: 'CRM' } as ReqUser;
    await expect(
      svc.payrollListRegistersRecords(crmUser, { clientId: 'foreign-client' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const scoped = await svc.payrollListRegistersRecords(crmUser, {});
    expect(scoped).toEqual({ ids: ['client-a'], q: {} });
  });
});
