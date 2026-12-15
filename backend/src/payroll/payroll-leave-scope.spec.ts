import { PayrollRunsService } from './payroll-runs.service';
import { clearRunLeave } from './payroll-leave-scope';
import { PayrollProcessingService } from './payroll-processing.service';
import { LeaveLedgerEntity } from '../ess/entities/leave-ledger.entity';

describe('Payroll leave replacement', () => {
  const run = {
    clientId: 'client',
    id: 'run',
    periodYear: 2028,
    periodMonth: 2,
  };
  it.each(['other', null])(
    'leaves conflicting or unlinked payroll entries untouched (%s)',
    async (refId) => {
      const manager: any = {
        query: jest.fn(),
        find: jest.fn().mockResolvedValue([{ refId }]),
        delete: jest.fn(),
      };
      await expect(
        clearRunLeave(manager, run, 'employee', 'SL'),
      ).rejects.toThrow(/another payroll run/i);
      expect(manager.delete).not.toHaveBeenCalled();
    },
  );

  it('restricts an attendance replacement to the current paid debit including leap day', async () => {
    const manager: any = {
      query: jest.fn(),
      find: jest.fn().mockResolvedValue([]),
      delete: jest.fn(),
    };
    await clearRunLeave(manager, run, 'employee', 'EL', true);
    expect(manager.delete).toHaveBeenCalledWith(LeaveLedgerEntity, {
      employeeId: 'employee',
      clientId: 'client',
      leaveType: 'EL',
      refId: 'run',
      refType: expect.objectContaining({ _value: ['EL_PAID_LEAVE'] }),
      entryDate: expect.objectContaining({
        _value: ['2028-02-01', '2028-02-29'],
      }),
    });
  });

  it('propagates an SL write failure through the transaction that replaced EL', async () => {
    const pending: string[] = [];
    const committed: string[] = [];
    const manager: any = {
      query: jest.fn(),
      find: jest.fn().mockResolvedValue([]),
      delete: jest.fn(),
      getRepository: () => ({
        query: jest.fn(),
        create: (x: any) => x,
        save: async (row: any) => {
          pending.push(row.leaveType);
          if (row.leaveType === 'SL') throw new Error('SL write failed');
        },
      }),
    };
    const svc: any = Object.create(PayrollProcessingService.prototype);
    svc.ds = {
      transaction: async (write: any) => {
        await write(manager);
        committed.push(...pending);
      },
    };
    await expect(
      svc.syncEmployeePaidLeave('employee', 'client', 2028, 2, 'run', 1, 1),
    ).rejects.toThrow('SL write failed');
    expect(pending).toEqual(['EL', 'SL']);
    expect(committed).toEqual([]);
  });
});

describe('Deleting a payroll run with leave', () => {
  function fixture(status = 'DRAFT') {
    const run = {
      id: 'run',
      clientId: 'client',
      periodYear: 2026,
      periodMonth: 11,
      status,
    };
    const manager = {
      findOne: jest.fn().mockResolvedValue(run),
      query: jest.fn().mockResolvedValueOnce([{ employee_id: 'emp' }]),
      delete: jest.fn(),
    };
    const service: any = Object.assign(
      Object.create(PayrollRunsService.prototype),
      {
        scope: { assertPayrollAccessToClient: jest.fn() },
        runRepo: {
          findOne: async () => ({ ...run, status: 'DRAFT' }),
          manager: { transaction: (fn: any) => fn(manager) },
        },
      },
    );
    return {
      manager,
      remove: () =>
        service.deleteDraftPayrollRun(
          { id: 'user', roleCode: 'PAYROLL' },
          run.id,
        ),
    };
  }
  it.each(['SUBMITTED', 'APPROVED'])(
    'rechecks %s under the run lock before touching leave',
    async (status) => {
      const { manager, remove } = fixture(status);
      await expect(remove()).rejects.toThrow('locked');
      expect(manager.query).not.toHaveBeenCalled();
      expect(manager.delete).not.toHaveBeenCalled();
    },
  );
  it('reverses only the run-owned leave inside the deletion transaction', async () => {
    const { manager, remove } = fixture();
    await remove();
    expect(manager.query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE leave_balances'),
      ['client', 'run', 2026, 11],
    );
    expect(manager.query.mock.invocationCallOrder[2]).toBeLessThan(
      manager.delete.mock.invocationCallOrder[0],
    );
  });
  it('aborts deletion on leave reversal failure', async () => {
    const { manager, remove } = fixture();
    manager.query
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('balance write failed'));
    await expect(remove()).rejects.toThrow('balance write failed');
    expect(manager.delete).not.toHaveBeenCalled();
  });
});
