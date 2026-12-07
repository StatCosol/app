import { AuthService } from './auth.service';
import { JwtStrategy } from './jwt.strategy';
import { generateSecurePassword } from '../common/secure-password';
describe('Password reset sessions', () => {
  const config = { getOrThrow: () => 'synthetic-test-secret' };
  it.each([undefined, 0, 1])(
    'rejects access issued before reset (version %s)',
    async (sessionVersion) => {
      const strategy = new JwtStrategy(
        { findById: async () => ({ sessionVersion: 2 }) } as any,
        config as any,
      );
      await expect(
        strategy.validate({ sub: 'fixture', type: 'access', sessionVersion }),
      ).rejects.toThrow('Session expired');
    },
  );
  it('accepts current credentials after a reset', async () => {
    const users = {
      findById: async () => ({
        id: 'fixture',
        sessionVersion: 2,
        isActive: true,
      }),
      getUserRoleCode: async () => 'SALES',
    };
    const strategy = new JwtStrategy(users as any, config as any);
    expect(
      (
        await strategy.validate({
          sub: 'fixture',
          type: 'access',
          sessionVersion: 2,
        })
      ).id,
    ).toBe('fixture');
  });
  it('generates policy-compatible high-entropy credentials', () => {
    const values = Array.from({ length: 100 }, generateSecurePassword);
    expect(new Set(values).size).toBe(100);
    for (const password of values)
      expect(password).toMatch(/^Sc@9[A-Za-z0-9_-]{24}$/);
  });
});

describe('Password reset token families', () => {
  it('rejects a pre-reset refresh even if it was read before revocation', async () => {
    const context = {
      verifyToken: async () => ({
        sub: 'fixture',
        jti: 'token',
        sessionVersion: 0,
      }),
      refreshTokenRepo: {
        findOne: async () => ({ id: 'row', family: 'family', revokedAt: null }),
        update: jest.fn(),
      },
      usersRepo: {
        findOne: async () => ({
          id: 'fixture',
          isActive: true,
          sessionVersion: 1,
        }),
      },
    };
    await expect(
      AuthService.prototype.refreshToken.call(context as any, {
        refreshToken: 'fixture',
      }),
    ).rejects.toThrow('Session expired');
  });
  it('rejects reuse of an old password reset link', async () => {
    const update = jest.fn();
    const context = {
      verifyToken: async () => ({ sub: 'fixture', sessionVersion: 0 }),
      usersRepo: {
        findOne: async () => ({
          id: 'fixture',
          isActive: true,
          sessionVersion: 1,
        }),
        update,
      },
    };
    await expect(
      AuthService.prototype.resetPassword.call(context as any, {
        token: 'fixture',
        newPassword: 'Fixture@not-used',
      }),
    ).rejects.toThrow('already been used');
    expect(update).not.toHaveBeenCalled();
  });

  it('increments sessionVersion and revokes active refresh tokens on resetPassword', async () => {
    const userUpdate = jest.fn().mockResolvedValue({ affected: 1 });
    const refreshUpdate = jest.fn().mockResolvedValue({ affected: 2 });
    const context = {
      verifyToken: async () => ({ sub: 'fixture', sessionVersion: 2 }),
      usersRepo: {
        findOne: async () => ({
          id: 'fixture',
          email: 'fixture@example.test',
          isActive: true,
          sessionVersion: 2,
        }),
        update: userUpdate,
      },
      refreshTokenRepo: {
        update: refreshUpdate,
      },
      resetLoginAttempts: jest.fn().mockResolvedValue(undefined),
      notifyAdminsOfPasswordReset: jest.fn().mockResolvedValue(undefined),
    };
    await expect(
      AuthService.prototype.resetPassword.call(context as any, {
        token: 'fixture',
        newPassword: 'Fixture@new-pass-1',
      }),
    ).resolves.toEqual({ ok: true });
    expect(userUpdate).toHaveBeenCalledWith(
      { id: 'fixture', sessionVersion: 2 },
      expect.objectContaining({ sessionVersion: 3 }),
    );
    expect(refreshUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'fixture' }),
      expect.objectContaining({ revokedAt: expect.any(Date) }),
    );
  });
});

describe('Refresh portal identity', () => {
  it('explicitly loads the branch identity and keeps unmapped branch users out of master portals', async () => {
    const findOne = jest.fn().mockResolvedValue({
      id: 'fixture',
      isActive: true,
      userType: 'BRANCH',
      sessionVersion: 0,
    });
    const context = {
      verifyToken: async () => ({
        sub: 'fixture',
        jti: 'token',
        sessionVersion: 0,
      }),
      refreshTokenRepo: {
        findOne: async () => ({ id: 'row', family: 'family', revokedAt: null }),
        update: jest.fn(),
      },
      usersRepo: { findOne },
      usersService: { getUserRoleCode: async () => 'CLIENT' },
      dataSource: { query: async () => [] },
      issueTokens: async () => ({
        accessToken: 'synthetic',
        refreshToken: 'synthetic',
      }),
    };
    const result = await AuthService.prototype.refreshToken.call(
      context as any,
      { refreshToken: 'fixture' },
    );
    expect(findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ userType: true, employeeId: true }),
      }),
    );
    expect(result.user.userType).toBe('BRANCH');
    expect(result.user.branchIds).toEqual([]);
  });
});
