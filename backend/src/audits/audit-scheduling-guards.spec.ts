import { AuditListingService } from './audit-listing.service';
import { AuditsService } from './audits.service';

const crm = { userId: 'crm', roleCode: 'CRM' } as any;

describe('Scheduling the same audit twice', () => {
  const schedule = async (
    existing: any[],
    notes?: string,
    carryForwardContractorDocuments: () => Promise<void> = async () =>
      undefined,
  ) => {
    const save = jest.fn(async (a: any) => ({ ...a, id: 'new' }));
    const query = jest.fn(async (sql: string, _params?: any[]) =>
      sql.includes('SELECT a.audit_code')
        ? existing
        : sql.includes('AS next')
          ? [{ next: 1000 }]
          : [{ id: 'branch' }],
    );
    const manager = { query, getRepository: () => ({ save }) };
    const service = Object.assign(Object.create(AuditsService.prototype), {
      clientsService: { getOrFail: async () => ({ status: 'ACTIVE' }) },
      usersService: { getUserRoleCode: async () => 'AUDITOR' },
      assignmentsService: { isClientAssignedToCrm: async () => true },
      dataSource: { query, transaction: (fn: any) => fn(manager) },
      repo: { create: (a: any) => a },
      carryForwardContractorDocuments,
      logger: { warn: jest.fn() },
    });
    const result = service.createForCrm(crm, {
      clientId: 'client',
      branchId: 'branch',
      auditType: 'FACTORY',
      frequency: 'MONTHLY',
      periodYear: 2026,
      periodCode: '2026-12',
      assignedAuditorId: 'auditor',
      notes,
    });
    return { result, save, query };
  };

  it('names the audit that exists and saves nothing', async () => {
    const { result, save } = await schedule([{ audit_code: 'AUD-2026-001' }]);
    await expect(result).rejects.toThrow(
      'already scheduled for 2026-12 (AUD-2026-001)',
    );
    expect(save).not.toHaveBeenCalled();
  });

  it('answers only after the documents are carried, so the next audit finds them', async () => {
    let finish!: () => void;
    const carried = new Promise<void>((done) => (finish = done));
    const { result } = await schedule([], undefined, () => carried);
    let answered = false;
    void result.then(() => (answered = true));
    await new Promise((r) => setImmediate(r));
    expect(answered).toBe(false);
    finish();
    await expect(result).resolves.toMatchObject({ id: 'new' });
  });

  it('still schedules the audit when carrying documents fails', async () => {
    const { result } = await schedule([], undefined, async () => {
      throw new Error('synthetic copy failure');
    });
    await expect(result).resolves.toMatchObject({ id: 'new' });
  });

  it.each([
    ['actual', undefined, true],
    ['test', 'TEST ONLY check', false],
  ])(
    'compares %s audits only with their own kind',
    async (_k, notes, actual) => {
      const { result, save, query } = await schedule([], notes);
      await expect(result).resolves.toEqual({
        id: 'new',
        auditCode: 'AUD-2026-1000',
      });
      expect(save).toHaveBeenCalledTimes(1);
      const sqls = query.mock.calls.map(([sql]) => sql);
      // The lock comes before the look-up, or two requests would both find nothing.
      expect(
        sqls.findIndex((s) => s.includes('pg_advisory_xact_lock')),
      ).toBeLessThan(sqls.findIndex((s) => s.includes('SELECT a.audit_code')));
      const params = query.mock.calls.find(([s]) =>
        s.includes('SELECT a.audit_code'),
      )![1]!;
      expect(params).toEqual([
        'client',
        'branch',
        null,
        'FACTORY',
        'MONTHLY',
        '2026-12',
        actual,
      ]);
    },
  );
});

describe('Changing the assignment of an audit', () => {
  const assign = async (dto: any, notes: string | null = null) => {
    const audit: any = {
      id: 'audit',
      clientId: 'client',
      status: 'REVERIFICATION_PENDING',
      assignedAuditorId: 'old',
      dueDate: '2026-12-28',
      notes,
    };
    const query = jest.fn(async (sql: string, _params?: any[]) =>
      sql.includes('client_assignments_current')
        ? [{ ok: 1 }]
        : sql.includes('r.code')
          ? [{ code: 'AUDITOR' }]
          : [],
    );
    const findOne = jest.fn(async (_options: any) => audit);
    const manager = {
      query,
      queryRunner: { isTransactionActive: true },
      getRepository: () => ({ findOne, save: async (a: any) => a }),
    };
    const service = new AuditListingService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { transaction: (fn: any) => fn(manager) } as any,
    );
    await service.assignAuditorForCrm(crm, 'audit', dto);
    // The current auditor is read under the row lock, not before it.
    expect(findOne.mock.calls[0][0].lock).toEqual({
      mode: 'pessimistic_write',
    });
    const calls = query.mock.calls.filter(([sql]) => !sql.startsWith('SELECT'));
    return { audit, calls };
  };

  it('moves open verification tasks to the new auditor and records the change', async () => {
    const { calls } = await assign({ assignedAuditorId: 'new' });
    expect(calls[0][0]).toContain('UPDATE system_tasks');
    expect(calls[0][1]).toEqual(['audit', 'old', 'new']);
    expect(calls[1][0]).toContain('ASSIGNMENT_CHANGED');
    expect(JSON.parse(calls[1][1]![2])).toMatchObject({
      previousAuditorId: 'old',
      auditorId: 'new',
    });
  });

  it('writes nothing more when neither auditor nor due date changed', async () => {
    const { calls } = await assign({
      assignedAuditorId: 'old',
      dueDate: '2026-12-28',
    });
    expect(calls).toEqual([]);
  });

  it('keeps a test audit a test audit when its notes are replaced', async () => {
    expect(
      (await assign({ notes: 'Visit at 10' }, 'TEST ONLY x')).audit.notes,
    ).toBe('TEST ONLY - Visit at 10');
    expect(
      (await assign({ notes: 'Visit at 10' }, 'Earlier')).audit.notes,
    ).toBe('Visit at 10');
  });
});
