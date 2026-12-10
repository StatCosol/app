/**
 * Onsite captures that could not reach the server because the device had no
 * connection. They are kept on this device (IndexedDB) and sent when the
 * connection returns. One waiting capture per point and kind: a newer one
 * replaces it, as it would on the server.
 *
 * Only captures are queued. A site check-in is not: the server records its
 * time on arrival, and a visit stamped hours late would mislead.
 */

export type CaptureKind = 'evidence' | 'voice';

export interface QueuedCapture {
  key: string;
  /** The auditor who made the capture; nobody else's session sends it. */
  userId: string;
  auditId: string;
  itemId: string;
  kind: CaptureKind;
  file: Blob;
  filename: string;
  /** The other form fields of the upload, exactly as they would have been sent. */
  fields: Record<string, string>;
  queuedAt: string;
  /** Why the server refused it, once it did. A refused capture is never retried by itself. */
  problem?: string;
}

export interface CaptureStore {
  put(entry: QueuedCapture): Promise<void>;
  all(): Promise<QueuedCapture[]>;
  delete(key: string): Promise<void>;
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
}

/** A request that never reached the server, as opposed to one the server answered. */
export function neverReachedServer(e: unknown): boolean {
  const status = (e as { status?: unknown } | null)?.status;
  if (status === 0) return true;
  return status === undefined && typeof navigator !== 'undefined' && navigator.onLine === false;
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

  async add(capture: Omit<QueuedCapture, 'key' | 'userId' | 'queuedAt' | 'problem'>): Promise<QueuedCapture> {
    if (!this.store || !this.userId) throw new Error('This browser cannot keep captures for later');
    const entry: QueuedCapture = {
      ...capture,
      userId: this.userId,
      key: captureKey(this.userId, capture.auditId, capture.itemId, capture.kind),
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
   * Sends what is waiting, oldest first. Stops at the first capture that still
   * cannot reach the server. A capture the server refuses stays, marked with
   * the reason, until the auditor discards it or captures the point again.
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
        await this.store!.delete(entry.key);
        result.sent.push(entry);
      } catch (e) {
        if (neverReachedServer(e)) {
          result.waiting = entries.slice(i).filter((x) => !x.problem || retryRefused).length;
          break;
        }
        const refused = { ...entry, problem: reason(e) };
        await this.store!.put(refused).catch(() => undefined);
        result.refused.push(refused);
      }
    }
    return result;
  }
}

export function fieldCaptureQueue(userId: string | null | undefined): FieldCaptureQueue {
  return new FieldCaptureQueue(IndexedDbCaptureStore.available() ? new IndexedDbCaptureStore() : null, userId || '');
}
