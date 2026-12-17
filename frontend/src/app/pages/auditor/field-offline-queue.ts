/**
 * Onsite work that could not reach the server because the device had no
 * connection: artifacts, voice notes and saved answers. It is kept on this
 * device (IndexedDB) and sent when the connection returns. One waiting entry
 * per point and kind: a newer one replaces it, as it would on the server.
 *
 * An answer carries the version of the point it was written against, so the
 * server still refuses it when somebody else changed the point meanwhile.
 *
 * A site check-in is not queued: the server records its time on arrival, and
 * a visit stamped hours late would mislead.
 */

export type CaptureKind = 'evidence' | 'voice' | 'answer';

export interface QueuedCapture {
  key: string;
  /** Different for every capture: a retake of the same point has the same key and a new version. */
  version: string;
  /** The auditor who made the capture; nobody else's session sends it. */
  userId: string;
  auditId: string;
  itemId: string;
  kind: CaptureKind;
  /** The captured file. An answer has none. */
  file?: Blob;
  /** The file's name; for an answer, how the page names it ("the answer to point 4"). */
  filename: string;
  /** The other fields of the request, exactly as they would have been sent, as text. */
  fields: Record<string, string>;
  queuedAt: string;
  /** Why the server refused it, once it did. A refused capture is never retried by itself. */
  problem?: string;
}

export interface CaptureStore {
  put(entry: QueuedCapture): Promise<void>;
  all(): Promise<QueuedCapture[]>;
  delete(key: string): Promise<void>;
  /**
   * In one step: if the stored entry under `key` is still `version`, replace it
   * with `next`, or remove it when `next` is null. A newer capture under the
   * same key is left untouched. Says whether it acted.
   */
  swap(key: string, version: string, next: QueuedCapture | null): Promise<boolean>;
}

const DB_NAME = 'statco-field-captures';
const STORE = 'captures';

/** The browser's own database: survives a reload and a closed tab. */
export class IndexedDbCaptureStore implements CaptureStore {
  private db: Promise<IDBDatabase> | null = null;

  static available(): boolean {
    return typeof indexedDB !== 'undefined' && !!indexedDB;
  }

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE))
          request.result.createObjectStore(STORE, { keyPath: 'key' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        this.db = null;
        reject(request.error || new Error('This browser did not open its local storage'));
      };
    });
    return this.db;
  }

  private async run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = work(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error || request.error);
      tx.onabort = () => reject(tx.error || new Error('The capture could not be stored on this device'));
    });
  }

  async put(entry: QueuedCapture) {
    await this.run('readwrite', (s) => s.put(entry));
  }
  all() {
    return this.run<QueuedCapture[]>('readonly', (s) => s.getAll());
  }
  async delete(key: string) {
    await this.run('readwrite', (s) => s.delete(key));
  }
  /** One transaction, so another tab cannot slip a retake in between the check and the write. */
  async swap(key: string, version: string, next: QueuedCapture | null) {
    const db = await this.open();
    return new Promise<boolean>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      let acted = false;
      const read = store.get(key);
      read.onsuccess = () => {
        if ((read.result as QueuedCapture | undefined)?.version !== version) return;
        acted = true;
        if (next) store.put(next);
        else store.delete(key);
      };
      tx.oncomplete = () => resolve(acted);
      tx.onerror = () => reject(tx.error || read.error);
      tx.onabort = () => reject(tx.error || new Error('The capture could not be updated on this device'));
    });
  }
}

/** A request that never reached the server, as opposed to one the server answered. */
export function neverReachedServer(e: unknown): boolean {
  const status = (e as { status?: unknown } | null)?.status;
  if (status === 0) return true;
  return status === undefined && typeof navigator !== 'undefined' && navigator.onLine === false;
}

/**
 * The server could not take the request now, which says nothing about the
 * capture itself: no connection, a restart, too many requests at once, or a
 * sign-in that ran out. The same request can succeed later.
 */
export function serverUnavailable(e: unknown): boolean {
  if (neverReachedServer(e)) return true;
  const { status, name } = (e || {}) as { status?: unknown; name?: unknown };
  // The app drops a request without an answer while it signs the user out.
  if (status === undefined) return name === 'EmptyError';
  return [401, 408, 429, 502, 503, 504].includes(status as number);
}

