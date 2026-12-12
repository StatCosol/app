import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { tap, map } from 'rxjs/operators';
import { Observable, throwError, Subject } from 'rxjs';
import { environment } from '../../environments/environment';
import { CryptoService } from './crypto.service';

/** Valid role codes returned by the backend */
const VALID_ROLES = [
  'ADMIN',
  'CEO',
  'CCO',
  'CRM',
  'AUDITOR',
  'CLIENT',
  'CONTRACTOR',
  'PAYROLL',
  'PF_TEAM',
  'EMPLOYEE',
  'ACCOUNTS',
  'SALES',
  'TIME_OFFICE_EXECUTIVE', 'TIME_OFFICE_MANAGER',
] as const;
type RoleCode = (typeof VALID_ROLES)[number];

@Injectable({ providedIn: 'root' })
export class AuthService {
  readonly sessionReset$ = new Subject<void>();
  private readonly TOKEN_KEY = 'accessToken';
  private readonly REFRESH_KEY = 'refreshToken';
  private readonly USER_KEY = 'user';

  // prevents "dual logout" / multiple navigations
  private loggingOut = false;
  // monotonic counter bumped on every auth reset so in-flight refreshes cannot resurrect sessions
  private sessionEpoch = 0;

  constructor(
    private http: HttpClient,
    private router: Router,
    private cryptoService: CryptoService,
  ) {
    // Migrate any tokens from localStorage to sessionStorage (one-time)
    this.migrateFromLocalStorage();
  }

  login(email: string, password: string) {
    return this.http
      .post<any>(`${environment.apiBaseUrl}/api/v1/auth/login`, { email, password })
      .pipe(
        tap((res) => {
          // A successful login starts a fresh idle window in every portal.
          // A timestamp left by an older session must not expire this login.
          sessionStorage.setItem('idle_last_activity', String(Date.now()));
          this.sessionReset$.next();
          this.syncNativeSession(true);
          const user = res?.user || {};
          const normalizedUser = {
            ...user,
            userType:
              user?.roleCode === 'CLIENT'
                ? (user?.userType ?? ((user?.branchIds?.length ?? 0) > 0 ? 'BRANCH' : 'MASTER'))
                : (user?.userType ?? null),
            isMasterUser:
              user?.roleCode === 'CLIENT'
                ? (user?.isMasterUser ?? !((user?.branchIds?.length ?? 0) > 0))
                : (user?.isMasterUser ?? false),
            branchIds: user?.branchIds ?? [],
          };

          sessionStorage.setItem(this.TOKEN_KEY, res.accessToken);
          sessionStorage.setItem(this.REFRESH_KEY, res.refreshToken);
          sessionStorage.setItem(this.USER_KEY, JSON.stringify(normalizedUser));

          // Store encryption key if provided by backend
          if (res.encryptionKey) {
            this.cryptoService.setKey(res.encryptionKey);
          }
        }),
      );
  }

  /** ESS-specific login: company code + email + password */
  essLogin(companyCode: string, email: string, password: string) {
    return this.http
      .post<any>(`${environment.apiBaseUrl}/api/v1/auth/ess/login`, {
        companyCode,
        email,
        password,
      })
      .pipe(
        tap((res) => {
          // A successful login starts a fresh idle window in every portal.
          // A timestamp left by an older session must not expire this login.
          sessionStorage.setItem('idle_last_activity', String(Date.now()));
          this.sessionReset$.next();
          const accessToken = res?.accessToken ?? res?.access_token ?? '';
          const refreshToken = res?.refreshToken ?? res?.refresh_token ?? '';
          const rawUser = res?.user ?? res?.data?.user ?? {};

          const normalizedUser = {
            ...rawUser,
            roleCode:
              rawUser?.roleCode ?? rawUser?.role?.code ?? res?.roleCode ?? res?.role?.code ?? '',
          };

          sessionStorage.setItem(this.TOKEN_KEY, accessToken);
          sessionStorage.setItem(this.REFRESH_KEY, refreshToken);
          sessionStorage.setItem(this.USER_KEY, JSON.stringify(normalizedUser));

          // Store encryption key if provided by backend
          const encKey = res?.encryptionKey ?? res?.encryption_key ?? '';
          if (encKey) {
            this.cryptoService.setKey(encKey);
          }
          this.syncNativeSession();
        }),
      );
  }

