import '@angular/compiler';
import { describe, expect, it, vi } from 'vitest';
import { of, throwError } from 'rxjs';
import { AuditorStatutoryEntryComponent } from './auditor-statutory-entry.component';

const proto = AuditorStatutoryEntryComponent.prototype as any;
const point: any = { id: 'p1', serial: 1 };
const here = { latitude: 17.385044, longitude: 78.486671, accuracyM: 12 };

function context(overrides: Record<string, unknown> = {}) {
  const c: any = {
    session: { audit_mode: 'PHYSICAL' }, readonly: false, busy: false, checkingIn: false, error: '', message: '',
    base: '/x', auditId: 'audit-1', evidence: {}, evidenceFacts: {}, artifactBriefs: {}, savedBriefs: {},
    siteCheckins: [], voiceNotes: {}, recordingFor: '', playingFor: '', fail: proto.fail,
    locate: vi.fn(async () => here),
    http: { post: vi.fn(() => of({ filename: 'register.jpg', captured_at: '2026-12-11T09:58:00Z', latitude: 17.385044, longitude: 78.486671 })) },
    ...overrides,
  };
  Object.defineProperty(c, 'physical', { get: () => Object.getOwnPropertyDescriptor(proto, 'physical')!.get!.call(c) });
  return c;
}
const picked = () => ({ target: { files: [new File([new Uint8Array([0xff, 0xd8, 0xff])], 'register.jpg', { type: 'image/jpeg' })], value: 'x' } }) as any;
const sent = (c: any): FormData => c.http.post.mock.calls[0][1];

describe('Statutory audit entry: field evidence', () => {
  it('sends the time and position of an onsite artifact with the upload', async () => {
    const c = context();
    await proto.upload.call(c, point, picked());
    expect(c.http.post.mock.calls[0][0]).toBe('/x/audit-1/points/p1/evidence');
    const form = sent(c);
    expect(Number.isNaN(Date.parse(String(form.get('capturedAt'))))).toBe(false);
    expect(form.get('latitude')).toBe('17.385044');
    expect(form.get('longitude')).toBe('78.486671');
    expect(form.get('accuracyM')).toBe('12');
    expect(c.evidence.p1).toBe('register.jpg');
    expect(c.evidenceFacts.p1.latitude).toBe(17.385044);
    expect(c.message).toBe('Onsite artifact saved.');
    expect(c.busy).toBe(false);
  });

  it('still saves the artifact when the device gives no location, and says so', async () => {
    const c = context({ locate: vi.fn(async () => null) });
    await proto.upload.call(c, point, picked());
    const form = sent(c);
    expect(form.get('file')).toBeTruthy();
    expect(form.get('capturedAt')).toBeTruthy();
    expect(form.has('latitude')).toBe(false);
    expect(c.message).toContain('location was not recorded');
  });

  it('does not ask an auditor working online for a location', async () => {
    const c = context({ session: { audit_mode: 'ONLINE' } });
    await proto.upload.call(c, point, picked());
    expect(c.locate).not.toHaveBeenCalled();
    const form = sent(c);
    expect(form.has('capturedAt')).toBe(false);
    expect(form.has('latitude')).toBe(false);
    expect(c.message).toBe('Onsite artifact saved.');
  });

  it('records a site check-in and lists it', async () => {
    const c = context({ http: { post: vi.fn(() => of({ id: 'visit-1', checked_in_at: '2026-12-11T09:00:00Z', ...here })) } });
    await proto.checkIn.call(c);
    expect(c.http.post).toHaveBeenCalledWith('/x/audit-1/site-checkins', { latitude: 17.385044, longitude: 78.486671, accuracyM: 12 });
    expect(c.siteCheckins.map((x: any) => x.id)).toEqual(['visit-1']);
    expect(c.message).toBe('Site check-in recorded.');
    // The server answers a second tap with the same visit: it is not listed twice.
    await proto.checkIn.call(c);
    expect(c.siteCheckins).toHaveLength(1);
    expect(c.message).toContain('that check-in stands');
    expect(c.checkingIn).toBe(false);
  });

  it('does not check in without a location, and explains what to allow', async () => {
    const c = context({ locate: vi.fn(async () => null) });
    await proto.checkIn.call(c);
    expect(c.http.post).not.toHaveBeenCalled();
    expect(c.error).toContain('Allow location access');
    expect(c.checkingIn).toBe(false);
  });

  it('leaves out an unknown accuracy, and shows the server reason when a check-in is refused', async () => {
    const c = context({
      locate: vi.fn(async () => ({ ...here, accuracyM: null })),
      http: { post: vi.fn(() => throwError(() => ({ error: { message: 'Audit entry already submitted' } }))) },
    });
    await proto.checkIn.call(c);
    expect(c.http.post.mock.calls[0][1]).toEqual({ latitude: 17.385044, longitude: 78.486671 });
    expect(c.error).toContain('already submitted');
    expect(c.siteCheckins).toEqual([]);
  });

  it('saves a recorded voice note against its point', async () => {
    const file = new File([new Uint8Array(2000)], 'voice-note.webm', { type: 'audio/webm' });
    const c = context({
      recordingFor: 'p1',
      recorder: { stop: vi.fn(async () => ({ file, seconds: 14 })) },
      http: { post: vi.fn(() => of({ item_id: 'p1', duration_s: 14, recorded_at: '2026-12-11T09:10:00Z' })) },
    });
    await proto.stopVoice.call(c, point);
    expect(c.http.post.mock.calls[0][0]).toBe('/x/audit-1/points/p1/voice-note');
    expect(sent(c).get('durationS')).toBe('14');
    expect(c.voiceNotes.p1.duration_s).toBe(14);
    expect(c.recordingFor).toBe('');
    expect(c.message).toBe('Voice note saved.');
  });

  it('does not upload an empty or oversized recording', async () => {
    const empty = new File([], 'voice-note.webm', { type: 'audio/webm' });
    const c = context({ recordingFor: 'p1', recorder: { stop: vi.fn(async () => ({ file: empty, seconds: 1 })) } });
    await proto.stopVoice.call(c, point);
    expect(c.http.post).not.toHaveBeenCalled();
    expect(c.error).toContain('Nothing was recorded');
    const big = new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'voice-note.webm', { type: 'audio/webm' });
    c.recordingFor = 'p1';
    c.recorder = { stop: vi.fn(async () => ({ file: big, seconds: 170 })) };
    await proto.stopVoice.call(c, point);
    expect(c.http.post).not.toHaveBeenCalled();
    expect(c.error).toContain('over 2 MB');
    expect(c.busy).toBe(false);
  });

  it('explains a refused microphone instead of failing silently', async () => {
    const c = context({ recorder: { start: vi.fn(async () => { throw new Error('NotAllowedError'); }) } });
    await proto.startVoice.call(c, point);
    expect(c.recordingFor).toBe('');
    expect(c.error).toContain('Allow microphone access');
  });
});

