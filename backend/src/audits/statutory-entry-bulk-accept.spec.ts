import { ConflictException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { StatutoryAuditEntryService } from './statutory-audit-entry.service';
import { BulkAcceptDocumentsDto } from './dto/statutory-audit-entry.dto';
import {
  CATALOGUE_VERSION,
  ENTRY_CATEGORIES,
} from './statutory-audit-entry.catalogue';

jest.mock('../ai/document-reading/document-content', () => ({
  readDocumentContent: jest.fn(),
}));
import { readDocumentContent } from '../ai/document-reading/document-content';
const readContent = readDocumentContent as jest.Mock;

const auditor: any = { userId: 'auditor', roleCode: 'AUDITOR' };
const category = ENTRY_CATEGORIES[0];
const [first, second, third] = category.items;
const uuid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

function setup(ai?: any) {
  const state: any = {
    session: {
      categories: [category.name],
      catalogue_version: CATALOGUE_VERSION,
      audit_mode: 'ONLINE',
    },
    documents: [] as any[],
    updates: [] as any[][],
    logs: [] as any[],
  };
  const audit = {
    id: 'audit',
    auditType: 'FACTORY',
    assignedAuditorId: 'auditor',
    clientId: 'client',
    branchId: 'branch',
    status: 'IN_PROGRESS',
  };
  const em: any = {
    findOne: jest.fn(async () => audit),
    findOneByOrFail: jest.fn(async () => audit),
    query: jest.fn(async (sql: string, params: any[] = []) => {
      if (sql.startsWith('SELECT * FROM audit_entry_sessions'))
        return [state.session];
      if (sql.startsWith('SELECT DISTINCT ON')) return state.documents;
      if (sql.startsWith('INSERT INTO audit_logs')) {
        state.logs.push([params[1], params[2], JSON.parse(params[3])]);
        return [];
      }
      if (sql.includes('UPDATE audit_entry_documents')) {
        state.updates.push([sql, params]);
        return [];
      }
      if (sql.includes('FROM audit_entry_documents'))
        return state.documents.filter((d: any) => d.item_id === params[1]);
      return [];
    }),
  };
  const service = new StatutoryAuditEntryService(
    { manager: em, query: em.query, transaction: (fn: any) => fn(em) } as any,
    {
      getScope: jest.fn(async () => ({ level: 'client', clientId: 'client' })),
    } as any,
    ai,
  );
  return { service, state };
}

describe('Statutory audit entry: accepting several documents', () => {
  const pending = (n: number, item: any, over: object = {}) => ({
    id: uuid(n),
    item_id: item.id,
    review_status: 'PENDING',
    review_version: 0,
    ...over,
  });

  it('accepts each waiting document and reports its new review version', async () => {
    const { service, state } = setup();
    state.documents = [pending(1, first), pending(2, second)];
    const result = await service.acceptDocuments(auditor, 'audit', {
      documents: [
        { documentId: uuid(1), version: 0 },
        { documentId: uuid(2), version: 0 },
      ],
    });
    expect(result).toEqual({
      accepted: [
        { item_id: first.id, documentId: uuid(1), version: 1 },
        { item_id: second.id, documentId: uuid(2), version: 1 },
      ],
      skipped: [],
    });
    expect(state.updates).toHaveLength(2);
    expect(state.updates[0][0]).toContain("review_status='APPROVED'");
    // The auditor's earlier feedback on the document is not wiped.
    expect(state.updates[0][0]).not.toContain('review_remarks');
    expect(state.updates[0][1]).toEqual(['audit', uuid(1), 'auditor']);
  });

  it('leaves out, and names, a document that changed since the screen read it', async () => {
    const { service, state } = setup();
    state.documents = [
      pending(1, first),
      pending(2, second, { review_version: 3 }),
      pending(3, third, { review_status: 'REJECTED' }),
      pending(5, category.items[3], { review_status: 'APPROVED' }),
    ];
    const result = await service.acceptDocuments(auditor, 'audit', {
      documents: [
        { documentId: uuid(1), version: 0 },
        { documentId: uuid(1), version: 0 },
        { documentId: uuid(2), version: 0 },
        { documentId: uuid(3), version: 0 },
        { documentId: uuid(4), version: 0 },
        { documentId: uuid(5), version: 0 },
      ],
    });
    expect(result.accepted.map((a) => a.documentId)).toEqual([uuid(1)]);
    expect(result.skipped).toEqual([
      { documentId: uuid(2), reason: 'It was reviewed in the meantime' },
      { documentId: uuid(3), reason: 'A re-upload was requested for it' },
      { documentId: uuid(4), reason: 'A newer version was uploaded' },
      { documentId: uuid(5), reason: 'It is already accepted' },
    ]);
    expect(state.updates).toHaveLength(1);
  });

  it('keeps every decision in the log, so a returned acceptance can be seen', async () => {
    const { service, state } = setup();
    state.documents = [pending(1, first, { revision: 1, filename: 'a.pdf' })];
    await service.acceptDocuments(auditor, 'audit', {
      documents: [{ documentId: uuid(1), version: 0 }],
    });
    Object.assign(state.documents[0], {
      review_status: 'APPROVED',
      review_version: 1,
    });
    await service.reviewDocument(auditor, 'audit', uuid(1), {
      status: 'REJECTED',
      remarks: 'Wrong period',
      version: 1,
    });
    expect(state.logs).toEqual([
      [
        'DOCUMENT_ACCEPTED',
        'auditor',
        expect.objectContaining({
          documentId: uuid(1),
          itemId: first.id,
          revision: 1,
          previousStatus: 'PENDING',
          status: 'APPROVED',
          bulk: true,
        }),
      ],
      [
        'DOCUMENT_RETURNED',
        'auditor',
        expect.objectContaining({
          previousStatus: 'APPROVED',
          status: 'REJECTED',
          remarks: 'Wrong period',
        }),
      ],
    ]);
  });

  it('accepts nothing on a submitted checklist', async () => {
    const { service, state } = setup();
    state.documents = [pending(1, first)];
    state.session.submitted_at = new Date();
    await expect(
      service.acceptDocuments(auditor, 'audit', {
        documents: [{ documentId: uuid(1), version: 0 }],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(state.updates).toHaveLength(0);
  });

  it('validates the request as a list of documents, not an empty or oversized one', async () => {
    const check = async (body: unknown) =>
      (await validate(plainToInstance(BulkAcceptDocumentsDto, body))).length;
    expect(
      await check({ documents: [{ documentId: uuid(1), version: 0 }] }),
    ).toBe(0);
    // The nested rows keep their type: this is what un-typed arrays lose.
    const parsed = plainToInstance(BulkAcceptDocumentsDto, {
      documents: [{ documentId: uuid(1), version: 2 }],
    });
    expect(parsed.documents[0]).toEqual({ documentId: uuid(1), version: 2 });
    expect(await check({ documents: [] })).toBeGreaterThan(0);
    expect(await check({})).toBeGreaterThan(0);
    expect(
      await check({ documents: [{ documentId: 'not-a-uuid', version: 0 }] }),
    ).toBeGreaterThan(0);
    expect(
      await check({ documents: [{ documentId: uuid(1), version: -1 }] }),
    ).toBeGreaterThan(0);
    expect(
      await check({
        documents: Array.from({ length: 101 }, () => ({
          documentId: uuid(1),
          version: 0,
        })),
      }),
    ).toBeGreaterThan(0);
  });
});

describe('Statutory audit entry: identity numbers in AI drafts', () => {
  it('masks an Aadhaar or bank number the model copied out of a scan', async () => {
    readContent.mockResolvedValue({
      mode: 'VISION',
      images: ['data:image/png;base64,AAAA'],
    });
    const ai = {
      completeWithTracking: jest.fn(async () => ({
        model: 'test-model',
        content: JSON.stringify({
          suggestedStatus: 'COMPLIED',
          suggestedAnswer: 'Wage slip of Ravi, Aadhaar 2341 2341 2346, seen.',
          suggestedRemarks:
            'Wages credited to A/c No: 50100123456789 on 07-12-2026.',
          documentFeedback: 'Aadhaar 234123412346 is legible.',
          confidence: 'HIGH',
        }),
      })),
    };
    const { service, state } = setup(ai);
    state.documents = [
      {
        id: uuid(1),
        item_id: first.id,
        filename: 'wage-slip.png',
        content: Buffer.from('x'),
        review_status: 'PENDING',
        review_version: 0,
      },
    ];
    const draft: any = await service.scrutinizePoint(
      auditor,
      'audit',
      first.id,
      {},
    );
    expect(draft.suggestedAnswer).toBe(
      'Wage slip of Ravi, Aadhaar XXXX XXXX 2346, seen.',
    );
    expect(draft.suggestedRemarks).toBe(
      'Wages credited to A/c No: XXXXXXXXXX6789 on 07-12-2026.',
    );
    expect(draft.documentFeedback).toBe('Aadhaar XXXXXXXX2346 is legible.');
  });
});
