import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY, NEVER, Subject, of, throwError } from 'rxjs';
import { LoginComponent } from './login.component';

describe('portal sign-in completion', () => {
  let component: LoginComponent;
  let auth: any;
  let router: any;
  beforeEach(() => {
    vi.useFakeTimers();
    auth = {
      login: vi.fn(() => of({})), fetchMe: vi.fn(() => NEVER),
      isLoggedIn: vi.fn(() => true), getRoleCode: () => 'AUDITOR',
      getRoleRedirectPath: vi.fn(() => '/auditor'), logoutOnce: vi.fn(),
    };
    router = { url: '/login', parseUrl: () => ({ queryParams: {} }), navigateByUrl: vi.fn() };
    component = new LoginComponent(auth, router, { markForCheck: vi.fn(), detectChanges: vi.fn() } as any);
    component.email = 'fixture@example.invalid'; component.password = 'local-fixture';
  });
  afterEach(() => { component.ngOnDestroy(); vi.useRealTimers(); });
  it.each(['/admin', '/ceo', '/cco', '/crm', '/auditor', '/client/dashboard', '/branch', '/contractor', '/payroll', '/pf-team', '/accounts', '/sales', '/time-office'])(
    'opens %s without refreshing when profile loading stalls', (path) => {
      auth.getRoleRedirectPath.mockReturnValue(path);
      component.submit();
      expect(component.isLoading).toBe(true);
      vi.advanceTimersByTime(5000);
      expect(router.navigateByUrl).toHaveBeenCalledExactlyOnceWith(path);
      expect(component.isLoading).toBe(false);
    },
  );
  it.each([EMPTY, throwError(() => new Error('offline'))])('handles empty or failed enrichment', (response) => {
    auth.fetchMe.mockReturnValue(response); component.submit();
    expect(router.navigateByUrl).toHaveBeenCalledExactlyOnceWith('/auditor');
  });
  it('uses the enriched branch scope before navigating', () => {
    const profile = new Subject<any>(); auth.fetchMe.mockReturnValue(profile);
    component.submit(); auth.getRoleRedirectPath.mockReturnValue('/branch'); profile.next({});
    expect(router.navigateByUrl).toHaveBeenCalledExactlyOnceWith('/branch');
  });
  it('blocks duplicate submission while enrichment is pending', () => {
    component.submit(); component.submit(); expect(auth.login).toHaveBeenCalledTimes(1);
  });
  it('does not navigate after leaving the login page', () => {
    const profile = new Subject<any>(); auth.fetchMe.mockReturnValue(profile);
    component.submit(); component.ngOnDestroy(); profile.next({}); vi.advanceTimersByTime(6000);
    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });
  it('does not navigate when the session was revoked during enrichment', () => {
    component.submit(); auth.isLoggedIn.mockReturnValue(false); vi.advanceTimersByTime(5000);
    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });
  it('still rejects invalid credentials without fetching profile', () => {
    auth.login.mockReturnValue(throwError(() => ({ status: 401 })));
    component.submit(); expect(component.error).toBe('Invalid email or password');
    expect(auth.fetchMe).not.toHaveBeenCalled(); expect(router.navigateByUrl).not.toHaveBeenCalled();
  });
});