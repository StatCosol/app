import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  CROSS_CHECK_MAX_DOCUMENTS,
  CrossCheckSource,
  StatutoryEntryCrossCheckService,
  crossCheckFindings,
} from './statutory-entry-cross-check.service';
import { ENTRY_CATEGORIES } from './statutory-audit-entry.catalogue';

jest.mock('../ai/document-reading/document-content', () => ({
  readDocumentContent: jest.fn(),
}));
import { readDocumentContent } from '../ai/document-reading/document-content';
const readContent = readDocumentContent as jest.Mock;

const points = ENTRY_CATEGORIES[0].items;
const auditor: any = { userId: 'auditor', roleCode: 'AUDITOR' };

describe('cross-register findings', () => {
  const compared = [1, 2, 3].map(
    (number) =>
      ({
        number,
        itemId: points[number].id,
        serial: number,
        head: 'Head',
        filename: `doc-${number}.pdf`,
        read: 'TEXT',
        note: '',
      }) as CrossCheckSource,
  );

  it('keeps a contradiction between documents and names the documents', () => {
    expect(
      crossCheckFindings(
        [
          {
            title: 'Headcount differs',
            detail: 'Document 1 lists 140 workers; Document 3 pays PF for 132.',
            severity: 'HIGH',
            documents: [3, 1, 3],
          },
        ],
        compared,
      ),
    ).toEqual([
      {
        title: 'Headcount differs',
        detail: 'Document 1 lists 140 workers; Document 3 pays PF for 132.',
        severity: 'HIGH',
        documents: [
          {
            number: 1,
            filename: 'doc-1.pdf',
            itemId: points[1].id,
            serial: 1,
          },
          {
            number: 3,
            filename: 'doc-3.pdf',
            itemId: points[3].id,
            serial: 3,
          },
        ],
      },
    ]);
  });

  it('drops what is not a cross-document finding', () => {
    const one = (documents: unknown, extra: object = {}) =>
      crossCheckFindings(
        [{ title: 'T', detail: 'D', severity: 'LOW', documents, ...extra }],
        compared,
      );
    // One document only, an unknown document, or none at all.
    expect(one([2])).toEqual([]);
    expect(one([2, 9])).toEqual([]);
    expect(one('1,2')).toEqual([]);
    expect(one([1, 2], { title: '' })).toEqual([]);
    expect(one([1, 2], { detail: { text: 'x' } })).toEqual([]);
    expect(crossCheckFindings('nothing', compared)).toEqual([]);
    expect(crossCheckFindings([null, 'x', 4], compared)).toEqual([]);
  });

  it('lists the most serious first and treats an unknown severity as medium', () => {
    const result = crossCheckFindings(
      [
        { title: 'low', detail: 'd', severity: 'LOW', documents: [1, 2] },
        { title: 'odd', detail: 'd', severity: 'CRITICAL', documents: [1, 2] },
        { title: 'high', detail: 'd', severity: 'HIGH', documents: [2, 3] },
      ],
      compared,
    );
    expect(result.map((f) => `${f.title}:${f.severity}`)).toEqual([
      'high:HIGH',
      'odd:MEDIUM',
      'low:LOW',
    ]);
  });
});