describe('Statutory audit entry: field work started on another audit', () => {
  it('does not record a check-in against the audit opened while the location was awaited', async () => {
    let give: (v: unknown) => void = () => undefined;
    const c = context({ fieldRun: 0, locate: vi.fn(() => new Promise((r) => (give = r))) });
    const pending = proto.checkIn.call(c);
    // The auditor opens another audit: the page resets its field state.
    c.auditId = 'audit-2'; c.fieldRun++; c.checkingIn = false;
    give(here);
    await pending;
    expect(c.http.post).not.toHaveBeenCalled();
    expect(c.siteCheckins).toEqual([]); expect(c.message).toBe(''); expect(c.error).toBe('');
  });
  it('drops the reply of a check-in that was sent before the audit changed', async () => {
    let reply: (v: unknown) => void = () => undefined;
    const post = vi.fn(() => ({ subscribe: undefined }));
    const { Observable } = await import('rxjs');
    const c = context({ fieldRun: 0, http: { post: vi.fn(() => new Observable((o) => { reply = (v) => { o.next(v); o.complete(); }; })) } });
    void post;
    const pending = proto.checkIn.call(c);
    await Promise.resolve(); await Promise.resolve();
    expect(c.http.post.mock.calls[0][0]).toBe('/x/audit-1/site-checkins');
    c.auditId = 'audit-2'; c.fieldRun++; c.checkingIn = true; // the new audit's own check-in is running
    reply({ id: 'c1', checked_in_at: '2026-12-11T10:00:00Z' });
    await pending;
    expect(c.siteCheckins).toEqual([]);
    expect(c.checkingIn).toBe(true);
  });
  it('does not start recording once the audit has changed, and shows no microphone error', async () => {
    const { VoiceStartCancelled } = await import('./field-capture');
    const cancel = vi.fn();
    const c = context({ fieldRun: 0, recorder: { start: vi.fn(async () => { c.fieldRun++; }), cancel } });
    await proto.startVoice.call(c, point);
    expect(cancel).toHaveBeenCalled(); expect(c.recordingFor).toBe('');
    const d = context({ fieldRun: 0, recorder: { start: vi.fn(async () => { throw new VoiceStartCancelled(); }), cancel } });
    await proto.startVoice.call(d, point);
    expect(d.error).toBe(''); expect(d.recordingFor).toBe('');
  });
  it('keeps a category in scope when its only recorded work is a voice note', () => {
    const c: any = {
      items: [{ id: 'a1', category: 'A' }, { id: 'b1', category: 'B' }],
      saved: {}, evidence: {}, documents: {}, dirty: new Set<string>(), voiceNotes: { b1: { duration_s: 9 } },
    };
    const used = Object.getOwnPropertyDescriptor(proto, 'categoriesWithWork')!.get!.call(c);
    expect([...used]).toEqual(['B']);
  });
});
