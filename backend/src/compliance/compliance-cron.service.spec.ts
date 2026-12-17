import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ComplianceCronService } from './compliance-cron.service';
import { ComplianceTask } from './entities/compliance-task.entity';
import { ComplianceMcdItem } from './entities/compliance-mcd-item.entity';
import { DocumentReuploadRequest } from './entities/document-reupload-request.entity';
import { UserEntity } from '../users/entities/user.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { EmailService } from '../email/email.service';
import { CronLoggerService } from '../common/services/cron-logger.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';

const mockRepo = () => ({
  createQueryBuilder: jest.fn().mockReturnValue({
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue([]),
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue({}),
    innerJoin: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    getOne: jest.fn().mockResolvedValue(null),
  }),
  findOne: jest.fn(),
  update: jest.fn(),
});

describe('ComplianceCronService', () => {
  let service: ComplianceCronService;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        ComplianceCronService,
        { provide: getRepositoryToken(ComplianceTask), useFactory: mockRepo },
        {
          provide: getRepositoryToken(ComplianceMcdItem),
          useFactory: mockRepo,
        },
        {
          provide: getRepositoryToken(DocumentReuploadRequest),
          useFactory: mockRepo,
        },
        { provide: getRepositoryToken(UserEntity), useFactory: mockRepo },
        {
          provide: NotificationsService,
          useValue: { createTicket: jest.fn(), notifyUser: jest.fn() },
        },
        { provide: EmailService, useValue: { send: jest.fn() } },
        { provide: AuditLogsService, useValue: { log: jest.fn() } },
        {
          provide: DataSource,
          useValue: { query: jest.fn().mockResolvedValue([]) },
        },
        {
          provide: CronLoggerService,
          useValue: {
            start: jest.fn().mockResolvedValue('logId'),
            succeed: jest.fn().mockResolvedValue(undefined),
            fail: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile();

    service = moduleRef.get(ComplianceCronService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('markOverdueAndNotify should complete without error', async () => {
    await expect(service.markOverdueAndNotify()).resolves.not.toThrow();
    expect((service as any).cronLogger.succeed).toHaveBeenCalledWith(
      'logId',
      0,
    );
    expect((service as any).cronLogger.fail).not.toHaveBeenCalled();
  });

  describe('reminders', () => {
    const LIVE = /b\.isactive = true AND l?b\.deletedat IS NULL/;
    const queries = () =>
      (service as any).dataSource.query.mock.calls.map(
        ([sql, params]: [string, unknown[]]) => ({ sql, params }),
      );

    afterEach(() => jest.useRealTimers());

    it('sends each 01:00 notice once a day, marking a task only when its notice was saved', async () => {
      // Fake table: a task is marked by the UPDATE inside the transaction, and
      // the mark is undone when that transaction fails.
      const marked = new Set<string>();
      const notifyUser = (service as any).notifications.notifyUser;
      let failing = true;
      notifyUser.mockImplementation(async () => {
        if (failing) throw new Error('notification store down');
      });
      (service as any).findAdminUserId = async () => 'admin';
      const ds = (service as any).dataSource;
      ds.query.mockImplementation(async (sql: string, p: string[]) =>
        /SELECT t\.id FROM compliance_tasks/.test(sql) && !marked.has(p[0])
          ? [{ id: p[0] }]
          : [],
      );
      ds.transaction = async (fn: (m: unknown) => Promise<void>) => {
        let key = '';
        await fn({
          query: async (sql: string, p: string[]) => {
            if (!/SET last_notified_at = now\(\)/.test(sql)) return [];
            expect(sql).toMatch(LIVE);
            expect(sql).toMatch(/^\s*WITH claimed AS/); // plain rows, not [rows, count]
            key = p[0];
            return marked.has(key)
              ? []
              : [
                  {
                    id: p[2],
                    clientId: 'c',
                    branchId: 'b',
                    assignedByUserId: 'crm',
                    assignedToUserId: 'vendor',
                    dueDate: p[0],
                  },
                ];
          },
        });
        marked.add(key);
      };
      await service.sendSlaReminders();
      expect(marked.size).toBe(0);
      notifyUser.mockClear();
      failing = false;
      await service.sendSlaReminders();
      // due soon: contractor; due today: contractor and CRM; 3 days late: admin
      expect(notifyUser.mock.calls.map(([to]: [string]) => to)).toEqual([
        'vendor',
        'vendor',
        'crm',
        'admin',
      ]);
      for (const call of notifyUser.mock.calls)
        expect(call[2]).toHaveProperty('manager');
      await service.sendSlaReminders();
      expect(notifyUser).toHaveBeenCalledTimes(4);
      const selects = queries().map((x: { sql: string }) => x.sql);
      expect(selects[0]).toContain('t.last_notified_at IS NULL AND');
      expect(selects[1]).toContain(
        "t.last_notified_at < (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata')",
      );
    });

    it('does not mark or notify overdue tasks of a removed branch', async () => {
      await service.markOverdueAndNotify();
      expect(queries()[0].sql).toMatch(LIVE);
    });

    it.each([
      ['sendMcdReminders', '2026-12-26T04:30:00Z', 1],
      ['escalateOverdueMcd', '2027-01-01T02:30:00Z', 2],
    ] as const)(
      '%s is sent once a day, for live branches and unfinished tasks',
      async (job, now, perRun) => {
        jest.useFakeTimers({ now: new Date(now) });
        const sent: Array<{
          entityId: string;
          action: string;
          meta: { recipientId?: string };
        }> = [];
        const ds = (service as any).dataSource;
        ds.transaction = (fn: any) => fn({ query: ds.query });
        (service as any).findAdminUserId = async () => 'admin';
        (service as any).auditLogs.log.mockImplementation(async (x: any) =>
          sent.push(x),
        );
        (service as any).dataSource.query.mockImplementation(
          async (sql: string, params: string[]) =>
            /FROM audit_logs/.test(sql)
              ? sent.filter(
                  (x) =>
                    x.entityId === params[0] &&
                    (x.meta.recipientId ?? x.action) === params[1],
                )
              : [
                  {
                    branchId: 'b',
                    branchName: 'Unit 1',
                    clientId: 'c',
                    pendingCount: 2,
                    crmUserId: 'crm',
                  },
                ],
        );
        await service[job]();
        const notifyUser = (service as any).notifications.notifyUser;
        expect(notifyUser).toHaveBeenCalledTimes(perRun);
        await service[job]();
        expect(notifyUser).toHaveBeenCalledTimes(perRun);
        const { sql } = queries()[0];
        expect(sql).toMatch(LIVE);
        expect(sql).toContain(
          "ct.status NOT IN ('APPROVED', 'NOT_APPLICABLE')",
        );
      },
    );

    it.each(['crm', 'admin'])(
      'retries only the failed %s escalation',
      async (failed) => {
        const svc = service as any;
        svc.findAdminUserId = async () => 'admin';
        svc.dataSource.query.mockResolvedValue([
          {
            branchId: 'b',
            branchName: 'Unit',
            clientId: 'c',
            pendingCount: 2,
            crmUserId: 'crm',
          },
        ]);
        const sent = new Set<string>();
        const tx = {
          query: async (sql: string, params: string[]) =>
            sql.includes('FROM audit_logs') && sent.has(params[1])
              ? [{ id: 1 }]
              : [],
        };
        svc.dataSource.transaction = (fn: any) => fn(tx);
        svc.auditLogs.log.mockImplementation(
          async (entry: any, manager: unknown) => {
            if (manager === tx) sent.add(entry.meta.recipientId);
          },
        );
        let retry = false;
        svc.notifications.notifyUser.mockImplementation(async (id: string) => {
          if (!retry && id === failed) throw new Error('temporary failure');
        });
        await service.escalateOverdueMcd();
        expect(sent.size).toBe(1);
        expect(sent.has(failed)).toBe(false);
        retry = true;
        await service.escalateOverdueMcd();
        await service.escalateOverdueMcd();
        expect(
          svc.notifications.notifyUser.mock.calls.map((x: any[]) => x[0]),
        ).toEqual(['admin', 'crm', failed]);
        expect(svc.notifications.notifyUser).toHaveBeenCalledWith(
          failed,
          expect.anything(),
          { manager: tx },
        );
        expect(sent.size).toBe(2);
      },
    );

    it('leaves removed branches out of the re-upload and contractor document reminders', async () => {
      const find = jest.fn().mockResolvedValue([]);
      (service as any).reuploadReqRepo.find = find;
      await service.sendReuploadReminders();
      expect(find).toHaveBeenCalledTimes(2);
      for (const [{ where }] of find.mock.calls)
        expect(where.unitId.getSql('r.unit_id')).toMatch(LIVE);
      await service.notifyNonCompliantAuditDocuments();
      expect(queries().at(-1).sql).toMatch(LIVE);
    });
  });
});
