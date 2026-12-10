import { describe, expect, it, vi } from 'vitest';
import { CaptureStore, FieldCaptureQueue, QueuedCapture, neverReachedServer } from './field-offline-queue';

function memory(): CaptureStore & { rows: Map<string, QueuedCapture> } {
  const rows = new Map<string, QueuedCapture>();
  return {
    rows,
    put: async (e) => void rows.set(e.key, e),
    all: async () => [...rows.values()],
    delete: async (key) => void rows.delete(key),
  };
}
const capture = (itemId: string, auditId = 'audit-1', kind: 'evidence' | 'voice' = 'evidence') => ({
  auditId, itemId, kind, file: new Blob(['x']), filename: itemId + '.jpg', fields: { capturedAt: '2026-12-11T04:32:00.000Z' },
});
const offline = { status: 0 };

describe('Field capture queue', () => {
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
