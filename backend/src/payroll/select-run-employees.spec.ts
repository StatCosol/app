import { validate } from 'class-validator';
import { CreatePayrollRunDto } from './dto/create-payroll-run.dto';
import { PayrollRunsService } from './payroll-runs.service';
import { selectRunEmployees } from './select-run-employees';

const first = '10000000-0000-4000-8000-000000000001';
const second = '10000000-0000-4000-8000-000000000002';
const other = '10000000-0000-4000-8000-000000000003';

describe('explicit payroll draft employees', () => {
  const candidates = [{ id: first }, { id: second }];
  it('retains the legacy default when no selection is supplied', () => {
    expect(selectRunEmployees(candidates)).toBe(candidates);
  });
  it('keeps only the requested employees in master order', () => {
    expect(selectRunEmployees(candidates, [second])).toEqual([candidates[1]]);
  });
  it.each(
    [[], [first, first], [other], Array(501).fill(first), null].map((ids) => ({
      ids,
    })),
  )(
    'rejects invalid or out-of-scope selections before creation: %j',
    ({ ids }) =>
      expect(() => selectRunEmployees(candidates, ids as any)).toThrow(),
  );
  it.each(
    [[first], [], [first, first], ['invalid'], null].map((ids) => ({ ids })),
  )('validates the request DTO selection %j', async ({ ids }) => {
    const dto = Object.assign(new CreatePayrollRunDto(), {
      clientId: other,
      periodYear: 2026,
      periodMonth: 10,
      employeeIds: ids,
    });
    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    // IsOptional permits null; the service deliberately rejects it.
    expect(errors.length === 0).toBe(
      ids === null || (ids.length === 1 && ids[0] === first),
    );
  });

  function service() {
    const svc: any = new (PayrollRunsService as any)();
    svc.scope = { assertPayrollAccessToClient: jest.fn(async () => undefined) };
    svc.runRepo = {
      findOne: jest.fn(async () => null),
      create: jest.fn((v) => v),
      save: jest.fn(async (v) => ({ ...v, id: 'new-draft' })),
    };
    svc.employeeRepo = {
      find: jest.fn(async () => [
        {
          id: first,
          employeeCode: 'E1',
          name: 'Synthetic One',
          branchId: 'branch',
        },
        {
          id: second,
          employeeCode: 'E2',
          name: 'Synthetic Two',
          branchId: 'branch',
        },
      ]),
    };
    svc.runEmployeeRepo = {
      create: jest.fn((v) => v),
      save: jest.fn(async (v) => v),
    };
    return svc;
  }
  const user = { id: 'payroll', roleCode: 'PAYROLL' };
  const dto = {
    clientId: 'client',
    branchId: 'branch',
    periodYear: 2026,
    periodMonth: 10,
    payrollCategory: 'REGULAR',
  };
  it('excludes explicit test-only employees consistently in preview and creation but keeps ambiguous names', async () => {
    const svc = service();
    svc.employeeRepo.find.mockResolvedValue([
      { id: first, employeeCode: 'E1', name: ' Synthetic Test Only: QA' },
      { id: second, employeeCode: 'TEST_002', name: 'Test' },
    ]);
    const preview = await svc.createPayrollRun(user, dto, true);
    expect(preview.employeeSnapshot.map((e: any) => e.id)).toEqual([second]);
    await expect(
      svc.createPayrollRun(user, { ...dto, employeeIds: [first] }),
    ).rejects.toThrow();
    expect(svc.runRepo.save).not.toHaveBeenCalled();
    await svc.createPayrollRun(user, dto);
    expect(
      svc.runEmployeeRepo.save.mock.calls[0][0].map((e: any) => e.employeeId),
    ).toEqual([second]);
  });
  it('does not create an empty normal run from a test-only roster', async () => {
    const svc = service();
    svc.employeeRepo.find.mockResolvedValue([
      { id: first, employeeCode: 'E1', name: 'TEST ONLY - Fixture' },
    ]);
    await expect(svc.createPayrollRun(user, dto)).rejects.toThrow(
      'Only test employees',
    );
    expect(svc.runRepo.save).not.toHaveBeenCalled();
    const preview = await svc.createPayrollRun(
      user,
      { ...dto, title: 'TEST ONLY: Preview' },
      true,
    );
    expect(preview.employeeCount).toBe(1);
  });
  it('validates against active employees in the authorized branch and category', async () => {
    const svc = service();
    const result = await svc.createPayrollRun(user, {
      ...dto,
      employeeIds: [second],
    });
    expect(svc.scope.assertPayrollAccessToClient).toHaveBeenCalledWith(
      user,
      'client',
    );
    expect(svc.employeeRepo.find).toHaveBeenCalledWith({
      where: {
        clientId: 'client',
        branchId: 'branch',
        isActive: true,
        payrollCategory: 'REGULAR',
      },
      order: { employeeCode: 'ASC' },
    });
    expect(result.status).toBe('DRAFT');
    expect(result.employeeCount).toBe(1);
    expect(
      svc.runEmployeeRepo.save.mock.calls[0][0].map((r: any) => r.employeeId),
    ).toEqual([second]);
  });
  it('does not create even an empty draft for a foreign/inactive employee', async () => {
    const svc = service();
    await expect(
      svc.createPayrollRun(user, { ...dto, employeeIds: [other] }),
    ).rejects.toThrow();
    expect(svc.runRepo.save).not.toHaveBeenCalled();
    expect(svc.runEmployeeRepo.save).not.toHaveBeenCalled();
  });
  it('does not read employees or create a run when client access fails', async () => {
    const svc = service();
    svc.scope.assertPayrollAccessToClient.mockRejectedValue(
      new Error('not assigned'),
    );
    await expect(
      svc.createPayrollRun(user, { ...dto, employeeIds: [first] }),
    ).rejects.toThrow();
    expect(svc.employeeRepo.find).not.toHaveBeenCalled();
    expect(svc.runRepo.save).not.toHaveBeenCalled();
  });
});
