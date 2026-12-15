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