describe('Statutory audit entry: cross-register check', () => {
  let session: any, docs: any[], stored: any, complete: jest.Mock;
  let entry: any, calls: string[];
  let service: StatutoryEntryCrossCheckService;
  const settle = () => (service as any).chain as Promise<void>;
  const doc = (n: number, digest = `d${n}`) => ({
    item_id: points[n].id,
    filename: `register-${n}.pdf`,
    digest,
  });

  beforeEach(() => {
    readContent.mockReset();
    readContent.mockImplementation(async (buffer: Buffer) => ({
      mode: 'TEXT',
      text: `content of ${buffer.toString()}`,
    }));
    session = { audit_mode: 'ONLINE' };
    docs = [doc(0), doc(1), doc(2)];
    stored = undefined;
    calls = [];
    complete = jest.fn(async () => ({
      model: 'test-model',
      content: JSON.stringify({
        summary: 'Three registers compared.',
        findings: [
          {
            title: 'Headcount differs',
            detail: 'Document 1 says 140, Document 2 says 132.',
            severity: 'HIGH',
            documents: [1, 2],
          },
          {
            title: 'About one document',
            detail: 'Document 3 is unsigned.',
            severity: 'LOW',
            documents: [3],
          },
        ],
      }),
    }));
    entry = {
      auditorSession: jest.fn(async () => session),
      clientOf: jest.fn(async () => 'client'),
    };
    const ds: any = {
      query: jest.fn(async (sql: string, params: any[] = []) => {
        calls.push(sql);
        if (sql.includes('md5(content)')) return docs;
        if (sql.startsWith('SELECT content'))
          return [{ content: Buffer.from(String(params[1])) }];
        if (sql.startsWith('SELECT state')) return stored ? [stored] : [];
        if (sql.startsWith('INSERT INTO audit_entry_cross_checks')) {
          stored = {
            state: 'QUEUED',
            source_token: params[1],
            sources: [],
            findings: [],
            summary: '',
            failure_reason: '',
            updated_at: new Date(),
          };
          return [];
        }
        if (sql.includes('UPDATE audit_entry_cross_checks')) {
          if (stored?.state === 'QUEUED' && stored.source_token === params[1])
            stored = {
              ...stored,
              state: params[2],
              sources: JSON.parse(params[3]),
              findings: JSON.parse(params[4]),
              summary: params[5],
              failure_reason: params[6],
              model: params[7],
              updated_at: new Date(),
            };
          return [];
        }
        return [];
      }),
    };
    service = new StatutoryEntryCrossCheckService(ds, entry, {
      completeWithTracking: complete,
    } as any);
  });

  it('masks an identity number on the way to the AI and in what it writes back', async () => {
    docs = [{ ...doc(0), filename: 'Aadhaar 2341 2341 2346.pdf' }, doc(1)];
    const row = 'Ravi | 100234567891 | XXXXXXXXXX6789 | HDFC0001234';
    readContent.mockResolvedValueOnce({ mode: 'TEXT', text: row });
    complete.mockResolvedValueOnce({
      model: 'm',
      content: JSON.stringify({
        summary: 'Compared the slips of Aadhaar 2341 2341 2346.',
        findings: [
          {
            title: 'Wage differs',
            detail: 'Aadhaar 234123412346 is paid twice.',
            severity: 'HIGH',
            documents: [1, 2],
          },
        ],
      }),
    });
    await service.run(auditor, 'audit');
    await settle();
    expect(complete.mock.calls[0][1]).not.toContain('2341 2341');
    expect(complete.mock.calls[0][1]).toContain(row);
    const view: any = await service.read(auditor, 'audit');
    expect(view.findings).toHaveLength(1);
    expect(view.summary + view.findings[0].detail).not.toMatch(/2341 ?2341/);
  });

  it('compares the documents of the audit and keeps only contradictions between them', async () => {
    expect(await service.run(auditor, 'audit')).toEqual({
      state: 'QUEUED',
      documents: 3,
      notCompared: 0,
      running: false,
    });
    expect(entry.auditorSession).toHaveBeenCalledWith(auditor, 'audit', true);
    await settle();
    const prompt: string = complete.mock.calls[0][1];
    expect(prompt).toContain('Document 1: register-0.pdf');
    expect(prompt).toContain('Document 3: register-2.pdf');
    expect(prompt).toContain(`content of ${points[1].id}`);
    const view: any = await service.read(auditor, 'audit');
    expect(view.state).toBe('READY');
    expect(view.stale).toBe(false);
    expect(view.summary).toBe('Three registers compared.');
    expect(view.findings).toHaveLength(1);
    expect(view.findings[0].documents.map((d: any) => d.filename)).toEqual([
      'register-0.pdf',
      'register-1.pdf',
    ]);
    expect(view.sources.map((s: any) => s.read)).toEqual([
      'TEXT',
      'TEXT',
      'TEXT',
    ]);
    expect(view.model).toBe('test-model');
  });

  it('marks the result out of date once a document is added or replaced', async () => {
    await service.run(auditor, 'audit');
    await settle();
    docs = [doc(0), doc(1), doc(2, 'replaced')];
    expect(((await service.read(auditor, 'audit')) as any).stale).toBe(true);
    docs = [doc(0), doc(1), doc(2), doc(3)];
    expect(((await service.read(auditor, 'audit')) as any).stale).toBe(true);
  });

  it('needs two different documents: the same file on two points is one', async () => {
    docs = [doc(0, 'same'), doc(1, 'same')];
    await expect(service.run(auditor, 'audit')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    session.audit_mode = 'PHYSICAL';
    docs = [doc(0)];
    await expect(service.run(auditor, 'audit')).rejects.toThrow(
      'onsite artifacts on at least two points',
    );
    expect(complete).not.toHaveBeenCalled();
    expect(calls.some((s) => s.startsWith('INSERT'))).toBe(false);
  });

  it('does not run on a submitted checklist or without AI', async () => {
    entry.auditorSession.mockRejectedValueOnce(
      new ConflictException('Audit entry already submitted'),
    );
    await expect(service.run(auditor, 'audit')).rejects.toBeInstanceOf(
      ConflictException,
    );
    const noAi = new StatutoryEntryCrossCheckService(
      { query: jest.fn() } as any,
      entry,
    );
    await expect(noAi.run(auditor, 'audit')).rejects.toThrow('not configured');
    expect(((await noAi.read(auditor, 'audit')) as any).configured).toBe(false);
  });

  it('does not queue a second check while one is running', async () => {
    stored = {
      state: 'QUEUED',
      source_token: 'x',
      updated_at: new Date(),
    };
    expect(await service.run(auditor, 'audit')).toEqual(
      expect.objectContaining({ state: 'QUEUED', running: true }),
    );
    await settle();
    expect(complete).not.toHaveBeenCalled();
    // One left behind by a restart can be run again, and reads as failed.
    stored.updated_at = new Date(Date.now() - 11 * 60 * 1000);
    const view: any = await service.read(auditor, 'audit');
    expect(view.state).toBe('FAILED');
    expect(view.failureReason).toContain('interrupted');
    expect(((await service.run(auditor, 'audit')) as any).running).toBe(false);
  });

  it('says so, and reports no findings, when fewer than two documents can be read', async () => {
    readContent.mockImplementation(async (buffer: Buffer) =>
      buffer.toString() === points[0].id
        ? { mode: 'TEXT', text: 'readable' }
        : { mode: 'NONE', reason: 'The file is password protected.' },
    );
    await service.run(auditor, 'audit');
    await settle();
    expect(complete).not.toHaveBeenCalled();
    const view: any = await service.read(auditor, 'audit');
    expect(view.state).toBe('FAILED');
    expect(view.failureReason).toContain('only one of the documents');
    expect(view.sources[1]).toEqual(
      expect.objectContaining({
        read: 'UNREADABLE',
        note: 'The file is password protected.',
      }),
    );
  });

  it('does not read an unusable AI reply as "nothing found"', async () => {
    complete.mockResolvedValueOnce({ model: 'm', content: 'Sorry, I cannot.' });
    await service.run(auditor, 'audit');
    await settle();
    let view: any = await service.read(auditor, 'audit');
    expect(view.state).toBe('FAILED');
    expect(view.failureReason).toContain('no usable result');
    complete.mockResolvedValueOnce({
      model: 'm',
      content: '{"summary":"ok"}',
    });
    await service.run(auditor, 'audit');
    await settle();
    view = await service.read(auditor, 'audit');
    expect(view.state).toBe('FAILED');
    // A reply with an empty list is a real "no contradictions".
    complete.mockResolvedValueOnce({
      model: 'm',
      content: '{"summary":"Nothing contradicts.","findings":[]}',
    });
    await service.run(auditor, 'audit');
    await settle();
    view = await service.read(auditor, 'audit');
    expect(view.state).toBe('READY');
    expect(view.findings).toEqual([]);
    expect(view.summary).toBe('Nothing contradicts.');
  });

  it('records why when the AI service does not answer', async () => {
    complete.mockImplementationOnce(async (_s, _u, _c, opts: any) => {
      opts.report.failure = 'ACCOUNT';
      return null;
    });
    await service.run(auditor, 'audit');
    await settle();
    const view: any = await service.read(auditor, 'audit');
    expect(view.state).toBe('FAILED');
    // In words, not the internal code.
    expect(view.failureReason).toContain('Tell your StatCo administrator');
    expect(view.failureReason).not.toContain('ACCOUNT');
  });

  it('reads the first twelve documents and lists the rest as not compared', async () => {
    docs = points.slice(0, CROSS_CHECK_MAX_DOCUMENTS + 2).map((_, n) => doc(n));
    expect(await service.run(auditor, 'audit')).toEqual(
      expect.objectContaining({
        documents: CROSS_CHECK_MAX_DOCUMENTS,
        notCompared: 2,
      }),
    );
    await settle();
    const view: any = await service.read(auditor, 'audit');
    expect(
      view.sources.filter((s: any) => s.read === 'NOT_COMPARED'),
    ).toHaveLength(2);
    expect(readContent).toHaveBeenCalledTimes(CROSS_CHECK_MAX_DOCUMENTS);
    expect(complete.mock.calls[0][1]).not.toContain(
      `Document ${CROSS_CHECK_MAX_DOCUMENTS + 1}:`,
    );
  });

  it('sends a scan as an image and limits how many', async () => {
    readContent.mockImplementation(async () => ({
      mode: 'VISION',
      images: ['data:a', 'data:b', 'data:c'],
    }));
    docs = [doc(0), doc(1), doc(2), doc(3)];
    await service.run(auditor, 'audit');
    await settle();
    expect(complete.mock.calls[0][3].images).toHaveLength(6);
    const view: any = await service.read(auditor, 'audit');
    expect(view.sources.map((s: any) => s.read)).toEqual([
      'IMAGE',
      'IMAGE',
      'IMAGE',
      'NOT_COMPARED',
    ]);
  });

  it('a result for an older request never overwrites a newer one', async () => {
    let release!: () => void;
    complete.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              model: 'old',
              content: '{"summary":"old run","findings":[]}',
            });
        }),
    );
    await service.run(auditor, 'audit');
    // While the first run waits on the model, the queued row is replaced.
    await new Promise((r) => setImmediate(r));
    stored = { ...stored, source_token: 'newer-request' };
    release();
    await settle();
    expect(stored.state).toBe('QUEUED');
    expect(stored.summary).toBe('');
  });

  it('shows "not run" when nothing is stored, and for an audit with no checklist yet', async () => {
    expect(await service.read(auditor, 'audit')).toEqual(
      expect.objectContaining({ state: 'NONE', available: 3, stale: false }),
    );
    entry.auditorSession.mockResolvedValueOnce(undefined);
    expect(await service.read(auditor, 'audit')).toEqual(
      expect.objectContaining({ state: 'NONE', available: 0 }),
    );
  });

  it('asks the reader to fit each document to the check budget, so closing pages are kept', async () => {
    readContent.mockImplementation(async () => ({
      mode: 'TEXT',
      text: 'Muster roll, total workers 140',
      pages: 40,
      partial: 'pages 1-6 and 39-40 of 40',
    }));
    await service.run(auditor, 'audit');
    await settle();
    expect(readContent).toHaveBeenCalledTimes(3);
    for (const call of readContent.mock.calls)
      expect(call[2]).toEqual({ maxChars: 6000 });
    const view: any = await service.read(auditor, 'audit');
    expect(view.sources[0].note).toBe(
      'Only part of the document was read (pages 1-6 and 39-40 of 40).',
    );
  });
});
