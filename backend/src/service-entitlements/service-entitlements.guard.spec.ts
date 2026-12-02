// Jest spies on the mocked service are referenced unbound in assertions
// (expect(mock.method).toHaveBeenCalled()), which is the standard pattern —
// disable the unbound-method rule for this test file.
/* eslint-disable @typescript-eslint/unbound-method */
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { ServiceEntitlementsGuard } from './service-entitlements.guard';
import { ServiceEntitlementsService } from './service-entitlements.service';

describe('ServiceEntitlementsGuard', () => {
  const clientId = 'client-1';
  const entitlements = {
    assertModule: jest.fn().mockResolvedValue(undefined),
    assertAnyModule: jest.fn().mockResolvedValue(undefined),
  } as unknown as ServiceEntitlementsService;
  const guard = new ServiceEntitlementsGuard(entitlements);

  const contextFor = (
    url: string,
    role = 'CLIENT',
    user: Record<string, unknown> = {},
    method = 'GET',
  ): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          originalUrl: url,
          url,
          method,
          user: { clientId, roleCode: role, ...user },
        }),
      }),
    }) as ExecutionContext;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('allows unscoped routes without module checks', async () => {
    await expect(guard.canActivate(contextFor('/api/v1/health'))).resolves.toBe(
      true,
    );
    expect(entitlements.assertModule).not.toHaveBeenCalled();
    expect(entitlements.assertAnyModule).not.toHaveBeenCalled();
  });

  it.each([
    '/api/v1/mobile-attendance/enrollment/self',
    '/api/v1/mobile-attendance/enrollment/employees',
    '/api/v1/mobile-attendance/enrollment/employees?status=pending',
    '/api/v1/mobile-attendance/enrollment/reenroll-requests',
    '/api/v1/mobile-attendance/enrollment/reenroll-requests/req-1/review',
  ])('rejects retired ESS mobile enrollment path %s', async (url) => {
    await expect(
      guard.canActivate(contextFor(url, 'EMPLOYEE')),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(entitlements.assertModule).not.toHaveBeenCalled();
    expect(entitlements.assertAnyModule).not.toHaveBeenCalled();
  });

  it.each([
    '/api/v1/mobile-attendance/devices',
    '/api/v1/mobile-attendance/devices?mode=KIOSK',
  ])(
    'requires kiosk attendance to list shared device registry %s',
    async (url) => {
      await expect(guard.canActivate(contextFor(url))).resolves.toBe(true);

      expect(entitlements.assertAnyModule).toHaveBeenCalledWith(clientId, [
        'CONTRACTOR_FACE_ATTENDANCE',
      ]);
      expect(entitlements.assertModule).not.toHaveBeenCalled();
    },
  );

  it.each([
    '/api/v1/mobile-attendance/devices',
    '/api/v1/mobile-attendance/devices/device-1',
  ])(
    'requires contractor face attendance for device mutation path %s',
    async (url) => {
      await expect(
        guard.canActivate(contextFor(url, 'CLIENT', {}, 'POST')),
      ).resolves.toBe(true);

      expect(entitlements.assertModule).toHaveBeenCalledWith(
        clientId,
        'CONTRACTOR_FACE_ATTENDANCE',
      );
      expect(entitlements.assertAnyModule).not.toHaveBeenCalled();
    },
  );

  it('requires contractor face attendance for contractor enrollment status', async () => {
    await expect(
      guard.canActivate(
        contextFor('/api/v1/mobile-attendance/enrollment/contractors'),
      ),
    ).resolves.toBe(true);

    expect(entitlements.assertModule).toHaveBeenCalledWith(
      clientId,
      'CONTRACTOR_FACE_ATTENDANCE',
    );
    expect(entitlements.assertAnyModule).not.toHaveBeenCalled();
  });

  it('requires the kiosk attendance module for FaceDesk administration', async () => {
    await expect(
      guard.canActivate(contextFor('/api/v1/facedesk/devices')),
    ).resolves.toBe(true);

    expect(entitlements.assertModule).toHaveBeenCalledWith(
      clientId,
      'CONTRACTOR_FACE_ATTENDANCE',
    );
    expect(entitlements.assertAnyModule).not.toHaveBeenCalled();
  });

  it.each([
    '/api/v1/mobile-attendance/enrollment/kiosk/ticket',
    '/api/v1/mobile-attendance/enrollment/kiosk/tickets',
    '/api/v1/mobile-attendance/enrollment/kiosk/tickets/ticket-1',
    '/api/v1/mobile-attendance/enrollment/kiosk/tickets/ticket-1/cancel',
    '/api/v1/mobile-attendance/enrollment/deactivate',
  ])('requires kiosk attendance for shared enrollment path %s', async (url) => {
    await expect(guard.canActivate(contextFor(url))).resolves.toBe(true);

    expect(entitlements.assertModule).toHaveBeenCalledWith(
      clientId,
      'CONTRACTOR_FACE_ATTENDANCE',
    );
    expect(entitlements.assertAnyModule).not.toHaveBeenCalled();
  });

  it.each([
    '/api/v1/legitx/dashboard',
    '/api/v1/legitx/dashboard/summary',
    '/api/v1/legitx/mcd',
    '/api/v1/legitx/compliance-status/summary',
  ])('requires employee compliance for LegitX path %s', async (url) => {
    await expect(guard.canActivate(contextFor(url))).resolves.toBe(true);

    expect(entitlements.assertModule).toHaveBeenCalledWith(
      clientId,
      'EMPLOYEE_COMPLIANCE',
    );
    expect(entitlements.assertAnyModule).not.toHaveBeenCalled();
  });

  it.each([
    '/api/v1/client/branches',
    '/api/v1/client/branches/branch-1',
    '/api/v1/client/branches/branch-1/dashboard',
  ])(
    'allows shared branch workspace path %s with any branch module',
    async (url) => {
      await expect(guard.canActivate(contextFor(url))).resolves.toBe(true);

      expect(entitlements.assertAnyModule).toHaveBeenCalledWith(clientId, [
        'EMPLOYEE_COMPLIANCE',
        'CONTRACTOR_AUDIT',
        'CONTRACTOR_DOCUMENTS',
        'CONTRACTOR_FACE_ATTENDANCE',
      ]);
      expect(entitlements.assertModule).not.toHaveBeenCalled();
    },
  );

  it('requires contractor attendance for punch review APIs', async () => {
    await expect(
      guard.canActivate(contextFor('/api/v1/mobile-attendance/punches/review')),
    ).resolves.toBe(true);

    expect(entitlements.assertModule).toHaveBeenCalledWith(
      clientId,
      'CONTRACTOR_ATTENDANCE',
    );
  });

  it('requires contractor face attendance for contractor re-enroll requests', async () => {
    await expect(
      guard.canActivate(
        contextFor(
          '/api/v1/mobile-attendance/enrollment/contractor-reenroll-requests',
        ),
      ),
    ).resolves.toBe(true);

    expect(entitlements.assertModule).toHaveBeenCalledWith(
      clientId,
      'CONTRACTOR_FACE_ATTENDANCE',
    );
  });

  it.each([
    ['/api/v1/branch-approvals/leaves', 'EMPLOYEE_COMPLIANCE'],
    ['/api/v1/branch/notices', 'EMPLOYEE_COMPLIANCE'],
    ['/api/v1/branch/audit-non-compliances', 'CONTRACTOR_AUDIT'],
    ['/api/v1/client/attendance', 'EMPLOYEE_ATTENDANCE'],
  ])(
    'holds a branch-desk login to the company package on %s',
    async (url, module) => {
      await expect(
        guard.canActivate(contextFor(url, 'BRANCH_DESK')),
      ).resolves.toBe(true);
      expect(entitlements.assertModule).toHaveBeenCalledWith(clientId, module);
    },
  );

  it('refuses a branch-desk login when the company lacks the module', async () => {
    (entitlements.assertModule as jest.Mock).mockRejectedValueOnce(
      new ForbiddenException(
        'This client is not approved for employee compliance',
      ),
    );
    await expect(
      guard.canActivate(
        contextFor('/api/v1/branch-approvals/leaves', 'BRANCH_DESK'),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('still does not limit StatCo staff by a client package', async () => {
    for (const role of ['ADMIN', 'CEO', 'CCO', 'CRM', 'AUDITOR', 'PAYROLL'])
      await expect(
        guard.canActivate(contextFor('/api/v1/client/notices', role)),
      ).resolves.toBe(true);
    expect(entitlements.assertModule).not.toHaveBeenCalled();
  });

  it('enforces module access when role code casing is lower-case', async () => {
    await expect(
      guard.canActivate(contextFor('/api/v1/facedesk/devices', 'client')),
    ).resolves.toBe(true);

    expect(entitlements.assertModule).toHaveBeenCalledWith(
      clientId,
      'CONTRACTOR_FACE_ATTENDANCE',
    );
  });
});