  /** Call this from UI logout button */
  logout(reason?: string) {
    const wasEmployee =
      this.getRoleCode() === 'EMPLOYEE' || window.location.pathname.includes('/ess/');

    // Capture refresh token BEFORE clearing state
    const refreshToken = this.getRefreshToken();

    // Clear state and navigate immediately
    this.logoutOnce(reason, wasEmployee);

    // Notify the backend to revoke the refresh token family (best-effort)
    if (refreshToken) {
      this.http.post(`${environment.apiBaseUrl}/api/v1/auth/logout`, { refreshToken }).subscribe({
        error: () => {
          /* best-effort */
        },
      });
    }
  }

  /** Call this from interceptor on 401 */
  logoutOnce(_reason?: string, toEssLogin = false) {
    if (this.loggingOut) return;
    this.loggingOut = true;

    // Clear all auth state BEFORE navigation
    this.clearAuthState();

    const target = toEssLogin ? '/ess/login' : '/login';

    // Navigate with replaceUrl so the browser Back button won't
    // return to the previous authenticated page.
    this.router.navigate([target], { replaceUrl: true }).finally(() => {
      // allow future logout actions after navigation stabilizes
      setTimeout(() => (this.loggingOut = false), 0);
    });
  }

  /** Clears all auth-related keys from storage */
  private clearAuthState(): void {
    this.sessionEpoch++;
    this.sessionReset$.next();
    this.syncNativeSession(true);
    sessionStorage.removeItem(this.TOKEN_KEY);
    sessionStorage.removeItem(this.REFRESH_KEY);
    sessionStorage.removeItem(this.USER_KEY);
    // Also clear from localStorage in case old tokens linger
    localStorage.removeItem(this.TOKEN_KEY);
    localStorage.removeItem(this.REFRESH_KEY);
    localStorage.removeItem(this.USER_KEY);
    // Clear encryption key
    this.cryptoService.clearKey();
  }

  /** Available only in the origin-restricted Android wrapper. Browsers remain session-only. */
  private syncNativeSession(clear = false): void {
    const native = (window as Window & { StatcoSession?: { postMessage(value: string): void } })
      .StatcoSession;
    if (!native) return;
    try {
      if (clear || this.getUser()?.roleCode !== 'EMPLOYEE') {
        native.postMessage(JSON.stringify({ action: 'clear' }));
        return;
      }
      const session: Record<string, string> = {};
      for (const key of [this.TOKEN_KEY, this.REFRESH_KEY, this.USER_KEY, 'encryptionKey']) {
        session[key] = sessionStorage.getItem(key) || '';
      }
      if (session[this.TOKEN_KEY] && session[this.REFRESH_KEY]) {
        native.postMessage(JSON.stringify({ action: 'save', session }));
      }
    } catch {
      // Storage unavailable: keep the current web session usable.
    }
  }

  getAccessToken(): string {
    return sessionStorage.getItem(this.TOKEN_KEY) || '';
  }

  getRefreshToken(): string {
    return sessionStorage.getItem(this.REFRESH_KEY) || '';
  }

  /**
   * Attempt to refresh the access token using the stored refresh token.
   * Returns an observable that emits the new access token, or throws on failure.
   */
  refreshAccessToken(): Observable<string> {
    const refreshToken = this.getRefreshToken();
    if (!refreshToken) {
      return throwError(() => new Error('No refresh token'));
    }
    const epochAtStart = this.sessionEpoch;
    return this.http
      .post<any>(`${environment.apiBaseUrl}/api/v1/auth/refresh`, { refreshToken })
      .pipe(
        tap((res) => {
          // Don't restore tokens if a logout/login occurred while refresh was in-flight
          if (this.loggingOut || this.sessionEpoch !== epochAtStart) return;
          sessionStorage.setItem(this.TOKEN_KEY, res.accessToken);
          sessionStorage.setItem(this.REFRESH_KEY, res.refreshToken);
          if (res?.user) {
            const current = this.getUser() || {};
            sessionStorage.setItem(
              this.USER_KEY,
              JSON.stringify({
                ...current,
                ...res.user,
                servicePackage: res.user.servicePackage ?? current.servicePackage ?? null,
                enabledModules: res.user.enabledModules ?? current.enabledModules ?? [],
                branchIds: res.user.branchIds ?? current.branchIds ?? [],
                userType: res.user.userType ?? current.userType ?? null,
                isMasterUser: res.user.isMasterUser ?? current.isMasterUser ?? false,
              }),
            );
          }
        }),
        tap(() => {
          if (!this.loggingOut) this.syncNativeSession();
        }),
        map((res) => res.accessToken),
      );
  }

