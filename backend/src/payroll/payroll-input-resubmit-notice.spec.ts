import { PayrollInputService } from './payroll-input.service';
import { PayrollInputStatus } from './constants/payroll-input-status';

describe('client re-submits a payroll input', () => {
  const client = {
    id: 'client-user',
    roleCode: 'CLIENT',
    clientId: 'c1',
  } as any;

  const build = (
    assigned: Array<{ id: string }>,
    from = PayrollInputStatus.NEEDS_CLARIFICATION,
  ) => {
    const input = {
      id: 'input-1',
      clientId: 'c1',
      branchId: null,
      title: 'Attendance',
      periodYear: 2026,
      periodMonth: 11,
      status: from,
      statusUpdatedByUserId: 'payroll-who-asked',
    };
    const notifications = {
      notifyUser: jest.fn(async () => undefined),
      createTicket: jest.fn(async () => undefined),
    };
    const assignRepo = { query: jest.fn(async () => assigned) };
    const service = new PayrollInputService(
      {
        findOne: jest.fn(async () => input),
        save: jest.fn(async (value) => value),
      } as any,
      {} as any,
      { create: (row: unknown) => row, save: jest.fn() } as any,
      assignRepo as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      notifications as any,
      {} as any,
    );
    (service as any).ensureClientPayrollAccess = jest.fn();
    return { service, notifications, assignRepo, input };
  };
  const resubmit = (service: PayrollInputService, remarks?: string) =>
    service.clientUpdatePayrollInputStatus(client, 'input-1', {
      status: PayrollInputStatus.SUBMITTED,
      remarks,
    } as any);

  it('tells the payroll user assigned to the company, in the name of the client', async () => {
    const t = build([{ id: 'payroll-1' }]);
    await resubmit(t.service, 'Corrected the LOP days');
    expect(t.notifications.notifyUser).toHaveBeenCalledWith(
      'payroll-1',
      expect.objectContaining({
        queryType: 'GENERAL',
        clientId: 'c1',
        subject: expect.stringContaining('Client re-submitted payroll input'),
        message: expect.stringContaining('Corrected the LOP days'),
      }),
      { fromUserId: 'client-user', fromRole: 'CLIENT' },
    );
    expect(t.notifications.createTicket).not.toHaveBeenCalled();
  });

  it('prefers the payroll user who sent the input back, read before the status changes', async () => {
    const t = build([{ id: 'payroll-who-asked' }]);
    await resubmit(t.service);
    const [sql, params] = t.assignRepo.query.mock.calls[0] as unknown as [
      string,
      unknown[],
    ];
    expect(params).toEqual(['c1', 'payroll-who-asked']);
    expect(sql).toContain("p.status = 'ACTIVE'");
    expect(sql).toContain('p.end_date IS NULL');
    expect(sql).toContain('u.is_active = true');
    expect(t.input.statusUpdatedByUserId).toBe('client-user');
  });

  it('falls back to Admin when nobody on the payroll team is assigned', async () => {
    const t = build([]);
    await resubmit(t.service);
    expect(t.notifications.notifyUser).not.toHaveBeenCalled();
    expect(t.notifications.createTicket).toHaveBeenCalledWith(
      'client-user',
      'CLIENT',
      expect.objectContaining({ queryType: 'GENERAL', clientId: 'c1' }),
    );
  });

  it('sends nothing for a first submission', async () => {
    const t = build([{ id: 'payroll-1' }], PayrollInputStatus.DRAFT);
    await resubmit(t.service);
    expect(t.notifications.notifyUser).not.toHaveBeenCalled();
    expect(t.notifications.createTicket).not.toHaveBeenCalled();
    expect(t.assignRepo.query).not.toHaveBeenCalled();
  });
});
