import '@angular/compiler';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IdleTimeoutService } from './idle-timeout.service';
import { AuditorStatutoryEntryComponent } from '../pages/auditor/auditor-statutory-entry.component';

const LIMIT = 15 * 60 * 1000;
const HOUR = 4 * LIMIT;
const KEY = 'idle_last_activity';

describe('Idle sign-out during a site audit without a connection', () => {
  const home = window.location.pathname + window.location.search;
  let online: boolean;
  let service: IdleTimeoutService;
  let signOut: ReturnType<typeof vi.fn>;

  const make = () => {
    const auth = { isLoggedIn: () => true, getRefreshToken: () => '' };
    const zone = { run: (f: () => unknown) => f(), runOutsideAngular: (f: () => unknown) => f() };
    const made = new IdleTimeoutService(auth as any, zone as any, { warning: vi.fn() } as any, {} as any);
    // The real one leaves the page.
    signOut = vi.fn();
    (made as any).doLogout = signOut;
    return made;
  };
  const start = (made: IdleTimeoutService) => (made as any).beginMonitoring();

  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    online = false;
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
    window.history.replaceState(null, '', '/app/auditor/entry?auditId=a1');
    service = make();
  });
  afterEach(() => {
    service.stop();
    sessionStorage.clear();
    window.history.replaceState(null, '', home);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('keeps the auditor signed in, then gives a full idle period once the connection is back', () => {
    start(service);
    service.setSiteAuditOpen(true, 'a1');
    vi.advanceTimersByTime(HOUR);
    expect(signOut).not.toHaveBeenCalled();
    online = true;
    vi.advanceTimersByTime(LIMIT - 60_000);
    expect(signOut).not.toHaveBeenCalled();
    vi.advanceTimersByTime(80_000);
    expect(signOut).toHaveBeenCalled();
  });

  it.each([
    ['there is a connection', () => { online = true; service.setSiteAuditOpen(true, 'a1'); }],
    ['no site audit is open', () => service.setSiteAuditOpen(false)],
    ['the audit was left', () => { service.setSiteAuditOpen(true, 'a1'); service.setSiteAuditOpen(false); }],
    ['another page is on screen', () => { service.setSiteAuditOpen(true, 'a1'); window.history.replaceState(null, '', '/app/auditor/dashboard'); }],
  ])('still signs out when %s', (_when, arrange) => {
    start(service);
    arrange();
    vi.advanceTimersByTime(LIMIT + 20_000);
    expect(signOut).toHaveBeenCalled();
  });

  it('survives a phone closing the tab: reopened on site, still without a connection', () => {
    service.setSiteAuditOpen(true, 'a1');
    sessionStorage.setItem(KEY, String(Date.now() - HOUR));
    service = make();
    start(service);
    expect(signOut).not.toHaveBeenCalled();
  });

  it('pauses for a manual selection only until the tab reloads without an audit ID', () => {
    window.history.replaceState(null, '', '/app/auditor/entry');
    service.setSiteAuditOpen(true, 'a1');
    start(service);
    vi.advanceTimersByTime(HOUR);
    expect(signOut).not.toHaveBeenCalled();
    service.stop();

    service = make();
    start(service);
    vi.advanceTimersByTime(LIMIT + 20_000);
    expect(signOut).toHaveBeenCalled();
  });

  it('does not transfer a pause to a different audit on reload', () => {
    service.setSiteAuditOpen(true, 'a1');
    window.history.replaceState(null, '', '/app/auditor/entry?auditId=a2');
    sessionStorage.setItem(KEY, String(Date.now() - HOUR));
    service = make();
    start(service);
    expect(signOut).toHaveBeenCalled();
  });

  it.each(['no selection', 'missing assignment', 'lists unavailable'])(
    'clears a saved pause when initialization ends with %s',
    async (scenario) => {
      service.setSiteAuditOpen(true, 'a1');
      if (scenario === 'no selection') {
        window.history.replaceState(null, '', '/app/auditor/entry');
        sessionStorage.setItem('idle_site_audit', '1'); // Legacy marker from before the fix.
      }
      service = make();
      const page = Object.create(AuditorStatutoryEntryComponent.prototype);
      Object.assign(page, {
        idle: service, onOnline: vi.fn(), assignments: [], sendKept: vi.fn(), fail: vi.fn(),
        route: { snapshot: { queryParamMap: new URLSearchParams(window.location.search) } },
        loadLists: async () => { if (scenario === 'lists unavailable') throw new Error('Offline'); },
      });
      try {
        await page.ngOnInit();
        expect(sessionStorage.getItem('idle_site_audit')).toBeNull();
        start(service);
        vi.advanceTimersByTime(LIMIT + 20_000);
        expect(signOut).toHaveBeenCalled();
      } finally {
        window.removeEventListener('online', page.onOnline);
      }
    },
  );

  it('ignores a site audit response that arrives after leaving the checklist', async () => {
    const { Subject } = await import('rxjs');
    const response = new Subject();
    const page = Object.create(AuditorStatutoryEntryComponent.prototype);
    Object.assign(page, {
      idle: service, auditId: 'a1', base: '/x', offlineCopies: () => null,
      http: { get: () => response }, fail: (e: unknown) => { throw e; },
    });
    const loading = page.load();
    page.destroyed = true;
    response.next({ session: { audit_mode: 'PHYSICAL' }, auditStatus: 'IN_PROGRESS' });
    await loading;
    expect(page.session).toBeFalsy();
    expect(sessionStorage.getItem('idle_site_audit')).toBeNull();
  });

  it('signs out a tab that slept past the limit and wakes with a connection', () => {
    service.setSiteAuditOpen(true, 'a1');
    sessionStorage.setItem(KEY, String(Date.now() - HOUR));
    online = true;
    start(service);
    expect(signOut).toHaveBeenCalled();
  });

  it('is asked for by an open site audit only, and withdrawn when the audit is left', async () => {
    const proto = AuditorStatutoryEntryComponent.prototype as any;
    const load = async (audit_mode: string, auditStatus: string, submitted_at: string | null = null) => {
      const idle = { setSiteAuditOpen: vi.fn() };
      const { of } = await import('rxjs');
      const page = Object.create(proto);
      Object.assign(page, {
        idle, auditId: 'a1', base: '/x', audit: { status: 'PLANNED' }, aiQueued: new Set(), aiLoading: new Set(), dirty: new Set(),
        resetAiState: () => undefined, applyServerDrafts: () => undefined, refreshQueued: async () => undefined, sendQueued: async () => undefined,
        offlineCopies: () => null, rememberAudit: () => undefined, fail: (e: unknown) => { throw e; },
        http: { get: () => of({ session: { audit_mode, submitted_at }, items: [], answers: [], evidence: [], documents: [], auditStatus }) },
      });
      await page.load();
      expect(idle.setSiteAuditOpen).toHaveBeenCalledWith(expect.any(Boolean), 'a1');
      return idle.setSiteAuditOpen.mock.calls.at(-1)?.[0];
    };
    expect(await load('PHYSICAL', 'IN_PROGRESS')).toBe(true);
    expect(await load('ONLINE', 'IN_PROGRESS')).toBe(false);
    expect(await load('PHYSICAL', 'SUBMITTED')).toBe(false);
    expect(await load('PHYSICAL', 'IN_PROGRESS', '2026-12-17')).toBe(false);
    const left = { setSiteAuditOpen: vi.fn() };
    proto.resetFieldState.call({ idle: left, recorder: { cancel: vi.fn() }, stopVoicePlayback: vi.fn() });
    expect(left.setSiteAuditOpen).toHaveBeenCalledWith(false);
  });
});
