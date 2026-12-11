/**
 * The last checklist the server sent for a physical audit, kept on this
 * device (IndexedDB) so the auditor can open it again at a site with no
 * connection. It is a reading copy: nothing in it is sent back. What the
 * auditor saves offline goes through the field queue, which the server still
 * checks against the point's version.
 *
 * Kept per signed-in auditor, for a few audits and a limited time, and
 * dropped once the audit is submitted or is not a physical audit.
 */
import { neverReachedServer } from './field-offline-queue';

export interface KeptCopy<T = any> {
  key: string;
  userId: string;
  name: string;
  data: T;
  keptAt: string;
}

export interface CopyStore {
  put(entry: KeptCopy): Promise<void>;
  get(key: string): Promise<KeptCopy | undefined>;
  all(): Promise<KeptCopy[]>;
  delete(key: string): Promise<void>;
}

const DB_NAME = 'statco-audit-offline';
const STORE = 'copies';
/** Audits kept per auditor; the oldest goes first. */
export const MAX_AUDIT_COPIES = 5;
/** A copy older than this is not shown: too much may have changed. */
export const MAX_COPY_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export class IndexedDbCopyStore implements CopyStore {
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
      tx.onabort = () => reject(tx.error || new Error('The copy could not be stored on this device'));
    });
  }

  async put(entry: KeptCopy) {
    await this.run('readwrite', (s) => s.put(entry));
  }
  get(key: string) {
    return this.run<KeptCopy | undefined>('readonly', (s) => s.get(key));
  }
  all() {
    return this.run<KeptCopy[]>('readonly', (s) => s.getAll());
  }
  async delete(key: string) {
    await this.run('readwrite', (s) => s.delete(key));
  }
}

export const LISTS = 'lists';
export const auditCopyName = (auditId: string) => `audit:${auditId}`;

/** Every method is safe to call when the browser has no local database: it then keeps and returns nothing. */
export class AuditOfflineCopies {
  constructor(
    private readonly store: CopyStore | null,
    private readonly userId: string,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private key(name: string) {
    return `${this.userId}|${name}`;
  }

  /** `keptAt` is given only to update a copy without making it look freshly loaded from the server. */
  async keep(name: string, data: unknown, keptAt?: string): Promise<void> {
    if (!this.store || !this.userId) return;
    try {
      await this.store.put({
        key: this.key(name),
        userId: this.userId,
        name,
        data,
        keptAt: keptAt || new Date(this.now()).toISOString(),
      });
      if (!name.startsWith('audit:')) return;
      const audits = (await this.store.all())
        .filter((e) => e.userId === this.userId && e.name.startsWith('audit:'))
        .sort((a, b) => b.keptAt.localeCompare(a.keptAt));
      for (const old of audits.slice(MAX_AUDIT_COPIES)) await this.store.delete(old.key);
    } catch {
      // A copy that could not be kept only means the page will not open offline.
    }
  }

  async read<T = any>(name: string): Promise<{ data: T; keptAt: string } | null> {
    if (!this.store || !this.userId) return null;
    try {
      const entry = await this.store.get(this.key(name));
      if (!entry || entry.userId !== this.userId) return null;
      const age = this.now() - Date.parse(entry.keptAt);
      if (!(age >= 0 && age <= MAX_COPY_AGE_MS)) {
        await this.store.delete(entry.key).catch(() => undefined);
        return null;
      }
      return { data: entry.data as T, keptAt: entry.keptAt };
    } catch {
      return null;
    }
  }

  async drop(name: string): Promise<void> {
    if (!this.store || !this.userId) return;
    await this.store.delete(this.key(name)).catch(() => undefined);
  }
}

/**
 * The server's answer when it can be reached; otherwise the copy kept on this
 * device, with the time it was kept. A request the server answered and
 * refused is never replaced by a copy.
 */
export async function fromServerOrKept<T>(
  copies: AuditOfflineCopies | null | undefined,
  name: string,
  request: () => Promise<T>,
): Promise<{ data: T; keptAt: string }> {
  try {
    return { data: await request(), keptAt: '' };
  } catch (e) {
    const kept = copies && neverReachedServer(e) ? await copies.read<T>(name) : null;
    if (!kept) throw e;
    return kept;
  }
}

export function auditOfflineCopies(userId: string | null | undefined): AuditOfflineCopies {
  return new AuditOfflineCopies(IndexedDbCopyStore.available() ? new IndexedDbCopyStore() : null, userId || '');
}
