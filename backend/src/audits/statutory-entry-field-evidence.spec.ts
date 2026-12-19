import {
  captureStamp,
  voiceNoteMime,
  voiceNoteSeconds,
} from './statutory-entry-field-evidence';

describe('field evidence stamp', () => {
  const now = new Date('2026-12-11T10:00:00Z');

  it('keeps a plausible time and position', () => {
    expect(
      captureStamp(
        {
          capturedAt: '2026-12-11T09:58:00Z',
          latitude: '17.385044',
          longitude: '78.486671',
          accuracyM: '12.6',
        },
        now,
      ),
    ).toEqual({
      capturedAt: new Date('2026-12-11T09:58:00Z'),
      latitude: 17.385044,
      longitude: 78.486671,
      accuracyM: 13,
    });
  });

  it('records nothing when no stamp was sent', () => {
    const none = {
      capturedAt: null,
      latitude: null,
      longitude: null,
      accuracyM: null,
    };
    expect(captureStamp(undefined, now)).toEqual(none);
    expect(captureStamp({}, now)).toEqual(none);
    // Empty form fields are not the equator.
    expect(captureStamp({ latitude: '', longitude: '' }, now)).toEqual(none);
  });

  it('drops a time from the future or older than a month', () => {
    expect(
      captureStamp({ capturedAt: '2026-12-11T10:04:00Z' }, now).capturedAt,
    ).not.toBeNull();
    expect(
      captureStamp({ capturedAt: '2026-12-11T10:06:00Z' }, now).capturedAt,
    ).toBeNull();
    expect(
      captureStamp({ capturedAt: '2026-11-01T10:00:00Z' }, now).capturedAt,
    ).toBeNull();
    expect(
      captureStamp({ capturedAt: 'yesterday' }, now).capturedAt,
    ).toBeNull();
  });

  it('keeps coordinates only as a valid pair', () => {
    expect(captureStamp({ latitude: '17.3' }, now).latitude).toBeNull();
    expect(
      captureStamp({ latitude: '91', longitude: '78' }, now).latitude,
    ).toBeNull();
    expect(
      captureStamp({ latitude: '17', longitude: '181' }, now).longitude,
    ).toBeNull();
    expect(
      captureStamp({ latitude: 'abc', longitude: '78' }, now).latitude,
    ).toBeNull();
    // Accuracy without a position means nothing.
    expect(captureStamp({ accuracyM: '10' }, now).accuracyM).toBeNull();
    expect(
      captureStamp({ latitude: '17', longitude: '78', accuracyM: '-4' }, now)
        .accuracyM,
    ).toBeNull();
    expect(
      captureStamp({ latitude: ['17'], longitude: { a: 1 } }, now).latitude,
    ).toBeNull();
  });
});

describe('voice note format', () => {
  const pad = (head: number[]) =>
    Buffer.concat([Buffer.from(head), Buffer.alloc(16)]);

  it('recognises the recordings browsers produce', () => {
    expect(voiceNoteMime(pad([0x1a, 0x45, 0xdf, 0xa3]))).toBe('audio/webm');
    expect(voiceNoteMime(Buffer.from('OggS' + '\0'.repeat(16), 'latin1'))).toBe(
      'audio/ogg',
    );
    expect(
      voiceNoteMime(
        Buffer.from('\0\0\0\x1cftypM4A ' + '\0'.repeat(8), 'latin1'),
      ),
    ).toBe('audio/mp4');
  });

  it('refuses anything that is not audio, whatever it is called', () => {
    expect(voiceNoteMime(undefined)).toBeNull();
    expect(voiceNoteMime(Buffer.from('short'))).toBeNull();
    expect(
      voiceNoteMime(Buffer.from('<html><script>alert(1)</script></html>')),
    ).toBeNull();
    expect(voiceNoteMime(pad([0x25, 0x50, 0x44, 0x46]))).toBeNull();
  });

  it('keeps the length within the limit', () => {
    expect(voiceNoteSeconds('42.4')).toBe(42);
    expect(voiceNoteSeconds('9000')).toBe(180);
    expect(voiceNoteSeconds('0')).toBeNull();
    expect(voiceNoteSeconds('')).toBeNull();
    expect(voiceNoteSeconds(undefined)).toBeNull();
  });
});
