import '@angular/compiler';
import { describe, expect, it, vi } from 'vitest';
import { of, throwError } from 'rxjs';
import { AuditorStatutoryEntryComponent } from './auditor-statutory-entry.component';
import { CaptureStore, FieldCaptureQueue, QueuedCapture } from './field-offline-queue';

const proto = AuditorStatutoryEntryComponent.prototype as any;
const point: any = { id: 'p1', serial: 1 };
const offline = () => throwError(() => ({ status: 0 }));

function memory(): CaptureStore & { rows: Map<string, QueuedCapture> } {
  const rows = new Map<string, QueuedCapture>();
  return { rows, put: async (e) => void rows.set(e.key, e), all: async () => [...rows.values()], delete: async (k) => void rows.delete(k), swap: async (key, version, next) => { if (rows.get(key)?.version !== version) return false; if (next) rows.set(key, next); else rows.delete(key); return true; } };
}
function page(post: any, store = memory(), overrides: Record<string, unknown> = {}) {
  const queue = new FieldCaptureQueue(store, 'u1');
  const c: any = {
    session: { audit_mode: 'PHYSICAL' }, readonly: false, busy: false, error: '', message: '', base: '/x', auditId: 'audit-1',
    evidence: {}, evidenceFacts: {}, artifactBriefs: { p1: 'Form 12 register' }, savedBriefs: {}, voiceNotes: {}, documentsChanged: 0,
    queuedCaptures: [], sendingQueued: false, recordingFor: '', dirty: new Set<string>(),
    locate: vi.fn(async () => ({ latitude: 17.385044, longitude: 78.486671, accuracyM: 12 })),
    http: { post }, fail: proto.fail, captureQueue: () => queue,
    ...overrides,
  };
  for (const name of ['refreshQueued', 'keepForLater', 'showSent', 'sendQueued', 'discardQueued', 'queuedFor', 'briefUnsaved', 'queueIdle', 'supersedeQueued', 'sendHeldQueued'])
    c[name] = proto[name];
  Object.defineProperty(c, 'physical', { get: () => Object.getOwnPropertyDescriptor(proto, 'physical')!.get!.call(c) });
  return { c, store, queue };
}
const picked = () => ({ target: { files: [new File([new Uint8Array([0xff, 0xd8, 0xff])], 'register.jpg', { type: 'image/jpeg' })], value: 'x' } }) as any;

