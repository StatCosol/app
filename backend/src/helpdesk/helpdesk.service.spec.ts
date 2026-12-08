import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { HelpdeskService } from './helpdesk.service';
import { HelpdeskTicketEntity } from './entities/helpdesk-ticket.entity';
import { HelpdeskMessageEntity } from './entities/helpdesk-message.entity';
import { HelpdeskMessageFileEntity } from './entities/helpdesk-message-file.entity';

describe('HelpdeskService', () => {
  let service: HelpdeskService;

  const mockRepo = () => ({
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
    save: jest.fn().mockResolvedValue({}),
    create: jest.fn().mockReturnValue({}),
    createQueryBuilder: jest.fn().mockReturnValue({
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([]),
      getOne: jest.fn().mockResolvedValue(null),
    }),
  });

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HelpdeskService,
        {
          provide: getRepositoryToken(HelpdeskTicketEntity),
          useValue: mockRepo(),
        },
        {
          provide: getRepositoryToken(HelpdeskMessageEntity),
          useValue: mockRepo(),
        },
        {
          provide: getRepositoryToken(HelpdeskMessageFileEntity),
          useValue: mockRepo(),
        },
        {
          provide: DataSource,
          useValue: { query: jest.fn().mockResolvedValue([]) },
        },
      ],
    }).compile();

    service = module.get<HelpdeskService>(HelpdeskService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('rejects non-PF_TEAM callers on getPfTeamStats', async () => {
    await expect(
      service.getPfTeamStats({ id: 'u1', roleCode: 'CLIENT' } as any),
    ).rejects.toThrow('PF Team access required');
  });

  it('returns aggregated PF Team stats including awaitingClient and slaBreached', async () => {
    const qb: any = {
      clone: jest.fn(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      groupBy: jest.fn().mockReturnThis(),
      addGroupBy: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getRawOne: jest.fn().mockResolvedValue({
        total: 10,
        open: 3,
        inProgress: 2,
        awaitingClient: 2,
        resolved: 2,
        closed: 1,
        slaBreached: 1,
      }),
      getRawMany: jest
        .fn()
        .mockResolvedValueOnce([{ category: 'PF', count: 6 }])
        .mockResolvedValueOnce([
          { clientId: 'c1', clientName: 'Acme', total: 6, open: 4 },
        ]),
      getMany: jest.fn().mockResolvedValue([]),
    };
    qb.clone.mockReturnValue(qb);
    (service as any).ticketRepo.createQueryBuilder = jest.fn(() => qb);

    const res = await service.getPfTeamStats({
      id: 'pf1',
      roleCode: 'PF_TEAM',
    } as any);

    expect(res).toMatchObject({
      total: 10,
      open: 3,
      inProgress: 2,
      awaitingClient: 2,
      resolved: 2,
      closed: 1,
      slaBreached: 1,
    });
    expect(res.byCategory).toEqual([{ category: 'PF', count: 6 }]);
    expect(res.byClient).toEqual([
      { clientId: 'c1', clientName: 'Acme', total: 6, open: 4 },
    ]);
  });
});
