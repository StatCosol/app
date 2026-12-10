/**
 * What the auditor's device can add to onsite evidence: where it is, and a
 * short spoken note. Both are optional; a refusal or a device without the
 * feature never blocks the audit itself.
 */

export interface DevicePosition {
  latitude: number;
  longitude: number;
  accuracyM: number | null;
}

/** Evidence or check-in fields that describe a capture, as the server returns them. */
export interface CaptureFacts {
  captured_at?: string | null;
  uploaded_at?: string | null;
  checked_in_at?: string | null;
  latitude?: number | string | null;
  longitude?: number | string | null;
  accuracy_m?: number | string | null;
}

type Geo = Pick<Geolocation, 'getCurrentPosition'>;

/** The device's position, or null when it is refused, unavailable or too slow. */
export function devicePosition(
  timeoutMs = 8000,
  geo: Geo | undefined = typeof navigator === 'undefined' ? undefined : navigator.geolocation,
): Promise<DevicePosition | null> {
  if (!geo) return Promise.resolve(null);
  return new Promise((resolve) => {
    let done = false;
    const finish = (value: DevicePosition | null) => {
      if (done) return;
      done = true;
      clearTimeout(guard);
      resolve(value);
    };
    // Some browsers never call back when the permission prompt is ignored.
    const guard = setTimeout(() => finish(null), timeoutMs + 1000);
    try {
      geo.getCurrentPosition(
        (p) =>
          finish({
            latitude: p.coords.latitude,
            longitude: p.coords.longitude,
            accuracyM: Number.isFinite(p.coords.accuracy) ? Math.round(p.coords.accuracy) : null,
          }),
        () => finish(null),
        { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 60000 },
      );
    } catch {
      finish(null);
    }
  });
}

const number = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function hasPosition(facts: CaptureFacts | undefined | null): boolean {
  return !!facts && number(facts.latitude) !== null && number(facts.longitude) !== null;
}

/** "17.38504, 78.48667 (within 12 m)" */
export function positionLabel(facts: CaptureFacts | undefined | null): string {
  if (!hasPosition(facts)) return '';
  const lat = number(facts!.latitude)!;
  const lng = number(facts!.longitude)!;
  const accuracy = number(facts!.accuracy_m);
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}${accuracy === null ? '' : ` (within ${accuracy} m)`}`;
}

/** Opens the position on a map. Coordinates only: nothing about the audit is sent. */
export function mapLink(facts: CaptureFacts | undefined | null): string {
  if (!hasPosition(facts)) return '';
  return `https://www.google.com/maps?q=${number(facts!.latitude)},${number(facts!.longitude)}`;
}

const RECORDER_TYPES = ['audio/webm', 'audio/mp4', 'audio/ogg'];
export const VOICE_NOTE_MAX_SECONDS = 180;
export const VOICE_NOTE_MAX_BYTES = 2 * 1024 * 1024;

export function canRecordVoice(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof (globalThis as any).MediaRecorder === 'function'
  );
}

export interface VoiceClip {
  file: File;
  seconds: number;
}

/** A start that was cancelled before the microphone was granted. Not an error to show. */
export class VoiceStartCancelled extends Error {
  constructor() {
    super('Recording was cancelled');
  }
}

/** One recording at a time, from the device microphone. */
export class VoiceRecorder {
  private recorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: Blob[] = [];
  private startedAt = 0;
  private limit: ReturnType<typeof setTimeout> | null = null;
  /** Moves on at every cancel, so a start still waiting for permission knows it was dropped. */
  private run = 0;

  get recording() {
    return !!this.recorder && this.recorder.state === 'recording';
  }

  /** `onLimit` runs when the recording reaches the maximum length. */
  async start(onLimit: () => void) {
    this.cancel();
    const run = this.run;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (run !== this.run) {
      // Cancelled while the permission prompt was open: never leave the microphone on.
      stream.getTracks().forEach((t) => t.stop());
      throw new VoiceStartCancelled();
    }
    this.stream = stream;
    const Recorder = (globalThis as any).MediaRecorder as typeof MediaRecorder;
    const type = RECORDER_TYPES.find((t) => !Recorder.isTypeSupported || Recorder.isTypeSupported(t));
    this.recorder = new Recorder(this.stream, {
      ...(type ? { mimeType: type } : {}),
      audioBitsPerSecond: 32000,
    });
    this.chunks = [];
    this.recorder.ondataavailable = (e) => {
      if (e.data?.size) this.chunks.push(e.data);
    };
    this.recorder.start();
    this.startedAt = Date.now();
    this.limit = setTimeout(onLimit, VOICE_NOTE_MAX_SECONDS * 1000);
  }

  /** Ends the recording and returns it as a file ready to upload. */
  stop(): Promise<VoiceClip> {
    const recorder = this.recorder;
    if (!recorder) return Promise.reject(new Error('Nothing is being recorded'));
    return new Promise((resolve, reject) => {
      recorder.onstop = () => {
        const type = (recorder.mimeType || 'audio/webm').split(';')[0];
        const seconds = Math.max(1, Math.round((Date.now() - this.startedAt) / 1000));
        const ext = type === 'audio/mp4' ? 'm4a' : type.slice(6) || 'webm';
        const file = new File(this.chunks, `voice-note.${ext}`, { type });
        this.release();
        resolve({ file, seconds });
      };
      recorder.onerror = () => {
        this.release();
        reject(new Error('The recording failed'));
      };
      try {
        recorder.stop();
      } catch (e) {
        this.release();
        reject(e);
      }
    });
  }

  cancel() {
    this.run++;
    if (this.recorder && this.recorder.state !== 'inactive') {
      this.recorder.onstop = null;
      try {
        this.recorder.stop();
      } catch {
        /* already stopped */
      }
    }
    this.release();
  }

  private release() {
    if (this.limit) clearTimeout(this.limit);
    this.limit = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.recorder = null;
  }
}
