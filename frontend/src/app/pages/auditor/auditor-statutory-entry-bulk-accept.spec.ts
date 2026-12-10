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
