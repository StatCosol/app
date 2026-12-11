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
function page(http: { put?: any; post?: any }, store = memory(), overrides: Record<string, unknown> = {}) {
  const queue = new FieldCaptureQueue(store, 'u1');
  const c: any = {
    session: { audit_mode: 'PHYSICAL' }, readonly: false, busy: false, error: '', message: '', base: '/x', auditId: 'audit-1',
    drafts: { p1: typed() }, saved: {}, dirty: new Set<string>(['p1']),
    evidence: {}, evidenceFacts: {}, artifactBriefs: {}, savedBriefs: {}, voiceNotes: {}, documentsChanged: 0,
    queuedCaptures: [], sendingQueued: false,
    http, fail: proto.fail, captureQueue: () => queue,
    ...overrides,
  };
  for (const name of ['refreshQueued', 'keepForLater', 'showSent', 'sendQueued', 'discardQueued', 'queuedFor', 'briefUnsaved', 'queueIdle', 'supersedeQueued', 'sendHeldQueued', 'showWaitingAnswers', 'waitingAnswerText'])
    c[name] = proto[name];
  Object.defineProperty(c, 'physical', { get: () => Object.getOwnPropertyDescriptor(proto, 'physical')!.get!.call(c) });
  return { c, store, queue };
}
const savedRow = (over: object = {}) => ({ answer: 'Yes', status: 'NON_COMPLIED', remarks: 'Register not kept', version: 3, ...over });

describe('Statutory audit entry: answers without a connection', () => {
  afterEach(() => vi.restoreAllMocks());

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

  it('keeps an answer the server refuses because the point changed elsewhere, and shows what it said', async () => {
    const put = vi.fn<(url: string, body: any) => any>(offline);
    const { c, store } = page({ put });
    await proto.save.call(c, point);
    put.mockImplementation(() => throwError(() => ({ status: 409, error: { message: 'This point changed in another session. Reload before saving' } })));
    await proto.sendQueued.call(c, true);
    const [entry] = [...store.rows.values()];
    expect(entry.problem).toBe('This point changed in another session. Reload before saving');
    expect(c.error).toBe('1 answer was not accepted by the server. The reason is shown on the point.');
    expect(c.saved.p1).toBeUndefined();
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
