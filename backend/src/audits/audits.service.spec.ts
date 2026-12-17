import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuditsService } from './audits.service';
import { AuditEntity } from './entities/audit.entity';
import { AuditObservationEntity } from './entities/audit-observation.entity';
import { AuditChecklistItemEntity } from './entities/audit-checklist-item.entity';
import { AuditDocumentReviewEntity } from './entities/audit-document-review.entity';
import { AuditNonComplianceEntity } from './entities/audit-non-compliance.entity';
import { AuditResubmissionEntity } from './entities/audit-resubmission.entity';
import { ClientsService } from '../clients/clients.service';
import { UsersService } from '../users/users.service';
import { AssignmentsService } from '../assignments/assignments.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NonComplianceEngineService } from '../automation/services/non-compliance-engine.service';
import { AuditOutputEngineService } from '../automation/services/audit-output-engine.service';
import { RejectionMailService } from '../email/rejection-mail.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditNcService } from './audit-nc.service';
import { AuditChecklistService } from './audit-checklist.service';
import { AuditAuditorDashboardService } from './audit-auditor-dashboard.service';
import { AuditReportService } from './audit-report.service';
import { AuditListingService } from './audit-listing.service';
import { AuditDocumentReviewService } from './audit-document-review.service';

const delegateMock = () => ({});

const repoMock = () => ({
  find: jest.fn().mockResolvedValue([]),
  findOne: jest.fn().mockResolvedValue(null),
  save: jest.fn(),
  create: jest.fn(),
  createQueryBuilder: jest.fn().mockReturnValue({
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue([]),
    getOne: jest.fn().mockResolvedValue(null),
    getCount: jest.fn().mockResolvedValue(0),
  }),
});

