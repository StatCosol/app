import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { FaceDeskDeviceService } from './facedesk/facedesk-device.service';
import { FilesService } from './files/files.service';
import { BranchesCommonController } from './branches/branches-common.controller';
import { CrmBranchDocumentsController } from './branches/branch-documents.controller';
import { SalaryRevisionService } from './employees/salary-revision.service';
import { CtcSummaryService } from './payroll/ctc-summary.service';
import { ReqUser } from './access/access-scope.service';

describe('Live security hardening regressions', () => {
  describe('FaceDeskDeviceService', () => {
    it('rejects missing/empty installToken and androidId before querying TypeORM', async () => {
      const repo = { findOne: jest.fn(), save: jest.fn() };
      const svc = new FaceDeskDeviceService(repo as any, {} as any);

      await expect(svc.register(undefined as any, 'android-1')).rejects.toThrow(
        UnauthorizedException,
      );
      await expect(svc.register('   ', 'android-1')).rejects.toThrow(
        UnauthorizedException,
      );
      await expect(svc.register('valid-token', '')).rejects.toThrow(
        BadRequestException,
      );
      await expect(svc.authenticate(undefined as any)).rejects.toThrow(
        UnauthorizedException,
      );
      expect(repo.findOne).not.toHaveBeenCalled();
    });
  });

  describe('FilesService contractor isolation', () => {
    it('blocks CONTRACTOR from downloading non-contractor scoped documents', async () => {
      const scope = {
        assertClientAllowed: jest.fn().mockResolvedValue(undefined),
        getScope: jest
          .fn()
          .mockResolvedValue({ level: 'client', clientId: 'client-1' }),
      };
      const svc = new FilesService(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        scope as any,
      );
      const contractor = {
        id: 'u-c',
        userId: 'u-c',
        roleCode: 'CONTRACTOR',
        clientId: 'client-1',
      } as ReqUser;

      await expect(
        (svc as any).assertOwnerInScope(contractor, {
          clientId: 'client-1',
          branchId: 'branch-1',
          employeeId: 'emp-1',
        }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('BranchesCommonController', () => {
    it('scopes CRM queries to assigned clients and builds sequential SQL params when status=ALL and search is set', async () => {
      const ds = { query: jest.fn().mockResolvedValue([]) };
      const access = {
        getScope: jest.fn().mockResolvedValue({
          level: 'clients',
          clientIds: ['11111111-1111-1111-1111-111111111111'],
        }),
        assertClientAllowed: jest.fn(),
        assertBranchAllowed: jest.fn(),
      };
      const controller = new BranchesCommonController(
        {} as any,
        ds as any,
        access as any,
      );
      const crmUser = {
        id: 'crm-1',
        userId: 'crm-1',
        roleCode: 'CRM',
      } as ReqUser;

      await controller.list({ status: 'ALL', search: 'Main' }, crmUser);

      expect(ds.query).toHaveBeenCalledTimes(1);
      const [sql, params] = ds.query.mock.calls[0];
      expect(sql).toContain('b.clientid = ANY($1::uuid[])');
      expect(sql).toContain('b.branchname ILIKE $2');
      expect(sql).toContain('LIMIT $3 OFFSET $4');
      expect(params).toEqual([
        ['11111111-1111-1111-1111-111111111111'],
        '%Main%',
        100,
        0,
      ]);
    });

    it('returns empty list without querying DB when CRM has zero assigned clients', async () => {
      const ds = { query: jest.fn() };
      const access = {
        getScope: jest
          .fn()
          .mockResolvedValue({ level: 'clients', clientIds: [] }),
        assertClientAllowed: jest.fn(),
        assertBranchAllowed: jest.fn(),
      };
      const controller = new BranchesCommonController(
        {} as any,
        ds as any,
        access as any,
      );

      const res = await controller.list({}, {
        id: 'crm-2',
        userId: 'crm-2',
        roleCode: 'CRM',
      } as ReqUser);
      expect(res).toEqual({ items: [], total: 0 });
      expect(ds.query).not.toHaveBeenCalled();
    });

    it('enforces assertBranchAllowed on findOne', async () => {
      const svc = {
        findById: jest
          .fn()
          .mockResolvedValue({ id: 'branch-1', clientId: 'client-1' }),
      };
      const access = {
        assertBranchAllowed: jest
          .fn()
          .mockRejectedValue(new ForbiddenException('Branch not in scope')),
      };
      const controller = new BranchesCommonController(
        svc as any,
        {} as any,
        access as any,
      );

      await expect(
        controller.findOne('branch-1', {
          id: 'crm-1',
          userId: 'crm-1',
          roleCode: 'CRM',
        } as ReqUser),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('CrmBranchDocumentsController.review', () => {
    it('rejects review when document client is not in caller scope', async () => {
      const svc = {
        findById: jest
          .fn()
          .mockResolvedValue({ id: 'doc-1', clientId: 'other-client' }),
        review: jest.fn(),
      };
      const access = {
        assertClientAllowed: jest
          .fn()
          .mockRejectedValue(new ForbiddenException('Client not in scope')),
      };
      const controller = new CrmBranchDocumentsController(
        svc as any,
        {} as any,
        access as any,
      );

      await expect(
        controller.review(
          'doc-1',
          { id: 'crm-1', userId: 'crm-1', roleCode: 'CRM' } as ReqUser,
          { status: 'APPROVED' },
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(svc.review).not.toHaveBeenCalled();
    });
  });

  describe('SalaryRevisionService.createForUser', () => {
    it('enforces employee tenant ownership and ignores spoofed dto.clientId for CLIENT users', async () => {
      const empRepo = {
        findOne: jest.fn().mockResolvedValue({
          id: 'emp-1',
          clientId: 'victim-client',
          branchId: 'branch-1',
        }),
      };
      const access = {
        assertDocumentInScope: jest
          .fn()
          .mockRejectedValue(new ForbiddenException('Client not in scope')),
      };
      const svc = new SalaryRevisionService(
        {} as any,
        empRepo as any,
        access as any,
      );

      await expect(
        svc.createForUser(
          {
            clientId: 'victim-client',
            employeeId: 'emp-1',
            effectiveDate: '2026-04-01',
            previousCtc: 500000,
            newCtc: 600000,
          },
          {
            id: 'u-1',
            userId: 'u-1',
            roleCode: 'CLIENT',
            clientId: 'attacker-client',
          } as ReqUser,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('throws NotFoundException if employee does not exist', async () => {
      const empRepo = { findOne: jest.fn().mockResolvedValue(null) };
      const svc = new SalaryRevisionService(
        {} as any,
        empRepo as any,
        {} as any,
      );

      await expect(
        svc.listForEmployeeForUser('missing-emp', {
          id: 'u-1',
          userId: 'u-1',
          roleCode: 'CLIENT',
          clientId: 'client-1',
        } as ReqUser),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('CtcSummaryService branch access enforcement', () => {
    it('blocks BRANCH users from master client CTC endpoint', async () => {
      const svc = new CtcSummaryService({} as any, {} as any, {} as any);
      await expect(
        svc.getClientCtcSummary(
          {
            id: 'u-b',
            userId: 'u-b',
            roleCode: 'CLIENT',
            userType: 'BRANCH',
            clientId: 'client-1',
            branchIds: ['b-1'],
          } as ReqUser,
          2026,
          11,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('blocks BRANCH users from branch CTC when allowBranchPayrollAccess is disabled', async () => {
      const runRepo = {
        manager: {
          query: jest
            .fn()
            .mockResolvedValue([
              { settings: { allowBranchPayrollAccess: false } },
            ]),
        },
      };
      const svc = new CtcSummaryService(runRepo as any, {} as any, {} as any);
      await expect(
        svc.getBranchCtcSummary(
          {
            id: 'u-b',
            userId: 'u-b',
            roleCode: 'CLIENT',
            userType: 'BRANCH',
            clientId: 'client-1',
            branchIds: ['b-1'],
          } as ReqUser,
          2026,
          11,
        ),
      ).rejects.toThrow(ForbiddenException);
    });
  });
});
