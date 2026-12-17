import '@angular/compiler';
import { describe, expect, it, vi } from 'vitest';
import { of, throwError } from 'rxjs';
import {
  AuditOfflineCopies,
  CopyStore,
  KeptCopy,
  LISTS,
  MAX_AUDIT_COPIES,
  MAX_COPY_AGE_MS,
  auditCopyName,
  fromServerOrKept,
} from './audit-offline-copy';
import { AuditorStatutoryEntryComponent } from './auditor-statutory-entry.component';
import { CaptureStore, FieldCaptureQueue, QueuedCapture } from './field-offline-queue';

function memory(): CopyStore & { rows: Map<string, KeptCopy> } {
  const rows = new Map<string, KeptCopy>();
  return {
    rows,
    put: async (e) => void rows.set(e.key, structuredClone(e)),
    get: async (k) => rows.get(k),
    all: async () => [...rows.values()],
    delete: async (k) => void rows.delete(k),
  };
}
const lost = () => Promise.reject({ status: 0 });

describe('Checklist copies kept on the device', () => {
  it('keeps a copy per auditor and gives it back with the time it was kept', async () => {
    const store = memory();
    let now = Date.parse('2026-12-11T04:00:00Z');
    const mine = new AuditOfflineCopies(store, 'u1', () => now);
    await mine.keep(auditCopyName('a1'), { items: [1] });
    expect(await mine.read(auditCopyName('a1'))).toEqual({ data: { items: [1] }, keptAt: '2026-12-11T04:00:00.000Z' });
    expect(await new AuditOfflineCopies(store, 'u2', () => now).read(auditCopyName('a1'))).toBeNull();
    expect(await mine.read(auditCopyName('other'))).toBeNull();
    await mine.keep(auditCopyName('a1'), { items: [1, 2] }, '2026-12-10T00:00:00.000Z');
    expect(await mine.read(auditCopyName('a1'))).toEqual({ data: { items: [1, 2] }, keptAt: '2026-12-10T00:00:00.000Z' });
    now = Date.parse('2026-12-10T00:00:00Z') + MAX_COPY_AGE_MS + 1;
    expect(await mine.read(auditCopyName('a1'))).toBeNull();
    expect(store.rows.size).toBe(0);
  });

  it('keeps only the most recent audits, and never counts the lists among them', async () => {
    const store = memory();
    let now = Date.parse('2026-12-01T00:00:00Z');
    const copies = new AuditOfflineCopies(store, 'u1', () => (now += 1000));
    await copies.keep(LISTS, { assignments: [] });
    for (let i = 0; i < MAX_AUDIT_COPIES + 2; i++) await copies.keep(auditCopyName(`a${i}`), { i });
    expect(await copies.read(auditCopyName('a0'))).toBeNull();
    expect(await copies.read(auditCopyName('a1'))).toBeNull();
    expect((await copies.read(auditCopyName('a2')))?.data).toEqual({ i: 2 });
    expect(await copies.read(LISTS)).not.toBeNull();
  });

  it('does nothing, without failing, when the browser has no local database or nobody is signed in', async () => {
    for (const copies of [new AuditOfflineCopies(null, 'u1'), new AuditOfflineCopies(memory(), '')]) {
      await copies.keep(LISTS, {});
      expect(await copies.read(LISTS)).toBeNull();
      await copies.drop(LISTS);
    }
    const broken: CopyStore = { put: lost, get: lost, all: lost, delete: lost };
    const copies = new AuditOfflineCopies(broken, 'u1');
    await copies.keep(LISTS, {});
    expect(await copies.read(LISTS)).toBeNull();
  });

  it('uses the kept copy only when the server could not be reached', async () => {
    const copies = new AuditOfflineCopies(memory(), 'u1');
    await copies.keep('x', { kept: true });
    expect(await fromServerOrKept(copies, 'x', async () => ({ fresh: true }))).toEqual({ data: { fresh: true }, keptAt: '' });
    const offline = await fromServerOrKept(copies, 'x', lost);
    expect(offline.data).toEqual({ kept: true });
    expect(offline.keptAt).not.toBe('');
    const refused = { status: 403, error: { message: 'Not your audit' } };
    await expect(fromServerOrKept(copies, 'x', () => Promise.reject(refused))).rejects.toBe(refused);
    await expect(fromServerOrKept(copies, 'nothing-kept', lost)).rejects.toEqual({ status: 0 });
    await expect(fromServerOrKept(null, 'x', lost)).rejects.toEqual({ status: 0 });
  });
});

