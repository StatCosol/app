import { describe, expect, it, vi } from 'vitest';
import { devicePosition, hasPosition, mapLink, positionLabel } from './field-capture';
import { VoiceRecorder, VoiceStartCancelled } from './field-capture';

describe('Field capture', () => {
  it('returns the device position with its accuracy rounded', async () => {
    const geo: any = {
      getCurrentPosition: (ok: any) => ok({ coords: { latitude: 17.385044, longitude: 78.486671, accuracy: 11.6 } }),
    };
    expect(await devicePosition(1000, geo)).toEqual({ latitude: 17.385044, longitude: 78.486671, accuracyM: 12 });
  });

  it('gives no position, without failing, when the device refuses or has none', async () => {
    expect(await devicePosition(1000, { getCurrentPosition: (_ok: any, fail: any) => fail({ code: 1 }) } as any)).toBeNull();
    expect(
      await devicePosition(1000, {
        getCurrentPosition: () => {
          throw new Error('insecure context');
        },
      } as any),
    ).toBeNull();
    expect(await devicePosition(1000, null as any)).toBeNull();
  });

  it('stops waiting when the permission prompt is never answered', async () => {
    vi.useFakeTimers();
    try {
      const pending = devicePosition(2000, { getCurrentPosition: () => undefined } as any);
      await vi.advanceTimersByTimeAsync(3100);
      expect(await pending).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('labels a position and links it to a map by coordinates only', () => {
    const facts = { latitude: '17.385044', longitude: 78.486671, accuracy_m: 12 };
    expect(hasPosition(facts)).toBe(true);
    expect(positionLabel(facts)).toBe('17.38504, 78.48667 (within 12 m)');
    expect(positionLabel({ latitude: 17, longitude: 78, accuracy_m: null })).toBe('17.00000, 78.00000');
    expect(mapLink(facts)).toBe('https://www.google.com/maps?q=17.385044,78.486671');
  });

  it('shows nothing for an artifact with no recorded position', () => {
    for (const facts of [null, undefined, {}, { latitude: null, longitude: null }, { latitude: 17 }, { latitude: '', longitude: '' }]) {
      expect(hasPosition(facts as any)).toBe(false);
      expect(positionLabel(facts as any)).toBe('');
      expect(mapLink(facts as any)).toBe('');
    }
  });
});

describe('VoiceRecorder', () => {
  it('switches the microphone off when permission arrives after the recording was cancelled', async () => {
    const stop = vi.fn();
    let grant: (v: unknown) => void = () => undefined;
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(() => new Promise((r) => (grant = r))) } });
    const created = vi.fn();
    vi.stubGlobal('MediaRecorder', class { constructor() { created(); } });
    try {
      const recorder = new VoiceRecorder();
      const onLimit = vi.fn();
      const starting = recorder.start(onLimit);
      recorder.cancel(); // the auditor left the page with the prompt still open
      grant({ getTracks: () => [{ stop }] });
      await expect(starting).rejects.toBeInstanceOf(VoiceStartCancelled);
      expect(stop).toHaveBeenCalledTimes(1);
      expect(created).not.toHaveBeenCalled();
      expect(recorder.recording).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
