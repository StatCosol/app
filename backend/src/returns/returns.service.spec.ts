import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ReturnsService } from './returns.service';
import { ComplianceReturnEntity } from './entities/compliance-return.entity';
import { ComplianceReturnMasterEntity } from '../branch-compliance/entities/compliance-return-master.entity';
import { ClientAssignmentCurrentEntity } from '../assignments/entities/client-assignment-current.entity';
import { BranchEntity } from '../branches/entities/branch.entity';
import { BranchAccessService } from '../auth/branch-access.service';
import { ReqUser } from '../access/access-scope.service';
import { DataSource } from 'typeorm';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { ComplianceNotificationCenterService } from './services/compliance-notification-center.service';

describe('ReturnsService', () => {
  let service: ReturnsService;
  let returnsRepo: any;
  let masterRepo: any;
  let assignmentsRepo: any;
  let branchRepo: any;

  const mockRepo = () => ({
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
    save: jest
      .fn()
      .mockImplementation((e) => Promise.resolve({ id: 'new-id', ...e })),
    create: jest.fn().mockImplementation((e) => e),
    createQueryBuilder: jest.fn().mockReturnValue({
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      innerJoin: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([]),
    }),
  });

  const crmUser: ReqUser = {
    id: 'crm-1',
    userId: 'crm-1',
    roleCode: 'CRM',
    email: 'crm@example.com',
    clientId: 'c1',
    userType: null,
    employeeId: null,
    branchIds: [],
    assignedClientIds: ['c1'],
  };

  beforeEach(async () => {
    returnsRepo = mockRepo();
    returnsRepo.manager = {
      transaction: (run: any) => run({ getRepository: () => returnsRepo }),
    };
    masterRepo = mockRepo();
    assignmentsRepo = mockRepo();
    branchRepo = mockRepo();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReturnsService,
        {
          provide: getRepositoryToken(ComplianceReturnEntity),
          useValue: returnsRepo,
        },
        {
          provide: getRepositoryToken(ComplianceReturnMasterEntity),
          useValue: masterRepo,
        },
        {
          provide: getRepositoryToken(ClientAssignmentCurrentEntity),
          useValue: assignmentsRepo,
        },
        { provide: getRepositoryToken(BranchEntity), useValue: branchRepo },
        {
          provide: BranchAccessService,
          useValue: {
            getAllowedBranchIds: jest.fn().mockResolvedValue([]),
            assertBranchUserOnly: jest.fn().mockResolvedValue(undefined),
          },
        },
        { provide: DataSource, useValue: { query: jest.fn() } },
        {
          provide: AuditLogsService,
          useValue: {
            log: jest.fn().mockResolvedValue(undefined),
            logApproval: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: ComplianceNotificationCenterService,
          useValue: { createNotification: jest.fn() },
        },
      ],
    }).compile();

    service = module.get<ReturnsService>(ReturnsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('filed dates in India', () => {
    afterEach(() => jest.useRealTimers());

    it.each([
      ['2026-11-26T18:29:59Z', '2026-11-26'],
      ['2026-11-26T18:30:00Z', '2026-11-27'],
      ['2026-11-26T23:59:59Z', '2026-11-27'],
      ['2026-11-27T00:00:00Z', '2026-11-27'],
      ['2026-12-31T18:30:00Z', '2027-01-01'],
    ])('persists the Indian date at %s', async (instant, expected) => {
      jest.useFakeTimers().setSystemTime(new Date(instant));
      assignmentsRepo.findOne.mockResolvedValue({ id: 'assignment' });
      returnsRepo.findOne.mockResolvedValue({
        id: 'test-return',
        clientId: 'c1',
        status: 'IN_PROGRESS',
        filedDate: null,
        challanFilePath: '/test-evidence.pdf',
      });
      await service.updateStatusAsCrm(crmUser, 'test-return', {
        status: 'SUBMITTED',
      });
      expect(returnsRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'SUBMITTED',
          filedDate: expected,
        }),
      );
    });

    it.each([
      ['', '2026-11-27'],
      ['2026-11-20', '2026-11-20'],
    ])(
      'bulk filing defaults to India time but preserves an explicit date (%s)',
      async (filedOn, expected) => {
        jest.useFakeTimers().setSystemTime(new Date('2026-11-26T18:30:00Z'));
        assignmentsRepo.findOne.mockResolvedValue({ id: 'assignment' });
        returnsRepo.findOne.mockResolvedValue({
          id: 'test-return',
          clientId: 'c1',
          status: 'IN_PROGRESS',
        });
        expect(
          await service.bulkMarkFiled(crmUser, ['test-return'], filedOn),
        ).toEqual([{ taskId: 'test-return', ok: true }]);
        expect(returnsRepo.save).toHaveBeenCalledWith(
          expect.objectContaining({ filedDate: expected }),
        );
      },
    );

    it('does not replace an existing filed date on resubmission', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-11-26T18:30:00Z'));
      assignmentsRepo.findOne.mockResolvedValue({ id: 'assignment' });
      returnsRepo.findOne.mockResolvedValue({
        id: 'test-return',
        clientId: 'c1',
        status: 'IN_PROGRESS',
        filedDate: '2026-11-20',
        challanFilePath: '/test-evidence.pdf',
      });
      await service.updateStatusAsCrm(crmUser, 'test-return', {
        status: 'SUBMITTED',
      });
      expect(returnsRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ filedDate: '2026-11-20' }),
      );
    });
  });

  // ── createForCrm ──

  describe('createForCrm', () => {
    const baseDto = {
      clientId: 'c1',
      branchId: 'b1',
      lawType: 'GST',
      returnType: 'GSTR1',
      periodYear: 2026,
      periodMonth: 3,
    };

    it('rejects when CRM is not assigned to client', async () => {
      assignmentsRepo.findOne.mockResolvedValue(null);
      await expect(service.createForCrm(crmUser, baseDto)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('rejects when branchId does not belong to clientId', async () => {
      assignmentsRepo.findOne.mockResolvedValue({ id: 'a1' });
      branchRepo.findOne.mockResolvedValue({
        id: 'b1',
        clientId: 'other-client',
      });
      returnsRepo.findOne.mockResolvedValue(null); // no duplicate

      await expect(service.createForCrm(crmUser, baseDto)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('rejects duplicate filing for same client/branch/return/period', async () => {
      assignmentsRepo.findOne.mockResolvedValue({ id: 'a1' });
      branchRepo.findOne.mockResolvedValue({ id: 'b1', clientId: 'c1' });
      returnsRepo.findOne.mockResolvedValue({ id: 'existing' }); // duplicate
      masterRepo.findOne.mockResolvedValue({
        returnCode: 'GSTR1',
        dueDay: 20,
        isActive: true,
      });

      await expect(service.createForCrm(crmUser, baseDto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('creates filing when all checks pass', async () => {
      assignmentsRepo.findOne.mockResolvedValue({ id: 'a1' });
      branchRepo.findOne.mockResolvedValue({ id: 'b1', clientId: 'c1' });
      returnsRepo.findOne.mockResolvedValue(null); // no duplicate
      masterRepo.findOne.mockResolvedValue({
        returnCode: 'GSTR1',
        dueDay: 20,
        isActive: true,
      });

      const result = await service.createForCrm(crmUser, baseDto);
      expect(returnsRepo.save).toHaveBeenCalled();
      expect(result).toBeDefined();
    });
  });

  // ── updateStatusAsCrm ──

  describe('two people acting on one filing', () => {
    const read = new Date('2077-03-01T10:00:00.000Z');
    const filing = (extra: Record<string, unknown> = {}) => ({
      id: 'r1',
      clientId: 'c1',
      branchId: 'b1',
      status: 'SUBMITTED',
      ackFilePath: 'uploads/ack.pdf',
      ackNumber: 'ACK-1',
      updatedAt: read,
      ...extra,
    });
    /** First read is the request's own; the second is the locked row. */
    const changedMeanwhile = (first = filing()) => {
      assignmentsRepo.findOne.mockResolvedValue({ id: 'a1' });
      returnsRepo.findOne
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(
          filing({ status: 'APPROVED', updatedAt: new Date(+read + 5) }),
        );
    };

    it.each([
      [
        'approve',
        () => service.updateStatusAsCrm(crmUser, 'r1', { status: 'APPROVED' }),
      ],
      [
        'reject',
        () => service.updateStatusAsCrm(crmUser, 'r1', { status: 'REJECTED' }),
      ],
      [
        'return',
        () => service.requestUpdateAsCrm(crmUser, 'r1', 'RETURN', 'Fix it'),
      ],
      [
        'note',
        () => service.requestUpdateAsCrm(crmUser, 'r1', 'NOTE', 'Hello'),
      ],
      [
        'admin',
        () => service.updateStatusAsAdmin('r1', { status: 'REJECTED' }),
      ],
    ])('refuses the late one with a 409 (%s)', async (_name, act) => {
      changedMeanwhile();
      await expect(act()).rejects.toMatchObject({ status: 409 });
      expect(returnsRepo.save).not.toHaveBeenCalled();
      expect((service as any).auditLogs.logApproval).not.toHaveBeenCalled();
    });

    it('locks the filing it compares', async () => {
      assignmentsRepo.findOne.mockResolvedValue({ id: 'a1' });
      returnsRepo.findOne.mockImplementation(async () => filing());
      await service.updateStatusAsCrm(crmUser, 'r1', { status: 'APPROVED' });
      expect(returnsRepo.findOne).toHaveBeenLastCalledWith({
        where: { id: 'r1', isDeleted: false },
        lock: { mode: 'pessimistic_write' },
      });
    });

    it.each(['APPROVED', 'REJECTED'])(
      'answers a repeated %s decision with a 409',
      async (status) => {
        assignmentsRepo.findOne.mockResolvedValue({ id: 'a1' });
        returnsRepo.findOne.mockResolvedValue(filing({ status }));
        await expect(
          service.updateStatusAsCrm(crmUser, 'r1', { status } as any),
        ).rejects.toMatchObject({ status: 409 });
        expect(returnsRepo.save).not.toHaveBeenCalled();
      },
    );

    it('sends a reminder only when it is saved', async () => {
      const notify = (service as any).notifCenter.createNotification;
      changedMeanwhile(filing({ status: 'IN_PROGRESS' }));
      const lost = await service.sendBulkReminders(crmUser, ['r1']);
      expect(lost[0]).toMatchObject({ ok: false });
      expect(notify).not.toHaveBeenCalled();
      returnsRepo.findOne.mockReset();
      returnsRepo.findOne.mockImplementation(async () =>
        filing({ status: 'IN_PROGRESS' }),
      );
      const sent = await service.sendBulkReminders(crmUser, ['r1']);
      expect(sent[0]).toMatchObject({ ok: true });
      expect(notify).toHaveBeenCalledTimes(1);
      expect(returnsRepo.save.mock.invocationCallOrder[0]).toBeLessThan(
        notify.mock.invocationCallOrder[0],
      );
    });

    it('removes the stored proof file when the upload loses', async () => {
      const fs = require('fs');
      const rm = jest.spyOn(fs, 'rmSync').mockImplementation(() => undefined);
      jest
        .spyOn(service as any, 'saveFile')
        .mockReturnValue('/uploads/returns/123_ab_ack_x.pdf');
      changedMeanwhile(filing({ status: 'IN_PROGRESS' }));
      await expect(
        service.uploadProof(
          crmUser,
          'r1',
          'ack',
          { mimetype: 'application/pdf', originalname: 'x.pdf' } as never,
          'ACK-2',
        ),
      ).rejects.toMatchObject({ status: 409 });
      expect(rm).toHaveBeenCalledWith(
        expect.stringMatching(/uploads[\\/]returns[\\/]123_ab_ack_x\.pdf$/),
        { force: true },
      );
      rm.mockRestore();
    });

    it.each([
      ['delete', () => service.softDeleteAsAdmin('r1', 'admin'), false],
      ['restore', () => service.restoreAsAdmin('r1'), true],
    ])('refuses a stale admin %s', async (_name, act, deleted) => {
      returnsRepo.findOne
        .mockResolvedValueOnce(filing({ isDeleted: deleted }))
        .mockResolvedValueOnce(filing({ updatedAt: new Date(+read + 5) }));
      await expect(act()).rejects.toMatchObject({ status: 409 });
      expect(returnsRepo.save).not.toHaveBeenCalled();
      expect(returnsRepo.findOne).toHaveBeenLastCalledWith({
        where: { id: 'r1', isDeleted: deleted },
        lock: { mode: 'pessimistic_write' },
      });
    });

    it('says a decided filing was already decided', async () => {
      assignmentsRepo.findOne.mockResolvedValue({ id: 'a1' });
      returnsRepo.findOne.mockResolvedValue(filing({ status: 'APPROVED' }));
      await expect(
        service.updateStatusAsCrm(crmUser, 'r1', { status: 'REJECTED' }),
      ).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining('already approved'),
      });
    });
  });

  describe('CRM remarks on a decision', () => {
    const decide = async (status: string, reason?: unknown) => {
      assignmentsRepo.findOne.mockResolvedValue({ id: 'a1' });
      returnsRepo.findOne.mockResolvedValue({
        id: 'r1',
        clientId: 'c1',
        status: 'SUBMITTED',
        ackFilePath: 'uploads/ack.pdf',
        ackNumber: 'ACK-1',
        crmLastNote: 'Earlier note',
      });
      return service.updateStatusAsCrm(crmUser, 'r1', {
        status,
        reason,
      } as any);
    };

    it('keeps a rejection reason where the branch reads it and in the history', async () => {
      const saved = await decide('REJECTED', '  Wrong month  ');
      expect(saved).toMatchObject({
        statusChangeReason: 'Wrong month',
        crmLastNote: 'Wrong month',
        crmLastNoteAt: expect.any(Date),
      });
      const logs = (service as any).auditLogs;
      expect(logs.log).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'Wrong month' }),
      );
      expect(logs.logApproval).toHaveBeenCalledWith(
        expect.objectContaining({
          decision: 'REJECTED',
          remarks: 'Wrong month',
        }),
      );
    });

    it('keeps the remarks of a bulk return to the branch', async () => {
      assignmentsRepo.findOne.mockResolvedValue({ id: 'a1' });
      returnsRepo.findOne.mockResolvedValue({
        id: 'r2',
        clientId: 'c1',
        status: 'SUBMITTED',
      });
      await service.bulkUpdateStatus(
        crmUser,
        ['r2'],
        'REJECTED',
        'Challan missing',
      );
      expect(returnsRepo.save).toHaveBeenLastCalledWith(
        expect.objectContaining({ crmLastNote: 'Challan missing' }),
      );
    });

    it('does not show approval remarks to the branch as a correction', async () => {
      const saved = await decide('APPROVED', 'Checked');
      expect(saved).toMatchObject({
        statusChangeReason: 'Checked',
        crmLastNote: 'Earlier note',
      });
    });

    it.each([undefined, null, '   ', { text: 'x' }])(
      'does not leave an older reason showing after a rejection without one (%p)',
      async (reason) => {
        const saved = await decide('REJECTED', reason);
        expect(saved.crmLastNote).toBe(
          'Rejected without a reason. Ask your CRM what to correct.',
        );
        expect(saved.statusChangeReason).toBeNull();
      },
    );
  });

  describe('updateStatusAsCrm', () => {
    it('rejects SUBMITTED without challan proof', async () => {
      const rec = {
        id: 'r1',
        clientId: 'c1',
        status: 'IN_PROGRESS' as const,
        challanFilePath: null,
        ackFilePath: null,
        ackNumber: null,
        isDeleted: false,
      };
      returnsRepo.findOne.mockResolvedValue(rec);
      assignmentsRepo.findOne.mockResolvedValue({ id: 'a1' });

      await expect(
        service.updateStatusAsCrm(crmUser, 'r1', { status: 'SUBMITTED' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('allows SUBMITTED when challan proof is present', async () => {
      const rec = {
        id: 'r1',
        clientId: 'c1',
        status: 'IN_PROGRESS' as const,
        challanFilePath: '/uploads/returns/challan.pdf',
        ackFilePath: null,
        ackNumber: null,
        isDeleted: false,
        filedDate: null,
      };
      returnsRepo.findOne.mockResolvedValue(rec);
      assignmentsRepo.findOne.mockResolvedValue({ id: 'a1' });

      await service.updateStatusAsCrm(crmUser, 'r1', { status: 'SUBMITTED' });
      expect(returnsRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'SUBMITTED' }),
      );
    });

    it('rejects APPROVED without ACK proof', async () => {
      const rec = {
        id: 'r1',
        clientId: 'c1',
        status: 'SUBMITTED' as const,
        challanFilePath: '/uploads/returns/challan.pdf',
        ackFilePath: null,
        ackNumber: 'ACK123',
        isDeleted: false,
      };
      returnsRepo.findOne.mockResolvedValue(rec);
      assignmentsRepo.findOne.mockResolvedValue({ id: 'a1' });

      await expect(
        service.updateStatusAsCrm(crmUser, 'r1', { status: 'APPROVED' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects APPROVED without ACK number', async () => {
      const rec = {
        id: 'r1',
        clientId: 'c1',
        status: 'SUBMITTED' as const,
        challanFilePath: '/uploads/returns/challan.pdf',
        ackFilePath: '/uploads/returns/ack.pdf',
        ackNumber: null,
        isDeleted: false,
      };
      returnsRepo.findOne.mockResolvedValue(rec);
      assignmentsRepo.findOne.mockResolvedValue({ id: 'a1' });

      await expect(
        service.updateStatusAsCrm(crmUser, 'r1', { status: 'APPROVED' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('allows APPROVED when ACK proof and ACK number are present', async () => {
      const rec = {
        id: 'r1',
        clientId: 'c1',
        status: 'SUBMITTED' as const,
        challanFilePath: '/uploads/returns/challan.pdf',
        ackFilePath: '/uploads/returns/ack.pdf',
        ackNumber: 'ACK123',
        isDeleted: false,
        filedDate: null,
      };
      returnsRepo.findOne.mockResolvedValue(rec);
      assignmentsRepo.findOne.mockResolvedValue({ id: 'a1' });

      await service.updateStatusAsCrm(crmUser, 'r1', { status: 'APPROVED' });
      expect(returnsRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'APPROVED' }),
      );
    });

    it('rejects invalid status transitions', async () => {
      const rec = {
        id: 'r1',
        clientId: 'c1',
        status: 'APPROVED' as const,
        challanFilePath: '/path',
        ackFilePath: '/path',
        ackNumber: 'ACK',
        isDeleted: false,
      };
      returnsRepo.findOne.mockResolvedValue(rec);
      assignmentsRepo.findOne.mockResolvedValue({ id: 'a1' });

      await expect(
        service.updateStatusAsCrm(crmUser, 'r1', { status: 'PENDING' }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // ── resolveDueDate (non-monthly fallback) ──

  describe('resolveDueDate via createForCrm', () => {
    it('generates fiscal-year-end fallback for non-monthly returns', async () => {
      assignmentsRepo.findOne.mockResolvedValue({ id: 'a1' });
      branchRepo.findOne.mockResolvedValue({ id: 'b1', clientId: 'c1' });
      returnsRepo.findOne.mockResolvedValue(null);
      masterRepo.findOne.mockResolvedValue({
        returnCode: 'ANNUAL',
        dueDay: 15,
        isActive: true,
      });

      const dto = {
        clientId: 'c1',
        branchId: 'b1',
        lawType: 'PF',
        returnType: 'ANNUAL',
        periodYear: 2025,
        periodMonth: null as number | null,
      };

      await service.createForCrm(crmUser, dto);

      const created = returnsRepo.create.mock.calls[0][0];
      // Non-monthly: should get fiscal-year-end fallback = 2026-03-15
      expect(created.dueDate).toBe('2026-03-15');
    });
  });

  describe('proof uploaded by a branch', () => {
    const branchUser: ReqUser = {
      ...crmUser,
      id: 'b-user',
      userId: 'b-user',
      roleCode: 'CLIENT',
      userType: 'BRANCH',
      branchIds: ['b1'],
    };
    const file = { mimetype: 'application/pdf', originalname: 'ack.pdf' };
    const upload = (status: string, kind: 'ack' | 'challan' = 'ack') => {
      jest.spyOn(service as any, 'saveFile').mockReturnValue('uploads/new.pdf');
      returnsRepo.findOne.mockResolvedValue({
        id: 'r1',
        clientId: 'c1',
        branchId: 'b1',
        status,
        uploadedByRole: 'CRM',
        actingOnBehalf: true,
        ackFilePath: 'uploads/old.pdf',
        challanFilePath: null,
      });
      return service.uploadProof(
        branchUser,
        'r1',
        kind,
        file as never,
        'ACK-2',
      );
    };

    it.each([
      ['APPROVED', 'ack'],
      ['APPROVED', 'challan'],
      ['NOT_APPLICABLE', 'ack'],
      ['SUBMITTED', 'ack'],
    ] as const)(
      'cannot change the proof of a filing that is %s (%s)',
      async (status, kind) => {
        await expect(upload(status, kind)).rejects.toThrow(BadRequestException);
        expect(returnsRepo.save).not.toHaveBeenCalled();
      },
    );

    it('can still add proof that is missing while the CRM reviews', async () => {
      const saved = await upload('SUBMITTED', 'challan');
      expect(saved.status).toBe('SUBMITTED');
    });

    it('lets a rejected filing be corrected and submitted again', async () => {
      const saved = await upload('REJECTED');
      expect(saved.status).toBe('IN_PROGRESS');
      expect(saved.ackFilePath).toBe('uploads/new.pdf');
      expect(saved.uploadedByRole).toBe('BRANCH');
      expect(saved.actingOnBehalf).toBe(false);
      returnsRepo.findOne.mockResolvedValue(saved);
      expect((await service.submit(branchUser, 'r1')).status).toBe('SUBMITTED');
    });

    it('is not offered registers, which the CRM never reviews as filings', async () => {
      masterRepo.find.mockResolvedValue([
        { returnCode: 'PF', returnName: 'PF Pack', category: 'PF_ESI' },
        { returnCode: 'ESI', returnName: 'ESI Challan', category: 'LABOUR' },
        { returnCode: 'REG', returnName: 'OT Register', category: 'FACTORY' },
      ]);
      jest
        .spyOn(service as any, 'ensureCombinedReturnMasters')
        .mockResolvedValue(undefined);
      const codes = async () =>
        (await service.getReturnTypes(branchUser)).map((t) => t.code);
      expect(await codes()).toEqual(['PF', 'ESI']);
      (service as any).branchAccess.getAllowedBranchIds.mockResolvedValue(
        'ALL',
      );
      expect(await codes()).toEqual(['PF', 'ESI', 'REG']);
    });

    it('opens only the assigned filing without generating or filtering by year', async () => {
      const filingId = '695cd169-9849-40c8-a9d7-e17d2c27a93c';
      const ensure = jest.spyOn(
        service as any,
        'ensureCombinedFilingsForBranch',
      );
      (service as any).branchAccess.getAllowedBranchIds.mockResolvedValue([
        'b1',
      ]);
      await service.listForClient(branchUser, {
        filingId,
        branchId: 'b1',
        periodYear: '2026',
        periodMonth: '4',
      });
      const qb = returnsRepo.createQueryBuilder.mock.results[0].value;
      expect(ensure).not.toHaveBeenCalled();
      expect(qb.where).toHaveBeenCalledWith('r.clientId = :ownerClientId', {
        ownerClientId: 'c1',
      });
      expect(qb.andWhere).toHaveBeenCalledWith(
        'r.branchId IN (:...branchIds)',
        { branchIds: ['b1'] },
      );
      expect(qb.andWhere).toHaveBeenCalledWith('r.id = :filingId', {
        filingId,
      });
      expect(qb.andWhere).toHaveBeenCalledWith('r.branchId = :branchId', {
        branchId: 'b1',
      });
      expect(qb.andWhere).toHaveBeenCalledWith('r.isDeleted = false');
      expect(
        qb.andWhere.mock.calls.map(([clause]: string[]) => clause).join(' '),
      ).not.toMatch(/periodYear|periodMonth/);
    });

    it('does not fall back to listing all filings for a malformed task ID', async () => {
      expect(
        await service.listForClient(branchUser, { filingId: 'bad-id' }),
      ).toEqual([]);
      expect(returnsRepo.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('creates yearly filings only for branches the user works for', async () => {
      const ensure = jest
        .spyOn(service as any, 'ensureCombinedFilingsForBranch')
        .mockResolvedValue(undefined);
      (service as any).branchAccess.getAllowedBranchIds.mockResolvedValue([
        'b1',
        'b2',
      ]);
      await service.listForClient(branchUser, { periodYear: '2026' });
      expect(ensure.mock.calls.map((c) => c[1])).toEqual(['b1', 'b2']);
      ensure.mockClear();
      await service.listForClient(branchUser, {
        periodYear: '2026',
        branchId: 'b9',
      });
      expect(ensure).not.toHaveBeenCalled();
    });
  });

  describe('who holds the filing task', () => {
    const rec = (over: object) => ({
      id: 'r1',
      clientId: 'c1',
      branchId: 'b1',
      status: 'SUBMITTED',
      challanFilePath: 'c.pdf',
      ackFilePath: 'a.pdf',
      ackNumber: 'A-1',
      uploadedByRole: 'BRANCH',
      ...over,
    });
    const moves = () =>
      (service as any).dataSource.query.mock.calls
        .filter(([sql]: string[]) => /SET assigned_role/.test(sql))
        .map(([, params]: [string, string[]]) => params);

    beforeEach(() => {
      assignmentsRepo.findOne.mockResolvedValue({ id: 'a1' });
      (service as any).dataSource.query.mockResolvedValue([]);
    });

    it.each([
      ['rejected branch proof', 'SUBMITTED', 'REJECTED', 'BRANCH', 'BRANCH'],
      ['proof the CRM rejects itself', 'SUBMITTED', 'REJECTED', 'CRM', null],
      ['CRM submission', 'IN_PROGRESS', 'SUBMITTED', 'CRM', 'CRM'],
      ['approval', 'SUBMITTED', 'APPROVED', 'BRANCH', null],
    ])('%s', async (_name, from, to, uploadedByRole, owner) => {
      returnsRepo.findOne.mockResolvedValue(
        rec({ status: from, uploadedByRole }),
      );
      await service.updateStatusAsCrm(crmUser, 'r1', { status: to } as any);
      expect(moves()).toEqual(owner ? [['r1', owner]] : []);
    });

    it.each([
      ['RETURN', 'SUBMITTED', true],
      ['RETURN', 'APPROVED', false],
      ['REMINDER', 'PENDING', false],
      ['NOTE', 'PENDING', false],
    ] as const)('CRM %s on a %s filing', async (action, status, moved) => {
      returnsRepo.findOne.mockResolvedValue(rec({ status }));
      await service.requestUpdateAsCrm(crmUser, 'r1', action, 'note');
      expect(moves()).toEqual(moved ? [['r1', 'BRANCH']] : []);
    });

    it('hands only successful bulk submissions back to the CRM', async () => {
      returnsRepo.findOne.mockImplementation(async ({ where }: any) =>
        rec({
          id: where.id,
          status: where.id === 'r2' ? 'APPROVED' : 'IN_PROGRESS',
        }),
      );
      returnsRepo.save
        .mockResolvedValueOnce(rec({ id: 'r1' }))
        .mockRejectedValueOnce(new Error('save failed'));
      const result = await service.bulkMarkFiled(
        crmUser,
        ['r1', 'r2', 'r3'],
        '2026-12-14',
      );
      expect(result.map((item) => item.ok)).toEqual([true, false, false]);
      expect(moves()).toEqual([['r1', 'CRM']]);
    });

    it('keeps the saved status when the task cannot be moved', async () => {
      returnsRepo.findOne.mockResolvedValue(rec({}));
      (service as any).dataSource.query.mockRejectedValue(new Error('down'));
      const saved = await service.updateStatusAsCrm(crmUser, 'r1', {
        status: 'REJECTED',
      } as any);
      expect(saved.status).toBe('REJECTED');
    });
  });
});
