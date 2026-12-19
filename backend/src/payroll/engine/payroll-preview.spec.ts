import { PayrollEngineService } from './payroll-engine.service';
import { StructureResolverService } from './structure-resolver.service';
import { WageBaseService } from './wage-base.service';
import { RoundingService } from './rounding.service';

const scope = {
  clientId: 'client',
  branchId: 'branch',
  employeeId: null,
  departmentId: null,
  gradeId: null,
  asOfDate: '2026-10-04',
};
function fixture() {
  const structure = {
    id: 'draft',
    clientId: 'client',
    scopeType: 'TENANT',
    ruleSetId: 'rules',
    effectiveFrom: '2026-01-01',
    effectiveTo: null,
    isActive: false,
    approvalStatus: 'DRAFT',
  };
  const structureRepo = {
    findOne: jest.fn(async ({ where }) =>
      where.clientId === structure.clientId && where.id === structure.id
        ? structure
        : null,
    ),
  };
  const items = [
    {
      id: 'item',
      componentId: 'basic',
      calcMethod: 'FORMULA',
      formula: 'ACTUAL_GROSS',
      priority: 1,
    },
  ];
  const itemRepo = { find: jest.fn().mockResolvedValue(items) };
  const resolver = new StructureResolverService(
    structureRepo as any,
    itemRepo as any,
  );
  const service: PayrollEngineService = Object.assign(
    Object.create(PayrollEngineService.prototype),
    {
      setupRepo: {
        findOne: jest
          .fn()
          .mockResolvedValue({ pfEnabled: false, esiEnabled: false }),
      },
      compRepo: {
        find: jest
          .fn()
          .mockResolvedValue([
            { id: 'basic', code: 'BASIC', componentType: 'EARNING' },
          ]),
      },
      structureResolver: resolver,
      rulesetResolver: {
        resolveAndLoad: jest.fn().mockResolvedValue({ params: new Map() }),
      },
      resolveClientScheduledEmployment: jest.fn().mockResolvedValue(null),
      resolveMinWage: jest.fn().mockResolvedValue(13500),
      resolveWorkStateCode: jest.fn().mockResolvedValue(''),
      statutory: {
        compute: jest
          .fn()
          .mockReturnValue({ values: { PF_EMP: 1800, EPS_WAGES: 0 } }),
      },
      wageBase: new WageBaseService(),
      rounding: new RoundingService(),
    },
  );
  return { service, resolver, structure, structureRepo, itemRepo, items };
}

