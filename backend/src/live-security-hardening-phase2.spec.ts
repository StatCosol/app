import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { validateUploadedFile } from './common/upload-validation';
import {
  formatCsvCell,
  sanitizeEcrField,
  sanitizeSpreadsheetText,
} from './common/csv-sanitize';
import { AiCoreService } from './ai/ai-core.service';
import { AuthService } from './auth/auth.service';
import { EssService } from './ess/ess.service';
import { RetentionCleanupCronService } from './cleanup/retention-cleanup-cron.service';
import { ClientArchivePurgeCronService } from './cleanup/client-archive-purge-cron.service';

describe('Live security hardening Phase 2 regressions', () => {
  describe('validateUploadedFile magic-byte enforcement', () => {
    it('rejects spoofed HTML/script disguised with .pdf or .png extension', () => {
      const htmlPayload = Buffer.from('<html><script>alert(1)</script></html>');
      expect(() => validateUploadedFile('invoice.pdf', htmlPayload)).toThrow(
        BadRequestException,
      );
      expect(() => validateUploadedFile('photo.png', htmlPayload)).toThrow(
        BadRequestException,
      );
    });

    it('accepts legitimate binary signatures and plain-text CSV/TXT files', () => {
      expect(() =>
        validateUploadedFile(
          'invoice.pdf',
          Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d]),
        ),
      ).not.toThrow();
      expect(() =>
        validateUploadedFile('sheet.csv', Buffer.from('col1,col2\n1,2\n')),
      ).not.toThrow();
    });
  });

  describe('CSV and PF ECR sanitization', () => {
    it('neutralizes formula injection payloads and quotes RFC-4180 cells', () => {
      expect(sanitizeSpreadsheetText('=CMD|" /C calc"!A0')).toBe(
        '\'=CMD|" /C calc"!A0',
      );
      expect(sanitizeSpreadsheetText('  +SUM(A1:A2)')).toBe("'  +SUM(A1:A2)");
      expect(sanitizeSpreadsheetText('@HYPERLINK("http://evil")')).toBe(
        '\'@HYPERLINK("http://evil")',
      );
      expect(formatCsvCell('=1+1,"quoted"')).toBe('"\'=1+1,""quoted"""');
      expect(formatCsvCell(1250)).toBe('1250');
    });

    it('strips EPFO ECR delimiter and newlines', () => {
      expect(sanitizeEcrField('Jane#~#Doe\r\nFakeRow')).toBe(
        'Jane Doe FakeRow',
      );
    });
  });

  describe('AiCoreService production encryption key fail-fast', () => {
    it('throws in production when AI_ENCRYPTION_KEY is missing', () => {
      const configService = {
        get: jest.fn((key: string, fallback = '') => {
          if (key === 'NODE_ENV') return 'production';
          if (key === 'AI_ENCRYPTION_KEY') return '';
          return fallback;
        }),
      };

      expect(
        () => new AiCoreService({} as any, {} as any, configService as any),
      ).toThrow(/AI_ENCRYPTION_KEY/);
    });
  });

  describe('AuthService atomic refresh-token rotation', () => {
    it('revokes entire token family on concurrent refresh race (affected === 0)', async () => {
      const refreshTokenRepo = {
        findOne: jest.fn().mockResolvedValue({
          id: 'rt-1',
          jti: 'jti-1',
          family: 'fam-1',
          revokedAt: null,
        }),
        update: jest
          .fn()
          .mockResolvedValueOnce({ affected: 0 })
          .mockResolvedValueOnce({ affected: 2 }),
      };
      const svc = Object.create(AuthService.prototype) as AuthService;
      Object.assign(svc as any, {
        refreshTokenRepo,
        logger: { warn: jest.fn(), log: jest.fn(), error: jest.fn() },
        verifyToken: jest.fn().mockResolvedValue({
          sub: 'user-1',
          jti: 'jti-1',
          type: 'refresh',
        }),
      });

      await expect(svc.refreshToken({ refreshToken: 'tok' })).rejects.toThrow(
        UnauthorizedException,
      );
      expect(refreshTokenRepo.update).toHaveBeenCalledTimes(2);
      expect(refreshTokenRepo.update).toHaveBeenLastCalledWith(
        { family: 'fam-1' },
        expect.objectContaining({ revokedAt: expect.any(Date) }),
      );
    });
  });

  describe('EssService integrity guards', () => {
    const buildEss = (overrides: Record<string, any> = {}) => {
      const empRepo = overrides.empRepo ?? {
        findOne: jest.fn(),
        save: jest.fn((e: any) => Promise.resolve(e)),
      };
      const ds = overrides.ds ?? {
        query: jest.fn(),
        transaction: jest.fn(),
      };
      const svc = Object.create(EssService.prototype) as EssService;
      Object.assign(svc as any, {
        empRepo,
        ds,
        notifyLeaveApprovers: jest.fn().mockResolvedValue(undefined),
      });
      return { svc, empRepo, ds };
    };

    it('blocks overwriting existing bankAccount or IFSC via self-service', async () => {
      const empRepo = {
        findOne: jest.fn().mockResolvedValue({
          id: 'emp-1',
          bankAccount: '123456789012',
          ifsc: 'SBIN0001234',
        }),
        save: jest.fn(),
      };
      const { svc } = buildEss({ empRepo });
      const user = { id: 'u-1', employeeId: 'emp-1', clientId: 'c-1' } as any;

      await expect(
        svc.updateProfile(user, { bankAccount: '999999999999' }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        svc.updateProfile(user, { ifsc: 'HDFC0001234' }),
      ).rejects.toThrow(ForbiddenException);
      expect(empRepo.save).not.toHaveBeenCalled();
    });

    it('allows first-time valid bank entry and rejects malformed IFSC/formula bankName', async () => {
      const empRepo = {
        findOne: jest.fn().mockResolvedValue({
          id: 'emp-1',
          bankAccount: null,
          ifsc: null,
          bankName: null,
        }),
        save: jest.fn((e: any) => Promise.resolve(e)),
      };
      const { svc } = buildEss({ empRepo });
      const user = { id: 'u-1', employeeId: 'emp-1', clientId: 'c-1' } as any;

      await expect(
        svc.updateProfile(user, { ifsc: 'INVALID' }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        svc.updateProfile(user, { bankName: '=HYPERLINK("x")' }),
      ).rejects.toThrow(BadRequestException);

      const saved = await svc.updateProfile(user, {
        bankName: 'State Bank of India',
        bankAccount: '123456789012',
        ifsc: 'sbin0001234',
      });
      expect(saved.ifsc).toBe('SBIN0001234');
      expect(saved.bankAccount).toBe('123456789012');
    });

    it('deduplicates repeated Comp-Off accrual on the same holiday date', async () => {
      const mgr = {
        query: jest
          .fn()
          .mockResolvedValueOnce([]) // advisory lock
          .mockResolvedValueOnce([{ '?column?': 1 }]), // already accrued today
      };
      const ds = {
        transaction: jest.fn((fn: (m: any) => any) => fn(mgr)),
      };
      const { svc } = buildEss({ ds });

      const accrued = await (svc as any).accrueCompOff(
        { id: 'emp-1', clientId: 'c-1' },
        'att-1',
        '2026-08-15',
        'HOLIDAY',
        0,
      );
      expect(accrued).toBe(0);
      expect(mgr.query).toHaveBeenCalledTimes(2);
    });

    it('subtracts pending SUBMITTED leave applications to prevent leave double-spend', async () => {
      const empRepo = {
        findOne: jest.fn().mockResolvedValue({
          id: 'emp-1',
          clientId: 'c-1',
          branchId: 'b-1',
          name: 'Test Employee',
        }),
      };
      const qb = {
        setLock: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        getOne: jest.fn().mockResolvedValue({ available: '3' }),
      };
      const mgr = {
        createQueryBuilder: jest.fn().mockReturnValue(qb),
        findOne: jest.fn().mockResolvedValue({ allowNegative: false }),
        query: jest.fn().mockResolvedValue([{ pending: '2' }]),
        create: jest.fn(),
        save: jest.fn(),
      };
      const ds = {
        transaction: jest.fn((fn: (m: any) => any) => fn(mgr)),
      };
      const { svc } = buildEss({ empRepo, ds });

      await expect(
        svc.applyLeave(
          { id: 'u-1', employeeId: 'emp-1', clientId: 'c-1' } as any,
          {
            leaveType: 'PL',
            fromDate: '2026-12-10',
            toDate: '2026-12-11',
            reason: 'Trip',
          },
        ),
      ).rejects.toThrow(
        /Insufficient leave balance\. Available: 1, Requested: 2/,
      );
    });
  });

  describe('Cleanup cron distributed locking', () => {
    it('routes RetentionCleanupCronService and ClientArchivePurgeCronService through CronLockService', async () => {
      const runExclusive = jest.fn().mockResolvedValue(undefined);
      const retention = new RetentionCleanupCronService(
        { query: jest.fn() } as any,
        { runExclusive } as any,
      );
      const archive = new ClientArchivePurgeCronService(
        { query: jest.fn() } as any,
        { runExclusive } as any,
      );

      await retention.handleRetentionCleanup();
      await archive.handlePurge();

      expect(runExclusive).toHaveBeenCalledWith(
        'retention-cleanup-daily',
        expect.any(Function),
      );
      expect(runExclusive).toHaveBeenCalledWith(
        'client-archive-purge-daily',
        expect.any(Function),
      );
    });
  });
});
