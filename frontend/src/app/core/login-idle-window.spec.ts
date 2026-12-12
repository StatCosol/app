import { beforeEach, describe, expect, it, vi } from 'vitest';
import { of, throwError } from 'rxjs';
import { AuthService } from './auth.service';

describe('successful login idle window', () => {
  beforeEach(() => { sessionStorage.clear(); localStorage.clear(); });
  it.each(['login', 'essLogin'])('starts a fresh idle window after %s succeeds', (method) => {
    sessionStorage.setItem('idle_last_activity', '1');
    const auth = new AuthService({ post: () => of({ accessToken: 'fixture', refreshToken: 'fixture-r', user: { roleCode: 'AUDITOR' } }) } as any, {} as any, {} as any);
    const before = Date.now();
    (method === 'login' ? auth.login('fixture', 'fixture') : auth.essLogin('fixture', 'fixture', 'fixture')).subscribe();
    expect(Number(sessionStorage.getItem('idle_last_activity'))).toBeGreaterThanOrEqual(before);
  });
  it('does not extend an existing session when credentials are rejected', () => {
    sessionStorage.setItem('idle_last_activity', '1');
    const auth = new AuthService({ post: () => throwError(() => ({ status: 401 })) } as any, {} as any, {} as any);
    auth.login('fixture', 'fixture').subscribe({ error: vi.fn() });
    expect(sessionStorage.getItem('idle_last_activity')).toBe('1');
  });
});