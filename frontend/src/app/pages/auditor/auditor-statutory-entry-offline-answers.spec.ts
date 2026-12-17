import '@angular/compiler';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { of, throwError } from 'rxjs';
import { AuditorStatutoryEntryComponent } from './auditor-statutory-entry.component';
import { CaptureStore, FieldCaptureQueue, QueuedCapture } from './field-offline-queue';

const proto = AuditorStatutoryEntryComponent.prototype as any;
const point: any = { id: 'p1', serial: 4 };
const offline = () => throwError(() => ({ status: 0 }));
const typed = () => ({ answer: 'Yes', status: 'NON_COMPLIED', remarks: 'Register not kept', version: 2 });

function memory(): CaptureStore & { rows: Map<string, QueuedCapture> } {
  const rows = new Map<string, QueuedCapture>();
  return {
    rows,
    put: async (e) => void rows.set(e.key, e),
    all: async () => [...rows.values()],
    delete: async (k) => void rows.delete(k),
    swap: async (key, version, next) => {
      if (rows.get(key)?.version !== version) return false;
      if (next) rows.set(key, next);
      else rows.delete(key);
      return true;
    },
  };
}
function page(http: { put?: any; post?: any; get?: any }, store = memory(), overrides: Record<string, unknown> = {}) {
  const queue = new FieldCaptureQueue(store, 'u1');
  const c: any = {
    session: { audit_mode: 'PHYSICAL' }, readonly: false, busy: false, error: '', message: '', base: '/x', auditId: 'audit-1',
    drafts: { p1: typed() }, saved: {}, dirty: new Set<string>(['p1']),
    evidence: {}, evidenceFacts: {}, artifactBriefs: {}, savedBriefs: {}, voiceNotes: {}, documentsChanged: 0,
    queuedCaptures: [], sendingQueued: false,
    http, fail: proto.fail, captureQueue: () => queue,
    ...overrides,
  };
  for (const name of ['refreshQueued', 'keepForLater', 'showSent', 'sendQueued', 'discardQueued', 'queuedFor', 'briefUnsaved', 'queueIdle', 'supersedeQueued', 'sendHeldQueued', 'showWaitingAnswers', 'waitingAnswerText', 'restoreServerAnswers'])
    c[name] = proto[name];
  Object.defineProperty(c, 'physical', { get: () => Object.getOwnPropertyDescriptor(proto, 'physical')!.get!.call(c) });
  return { c, store, queue };
}
const savedRow = (over: object = {}) => ({ answer: 'Yes', status: 'NON_COMPLIED', remarks: 'Register not kept', version: 3, ...over });