function newVersion(): string {
  const c = typeof crypto === 'undefined' ? undefined : crypto;
  return c?.randomUUID ? c.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function captureKey(userId: string, auditId: string, itemId: string, kind: CaptureKind) {
  return [userId, auditId, kind, itemId].join('|');
}

export interface FlushResult {
  sent: QueuedCapture[];
  /** Still waiting: the connection is not back. */
  waiting: number;
  /** The server answered and said no; the reason is on each entry. */
  refused: QueuedCapture[];
}

const reason = (e: any): string => {
  const message = e?.error?.message;
  return (Array.isArray(message) ? message.join('. ') : message) || 'The server did not accept it.';
};

export class FieldCaptureQueue {
  private flushing: Promise<FlushResult> | null = null;

  constructor(
    private readonly store: CaptureStore | null,
    private readonly userId: string,
  ) {}

  /** False when this browser has no local database or nobody is signed in. */
  get available(): boolean {
    return !!this.store && !!this.userId;
  }

  async add(
    capture: Omit<QueuedCapture, 'key' | 'version' | 'userId' | 'queuedAt' | 'problem'>,
  ): Promise<QueuedCapture> {
    if (!this.store || !this.userId) throw new Error('This browser cannot keep captures for later');
    const entry: QueuedCapture = {
      ...capture,
      userId: this.userId,
      key: captureKey(this.userId, capture.auditId, capture.itemId, capture.kind),
      version: newVersion(),
      queuedAt: new Date().toISOString(),
    };
    await this.store.put(entry);
    return entry;
  }

  /** This auditor's waiting captures, oldest first; for one audit when given. */
  async list(auditId?: string): Promise<QueuedCapture[]> {
    if (!this.store || !this.userId) return [];
    try {
      return (await this.store.all())
        .filter((e) => e.userId === this.userId && (!auditId || e.auditId === auditId))
        .sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
    } catch {
      return [];
    }
  }

  async discard(key: string) {
    await this.store?.delete(key);
  }

  /**
   * A newer capture of this point has reached the server directly: whatever
   * was waiting for it is older and must never be sent over it.
   */
  async supersede(auditId: string, itemId: string, kind: CaptureKind) {
    if (!this.store || !this.userId) return;
    await this.store.delete(captureKey(this.userId, auditId, itemId, kind)).catch(() => undefined);
  }

  /** Resolves once no flush is running. */
  async idle() {
    await this.flushing?.catch(() => undefined);
  }

  /**
   * Sends what is waiting, oldest first. Stops at the first capture the server
   * cannot take now. One it failed on (a server error) keeps waiting and the
   * next is tried. A capture the server refuses stays, marked with the reason,
   * until the auditor discards it or captures the point again.
   */
  flush(send: (entry: QueuedCapture) => Promise<unknown>, retryRefused = false): Promise<FlushResult> {
    this.flushing ??= this.run(send, retryRefused).finally(() => (this.flushing = null));
    return this.flushing;
  }

  private async run(send: (entry: QueuedCapture) => Promise<unknown>, retryRefused: boolean): Promise<FlushResult> {
    const result: FlushResult = { sent: [], waiting: 0, refused: [] };
    const entries = await this.list();
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (entry.problem && !retryRefused) {
        result.refused.push(entry);
        continue;
      }
      try {
        await send(entry);
        // Only this version: a retake queued while it was uploading stays.
        await this.store!.swap(entry.key, entry.version, null);
        result.sent.push(entry);
      } catch (e) {
        if (serverUnavailable(e)) {
          result.waiting += entries.slice(i).filter((x) => !x.problem || retryRefused).length;
          break;
        }
        if ((e as { status?: unknown } | null)?.status === 500) {
          result.waiting++;
          continue;
        }
        const refused = { ...entry, problem: reason(e) };
        // A retake queued meanwhile is a different capture: the refusal is not its.
        const marked = await this.store!.swap(entry.key, entry.version, refused).catch(() => false);
        if (marked) result.refused.push(refused);
      }
    }
    return result;
  }
}

export function fieldCaptureQueue(userId: string | null | undefined): FieldCaptureQueue {
  return new FieldCaptureQueue(IndexedDbCaptureStore.available() ? new IndexedDbCaptureStore() : null, userId || '');
}