const proto = AuditorStatutoryEntryComponent.prototype as any;
function queueStore(): CaptureStore {
  const rows = new Map<string, QueuedCapture>();
  return { put: async (e) => void rows.set(e.key, e), all: async () => [...rows.values()], delete: async (k) => void rows.delete(k), swap: async () => true };
}
const audit = (over: object = {}) => ({
  session: { audit_mode: 'PHYSICAL', submitted_at: null, categories: [] },
  auditStatus: 'IN_PROGRESS',
  items: [{ id: 'p1', serial: 1 }, { id: 'p2', serial: 2 }],
  answers: [{ item_id: 'p1', answer: 'Yes', status: 'COMPLIED', remarks: '', version: 1 }],
  evidence: [], documents: [], voiceNotes: [], siteCheckins: [], aiDrafts: [], repeatNcs: [],
  ...over,
});
function page(get: any, store = memory(), overrides: Record<string, unknown> = {}) {
  const copies = new AuditOfflineCopies(store, 'u1');
  const queue = new FieldCaptureQueue(queueStore(), 'u1');
  const c: any = {
    base: '/x', auditId: 'audit-1', audit: { id: 'audit-1', status: '' }, busy: false, error: '', message: '', readonly: false,
    drafts: {}, saved: {}, dirty: new Set<string>(), evidence: {}, evidenceFacts: {}, artifactBriefs: {}, savedBriefs: {}, voiceNotes: {},
    documents: {}, reviewRemarks: {}, siteCheckins: [], queuedCaptures: [], offlineCopyAt: '', keptAudit: null, documentsChanged: 0,
    aiQueued: new Set<string>(), aiScrutiny: {}, aiFailures: {}, repeatNcs: {},
    http: { get }, fail: proto.fail, offlineCopies: () => copies, captureQueue: () => queue,
    resetAiState: vi.fn(), applyServerDrafts: vi.fn(), startAiPoll: vi.fn(), stopAiPoll: vi.fn(), sendQueued: vi.fn(async () => undefined),
    canLeave: () => true,
    ...overrides,
  };
  for (const name of ['rememberAudit', 'patchKept', 'refreshQueued', 'showWaitingAnswers', 'queuedFor', 'refreshFromServer', 'load'])
    c[name] ??= proto[name];
  return { c, copies, store };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('Statutory audit entry: opening with no connection', () => {
  it('keeps an open physical audit when it loads, and shows that copy when the server cannot be reached', async () => {
    const get = vi.fn((_url: string) => of(audit()));
    const { c, copies } = page(get);
    await proto.load.call(c);
    await settle();
    expect(c.offlineCopyAt).toBe('');
    expect((await copies.read(auditCopyName('audit-1')))?.data.items.length).toBe(2);

    get.mockImplementation(() => throwError(() => ({ status: 0 })));
    await proto.load.call(c);
    expect(c.error).toBe('');
    expect(c.offlineCopyAt).not.toBe('');
    expect(c.items.length).toBe(2);
    expect(c.saved.p1).toEqual({ answer: 'Yes', status: 'COMPLIED', remarks: '', version: 1 });
    expect(c.drafts.p2).toEqual({ answer: '', status: '', remarks: '', version: 0 });
    expect(c.session.audit_mode).toBe('PHYSICAL');
    expect(c.busy).toBe(false);
  });

  it('shows the failure as before when nothing is kept, or when the server answered and refused', async () => {
    const nothing = page(vi.fn(() => throwError(() => ({ status: 0 }))));
    await proto.load.call(nothing.c);
    expect(nothing.c.error).toContain('Unable to complete the request');
    expect(nothing.c.offlineCopyAt).toBe('');

    const get = vi.fn((_url: string) => of(audit()));
    const refused = page(get);
    await proto.load.call(refused.c);
    await settle();
    get.mockImplementation(() => throwError(() => ({ status: 403, error: { message: 'This audit is not assigned to you' } })));
    refused.c.items = [];
    await proto.load.call(refused.c);
    expect(refused.c.error).toBe('This audit is not assigned to you');
    expect(refused.c.offlineCopyAt).toBe('');
  });

  it('does not keep an online audit or a submitted one, and removes a copy kept earlier', async () => {
    const get = vi.fn((_url: string) => of(audit()));
    const { c, copies } = page(get);
    await proto.load.call(c);
    await settle();
    expect(await copies.read(auditCopyName('audit-1'))).not.toBeNull();
    get.mockImplementation(() => of(audit({ session: { audit_mode: 'PHYSICAL', submitted_at: '2026-12-11T05:00:00Z' } })));
    await proto.load.call(c);
    await settle();
    expect(await copies.read(auditCopyName('audit-1'))).toBeNull();
    get.mockImplementation(() => of(audit({ session: { audit_mode: 'ONLINE', submitted_at: null } })));
    await proto.load.call(c);
    await settle();
    expect(await copies.read(auditCopyName('audit-1'))).toBeNull();
  });

  it('adds what is saved afterwards to the kept copy, so a later offline opening shows it', async () => {
    const get = vi.fn((_url: string) => of(audit()));
    const { c, copies } = page(get);
    await proto.load.call(c);
    await settle();
    c.patchKept('answers', 'p2', { item_id: 'p2', answer: 'No', status: 'NON_COMPLIED', remarks: 'Missing', version: 1 });
    c.patchKept('answers', 'p1', { item_id: 'p1', answer: 'Yes', status: 'COMPLIED', remarks: 'Seen', version: 2 });
    c.patchKept('evidence', 'p1', { filename: 'register.jpg' });
    c.patchKept('voiceNotes', 'p1', { duration_s: 12 });
    await settle();
    const kept = (await copies.read(auditCopyName('audit-1')))!.data;
    expect(kept.answers).toEqual([
      { item_id: 'p1', answer: 'Yes', status: 'COMPLIED', remarks: 'Seen', version: 2 },
      { item_id: 'p2', answer: 'No', status: 'NON_COMPLIED', remarks: 'Missing', version: 1 },
    ]);
    expect(kept.evidence).toEqual([{ filename: 'register.jpg', item_id: 'p1' }]);
    expect(kept.voiceNotes).toEqual([{ duration_s: 12, item_id: 'p1' }]);
  });

  it('records what the server confirmed while the device copy is on screen, without making the copy look freshly loaded', async () => {
    const get = vi.fn((_url: string) => of(audit()));
    const { c, copies } = page(get);
    await proto.load.call(c);
    await settle();
    const first = (await copies.read(auditCopyName('audit-1')))!.keptAt;
    get.mockImplementation(() => throwError(() => ({ status: 0 })));
    await new Promise((r) => setTimeout(r, 5));
    await proto.load.call(c);
    expect(c.offlineCopyAt).toBe(first);
    // The connection came back while the auditor was typing: a waiting answer was saved, the page was not reloaded.
    c.patchKept('answers', 'p2', { item_id: 'p2', answer: 'No', status: 'NON_COMPLIED', remarks: 'Missing', version: 1 });
    c.patchKept('answers', 'p1', { item_id: 'p1', answer: 'Yes', status: 'COMPLIED', remarks: 'Seen', version: 2 });
    await settle();
    const kept = await copies.read(auditCopyName('audit-1'));
    expect(kept!.keptAt).toBe(first);
    expect(kept!.data.answers.map((a: any) => [a.item_id, a.version])).toEqual([['p1', 2], ['p2', 1]]);
    // The connection drops again and the page is reopened: the confirmed answers and their versions are there.
    c.saved = {};
    c.drafts = {};
    await proto.load.call(c);
    expect(c.saved.p1).toEqual({ answer: 'Yes', status: 'COMPLIED', remarks: 'Seen', version: 2 });
    expect(c.saved.p2.version).toBe(1);
    expect(c.offlineCopyAt).toBe(first);
  });

  it('asks for the app page to be kept when the lists come from the server, not when they come from the device', async () => {
    const lists = { categories: [], types: [], missingCategories: [] };
    const get = vi.fn((url: string) => of(url.endsWith('/catalogue') ? lists : []));
    const make = () => {
      const made = page(get);
      Object.assign(made.c, { loadLists: proto.loadLists, keepAppPage: vi.fn(), route: { snapshot: { queryParamMap: { get: () => null } } }, loading: true, onOnline: () => undefined });
      return made;
    };
    const online = make();
    await proto.ngOnInit.call(online.c);
    await settle();
    expect(online.c.keepAppPage).toHaveBeenCalledTimes(1);
    expect(online.c.offlineCopyAt).toBe('');
    expect(online.c.loading).toBe(false);

    get.mockImplementation(() => throwError(() => ({ status: 0 })));
    const offline = make();
    await offline.copies.keep('lists', { catalogue: lists, assignments: [] });
    await proto.ngOnInit.call(offline.c);
    expect(offline.c.keepAppPage).not.toHaveBeenCalled();
    expect(offline.c.offlineCopyAt).not.toBe('');
    expect(offline.c.error).toBe('');
  });

  it('loads from the server when the connection returns, unless that would drop typing', async () => {
    const make = (over: Record<string, unknown>) => ({ offlineCopyAt: '2026-12-11T04:00:00.000Z', auditId: 'audit-1', busy: false, hasUnsavedWork: false, load: vi.fn(async () => undefined), sendQueued: vi.fn(async () => undefined), ...over }) as any;
    const rule = (c: any) => proto.connectionBack.call(c);
    const showingCopy = make({});
    rule(showingCopy);
    expect(showingCopy.load).toHaveBeenCalled();
    expect(showingCopy.sendQueued).not.toHaveBeenCalled();
    const typing = make({ hasUnsavedWork: true });
    rule(typing);
    const fresh = make({ offlineCopyAt: '' });
    rule(fresh);
    expect(fresh.load).not.toHaveBeenCalled();
    expect(fresh.sendQueued).toHaveBeenCalled();
    expect(typing.load).not.toHaveBeenCalled();
    expect(typing.sendQueued).toHaveBeenCalled();
  });

  it('says so when the connection is still down after trying it from the notice', async () => {
    const get = vi.fn((_url: string) => of(audit()));
    const { c } = page(get);
    await proto.load.call(c);
    await settle();
    get.mockImplementation(() => throwError(() => ({ status: 0 })));
    await proto.refreshFromServer.call(c);
    expect(c.error).toBe('There is still no connection. The copy kept on this device is shown.');
    get.mockImplementation(() => of(audit()));
    c.error = '';
    await proto.refreshFromServer.call(c);
    expect(c.error).toBe('');
    expect(c.offlineCopyAt).toBe('');
  });
});
