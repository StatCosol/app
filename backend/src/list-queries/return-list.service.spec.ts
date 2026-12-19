import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { ReturnListService } from './return-list.service';
import { AccessScopeService, ReqUser } from '../access/access-scope.service';

describe('ReturnListService', () => {
  let service: ReturnListService;
  let qb: Record<string, jest.Mock>;

  beforeEach(async () => {
    qb = {
      select: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      offset: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      setParameters: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([]),
      getRawOne: jest.fn().mockResolvedValue({
        overdue: 2,
        dueSoon: 1,
        thisMonth: 3,
        completed: 4,
        awaitingApproval: 1,
      }),
      getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReturnListService,
        {
          provide: DataSource,
          useValue: {
            getRepository: jest.fn().mockReturnValue({
              createQueryBuilder: jest.fn().mockReturnValue(qb),
            }),
            createQueryBuilder: jest.fn().mockReturnValue(qb),
          },
        },
        {
          provide: AccessScopeService,
          useValue: {
            getScope: jest.fn().mockResolvedValue({ level: 'all' }),
            applyToQb: jest.fn(),
            resolveClientId: jest.fn().mockReturnValue(null),
            resolveBranchId: jest.fn().mockReturnValue(null),
          },
        },
      ],
    }).compile();

    service = module.get<ReturnListService>(ReturnListService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('excludes NOT_APPLICABLE returns from overdue, dueSoon, and thisMonth KPIs', async () => {
    const res = await service.kpis(
      { id: 'u1', roleCode: 'CRM' } as ReqUser,
      {} as any,
    );
    expect(res).toEqual({
      overdue: 2,
      dueSoon: 1,
      thisMonth: 3,
      completed: 4,
      awaitingApproval: 1,
    });
    const selected = qb.select.mock.calls[0][0].join(' ');
    expect(selected).toContain(
      "NOT IN ('APPROVED','SUBMITTED','NOT_APPLICABLE')",
    );
    expect(selected).not.toContain('CURRENT_DATE');
  });

  it('keeps NOT_APPLICABLE status intact instead of marking past-due items OVERDUE', async () => {
    qb.getManyAndCount.mockResolvedValueOnce([
      [
        {
          id: 'r1',
          clientId: 'c1',
          branchId: 'b1',
          lawType: 'PF',
          returnType: 'PF Return',
          dueDate: '2020-01-01',
          status: 'NOT_APPLICABLE',
          updatedAt: new Date('2026-01-01T00:00:00Z'),
        },
      ],
      1,
    ]);
    const page = await service.list(
      { id: 'u1', roleCode: 'CRM' } as ReqUser,
      { tab: 'OVERDUE' } as any,
    );
    expect(page.items[0].status).toBe('NOT_APPLICABLE');
    expect(qb.andWhere).toHaveBeenCalledWith('r.status NOT IN (:...done)', {
      done: ['APPROVED', 'SUBMITTED', 'NOT_APPLICABLE'],
    });
  });

  it('exports every row and says what blocks an approval', async () => {
    const base = {
      clientId: 'c1',
      returnType: 'Licence renewal',
      dueDate: '2099-01-01',
      updatedAt: new Date('2026-01-01T00:00:00Z'),
    };
    const ack = { ackFilePath: 'uploads/a.pdf' };
    qb.getMany = jest.fn().mockResolvedValue([
      { ...base, id: 'a', status: 'PENDING' },
      { ...base, id: 'b', status: 'SUBMITTED' },
      { ...base, id: 'c', status: 'SUBMITTED', ...ack },
      { ...base, id: 'd', status: 'SUBMITTED', ...ack, ackNumber: '1' },
    ]);
    const rows = await service.exportRows(
      { id: 'u1', roleCode: 'CRM' } as ReqUser,
      { limit: 25 } as any,
    );
    expect(qb.take).not.toHaveBeenCalled();
    expect(rows.map((r) => r.approvalBlockedReason)).toEqual([
      'Only a submitted filing can be approved',
      'Upload the acknowledgement before approving',
      'Enter the acknowledgement number before approving',
      null,
    ]);
    expect(rows.map((r) => r.canReject)).toEqual([false, true, true, true]);
  });
});