describe('Statutory audit entry: answers without a connection', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  const withNew = (c: any) => {
    for (const name of ['serverReady', 'alreadySaved', 'connectionBack', 'retryLater', 'stopRetry', 'groupOtherKept', 'openKept']) c[name] = proto[name];
    return c;
  };

  it('renews a sign-in that ran out on site before sending, and sends nothing if that fails', async () => {
    const calls: string[] = [];
    let signedIn = false;
    const get = vi.fn((url: string) => { calls.push('get ' + url); return signedIn ? of([]) : throwError(() => ({ status: 401 })); });
    const put = vi.fn((_url: string, _body: any) => { calls.push('put'); return of(savedRow()); });
    const { c, store } = page({ get, put });
    c.retryLater = vi.fn();
    c.serverReady = proto.serverReady;
    await c.keepForLater(point, 'answer', undefined, 'the answer to point 4', { answer: 'Yes', status: 'NON_COMPLIED', remarks: 'Register not kept', version: '2' });
    await c.sendQueued();
    expect(put).not.toHaveBeenCalled();
    expect([...store.rows.values()][0].problem).toBeUndefined();
    expect(c.retryLater).toHaveBeenCalled();
    signedIn = true;
    calls.length = 0;
    await c.sendQueued();
    expect(calls).toEqual(['get /x/assignments', 'put']);
    expect(store.rows.size).toBe(0);
  });

  it('treats an answer the server already holds as saved: only the reply to the first attempt was lost', async () => {
    const get = vi.fn((url: string) => of(url.endsWith('/assignments') ? [] : { answers: [{ item_id: 'p1', ...savedRow() }] }));
    const put = vi.fn(() => throwError(() => ({ status: 409, error: { message: 'This point changed in another session' } })));
    const { c, store } = page({ get, put });
    withNew(c);
    c.retryLater = vi.fn();
    await c.keepForLater(point, 'answer', undefined, 'the answer to point 4', { answer: 'Yes', status: 'NON_COMPLIED', remarks: 'Register not kept ', version: '2' });
    c.dirty.clear();
    await c.sendQueued();
    expect(store.rows.size).toBe(0);
    expect(c.error).toBe('');
    expect(c.saved.p1.version).toBe(3);
  });

  it('retries a conflict when verification returns 500 and continues sending other points', async () => {
    let attempts = 0;
    const get = vi.fn((url: string) => {
      if (url.endsWith('/assignments')) return of([]);
      if (++attempts === 1) return throwError(() => ({ status: 500 }));
      return of({ answers: [{ item_id: 'p1', ...savedRow() }] });
    });
    const put = vi.fn((url: string) =>
      url.endsWith('/p1') ? throwError(() => ({ status: 409 })) : of(savedRow()),
    );
    const { c, store, queue } = page({ get, put });
    withNew(c);
    c.retryLater = vi.fn();
    for (const itemId of ['p1', 'p2']) {
      await queue.add({
        auditId: 'audit-1', itemId, kind: 'answer', filename: itemId,
        fields: { ...typed(), version: '2' },
      });
    }
    c.dirty.clear();

    await c.sendQueued();
    expect([...store.rows.values()].map((row) => row.itemId)).toEqual(['p1']);
    expect([...store.rows.values()][0].problem).toBeUndefined();
    expect(c.error).toBe('');
    expect(c.retryLater).toHaveBeenCalled();
    expect(c.saved.p2.version).toBe(3);

    await c.sendQueued();
    expect(attempts).toBe(2);
    expect(store.rows.size).toBe(0);
    expect(c.saved.p1.version).toBe(3);
    expect(put).toHaveBeenCalledTimes(3);
  });

  it('still refuses an answer when somebody else wrote something different, and drops the promise to send it', async () => {
    const get = vi.fn((url: string) => of(url.endsWith('/assignments') ? [] : { answers: [{ item_id: 'p1', ...savedRow({ remarks: 'Seen at the gate' }) }] }));
    const put = vi.fn(() => throwError(() => ({ status: 409, error: { message: 'This point changed in another session' } })));
    const { c, store } = page({ get, put });
    withNew(c);
    c.retryLater = vi.fn();
    await c.keepForLater(point, 'answer', undefined, 'the answer to point 4', { answer: 'Yes', status: 'NON_COMPLIED', remarks: 'Register not kept', version: '2' });
    c.dirty.clear();
    c.message = 'It will be saved when the connection returns.';
    await c.sendQueued();
    expect([...store.rows.values()][0].problem).toContain('another session');
    expect(c.message).toBe('');
    expect(c.error).toContain('1 answer was not accepted');
    // The next automatic pass neither repeats the refusal nor wipes a newer message.
    c.error = '';
    c.message = 'Point 5 saved.';
    await c.sendQueued();
    expect([c.error, c.message]).toEqual(['', 'Point 5 saved.']);
  });

  it('keeps an answer on the device when the server is restarting', async () => {
    const { c, store } = page({ put: vi.fn(() => throwError(() => ({ status: 503 }))) });
    await proto.save.call(c, point);
    expect(store.rows.size).toBe(1);
    expect(c.error).toBe('');
    expect(c.message).toContain('The server is not available: point 4 is kept on this device');
  });

  it('tries again by itself although the browser never reported a lost connection, until the page is left', async () => {
    vi.useFakeTimers();
    let up = false;
    const get = vi.fn(() => (up ? of([]) : offline()));
    const { c } = page({ get });
    withNew(c);
    c.sendQueued = vi.fn();
    c.retryLater();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(get).toHaveBeenCalledTimes(1);
    expect(c.sendQueued).not.toHaveBeenCalled();
    up = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(c.sendQueued).toHaveBeenCalledTimes(1);
    c.retryLater();
    c.stopRetry();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('names the other audits this device still holds work for, including one no longer assigned', async () => {
    const { c, queue } = page({});
    withNew(c);
    c.assignments = [{ id: 'audit-2', clientName: 'Test client', branchName: 'Unit 2', periodCode: '2044-02' }];
    for (const auditId of ['audit-1', 'audit-2', 'audit-3'])
      await queue.add({ auditId, itemId: 'p1', kind: 'answer', filename: 'the answer to point 4', fields: { answer: 'Yes' } });
    await c.refreshQueued();
    expect(c.queuedCaptures.length).toBe(1);
    expect(c.otherKept.map((g: any) => [g.name, g.entries.length, g.canOpen])).toEqual([
      ['Test client · Unit 2 · 2044-02', 1, true],
      ['An audit no longer assigned to you', 1, false],
    ]);
  });

  it('keeps a saved answer on the device, with the version it was written against, when the save cannot reach the server', async () => {
    const { c, store } = page({ put: vi.fn(offline) });
    await proto.save.call(c, point);
    expect(c.error).toBe('');
    expect(c.message).toContain('point 4 is kept on this device');
    const [entry] = [...store.rows.values()];
    expect(entry).toMatchObject({ userId: 'u1', auditId: 'audit-1', itemId: 'p1', kind: 'answer', filename: 'the answer to point 4' });
    expect(entry.fields).toEqual({ answer: 'Yes', status: 'NON_COMPLIED', remarks: 'Register not kept', version: '2' });
    expect(entry.file).toBeUndefined();
    expect(c.dirty.has('p1')).toBe(false);
    expect(c.saved.p1).toBeUndefined();
    expect(c.queuedFor('p1', 'answer')).toBeTruthy();
    expect(c.busy).toBe(false);
  });

  it('does not queue an answer the server answered and refused', async () => {
    const { c, store } = page({ put: vi.fn(() => throwError(() => ({ status: 400, error: { message: 'Select a listed answer' } }))) });
    await proto.save.call(c, point);
    expect(c.error).toBe('Select a listed answer');
    expect(store.rows.size).toBe(0);
    expect(c.dirty.has('p1')).toBe(true);
  });

  it('does not queue in an online audit, and shows the plain failure when this browser cannot keep it', async () => {
    const online = page({ put: vi.fn(offline) }, memory(), { session: { audit_mode: 'ONLINE' } });
    await proto.save.call(online.c, point);
    expect(online.store.rows.size).toBe(0);
    expect(online.c.error).toContain('Unable to complete the request');
    const noStore = page({ put: vi.fn(offline) }, memory(), { captureQueue: () => new FieldCaptureQueue(null, 'u1') });
    await proto.save.call(noStore.c, point);
    expect(noStore.c.error).toContain('Unable to complete the request');
    expect(noStore.c.dirty.has('p1')).toBe(true);
  });

  it('saves the waiting answer when the connection returns, as the same request with a numeric version', async () => {
    const put = vi.fn<(url: string, body: any) => any>(offline);
    const { c, store } = page({ put });
    await proto.save.call(c, point);
    put.mockImplementation(() => of(savedRow()));
    await proto.sendQueued.call(c);
    expect(put.mock.calls[1][0]).toBe('/x/audit-1/points/p1');
    expect(put.mock.calls[1][1]).toEqual({ answer: 'Yes', status: 'NON_COMPLIED', remarks: 'Register not kept', version: 2 });
    expect(store.rows.size).toBe(0);
    expect(c.saved.p1).toEqual(savedRow());
    expect(c.drafts.p1).toEqual(savedRow());
    expect(c.queuedCaptures).toEqual([]);
    expect(c.message).toBe('1 answer kept on this device was saved.');
  });

  it('keeps text typed after the answer was queued, on the new version of the point', async () => {
    const put = vi.fn<(url: string, body: any) => any>(offline);
    const { c } = page({ put });
    await proto.save.call(c, point);
    c.drafts.p1.remarks = 'Register not kept; notice issued';
    c.dirty.add('p1');
    put.mockImplementation(() => of(savedRow()));
    await proto.sendQueued.call(c);
    expect(c.saved.p1.remarks).toBe('Register not kept');
    expect(c.drafts.p1).toEqual({ answer: 'Yes', status: 'NON_COMPLIED', remarks: 'Register not kept; notice issued', version: 3 });
    expect(c.dirty.has('p1')).toBe(true);
  });

  it('never lets an older waiting answer be sent over one that saved directly', async () => {
    const put = vi.fn<(url: string, body: any) => any>(offline);
    const { c, store } = page({ put });
    await proto.save.call(c, point);
    c.drafts.p1.remarks = 'Corrected onsite';
    c.dirty.add('p1');
    put.mockImplementation(() => of(savedRow({ remarks: 'Corrected onsite' })));
    await proto.save.call(c, point);
    expect(c.message).toBe('Point 4 saved.');
    expect(store.rows.size).toBe(0);
    expect(c.queuedCaptures).toEqual([]);
    await proto.sendQueued.call(c);
    expect(put).toHaveBeenCalledTimes(2);
    expect(c.saved.p1.remarks).toBe('Corrected onsite');
  });

  it('replaces the waiting answer when the point is saved again without a connection', async () => {
    const { c, store } = page({ put: vi.fn(offline) });
    await proto.save.call(c, point);
    c.drafts.p1.remarks = 'Second thought';
    c.dirty.add('p1');
    await proto.save.call(c, point);
    expect(store.rows.size).toBe(1);
    expect([...store.rows.values()][0].fields).toMatchObject({ remarks: 'Second thought', version: '2' });
  });

  const conflict = () => throwError(() => ({ status: 409, error: { message: 'This point changed in another session. Reload before saving' } }));
  const elsewhere = { item_id: 'p1', answer: 'No', status: 'COMPLIED', remarks: '', version: 5 };

  it('puts the server answer back in the fields when a kept answer is refused, in the same sitting', async () => {
    const put = vi.fn<(url: string, body: any) => any>(offline);
    const get = vi.fn((_url: string) => of({ answers: [elsewhere] }));
    const { c, store } = page({ put, get });
    await proto.save.call(c, point);
    put.mockImplementation(conflict);
    await proto.sendQueued.call(c);
    expect(get).toHaveBeenCalledWith('/x/audit-1');
    expect(c.drafts.p1).toEqual({ answer: 'No', status: 'COMPLIED', remarks: '', version: 5 });
    expect(c.saved.p1).toEqual({ answer: 'No', status: 'COMPLIED', remarks: '', version: 5 });
    expect(c.dirty.has('p1')).toBe(false);
    // The refused text is still readable beside the point.
    const [entry] = [...store.rows.values()];
    expect(c.waitingAnswerText(entry)).toBe('Yes · non complied · Register not kept');
    // The next save goes against the point as it is now, and discarding leaves it clean.
    c.drafts.p1.remarks = 'Agreed';
    c.dirty.add('p1');
    put.mockImplementation(() => of(savedRow({ answer: 'No', status: 'COMPLIED', remarks: 'Agreed', version: 6 })));
    await proto.save.call(c, point);
    expect(put.mock.calls.at(-1)![1]).toMatchObject({ answer: 'No', version: 5 });
    expect(c.message).toBe('Point 4 saved.');
  });

  it('puts the server answer back after a reload showed the kept answer and the automatic send was refused', async () => {
    const put = vi.fn<(url: string, body: any) => any>(offline);
    const get = vi.fn((_url: string) => of({ answers: [elsewhere] }));
    const { c } = page({ put, get });
    await proto.save.call(c, point);
    // Reload: the server's answer is loaded, then the kept one is shown over it.
    c.drafts.p1 = { answer: 'No', status: 'COMPLIED', remarks: '', version: 5 };
    c.saved.p1 = { ...c.drafts.p1 };
    await proto.refreshQueued.call(c);
    expect(c.drafts.p1.answer).toBe('Yes');
    put.mockImplementation(conflict);
    await proto.sendQueued.call(c);
    expect(c.drafts.p1).toEqual({ answer: 'No', status: 'COMPLIED', remarks: '', version: 5 });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await proto.discardQueued.call(c, c.queuedFor('p1', 'answer'));
    expect(c.dirty.has('p1')).toBe(false);
    expect(c.drafts.p1.answer).toBe('No');
  });

  it('leaves newer typing alone on refusal, clears a point nobody has answered, and survives a failed reload of the answer', async () => {
    const put = vi.fn<(url: string, body: any) => any>(offline);
    const typedSince = page({ put, get: vi.fn(() => of({ answers: [elsewhere] })) });
    await proto.save.call(typedSince.c, point);
    typedSince.c.drafts.p1.remarks = 'Typed after';
    typedSince.c.dirty.add('p1');
    put.mockImplementation(conflict);
    await proto.sendQueued.call(typedSince.c);
    expect(typedSince.c.drafts.p1.remarks).toBe('Typed after');

    const put2 = vi.fn<(url: string, body: any) => any>(offline);
    const unanswered = page({ put: put2, get: vi.fn(() => of({ answers: [] })) }, memory(), { saved: { p1: typed() } });
    await proto.save.call(unanswered.c, point);
    put2.mockImplementation(conflict);
    await proto.sendQueued.call(unanswered.c);
    expect(unanswered.c.drafts.p1).toEqual({ answer: '', status: '', remarks: '', version: 0 });
    expect(unanswered.c.saved.p1).toBeUndefined();

    const put3 = vi.fn<(url: string, body: any) => any>(offline);
    const noReload = page({ put: put3, get: vi.fn(offline) });
    await proto.save.call(noReload.c, point);
    put3.mockImplementation(conflict);
    await proto.sendQueued.call(noReload.c, true);
    expect(noReload.c.error).toContain('not accepted by the server');
    expect(noReload.c.sendingQueued).toBe(false);
  });

  it('does not touch the audit on screen when the refused answer belongs to another audit', async () => {
    const put = vi.fn<(url: string, body: any) => any>(offline);
    const get = vi.fn((_url: string) => of({ answers: [elsewhere] }));
    const { c } = page({ put, get });
    await proto.save.call(c, point);
    c.auditId = 'audit-2';
    c.drafts.p1 = { answer: 'Other audit', status: 'COMPLIED', remarks: '', version: 1 };
    put.mockImplementation(conflict);
    await proto.sendQueued.call(c);
    expect(get).not.toHaveBeenCalled();
    expect(c.drafts.p1.answer).toBe('Other audit');
  });

  it('keeps an answer the server refuses because the point changed elsewhere, and shows what it said', async () => {
    const put = vi.fn<(url: string, body: any) => any>(offline);
    const { c, store } = page({ put, get: vi.fn(() => of({ answers: [elsewhere] })) });
    await proto.save.call(c, point);
    put.mockImplementation(() => throwError(() => ({ status: 409, error: { message: 'This point changed in another session. Reload before saving' } })));
    await proto.sendQueued.call(c, true);
    const [entry] = [...store.rows.values()];
    expect(entry.problem).toBe('This point changed in another session. Reload before saving');
    expect(c.error).toBe('1 answer was not accepted by the server. The reason is shown on the point.');
    expect(c.saved.p1.answer).toBe('No');
    expect(c.waitingAnswerText(entry)).toBe('Yes · non complied · Register not kept');
    // After a reload the server's answer is on screen; the refused one is not written over it.
    c.drafts.p1 = { answer: 'No', status: 'COMPLIED', remarks: '', version: 5 };
    c.dirty.clear();
    await proto.refreshQueued.call(c);
    expect(c.drafts.p1.answer).toBe('No');
  });

  it('puts a waiting answer back on screen after a reload, unless the auditor has typed since', async () => {
    const { c } = page({ put: vi.fn(offline) });
    await proto.save.call(c, point);
    c.drafts.p1 = { answer: '', status: '', remarks: '', version: 2 };
    await proto.refreshQueued.call(c);
    expect(c.drafts.p1).toEqual(typed());
    c.drafts.p1 = { answer: 'No', status: 'COMPLIED', remarks: '', version: 2 };
    c.dirty.add('p1');
    await proto.refreshQueued.call(c);
    expect(c.drafts.p1.answer).toBe('No');
  });

  it('marks the point unsaved when its waiting answer is discarded', async () => {
    const { c, store } = page({ put: vi.fn(offline) });
    await proto.save.call(c, point);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await proto.discardQueued.call(c, c.queuedFor('p1', 'answer'));
    expect(confirm.mock.calls[0][0]).toBe('Discard the answer to point 4? It was never saved on the server.');
    expect(store.rows.size).toBe(0);
    expect(c.dirty.has('p1')).toBe(true);
  });

  it('holds a send asked for while a save is running, and makes it afterwards', async () => {
    const { c } = page({ put: vi.fn(offline) });
    c.busy = true;
    await proto.sendQueued.call(c);
    expect(c.queuedSendHeld).toBe(true);
    c.busy = false;
    c.sendQueued = vi.fn();
    await proto.save.call(c, point);
    expect(c.sendQueued).toHaveBeenCalledTimes(1);
  });

  it('names answers and captures together when both were waiting', async () => {
    const put = vi.fn<(url: string, body: any) => any>(offline);
    const post = vi.fn(() => of({ filename: 'register.jpg' }));
    const { c, queue } = page({ put, post });
    await proto.save.call(c, point);
    await queue.add({ auditId: 'audit-1', itemId: 'p1', kind: 'evidence', file: new Blob(['x']), filename: 'register.jpg', fields: {} });
    put.mockImplementation(() => of(savedRow()));
    await proto.sendQueued.call(c);
    expect(c.message).toBe('2 items kept on this device were sent.');
    expect(c.evidence.p1).toBe('register.jpg');
  });
});
