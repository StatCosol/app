import { describe, expect, it, vi } from 'vitest';
import { CaptureStore, FieldCaptureQueue, QueuedCapture, fieldCaptureQueue, neverReachedServer } from './field-offline-queue';

function memory(): CaptureStore & { rows: Map<string, QueuedCapture> } {
  const rows = new Map<string, QueuedCapture>();
  return {
    rows,
    put: async (e) => void rows.set(e.key, e),
    all: async () => [...rows.values()],
    delete: async (key) => void rows.delete(key),
    swap: async (key, version, next) => { if (rows.get(key)?.version !== version) return false; if (next) rows.set(key, next); else rows.delete(key); return true; },
  };
}
const capture = (itemId: string, auditId = 'audit-1', kind: 'evidence' | 'voice' = 'evidence') => ({
  auditId, itemId, kind, file: new Blob(['x']), filename: itemId + '.jpg', fields: { capturedAt: '2026-12-11T04:32:00.000Z' },
});
const offline = { status: 0 };

describe('Field capture queue', () => {
  it('recovers the saved artifact from browser storage once, only for its auditor', async () => {
    const uid = 'synthetic-' + crypto.randomUUID();
    const first = fieldCaptureQueue(uid);
    const original = await first.add(capture('point', 'fixture'));
    try {
      expect((await first.flush(async () => { throw offline; })).waiting).toBe(1);
      expect(await fieldCaptureQueue(uid + '-other').list('fixture')).toEqual([]);
      const reopened = fieldCaptureQueue(uid);
      const send = vi.fn(async (_entry: QueuedCapture) => undefined);
      await reopened.flush(send);
      await reopened.flush(send);
      expect(send).toHaveBeenCalledTimes(1);
      const entry = send.mock.calls[0][0];
      expect(entry.fields).toEqual(original.fields);
      expect(entry.filename).toBe(original.filename);
      expect(await entry.file!.text()).toBe('x');
      expect(await first.list('fixture')).toEqual([]);
    } finally {
      await first.discard(original.key);
    }
  });

  it.each([401, 408, 429, 502, 503, 504])('keeps everything waiting when the server cannot take it now (%s)', async (status) => {
    const store = memory();
    const queue = new FieldCaptureQueue(store, 'u1');
    await queue.add(capture('p1'));
    await queue.add(capture('p2'));
    const send = vi.fn(async () => { throw { status }; });
    expect(await queue.flush(send)).toMatchObject({ sent: [], refused: [], waiting: 2 });
    expect(send).toHaveBeenCalledTimes(1);
    expect([...store.rows.values()].some((e) => e.problem)).toBe(false);
  });

  it('keeps work waiting when the app drops the request because it is signing out', async () => {
    const queue = new FieldCaptureQueue(memory(), 'u1');
    await queue.add(capture('p1'));
    const result = await queue.flush(async () => { throw Object.assign(new Error('no elements in sequence'), { name: 'EmptyError' }); });
    expect(result).toMatchObject({ refused: [], waiting: 1 });
  });

  it('does not let one capture the server fails on hold up the others', async () => {
    const queue = new FieldCaptureQueue(memory(), 'u1');
    await queue.add(capture('p1'));
    await queue.add(capture('p2'));
    const result = await queue.flush(async (e) => { if (e.itemId === 'p1') throw { status: 500 }; });
    expect(result.sent.map((e) => e.itemId)).toEqual(['p2']);
    expect(result).toMatchObject({ refused: [], waiting: 1 });
    expect((await queue.list()).map((e) => [e.itemId, e.problem])).toEqual([['p1', undefined]]);
  });

  it('tells a request that never reached the server from one the server refused', () => {
    expect(neverReachedServer({ status: 0 })).toBe(true);
    expect(neverReachedServer({ status: 409, error: { message: 'Submitted' } })).toBe(false);
    expect(neverReachedServer({ status: 500 })).toBe(false);
  });

  it('keeps one waiting capture per point and kind, the newest', async () => {
    const store = memory();
    const queue = new FieldCaptureQueue(store, 'u1');
    await queue.add(capture('p1'));
    await queue.add({ ...capture('p1'), filename: 'retake.jpg' });
    await queue.add(capture('p1', 'audit-1', 'voice'));
    await queue.add(capture('p2', 'audit-2'));
    expect((await queue.list()).length).toBe(3);
    expect((await queue.list('audit-1')).map((e) => e.filename).sort()).toEqual(['p1.jpg', 'retake.jpg']);
    expect((await queue.list('audit-1')).find((e) => e.kind === 'evidence')!.filename).toBe('retake.jpg');
  });

  it("never lists or sends another auditor's captures from the same device", async () => {
    const store = memory();
    await new FieldCaptureQueue(store, 'u1').add(capture('p1'));
    const other = new FieldCaptureQueue(store, 'u2');
    expect(await other.list()).toEqual([]);
    const send = vi.fn(async () => undefined);
    expect((await other.flush(send)).sent).toEqual([]);
    expect(send).not.toHaveBeenCalled();
    expect(store.rows.size).toBe(1);
  });

  it('sends oldest first and stops while the connection is still down', async () => {
    const store = memory();
    const queue = new FieldCaptureQueue(store, 'u1');
    const a = await queue.add(capture('p1'));
    store.rows.set(a.key, { ...a, queuedAt: '2026-12-11T04:00:00.000Z' });
    const b = await queue.add(capture('p2'));
    store.rows.set(b.key, { ...b, queuedAt: '2026-12-11T04:05:00.000Z' });
    const c = await queue.add(capture('p3'));
    store.rows.set(c.key, { ...c, queuedAt: '2026-12-11T04:10:00.000Z' });
    const send = vi.fn(async (e: QueuedCapture) => { if (e.itemId !== 'p1') throw offline; });
    const result = await queue.flush(send);
    expect(result.sent.map((e) => e.itemId)).toEqual(['p1']);
    expect(result.waiting).toBe(2);
    expect(send).toHaveBeenCalledTimes(2);
    expect([...store.rows.values()].map((e) => e.itemId).sort()).toEqual(['p2', 'p3']);
  });

  it('keeps a capture the server refused, with the reason, and does not retry it by itself', async () => {
    const store = memory();
    const queue = new FieldCaptureQueue(store, 'u1');
    await queue.add(capture('p1'));
    await queue.add(capture('p2'));
    const send = vi.fn(async (e: QueuedCapture) => {
      if (e.itemId === 'p1') throw { status: 409, error: { message: 'Statutory audit entry is already submitted' } };
    });
    const first = await queue.flush(send);
    expect(first.sent.map((e) => e.itemId)).toEqual(['p2']);
    expect(first.refused[0].problem).toBe('Statutory audit entry is already submitted');
    expect((await queue.list())[0].problem).toBe('Statutory audit entry is already submitted');
    send.mockClear();
    const second = await queue.flush(send);
    expect(send).not.toHaveBeenCalled();
    expect(second.refused.length).toBe(1);
    // Asked for explicitly, it is tried again.
    await queue.flush(async () => undefined, true);
    expect(await queue.list()).toEqual([]);
  });

  it('keeps a retake queued while the older capture of the same point was uploading', async () => {
    const store = memory();
    const queue = new FieldCaptureQueue(store, 'u1');
    await queue.add({ ...capture('p1'), filename: 'old.jpg' });
    let finish: () => void = () => undefined;
    const sent: string[] = [];
    const flushing = queue.flush((e) => new Promise<void>((r) => { sent.push(e.filename); finish = r; }));
    await new Promise((r) => setTimeout(r, 0));
    // The auditor retakes the photo while old.jpg is on its way.
    await queue.add({ ...capture('p1'), filename: 'new.jpg' });
    finish();
    const result = await flushing;
    expect(sent).toEqual(['old.jpg']);
    expect(result.sent.map((e) => e.filename)).toEqual(['old.jpg']);
    expect((await queue.list()).map((e) => e.filename)).toEqual(['new.jpg']);
    // The retake goes on the next flush, after the older one, so it is what the server keeps.
    await queue.flush(async (e) => void sent.push(e.filename));
    expect(sent).toEqual(['old.jpg', 'new.jpg']);
    expect(await queue.list()).toEqual([]);
  });

  it('does not mark a retake as refused because the older capture was', async () => {
    const store = memory();
    const queue = new FieldCaptureQueue(store, 'u1');
    await queue.add({ ...capture('p1'), filename: 'old.jpg' });
    let refuse: (e: unknown) => void = () => undefined;
    const flushing = queue.flush(() => new Promise<void>((_r, reject) => (refuse = reject)));
    await new Promise((r) => setTimeout(r, 0));
    await queue.add({ ...capture('p1'), filename: 'new.jpg' });
    refuse({ status: 400, error: { message: 'File type is not accepted' } });
    const result = await flushing;
    expect(result.refused).toEqual([]);
    const [waiting] = await queue.list();
    expect(waiting.filename).toBe('new.jpg');
    expect(waiting.problem).toBeUndefined();
  });

  it('drops a waiting capture once a newer one of the same point has reached the server', async () => {
    const store = memory();
    const queue = new FieldCaptureQueue(store, 'u1');
    await queue.add(capture('p1'));
    await queue.add(capture('p1', 'audit-1', 'voice'));
    await queue.add(capture('p2'));
    await queue.supersede('audit-1', 'p1', 'evidence');
    expect((await queue.list()).map((e) => e.kind + ':' + e.itemId).sort()).toEqual(['evidence:p2', 'voice:p1']);
    await queue.idle(); // nothing running: resolves at once
  });

  it('runs one flush at a time', async () => {
    const store = memory();
    const queue = new FieldCaptureQueue(store, 'u1');
    await queue.add(capture('p1'));
    let release: () => void = () => undefined;
    const send = vi.fn(() => new Promise<void>((r) => (release = r)));
    const one = queue.flush(send);
    const two = queue.flush(send);
    await Promise.resolve(); await Promise.resolve();
    release();
    expect(await one).toBe(await two);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('is unavailable without local storage or a signed-in user, and discards on request', async () => {
    expect(new FieldCaptureQueue(null, 'u1').available).toBe(false);
    expect(new FieldCaptureQueue(memory(), '').available).toBe(false);
    await expect(new FieldCaptureQueue(null, 'u1').add(capture('p1'))).rejects.toThrow();
    expect(await new FieldCaptureQueue(null, 'u1').list()).toEqual([]);
    const store = memory();
    const queue = new FieldCaptureQueue(store, 'u1');
    const entry = await queue.add(capture('p1'));
    await queue.discard(entry.key);
    expect(store.rows.size).toBe(0);
  });
});
