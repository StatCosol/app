import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { NotificationsService } from './notifications.service';
import { NotificationEntity } from './entities/notification.entity';
import { NotificationMessageEntity } from './entities/notification-message.entity';
import { NotificationReadEntity } from './entities/notification-read.entity';
import { ClientAssignment } from '../assignments/entities/client-assignment.entity';

describe('NotificationsService', () => {
  let service: NotificationsService;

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
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
      getMany: jest.fn().mockResolvedValue([]),
    }),
  });

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationsService,
        {
          provide: DataSource,
          useValue: { query: jest.fn().mockResolvedValue([]) },
        },
        {
          provide: getRepositoryToken(NotificationEntity),
          useValue: mockRepo(),
        },
        {
          provide: getRepositoryToken(NotificationMessageEntity),
          useValue: mockRepo(),
        },
        {
          provide: getRepositoryToken(NotificationReadEntity),
          useValue: mockRepo(),
        },
        { provide: getRepositoryToken(ClientAssignment), useValue: mockRepo() },
      ],
    }).compile();

    service = module.get<NotificationsService>(NotificationsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('who a new query is routed to', () => {
    const route = (
      assigned: Record<string, string | undefined>,
      dto: Record<string, unknown>,
      actor = 'sender',
      actorRole = 'BRANCH',
    ) => {
      const query = jest.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes('client_assignments_current'))
          return assigned[String(params?.[1])]
            ? [{ user_id: assigned[String(params?.[1])] }]
            : [];
        if (sql.includes("r.code = 'ADMIN'")) return [{ id: 'admin' }];
        return [];
      });
      (service as any).dataSource.query = query;
      return {
        query,
        to: (service as any).resolveAssigneeUserId(
          dto,
          undefined,
          actor,
          actorRole,
        ) as Promise<string>,
      };
    };
    const current = { CRM: 'crm-now', AUDITOR: 'auditor-now' };

    it('sends an audit query to the company auditor in the current assignments', async () => {
      const r = route(current, { queryType: 'AUDIT', clientId: 'c1' });
      expect(await r.to).toBe('auditor-now');
      const [sql, params] = r.query.mock.calls[0];
      expect(sql).toContain('client_assignments_current');
      expect(params).toEqual(['c1', 'AUDITOR']);
    });

    it('sends a compliance query to the company CRM in the current assignments', async () => {
      const r = route(current, { queryType: 'COMPLIANCE', clientId: 'c1' });
      expect(await r.to).toBe('crm-now');
    });

    it('never reads the legacy assignment table', async () => {
      const legacy = (service as any).assignmentsRepo;
      const r = route(current, { queryType: 'AUDIT', clientId: 'c1' });
      await r.to;
      expect(legacy.findOne).not.toHaveBeenCalled();
    });

    it('falls back to Admin when nobody is assigned', async () => {
      const r = route({}, { queryType: 'AUDIT', clientId: 'c1' });
      expect(await r.to).toBe('admin');
    });

    it('does not route a query back to the person raising it', async () => {
      const r = route(
        current,
        { queryType: 'AUDIT', clientId: 'c1' },
        'auditor-now',
      );
      expect(await r.to).toBe('admin');
    });

    it("sends an auditor's own audit notice to the company CRM", async () => {
      const r = route(
        current,
        { queryType: 'AUDIT', clientId: 'c1' },
        'auditor-now',
        'AUDITOR',
      );
      expect(await r.to).toBe('crm-now');
      expect(r.query.mock.calls[0][1]).toEqual(['c1', 'CRM']);
    });

    it('sends an audit notice from an auditor who is not the company auditor to the CRM too', async () => {
      const r = route(
        current,
        { queryType: 'AUDIT', clientId: 'c1' },
        'auditor-earlier',
        'AUDITOR',
      );
      expect(await r.to).toBe('crm-now');
    });

    it("sends an auditor's notice to Admin when the company has no CRM", async () => {
      const r = route(
        { AUDITOR: 'auditor-now' },
        { queryType: 'AUDIT', clientId: 'c1' },
        'auditor-now',
        'AUDITOR',
      );
      expect(await r.to).toBe('admin');
    });

    it('still sends an audit query from a CRM to the company auditor', async () => {
      const r = route(
        current,
        { queryType: 'AUDIT', clientId: 'c1' },
        'crm-now',
        'CRM',
      );
      expect(await r.to).toBe('auditor-now');
    });

    it('keeps technical, general and company-less queries with Admin', async () => {
      for (const dto of [
        { queryType: 'TECHNICAL', clientId: 'c1' },
        { queryType: 'GENERAL', clientId: 'c1' },
        { queryType: 'AUDIT' },
      ]) {
        const r = route(current, dto);
        expect(await r.to).toBe('admin');
        expect(
          r.query.mock.calls.some(([sql]) =>
            String(sql).includes('client_assignments_current'),
          ),
        ).toBe(false);
      }
    });
  });
});