describe('Statutory audit entry: captures without a connection', () => {
  it('keeps an artifact on the device, with its capture time, place and brief, when the upload cannot reach the server', async () => {
    const { c, store } = page(vi.fn(offline));
    await proto.upload.call(c, point, picked());
    expect(c.error).toBe('');
    expect(c.message).toContain('kept on this device');
    expect(c.evidence.p1).toBeUndefined();
    const [entry] = [...store.rows.values()];
    expect(entry).toMatchObject({ userId: 'u1', auditId: 'audit-1', itemId: 'p1', kind: 'evidence', filename: 'register.jpg' });
    expect(entry.fields).toMatchObject({ artifactBrief: 'Form 12 register', latitude: '17.385044', longitude: '78.486671', accuracyM: '12' });
    expect(Number.isNaN(Date.parse(entry.fields['capturedAt']))).toBe(false);
    expect(c.queuedCaptures.length).toBe(1);
    expect(c.queuedFor('p1', 'evidence').filename).toBe('register.jpg');
    expect(c.busy).toBe(false);
  });

  it('does not queue an upload the server answered and refused', async () => {
    const { c, store } = page(vi.fn(() => throwError(() => ({ status: 409, error: { message: 'Statutory audit entry is already submitted' } }))));
    await proto.upload.call(c, point, picked());
    expect(c.error).toBe('Statutory audit entry is already submitted');
    expect(store.rows.size).toBe(0);
  });

  it('shows the plain failure when this browser cannot keep the file', async () => {
    const { c } = page(vi.fn(offline), memory(), { captureQueue: () => new FieldCaptureQueue(null, 'u1') });
    await proto.upload.call(c, point, picked());
    expect(c.error).toContain('Unable to complete the request');
    expect(c.message).toBe('');
  });

  it('uploads what was kept once the connection is back, with the fields captured at the time', async () => {
    const store = memory();
    let down = true;
    const post = vi.fn((_url: string, _form: FormData) =>
      down ? offline() : of({ filename: 'register.jpg', captured_at: '2026-12-11T04:32:00Z', latitude: 17.385044, longitude: 78.486671, artifact_brief: 'Form 12 register' }));
    const { c } = page(post, store);
    await proto.upload.call(c, point, picked());
    const capturedAt = [...store.rows.values()][0].fields['capturedAt'];
    await proto.sendQueued.call(c);
    expect(store.rows.size).toBe(1); // still down: nothing lost
    down = false;
    post.mockClear();
    await proto.sendQueued.call(c);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0]).toBe('/x/audit-1/points/p1/evidence');
    const form = post.mock.calls[0][1];
    expect(form.get('capturedAt')).toBe(capturedAt);
    expect(form.get('latitude')).toBe('17.385044');
    expect((form.get('file') as File).name).toBe('register.jpg');
    expect(store.rows.size).toBe(0);
    expect(c.evidence.p1).toBe('register.jpg');
    expect(c.evidenceFacts.p1.captured_at).toBe('2026-12-11T04:32:00Z');
    expect(c.queuedCaptures).toEqual([]);
    expect(c.message).toContain('1 capture kept on this device was uploaded');
    expect(c.documentsChanged).toBe(1);
  });

  it('never lets an older waiting capture overwrite a retake that uploaded directly', async () => {
    const store = memory();
    let down = true;
    const names: string[] = [];
    const post = vi.fn((_url: string, form: FormData) => {
      if (down) return offline();
      names.push((form.get('file') as File).name);
      return of({ filename: (form.get('file') as File).name });
    });
    const { c } = page(post, store);
    await proto.upload.call(c, point, picked()); // register.jpg waits on the device
    expect(store.rows.size).toBe(1);
    down = false;
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const retake = { target: { files: [new File([new Uint8Array([0xff, 0xd8, 0xff])], 'retake.jpg', { type: 'image/jpeg' })], value: 'x' } } as any;
    await proto.upload.call(c, point, retake);
    confirm.mockRestore();
    expect(c.evidence.p1).toBe('retake.jpg');
    expect(store.rows.size).toBe(0);
    expect(c.queuedCaptures).toEqual([]);
    await proto.sendQueued.call(c);
    expect(names).toEqual(['retake.jpg']);
  });

  it('waits for a running upload of waiting captures before uploading a new one directly', async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    const queue = {
      available: true,
      idle: vi.fn(() => new Promise<void>((r) => (release = () => { order.push('flush done'); r(); }))),
      supersede: vi.fn(async () => undefined), list: vi.fn(async () => []),
    };
    const post = vi.fn(() => { order.push('direct upload'); return of({ filename: 'register.jpg' }); });
    const { c } = page(post, memory(), { captureQueue: () => queue });
    const uploading = proto.upload.call(c, point, picked());
    await new Promise((r) => setTimeout(r, 0));
    expect(post).not.toHaveBeenCalled();
    release();
    await uploading;
    expect(order).toEqual(['flush done', 'direct upload']);
    expect(queue.supersede).toHaveBeenCalledWith('audit-1', 'p1', 'evidence');
  });

  it('holds a send asked for during a direct upload and makes it when that upload ends', async () => {
    const store = memory();
    await new FieldCaptureQueue(store, 'u1').add({ auditId: 'audit-1', itemId: 'p9', kind: 'evidence', file: new Blob(['x']), filename: 'waiting.jpg', fields: {} });
    const post = vi.fn((_url: string, _form: FormData) => of({ filename: 'x.jpg' }));
    const { c } = page(post, store, { busy: true });
    await proto.sendQueued.call(c); // the connection came back mid-upload
    expect(post).not.toHaveBeenCalled();
    expect(c.queuedSendHeld).toBe(true);
    c.busy = false;
    proto.sendHeldQueued.call(c);
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(post.mock.calls[0][0]).toBe('/x/audit-1/points/p9/evidence');
    expect(c.queuedSendHeld).toBe(false);
  });

  it("sends a capture kept for another audit without touching the audit on screen", async () => {
    const store = memory();
    await new FieldCaptureQueue(store, 'u1').add({ auditId: 'audit-9', itemId: 'p7', kind: 'evidence', file: new Blob(['x']), filename: 'other.jpg', fields: {} });
    const post = vi.fn((_url: string, _form: FormData) => of({ filename: 'other.jpg' }));
    const { c } = page(post, store);
    await proto.sendQueued.call(c);
    expect(post.mock.calls[0][0]).toBe('/x/audit-9/points/p7/evidence');
    expect(c.evidence).toEqual({});
    expect(store.rows.size).toBe(0);
  });

  it('keeps a capture the server refuses, shows why, and lets the auditor discard it', async () => {
    const store = memory();
    await new FieldCaptureQueue(store, 'u1').add({ auditId: 'audit-1', itemId: 'p1', kind: 'voice', file: new Blob(['x']), filename: 'voice-note.webm', fields: { durationS: '12' } });
    const post = vi.fn((_url: string, _form: FormData) => throwError(() => ({ status: 409, error: { message: 'Statutory audit entry is already submitted' } })));
    const { c } = page(post, store);
    await proto.sendQueued.call(c, true);
    expect(post.mock.calls[0][0]).toBe('/x/audit-1/points/p1/voice-note');
    expect(c.queuedFor('p1', 'voice').problem).toBe('Statutory audit entry is already submitted');
    expect(c.error).toContain('not accepted by the server');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await proto.discardQueued.call(c, c.queuedFor('p1', 'voice'));
    confirm.mockRestore();
    expect(store.rows.size).toBe(0);
    expect(c.queuedCaptures).toEqual([]);
  });

  it('holds submission while a capture is still on the device', () => {
    const c: any = {
      session: {}, readonly: false, busy: false, dirty: new Set<string>(), hasUnsavedReviewRemarks: false, hasUnsavedBriefs: false,
      items: [{ id: 'p1' }], completed: 1, queuedCaptures: [{ key: 'k' }],
    };
    const canSubmit = () => Object.getOwnPropertyDescriptor(proto, 'canSubmit')!.get!.call(c);
    expect(canSubmit()).toBe(false);
    c.queuedCaptures = [];
    expect(canSubmit()).toBe(true);
  });
});