describe('AuditsService', () => {
  let service: AuditsService;
  let audits: ReturnType<typeof repoMock>;
  let checklist: ReturnType<typeof repoMock>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuditsService,
        {
          provide: DataSource,
          useValue: {
            query: jest.fn().mockResolvedValue([]),
            transaction: jest.fn((work: (em: unknown) => unknown) =>
              work({
                query: jest.fn().mockResolvedValue([]),
                getRepository: (entity: unknown) =>
                  entity === AuditEntity ? audits : checklist,
              }),
            ),
          },
        },
        { provide: getRepositoryToken(AuditEntity), useValue: repoMock() },
        {
          provide: getRepositoryToken(AuditObservationEntity),
          useValue: repoMock(),
        },
        {
          provide: getRepositoryToken(AuditChecklistItemEntity),
          useValue: repoMock(),
        },
        {
          provide: getRepositoryToken(AuditDocumentReviewEntity),
          useValue: repoMock(),
        },
        {
          provide: getRepositoryToken(AuditNonComplianceEntity),
          useValue: repoMock(),
        },
        {
          provide: getRepositoryToken(AuditResubmissionEntity),
          useValue: repoMock(),
        },
        { provide: ClientsService, useValue: {} },
        { provide: UsersService, useValue: {} },
        { provide: AssignmentsService, useValue: {} },
        { provide: NotificationsService, useValue: {} },
        { provide: NonComplianceEngineService, useValue: {} },
        { provide: AuditOutputEngineService, useValue: {} },
        { provide: RejectionMailService, useValue: {} },
        { provide: AuditLogsService, useValue: { log: jest.fn() } },
        { provide: AuditNcService, useValue: delegateMock() },
        { provide: AuditChecklistService, useValue: delegateMock() },
        { provide: AuditAuditorDashboardService, useValue: delegateMock() },
        { provide: AuditReportService, useValue: delegateMock() },
        { provide: AuditListingService, useValue: delegateMock() },
        { provide: AuditDocumentReviewService, useValue: delegateMock() },
      ],
    }).compile();

    service = module.get<AuditsService>(AuditsService);
    audits = module.get(getRepositoryToken(AuditEntity));
    checklist = module.get(getRepositoryToken(AuditChecklistItemEntity));
  });

  const user = { userId: 'auditor', roleCode: 'AUDITOR' } as any;
  describe.each(['standard', 'statutory'])(
    '%s submission notification isolation',
    (flow) => {
      it.each([
        ['explicit test', { notes: 'TEST ONLY - submission fixture' }, true],
        ['synthetic marker', { notes: 'SYNTHETIC TEST ONLY fixture' }, true],
        [
          'legacy fixture',
          {
            auditCode: 'AX-2099-48EF3CF2FE89',
            branchId: '94ad1c42-ea05-460e-b494-0a7e634de127',
          },
          true,
        ],
        [
          'future actual audit',
          { auditCode: 'AUD-2099-123', notes: 'Actual audit' },
          false,
        ],
        ['incidental mention', { notes: 'Inspect test equipment' }, false],
        [
          'legacy code outside fixture branch',
          { auditCode: 'AX-2099-48EF3CF2FE89', branchId: 'other-branch' },
          false,
        ],
      ])(
        '%s preserves submission and isolates only synthetic inbox tickets',
        async (_label, scope, synthetic) => {
          const audit = {
            id: 'audit',
            clientId: 'client',
            branchId: 'branch',
            auditCode: 'AUD-2026-001',
            assignedAuditorId: 'auditor',
            status: 'IN_PROGRESS',
            ...scope,
          };
          audits.findOne.mockResolvedValue(audit);
          audits.save.mockImplementation(async (value) => value);
          (audits as any).findOneByOrFail = jest.fn().mockResolvedValue(audit);
          checklist.find.mockResolvedValue([{ status: 'COMPLIED' }]);
          const notification = jest
            .fn()
            .mockResolvedValue({ threadId: 'thread' });
          (service as any).notificationsService.createTicket = notification;
          (service as any).documentReviewService.listDocumentsForAudit = jest
            .fn()
            .mockResolvedValue({
              branchDocuments: [],
              contractorDocuments: [],
            });
          (service as any).ncRepo.count = jest.fn().mockResolvedValue(0);
          const statutorySubmit = jest
            .fn()
            .mockResolvedValue({ status: 'SUBMITTED', score: 100 });
          (service as any).statutoryEntry = {
            hasSession: jest.fn().mockResolvedValue(flow === 'statutory'),
            submit: statutorySubmit,
          };
          (service as any).observationRepo.find.mockResolvedValue([]);
          const schedule = jest
            .spyOn(service, 'updateScheduleStatusOnSubmit')
            .mockResolvedValue();
          const result = await service.submitAudit(
            user,
            'audit',
            'TEST ONLY regression remark',
          );
          expect(result.status).toBe('SUBMITTED');
          expect(schedule).toHaveBeenCalledWith('audit');
          if (flow === 'statutory')
            expect(statutorySubmit).toHaveBeenCalledWith(
              user,
              'audit',
              'TEST ONLY regression remark',
            );
          else
            expect(audits.save).toHaveBeenCalledWith(
              expect.objectContaining({ status: 'SUBMITTED' }),
            );
          expect(notification).toHaveBeenCalledTimes(synthetic ? 0 : 1);
          if (!synthetic)
            expect(notification).toHaveBeenCalledWith(
              'auditor',
              'AUDITOR',
              expect.objectContaining({
                clientId: 'client',
                branchId: audit.branchId,
                queryType: 'COMPLIANCE',
              }),
            );
        },
      );
    },
  );
  it('requires generated remarks to be cross-checked and preserves manual remarks', async () => {
    audits.findOne.mockResolvedValue({
      assignedAuditorId: 'auditor',
      status: 'IN_PROGRESS',
    });
    const item = {
      status: 'PENDING',
      automatedRemarks: 'Document suggested note',
      remarks: 'Manual note',
      automationReviewed: false,
    };
    checklist.findOne.mockResolvedValue(item);
    await expect(
      service.updateChecklistItem(user, 'audit', 'item', {
        status: 'COMPLIED',
      }),
    ).rejects.toThrow('generated');
    expect(checklist.save).not.toHaveBeenCalled();
    await service.updateChecklistItem(user, 'audit', 'item', {
      status: 'COMPLIED',
      automationReviewed: true,
    });
    expect(checklist.save).toHaveBeenCalledWith(
      expect.objectContaining({
        remarks: 'Manual note',
        automationReviewed: true,
        status: 'COMPLIED',
      }),
    );
  });
  it('requires a reason for noncompliance and keeps closed audits read-only', async () => {
    audits.findOne.mockResolvedValue({
      assignedAuditorId: 'auditor',
      status: 'IN_PROGRESS',
    });
    checklist.findOne.mockResolvedValue({ status: 'PENDING' });
    await expect(
      service.updateChecklistItem(user, 'audit', 'item', {
        status: 'NOT_APPLICABLE',
        remarks: ' ',
      }),
    ).rejects.toThrow('explaining');
    audits.findOne.mockResolvedValue({
      assignedAuditorId: 'auditor',
      status: 'CLOSED',
    });
    await expect(
      service.updateChecklistItem(user, 'audit', 'item', {
        status: 'COMPLIED',
      }),
    ).rejects.toThrow('read-only');
    expect(checklist.save).not.toHaveBeenCalled();
  });
  it.each([
    [],
    [{ status: 'PENDING' }],
    [{ status: 'UPLOADED' }],
    [
      {
        status: 'COMPLIED',
        automatedRemarks: 'Check this',
        automationReviewed: false,
      },
    ],
  ])('blocks submission with an incomplete checklist %j', async (...args) => {
    audits.findOne.mockResolvedValue({
      assignedAuditorId: 'auditor',
      status: 'IN_PROGRESS',
    });
    checklist.find.mockResolvedValue(
      args.filter((x) => x && typeof x === 'object'),
    );
    await expect(service.submitAudit(user, 'audit')).rejects.toThrow(
      'Complete the audit checklist',
    );
  });
  it('keeps the real 62% submission score through corrections, resubmission and closure', async () => {
    const audit: any = {
      id: 'audit',
      clientId: 'client',
      assignedAuditorId: 'auditor',
      status: 'IN_PROGRESS',
      notes: 'TEST ONLY - isolated scoring regression',
      score: null,
      submittedAt: null,
    };
    audits.findOne.mockResolvedValue(audit);
    audits.save.mockImplementation(async (value) => value);
    checklist.find.mockResolvedValue([{ status: 'COMPLIED' }]);
    const observations = [
      { risk: 'CRITICAL', status: 'OPEN' },
      { risk: 'HIGH', status: 'OPEN' },
      { risk: 'HIGH', status: 'OPEN' },
    ];
    (service as any).observationRepo.find.mockResolvedValue(observations);
    const docs = Array.from({ length: 13 }, (_, i) => ({
      status: i < 6 ? 'APPROVED' : 'REJECTED',
    }));
    (service as any).documentReviewService.listDocumentsForAudit = jest
      .fn()
      .mockResolvedValue({ branchDocuments: docs, contractorDocuments: [] });
    (service as any).ncRepo.count = jest.fn().mockResolvedValue(3);
    (service as any).reportService.getLatestReportRow = jest
      .fn()
      .mockResolvedValue({ status: 'APPROVED' });
    jest.spyOn(service, 'updateScheduleStatusOnSubmit').mockResolvedValue();
    const first = await service.submitAudit(user, 'audit');
    expect(first.score).toBe(62); // (78 observation + 46 document) / 2
    expect(first).toHaveProperty('observationScore', 78);
    const submittedAt = audit.submittedAt;
    observations.forEach((o) => (o.status = 'RESOLVED'));
    docs.forEach((d) => (d.status = 'APPROVED'));
    (service as any).ncRepo.count.mockResolvedValue(0);
    expect((await service.submitAudit(user, 'audit')).score).toBe(62);
    expect(audit.submittedAt).toBe(submittedAt);
    expect((await service.updateStatus(user, 'audit', 'CLOSED')).score).toBe(
      62,
    );
    expect((await service.calculateScore('audit')).score).toBe(62);
    const saves = audits.save.mock.calls.length;
    const output = new AuditOutputEngineService(
      audits as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {
        query: jest.fn(() => {
          throw new Error('Correction must not read all-period evidence');
        }),
      } as any,
    );
    expect((await output.calculateAuditScore('audit')).blendedScore).toBe(62);
    expect(audits.save).toHaveBeenCalledTimes(saves);
  });

  it('requires CRM approval even when using the legacy completed transition', async () => {
    audits.findOne.mockResolvedValue({
      id: 'audit',
      assignedAuditorId: 'auditor',
      status: 'IN_PROGRESS',
    });
    checklist.find.mockResolvedValue([{ status: 'COMPLIED' }]);
    (service as any).reportService.getLatestReportRow = jest
      .fn()
      .mockResolvedValue({ status: 'SUBMITTED' });
    await expect(
      service.updateStatus(user, 'audit', 'COMPLETED'),
    ).rejects.toThrow('CRM must approve');
    expect(audits.save).not.toHaveBeenCalled();
  });

  it.each([
    [
      'TEST ONLY - original fixture',
      'Closing after review',
      'TEST ONLY - Closing after review',
    ],
    ['TEST ONLY - original fixture', '', 'TEST ONLY - '],
    [
      'TEST ONLY - original fixture',
      'TEST ONLY: closure check',
      'TEST ONLY: closure check',
    ],
    [
      'TEST ONLY: original fixture',
      'Review complete',
      'TEST ONLY - Review complete',
    ],
    ['Actual audit', 'Review complete', 'Review complete'],
  ])(
    'preserves record scope when closing %s with %s',
    async (original, notes, expected) => {
      audits.findOne.mockResolvedValue({
        id: 'audit',
        assignedAuditorId: 'auditor',
        status: 'SUBMITTED',
        notes: original,
        score: 62,
        submittedAt: new Date(),
      });
      audits.save.mockImplementation(async (a) => a);
      checklist.find.mockResolvedValue([{ status: 'COMPLIED' }]);
      (service as any).reportService.getLatestReportRow = jest
        .fn()
        .mockResolvedValue({ status: 'APPROVED' });
      const result = await service.updateStatus(user, 'audit', 'CLOSED', notes);
      expect(result).toEqual(
        expect.objectContaining({ status: 'CLOSED', score: 62 }),
      );
      expect(audits.save).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'CLOSED',
          score: 62,
          notes: expected,
        }),
      );
    },
  );

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
  it('refuses an upload lock on a day that is not on the calendar, before saving', async () => {
    audits.findOne.mockResolvedValue({
      id: 'audit',
      assignedAuditorId: 'auditor',
      status: 'IN_PROGRESS',
    });
    await expect(
      service.setUploadLock(user, 'audit', '2082-02-30', '2082-03-05'),
    ).rejects.toThrow(
      'Lock start date must be a real date in the form YYYY-MM-DD, for example 2025-03-31',
    );
    await expect(
      service.setUploadLock(user, 'audit', '2082-02-01', '2082-04-31'),
    ).rejects.toThrow(
      'Lock end date must be a real date in the form YYYY-MM-DD, for example 2025-03-31',
    );
    expect(audits.save).not.toHaveBeenCalled();
  });
  it.each(['COMPLETED', 'CLOSED'])(
    'preserves the submitted assessment when marking an audit %s',
    async (target) => {
      audits.findOne.mockResolvedValue({
        id: 'audit',
        assignedAuditorId: 'auditor',
        status: target === 'CLOSED' ? 'SUBMITTED' : 'IN_PROGRESS',
        score: 62,
        submittedAt: new Date(),
      });
      audits.save.mockImplementation(async (a) => a);
      checklist.find.mockResolvedValue([{ status: 'COMPLIED' }]);
      (service as any).reportService.getLatestReportRow = jest
        .fn()
        .mockResolvedValue({
          status: 'APPROVED',
        });
      (service as any).observationRepo.createQueryBuilder.mockReturnValue({
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getCount: jest.fn().mockResolvedValue(0),
      });
      (service as any).dataSource.query.mockImplementation(
        async (sql: string) =>
          sql.includes('AS managed')
            ? [{ managed: true, total: 2, complied: 2, nonComplied: 0 }]
            : [],
      );
      const calculation = jest.spyOn(service, 'calculateScore');
      const result = await service.updateStatus(user, 'audit', target);
      expect(calculation).not.toHaveBeenCalled();
      expect(result).toEqual(expect.objectContaining({ score: 62 }));
      expect(audits.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: target, score: 62 }),
      );
    },
  );
});