describe('Saved salary structure preview', () => {
  it.each([
    ['1', '8', 1000],
    ['2', '8', 2000],
    ['1', '8.5', 941],
  ])(
    'uses the saved multiplier %s and %s hour day in the OT preview',
    async (otMultiplier, otHoursPerDay, amount) => {
      const { service } = fixture();
      Object.assign(service, {
        setupRepo: {
          findOne: jest.fn().mockResolvedValue({
            wageBasisDays: 'CALENDAR_DAYS',
            otDaysInMonth: '26',
            otHoursPerDay,
            otMultiplier,
          }),
        },
      });
      const values = await service.previewEmployee({
        ...scope,
        structureId: 'draft',
        grossAmount: 20800,
        payableDays: 15.5,
        otHours: 10,
      });
      expect(values).toMatchObject({
        OT_AMOUNT: amount,
        GROSS: 10400 + Number(amount),
      });
    },
  );

  it.each([
    ['FIXED_26', 13, 12700],
    ['FIXED_26', 0, 0],
    ['CALENDAR_DAYS', 15.5, 12700],
  ])(
    'prorates ordinary earnings using %s with %s payable days',
    async (wageBasisDays, payableDays, expectedGross) => {
      const { service, items } = fixture();
      items.push({
        ...items[0],
        id: 'bonus-item',
        componentId: 'bonus',
        formula: '200',
        priority: 2,
      });
      const statutory = jest.fn(({ values }) => {
        expect(values.GROSS).toBe(expectedGross);
        expect(values.BASIC).toBe(payableDays === 0 ? 0 : 12500);
        expect(values.ATT_BONUS).toBe(payableDays === 0 ? 0 : 200);
        return { values: {} };
      });
      Object.assign(service, {
        setupRepo: { findOne: jest.fn().mockResolvedValue({ wageBasisDays }) },
        compRepo: {
          find: jest.fn().mockResolvedValue([
            { id: 'basic', code: 'BASIC', componentType: 'EARNING' },
            { id: 'bonus', code: 'ATT_BONUS', componentType: 'EARNING' },
          ]),
        },
        statutory: { compute: statutory },
      });
      const values = await service.previewEmployee({
        ...scope,
        structureId: 'draft',
        grossAmount: 25000,
        payableDays: Number(payableDays),
      });
      expect(values).toMatchObject({
        GROSS: expectedGross,
        NET_PAY: expectedGross,
        ACTUAL_GROSS: 25000,
      });
      expect(statutory).toHaveBeenCalled();
    },
  );

  it.each([
    [24, 25000],
    [24.5, 25200],
    [0, 25000],
  ])(
    'supplies sample attendance to formulas at %s worked days',
    async (workedDays, expectedGross) => {
      const { service, items } = fixture();
      items[0].formula =
        'ACTUAL_GROSS + IF(ACTUAL_GROSS <= 25000, IF(WORKED_DAYS >= 24.5, 200, 0), 0)';
      const values = await service.previewEmployee({
        ...scope,
        structureId: 'draft',
        grossAmount: 25000,
        workedDays,
        payableDays: 26,
      });
      expect(values).toMatchObject({
        WORKED_DAYS: workedDays,
        PAYABLE_DAYS: 26,
        GROSS: expectedGross,
      });
    },
  );

  it.each([null, 'other-branch'])(
    'rejects a requested branch when the employee branch is %s',
    async (employeeBranchId) => {
      const { service, resolver } = fixture();
      Object.assign(service, {
        empRepo: {
          findOne: jest.fn().mockResolvedValue({ branchId: employeeBranchId }),
        },
      });
      const resolve = jest.spyOn(resolver, 'resolvePreview');
      await expect(
        service.previewEmployee({
          ...scope,
          employeeId: 'employee',
          structureId: 'draft',
          grossAmount: 25000,
        }),
      ).rejects.toThrow('Employee does not belong to the selected branch');
      expect(resolve).not.toHaveBeenCalled();
    },
  );

  it('calculates a selected draft without changing its approval or activation state', async () => {
    const { service, structure } = fixture();
    const values = await service.previewEmployee({
      ...scope,
      structureId: 'draft',
      grossAmount: 25000,
      payableDays: 26,
    });
    expect(values).toMatchObject({
      BASIC: 25000,
      GROSS: 25000,
      NET_PAY: 23200,
      MIN_WAGE: 13500,
    });
    expect(structure).toMatchObject({
      isActive: false,
      approvalStatus: 'DRAFT',
    });
  });
  it('rejects a structure from another client or outside the date/scope context', async () => {
    const { resolver, structure } = fixture();
    await expect(
      resolver.resolvePreview({ ...scope, clientId: 'other' }, 'draft'),
    ).rejects.toThrow('not found');
    await expect(
      resolver.resolvePreview({ ...scope, asOfDate: '2025-12-31' }, 'draft'),
    ).rejects.toThrow('effective dates');
    structure.scopeType = 'BRANCH';
    Object.assign(structure, { branchId: 'other' });
    await expect(resolver.resolvePreview(scope, 'draft')).rejects.toThrow(
      'scope',
    );
  });
  it('rejects empty or orphaned mappings instead of returning wage inputs as a successful preview', async () => {
    const { service, itemRepo } = fixture();
    itemRepo.find.mockResolvedValueOnce([]);
    await expect(
      service.previewEmployee({
        ...scope,
        structureId: 'draft',
        grossAmount: 25000,
      }),
    ).rejects.toThrow('enabled component mappings');
    itemRepo.find.mockResolvedValueOnce([{ componentId: 'deleted' }]);
    await expect(
      service.previewEmployee({
        ...scope,
        structureId: 'draft',
        grossAmount: 25000,
      }),
    ).rejects.toThrow('missing or inactive');
  });
  it('reports formula errors rather than displaying a successful zero', async () => {
    const { service, items } = fixture();
    items[0].formula = 'UNKNOWN_FUNCTION(1)';
    await expect(
      service.previewEmployee({
        ...scope,
        structureId: 'draft',
        grossAmount: 25000,
      }),
    ).rejects.toThrow("Unknown function 'UNKNOWN_FUNCTION'");
  });
  it('reports an unresolved live structure instead of a statutory-only fallback', async () => {
    const { service, resolver } = fixture();
    jest.spyOn(resolver, 'resolve').mockResolvedValue(null);
    await expect(
      service.previewEmployee({ ...scope, grossAmount: 25000 }),
    ).rejects.toThrow('No approved active structure');
  });
});
