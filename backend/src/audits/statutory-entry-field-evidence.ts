/**
 * Field evidence for physical audits: what the auditor's device reports about
 * an onsite artifact, and the audio formats accepted as a spoken note.
 *
 * Everything here is the device's own claim. It is stored beside the server's
 * record (uploaded_at) and never replaces it.
 */

export interface CaptureStamp {
  capturedAt: Date | null;
  latitude: number | null;
  longitude: number | null;
  accuracyM: number | null;
}

export interface RawCaptureStamp {
  capturedAt?: unknown;
  latitude?: unknown;
  longitude?: unknown;
  accuracyM?: unknown;
}

const NO_STAMP: CaptureStamp = {
  capturedAt: null,
  latitude: null,
  longitude: null,
  accuracyM: null,
};
/** A device clock a few minutes fast is normal; further ahead is not believed. */
const CLOCK_AHEAD_MS = 5 * 60 * 1000;
/** An artifact queued offline may be sent late, but not after this long. */
const CAPTURE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

function number(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

/**
 * Reads the stamp sent with an upload. A value that cannot be right is
 * dropped, not refused: a missing stamp must never cost the auditor the
 * artifact itself. Latitude and longitude are kept only as a pair.
 */
export function captureStamp(
  raw: RawCaptureStamp | undefined,
  now: Date = new Date(),
): CaptureStamp {
  if (!raw) return { ...NO_STAMP };
  const out: CaptureStamp = { ...NO_STAMP };

  if (typeof raw.capturedAt === 'string' && raw.capturedAt.trim()) {
    const at = new Date(raw.capturedAt.trim());
    const ms = at.getTime();
    if (
      Number.isFinite(ms) &&
      ms <= now.getTime() + CLOCK_AHEAD_MS &&
      ms >= now.getTime() - CAPTURE_MAX_AGE_MS
    )
      out.capturedAt = at;
  }

  const latitude = number(raw.latitude);
  const longitude = number(raw.longitude);
  if (
    latitude !== null &&
    longitude !== null &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180
  ) {
    out.latitude = latitude;
    out.longitude = longitude;
    const accuracy = number(raw.accuracyM);
    if (accuracy !== null && accuracy >= 0 && accuracy <= 100000)
      out.accuracyM = Math.round(accuracy);
  }
  return out;
}

export type VoiceNoteMime = 'audio/webm' | 'audio/ogg' | 'audio/mp4';
export const VOICE_NOTE_MIMES: VoiceNoteMime[] = [
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
];
export const VOICE_NOTE_MAX_BYTES = 2 * 1024 * 1024;
export const VOICE_NOTE_MAX_SECONDS = 180;

/**
 * The audio container a recording really is, read from its first bytes. The
 * type the browser claims is not trusted. Null for anything else.
 */
export function voiceNoteMime(
  buffer: Buffer | undefined,
): VoiceNoteMime | null {
  if (!buffer || buffer.length < 12) return null;
  // WebM / Matroska: EBML header.
  if (
    buffer[0] === 0x1a &&
    buffer[1] === 0x45 &&
    buffer[2] === 0xdf &&
    buffer[3] === 0xa3
  )
    return 'audio/webm';
  if (buffer.subarray(0, 4).toString('latin1') === 'OggS') return 'audio/ogg';
  // MP4 family (Safari records AAC in MP4): "ftyp" box first.
  if (buffer.subarray(4, 8).toString('latin1') === 'ftyp') return 'audio/mp4';
  return null;
}

/** Whole seconds between 1 and the limit, otherwise not recorded. */
export function voiceNoteSeconds(value: unknown): number | null {
  const n = number(value);
  if (n === null || n < 1) return null;
  return Math.min(Math.round(n), VOICE_NOTE_MAX_SECONDS);
}
