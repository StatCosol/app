import { InvoiceVerificationService } from './invoice-verification.service';

describe('Branch invoice permissions', () => {
  function fixture(modules: string[], payroll = false) {
    const query = jest.fn().mockResolvedValue([]);
    const findOneBy = jest
      .fn()
      .mockResolvedValue({ settings: { allowBranchPayrollAccess: payroll } });
    const scope = {
      assertClientAllowed: jest.fn().mockResolvedValue(undefined),
      getScope: jest
        .fn()
        .mockResolvedValue({ level: 'branches', branchIds: ['assigned'] }),
    };
    const entitlements = {
      hasAnyModule: jest.fn((_client: string, requested: string[]) =>
        requested.some((m) => modules.includes(m)),
      ),
      assertModule: jest.fn((_client: string, m: string) => {
        if (!modules.includes(m)) throw new Error('Unavailable module');
      }),
    };
    const service = new InvoiceVerificationService(
      { manager: { query, findOneBy } } as never,
      scope as never,
      {} as never,
      entitlements as never,
    );
    const list = (roleCode = 'CLIENT') =>
      service.list(
        {
          roleCode,
          userType: 'BRANCH',
          clientId: 'client',
          id: 'user',
        } as never,
        'client',
        '2026-11',
      );
    return { query, findOneBy, scope, entitlements, list };
  }
  it.each(['CONTRACTOR_DOCUMENTS', 'CONTRACTOR_AUDIT'])(
    'checks assigned branches without payroll settings for %s',
    async (module) => {
      const f = fixture([module]);
      for (const role of ['CLIENT', 'BRANCH_DESK']) await f.list(role);
      expect(f.scope.assertClientAllowed).toHaveBeenCalledTimes(2);
      expect(f.query).toHaveBeenCalledWith(expect.any(String), [
        'client',
        '2026-11',
        ['assigned'],
        null,
        null,
      ]);
      expect(f.findOneBy).not.toHaveBeenCalled();
      expect(f.entitlements.assertModule).not.toHaveBeenCalled();
    },
  );
  it('keeps payroll-only clients subject to the branch toggle', async () => {
    const blocked = fixture(['PAYROLL']);
    await expect(blocked.list()).rejects.toThrow(/not enabled/);
    expect(blocked.query).not.toHaveBeenCalled();
    const allowed = fixture(['PAYROLL'], true);
    await expect(allowed.list()).resolves.toEqual([]);
  });
  it('rejects unrelated packages even with payroll toggle set', async () => {
    const f = fixture(['EMPLOYEE_COMPLIANCE'], true);
    await expect(f.list()).rejects.toThrow('Unavailable module');
    expect(f.query).not.toHaveBeenCalled();
  });
  it('still checks the client before loading any results', async () => {
    const f = fixture(['CONTRACTOR_DOCUMENTS']);
    f.scope.assertClientAllowed.mockRejectedValueOnce(new Error('Unassigned'));
    await expect(f.list()).rejects.toThrow('Unassigned');
    expect(f.query).not.toHaveBeenCalled();
  });
});
