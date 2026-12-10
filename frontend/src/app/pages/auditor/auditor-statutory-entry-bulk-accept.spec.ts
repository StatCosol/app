import '@angular/compiler';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AuditorStatutoryEntryComponent } from './auditor-statutory-entry.component';

const proto = AuditorStatutoryEntryComponent.prototype as any;

function page(documents: Record<string, any>, post: any) {
  const c: any = {
    documents, saved: { a: {}, b: {}, c: {} }, dirty: new Set<string>(), readonly: false, busy: false,
    error: '', message: '', confirmingBulkAccept: true, base: '/x', auditId: 'audit-1', http: { post },
    fail: vi.fn(function (this: any) { this.error = 'failed'; }),
  };
  Object.defineProperty(c, 'documentsWaiting', {
    get: () => Object.getOwnPropertyDescriptor(proto, 'documentsWaiting')!.get!.call(c),
  });
  return c;
}

describe('Statutory audit entry: accept all waiting documents', () => {
  it('counts only documents still waiting for review', () => {
    const c = page({
      a: { id: 'd1', review_status: 'PENDING' }, b: { id: 'd2', review_status: 'APPROVED' },
      c: { id: 'd3', review_status: 'REJECTED' },
    }, vi.fn());
    expect(c.documentsWaiting.map((d: any) => d.id)).toEqual(['d1']);
  });
  it('sends each waiting document with its review version and marks the accepted ones', async () => {
    const post = vi.fn(() => of({
      accepted: [{ item_id: 'a', documentId: 'd1', version: 1 }],
      skipped: [{ documentId: 'd3', reason: 'It was reviewed in the meantime' }],
    }));
    const c = page({
      a: { id: 'd1', review_status: 'PENDING', review_version: 0 },
      b: { id: 'd2', review_status: 'APPROVED', review_version: 4 },
      c: { id: 'd3', review_status: 'PENDING', review_version: 2 },
    }, post);
    await proto.acceptWaitingDocuments.call(c);
    expect(post).toHaveBeenCalledWith('/x/audit-1/documents/bulk-accept', {
      documents: [{ documentId: 'd1', version: 0 }, { documentId: 'd3', version: 2 }],
    });
    expect(c.documents.a).toMatchObject({ review_status: 'APPROVED', review_version: 1 });
    expect(c.documents.c).toMatchObject({ review_status: 'PENDING', review_version: 2 });
    // The point's saved conclusion is reopened, as with a single review.
    expect(c.saved.a).toBeUndefined(); expect(c.dirty.has('a')).toBe(true); expect(c.saved.c).toBeDefined();
    expect(c.message).toContain('1 document accepted');
    expect(c.message).toContain('1 was left');
    expect(c.confirmingBulkAccept).toBe(false); expect(c.busy).toBe(false);
  });
  it('sends a large checklist in parts of 100 and adds the results up', async () => {
    const documents: Record<string, any> = {};
    for (let i = 0; i < 230; i++) documents['p' + i] = { id: 'd' + i, review_status: 'PENDING', review_version: 0 };
    const post = vi.fn((_url: string, body: any) => of({
      accepted: body.documents.map((d: any) => ({ item_id: 'p' + d.documentId.slice(1), documentId: d.documentId, version: 1 })),
      skipped: [],
    }));
    const c = page(documents, post);
    await proto.acceptWaitingDocuments.call(c);
    expect(post.mock.calls.map((call) => call[1].documents.length)).toEqual([100, 100, 30]);
    expect(Object.values(c.documents).every((d: any) => d.review_status === 'APPROVED')).toBe(true);
    expect(c.message).toContain('230 documents accepted');
  });
  it('keeps what was accepted and says so when a later part fails', async () => {
    const documents: Record<string, any> = {};
    for (let i = 0; i < 150; i++) documents['p' + i] = { id: 'd' + i, review_status: 'PENDING', review_version: 0 };
    let call = 0;
    const post = vi.fn((_url: string, body: any) => call++ === 0
      ? of({ accepted: body.documents.map((d: any) => ({ item_id: 'p' + d.documentId.slice(1), documentId: d.documentId, version: 1 })), skipped: [] })
      : throwError(() => new Error('network')));
    const c = page(documents, post);
    await proto.acceptWaitingDocuments.call(c);
    expect(c.fail).toHaveBeenCalled();
    expect(c.message).toContain('100 documents were accepted before this stopped');
    expect(c.documentsWaiting.length).toBe(50); expect(c.busy).toBe(false);
  });
  it('does nothing on a read-only checklist or with nothing waiting', async () => {
    const post = vi.fn();
    const c = page({ a: { id: 'd1', review_status: 'PENDING', review_version: 0 } }, post);
    c.readonly = true;
    await proto.acceptWaitingDocuments.call(c);
    const none = page({ a: { id: 'd1', review_status: 'APPROVED' } }, post);
    await proto.acceptWaitingDocuments.call(none);
    expect(post).not.toHaveBeenCalled();
  });
  it('shows the error and changes nothing when the server refuses', async () => {
    const c = page({ a: { id: 'd1', review_status: 'PENDING', review_version: 0 } },
      vi.fn(() => throwError(() => new Error('409'))));
    await proto.acceptWaitingDocuments.call(c);
    expect(c.fail).toHaveBeenCalled(); expect(c.documents.a.review_status).toBe('PENDING');
    expect(c.saved.a).toBeDefined(); expect(c.busy).toBe(false);
  });
});