  getUser(): any | null {
    const raw = sessionStorage.getItem(this.USER_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  /**
   * Legacy no-op kept for older callers while we migrate browser-open flows
   * to header-authenticated blob downloads.
   */
  authenticateUrl(url: string): string {
    if (!url) return url;
    if (!this.requiresQueryToken(url)) return url;
    const token = this.getAccessToken();
    if (!token) return url;
    const sep = url.includes('?') ? '&' : '?';
    return `${url}${sep}token=${encodeURIComponent(token)}`;
  }

  private requiresQueryToken(url: string): boolean {
    void url;
    return false;
  }

  private extractPathname(url: string): string {
    try {
      if (/^https?:\/\//i.test(url)) {
        return new URL(url).pathname;
      }
      if (url.startsWith('//')) {
        return new URL(window.location.protocol + url).pathname;
      }
      return new URL(url, window.location.origin).pathname;
    } catch {
      return '';
    }
  }

  isLoggedIn(): boolean {
    return !!this.getAccessToken() && !!this.getUser();
  }

  getRoleCode(): string {
    return this.getUser()?.roleCode || '';
  }

  /** Check if the role code is a known valid role */
  isValidRole(role?: string): boolean {
    return VALID_ROLES.includes((role || '') as RoleCode);
  }

  /** True if the logged-in user is a CLIENT master user (no branch mappings) */
  isMasterUser(): boolean {
    const u = this.getUser();
    if (!u || u?.roleCode !== 'CLIENT') return false;
    if (u?.userType === 'MASTER') return true;
    if (u?.userType === 'BRANCH') return false;
    return !u?.branchIds?.length;
  }

  /** True if the logged-in user is a CLIENT branch user (has 1+ branch mappings) */
  isBranchUser(): boolean {
    const u = this.getUser();
    if (!u || u.roleCode !== 'CLIENT') return false;
    if (u.userType === 'MASTER') return false;
    if (u.userType === 'BRANCH') return true;
    return !!u.branchIds?.length;
  }

  /** Get the branch IDs this user is mapped to (empty for master) */
  getBranchIds(): string[] {
    return this.getUser()?.branchIds ?? [];
  }

  /** Get user type: 'MASTER' | 'BRANCH' | null */
  getUserType(): string | null {
    return this.getUser()?.userType ?? null;
  }

  getEnabledModules(): string[] {
    const modules = this.getUser()?.enabledModules;
    return Array.isArray(modules) ? modules : [];
  }

  getServicePackage(): string | null {
    return this.getUser()?.servicePackage ?? null;
  }

  hasModule(moduleCode: string): boolean {
    // ESS Mobile Attendance (personal phone) was retired Aug 2026; keep blocked.
    if (moduleCode === 'MOBILE_ATTENDANCE') return false;
    const modules = this.getEnabledModules();
    if (modules.length) return modules.includes(moduleCode);
    const servicePackage = this.getServicePackage();
    return !servicePackage || servicePackage === 'FULL_SERVICE';
  }

  hasAnyModule(moduleCodes: string[]): boolean {
    const modules = this.getEnabledModules();
    if (modules.length) {
      return moduleCodes.some((moduleCode) => modules.includes(moduleCode));
    }
    const servicePackage = this.getServicePackage();
    return !servicePackage || servicePackage === 'FULL_SERVICE';
  }

  getClientModuleHomePath(): string {
    if (this.isBranchUser()) return '/branch';
    if (this.hasModule('EMPLOYEE_COMPLIANCE')) return '/client/dashboard';
    if (this.hasAnyModule(['CONTRACTOR_AUDIT', 'CONTRACTOR_DOCUMENTS'])) {
      return '/client/contractors';
    }
    if (this.hasModule('CONTRACTOR_FACE_ATTENDANCE')) return '/client/facedesk';
    if (this.hasModule('PAYROLL')) return '/client/payroll';
    if (this.hasModule('EMPLOYEE_ATTENDANCE')) return '/client/attendance';
    if (this.hasModule('APPRAISAL')) return '/client/appraisal-dashboard';
    if (this.hasModule('CONTRACTOR_ATTENDANCE')) return '/client/profile';
    return '/client/profile';
  }

  isContractorAuditOnly(): boolean {
    return this.getServicePackage() === 'CONTRACTOR_AUDIT_ONLY';
  }

  /**
   * Get the redirect path for a given role code.
   * Single source of truth — used by login component and guards.
   */
  getRoleRedirectPath(role?: string): string {
    const redirects: Record<string, string> = {
      ADMIN: '/admin',
      CEO: '/ceo',
      CCO: '/cco',
      CRM: '/crm',
      AUDITOR: '/auditor',
      CLIENT: this.isBranchUser() ? '/branch' : this.getClientModuleHomePath(),
      CONTRACTOR: '/contractor',
      PAYROLL: '/payroll',
      PF_TEAM: '/pf-team',
      EMPLOYEE: '/ess',
      ACCOUNTS: '/accounts',
      SALES: '/sales',
      TIME_OFFICE_EXECUTIVE: '/time-office',
      TIME_OFFICE_MANAGER: '/time-office',
    };
    return redirects[role || ''] || '';
  }

  // ---- Self-service endpoints ----
  fetchMe() {
    return this.http.get<any>(`${environment.apiBaseUrl}/api/v1/me`).pipe(
      tap((me) => {
        const current = this.getUser() || {};

        const branchIds = me?.branchIds ?? current.branchIds ?? [];
        const userType =
          me?.roleCode === 'CLIENT'
            ? (me?.userType ?? ((branchIds?.length ?? 0) > 0 ? 'BRANCH' : 'MASTER'))
            : (me?.userType ?? current.userType ?? null);

        const merged = {
          ...current,
          id: me?.id ?? current.id,
          roleId: me?.roleId ?? current.roleId,
          roleCode: me?.roleCode ?? current.roleCode,
          name: me?.name ?? current.name,
          email: me?.email ?? current.email,
          clientId: me?.clientId ?? current.clientId,
          clientName:
            me?.clientName ?? me?.client?.name ?? current.clientName ?? current.client?.name,
          clientLogoUrl:
            me?.clientLogoUrl ??
            me?.client?.logoUrl ??
            current.clientLogoUrl ??
            current.client?.logoUrl,
          userType,
          branchIds,
          isMasterUser:
            me?.roleCode === 'CLIENT'
              ? (me?.isMasterUser ?? (branchIds?.length ?? 0) === 0)
              : (me?.isMasterUser ?? current.isMasterUser ?? false),
          servicePackage: me?.servicePackage ?? current.servicePackage ?? null,
          enabledModules: me?.enabledModules ?? current.enabledModules ?? [],
        };
        sessionStorage.setItem(this.USER_KEY, JSON.stringify(merged));
      }),
    );
  }

  updateMyProfile(payload: { name?: string; mobile?: string | null }) {
    return this.http.patch<any>(`${environment.apiBaseUrl}/api/v1/me/profile`, payload).pipe(
      tap((me) => {
        const current = this.getUser() || {};
        const merged = { ...current, name: me?.name ?? current.name };
        sessionStorage.setItem(this.USER_KEY, JSON.stringify(merged));
      }),
    );
  }

  changeMyPassword(payload: { currentPassword: string; newPassword: string }) {
    return this.http.patch<any>(`${environment.apiBaseUrl}/api/v1/me/password`, payload);
  }

  /** Request a password-reset email for the given email address */
  forgotPassword(email: string) {
    return this.http.post<{ ok: boolean }>(
      `${environment.apiBaseUrl}/api/v1/auth/password/request-reset`,
      { email },
    );
  }

  /** Set a new password using the reset token from email link */
  resetPassword(token: string, newPassword: string) {
    return this.http.post<{ ok: boolean }>(`${environment.apiBaseUrl}/api/v1/auth/password/reset`, {
      token,
      newPassword,
    });
  }

  /**
   * One-time migration: move tokens from localStorage to sessionStorage
   * for users who logged in before this change.
   */
  private migrateFromLocalStorage(): void {
    const keys = [this.TOKEN_KEY, this.REFRESH_KEY, this.USER_KEY];
    for (const key of keys) {
      const val = localStorage.getItem(key);
      if (val && !sessionStorage.getItem(key)) {
        sessionStorage.setItem(key, val);
      }
      localStorage.removeItem(key);
    }
  }
}
