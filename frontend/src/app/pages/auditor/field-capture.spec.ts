import { describe, expect, it, vi } from 'vitest';
import { devicePosition, hasPosition, mapLink, positionLabel } from './field-capture';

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
