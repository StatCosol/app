import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { ContractorDailyPunchesQuery } from './contractor-daily-punches.controller';
import {
  ContractorDailyPunchesService,
  dailyPunchFlags,
} from './contractor-daily-punches.service';

const punch = (time: string, direction: string, decision = 'AUTO') => ({
  time,
  direction,
  decision,
  source: 'DEVICE',
});
describe('Contractor daily punch review', () => {
  it('flags no accepted punches without declaring absence', () => {
    expect(dailyPunchFlags([])).toEqual(['No accepted punches']);
    expect(dailyPunchFlags([punch('09:00:00', 'IN', 'REJECTED')])).toEqual([
      'No accepted punches',
    ]);
  });
  it.each([
    [[punch('09:00:00', 'IN')], ['Missing OUT']],
    [[punch('17:00:00', 'OUT')], ['Missing IN']],
    [[punch('09:00:00', 'IN'), punch('17:00:00', 'OUT')], []],
    [
      [
        punch('09:00:00', 'OUT'),
        punch('10:00:00', 'IN'),
        punch('17:00:00', 'OUT'),
      ],
      ['Missing IN'],
    ],
    [
      [
        punch('09:00:00', 'IN'),
        punch('12:00:00', 'OUT'),
        punch('13:00:00', 'IN'),
      ],
      ['Missing OUT'],
    ],
    [
      [
        punch('09:00:00', 'IN'),
        punch('10:00:00', 'IN'),
        punch('17:00:00', 'OUT'),
      ],
      ['Missing OUT'],
    ],
    [
      [punch('09:00:00', 'IN'), punch('09:00:00', 'OUT')],
      ['Check punch order', 'Missing OUT'],
    ],
    [
      [punch('09:00:00', 'AUTO')],
      ['Unpaired AUTO punch', 'Unspecified direction (AUTO)'],
    ],
    [
      [punch('09:00:00', 'AUTO'), punch('17:00:00', 'AUTO')],
      ['Unspecified direction (AUTO)'],
    ],
    [
      [punch('09:00:00', 'IN'), punch('17:00:00', 'OUT', 'REVIEW')],
      ['Missing OUT'],
    ],
    [
      [punch('09:00:00', 'IN'), punch('17:00:00', 'OUT', 'REVIEW_APPROVED')],
      [],
    ],
  ])('checks accepted punch sequence %#', (punches, flags) =>
    expect(dailyPunchFlags(punches)).toEqual(flags),
  );
  it('rejects invalid dates, identifiers, paging and caller-supplied ownership', async () => {
    const pipe = new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    const meta = {
      type: 'query' as const,
      metatype: ContractorDailyPunchesQuery,
    };
    for (const input of [
      { date: '2026-02-30' },
      { date: '2026-12-02', branchId: 'bad' },
      { date: '2026-12-02', offset: '-1' },
      { date: '2026-12-02', contractorUserId: 'another' },
      { date: '2026-12-02', clientId: 'other' },
    ])
      await expect(pipe.transform(input, meta)).rejects.toThrow();
    expect(
      await pipe.transform({ date: '2026-12-02', offset: '50' }, meta),
    ).toEqual(expect.objectContaining({ offset: 50 }));
  });
  it('requires contractor identity before opening a read-only transaction', async () => {
    const db = { transaction: jest.fn() };
    const svc = new ContractorDailyPunchesService(db as any);
    await expect(
      svc.list(
        { roleCode: 'CLIENT', clientId: 'c', id: 'u' } as any,
        '2026-12-02',
      ),
    ).rejects.toThrow('Contractor');
    await expect(
      svc.list({ roleCode: 'CONTRACTOR', id: 'u' } as any, '2026-12-02'),
    ).rejects.toThrow('Contractor');
    expect(db.transaction).not.toHaveBeenCalled();
  });
  it('uses authenticated ownership and rejects an unassigned branch', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'allowed', name: 'Branch' }]);
    const svc = new ContractorDailyPunchesService({
      transaction: (f: any) => f({ query }),
    } as any);
    await expect(
      svc.list(
        { roleCode: 'CONTRACTOR', clientId: 'client', userId: 'vendor' } as any,
        '2026-12-02',
        'foreign',
      ),
    ).rejects.toThrow('outside');
    expect(query.mock.calls[0]).toEqual(['SET TRANSACTION READ ONLY']);
    expect(query.mock.calls[1][1]).toEqual(['vendor', 'client']);
    expect(query).toHaveBeenCalledTimes(2);
  });
});
