import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { AiDocumentCheckService } from './ai-document-check.service';
import { AiController } from './ai.controller';
import { ReqUser } from '../access/access-scope.service';

const DOC_ID = '11111111-1111-4111-8111-111111111111';
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(50)]);

const ROW = {
  id: DOC_ID,
  client_id: 'c1',
  branch_id: 'b1',
  contractor_user_id: 'u1',
  doc_type: 'CLRA Licence (Form VI)',
  title: 'Licence 2025-27',
  file_name: 'licence.pdf',
  file_path: 'contractor-documents/x.pdf',
  expiry_date: null,
  period_month: '2026-12',
  client_name: 'Vedha Industries',
  branch_name: 'Hyderabad Plant',
  contractor_name: 'ABC Manpower',
};

const AI_REPLY = JSON.stringify({
  fields: {
    documentType: { value: 'Form VI Licence', confidence: 0.9 },
    entityName: { value: 'ABC Manpower Services Pvt Ltd', confidence: 0.9 },
    validTo: { value: '2027-03-31', confidence: 0.95 },
  },
  expectedTypeMatch: 'YES',
  expectedTypeMatchConfidence: 0.9,
  legibility: 'CLEAR',
  summary: 'Form VI licence for ABC Manpower, valid to 2027-03-31',
});

function setup(opts: { ready?: boolean; reply?: string | null } = {}) {
  const saved: any[] = [];
  const dataSource = { query: jest.fn().mockResolvedValue([ROW]) };
  const repo = {
    create: jest.fn((x) => ({ id: 'check-1', createdAt: new Date(), ...x })),
    save: jest.fn(async (x) => {
      saved.push({ ...x });
      return x;
    }),
    findOne: jest.fn().mockResolvedValue(null),
  };
  const requestLog = {
    createRequest: jest.fn().mockResolvedValue({ id: 'req-1' }),
    updateRequestStatus: jest.fn(),
    completeRequest: jest.fn(),
    failRequest: jest.fn(),
  };
  const aiCore = {
    isReady: jest.fn().mockResolvedValue(opts.ready ?? true),
    completeWithTracking: jest.fn().mockResolvedValue(
      opts.reply === null
        ? null
        : {
            content: opts.reply ?? AI_REPLY,
            model: 'gpt-4.1-mini',
            promptTokens: 100,
            completionTokens: 50,
          },
    ),
  };
  const service = new AiDocumentCheckService(
    dataSource as any,
    repo as any,
    requestLog as any,
    aiCore as any,
  );
  service.readers = {
    pdfText: jest.fn().mockResolvedValue({
      text: 'FORM VI licence ABC Manpower Services valid upto 31/03/2027 '.repeat(
        4,
      ),
      total: 1,
    }),
    ocr: jest.fn(),
  };
  jest.spyOn(service as any, 'readStoredFile').mockResolvedValue(PDF);
  return { service, dataSource, repo, requestLog, aiCore, saved };
}

describe('AiDocumentCheckService', () => {
  it('reads the file, extracts fields and stores them on the check', async () => {
    const { service, aiCore, requestLog, saved } = setup();
    const out = await service.checkDocument(DOC_ID, 'reviewer');

    const [, userPrompt, , call] = aiCore.completeWithTracking.mock.calls[0];
    expect(userPrompt).toContain('FORM VI licence ABC Manpower');
    expect(call.images).toBeUndefined();
    expect(out.contentRead).toBe(true);
    expect(out.extractionMode).toBe('TEXT');
    expect(out.extracted?.validTo.value).toBe('2027-03-31');
    expect(out.aiAnalysis).toContain('valid to 2027-03-31');
    // validity found but no expiry recorded → LOW suggestion only
    expect(out.issues.map((i) => i.code)).toEqual(['MISSING_EXPIRY']);
    expect(out.result).toBe('PASS');
    expect(saved[0]).toEqual(
      expect.objectContaining({
        documentId: DOC_ID,
        source: 'CONTRACTOR',
        extractionMode: 'TEXT',
        extractedFields: expect.objectContaining({ legibility: 'CLEAR' }),
      }),
    );
    // Logged through the request log, and the content is never logged.
    expect(requestLog.createRequest).toHaveBeenCalled();
    expect(JSON.stringify(requestLog.createRequest.mock.calls)).not.toContain(
      'FORM VI licence ABC',
    );
    expect(requestLog.completeRequest).toHaveBeenCalledWith(
      'req-1',
      expect.anything(),
      expect.objectContaining({ model: 'gpt-4.1-mini' }),
    );
  });

  it('sends images as vision input', async () => {
    const { service, aiCore } = setup();
    (service as any).readStoredFile.mockResolvedValue(
      Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(20)]),
    );
    const out = await service.checkDocument(DOC_ID);
    const call = aiCore.completeWithTracking.mock.calls[0][3];
    expect(call.images[0]).toMatch(/^data:image\/jpeg;base64,/);
    expect(out.extractionMode).toBe('VISION');
  });

  it('never changes the document record (reads only)', async () => {
    const { service, dataSource } = setup();
    await service.checkDocument(DOC_ID);
    for (const [sql] of dataSource.query.mock.calls)
      expect(sql).not.toMatch(/\b(UPDATE|INSERT|DELETE)\b/i);
  });

  it('falls back to rule checks with no error when AI is off', async () => {
    const { service, aiCore } = setup({ ready: false });
    const out = await service.checkDocument(DOC_ID);
    expect(aiCore.completeWithTracking).not.toHaveBeenCalled();
    expect(out.aiAvailable).toBe(false);
    expect(out.contentRead).toBe(false);
    expect(out.result).toBe('PASS');
  });

  it('a failed or unusable AI reply is "not checked", never a pass, and never blamed on the file', async () => {
    for (const [reply, code] of [
      [null, 'AI_SERVICE_FAILED'],
      ['not json', 'AI_REPLY_UNUSABLE'],
    ] as const) {
      const { service, repo } = setup({ reply });
      const out = await service.checkDocument(DOC_ID);
      expect(out.contentRead).toBe(false);
      expect(out.extracted).toBeNull();
      expect(out.result).toBe('PENDING');
      expect(out.issues.map((i) => i.code)).toContain(code);
      expect(out.issues.map((i) => i.code)).not.toContain('AI_NOT_READ');
      expect(out.notReadReason).toMatch(/not a problem with the file/);
      expect(repo.save.mock.calls[0][0].result).toBe('PENDING');
    }
  });

  it('tells the reviewer and the model when only part of a long file was read', async () => {
    const { service, aiCore } = setup();
    service.readers = {
      pdfText: jest.fn().mockResolvedValue({
        text: '',
        total: 60,
        pages: [
          ...Array.from({ length: 40 }, (_, i) => ({
            num: i + 1,
            text: `Register of wages page ${i + 1} ${'x'.repeat(900)}`,
          })),
          { num: 60, text: 'Certified correct. Signed and sealed.' },
        ],
      }),
      ocr: jest.fn(),
    };
    const out = await service.checkDocument(DOC_ID);
    expect(out.contentRead).toBe(true);
    const note = out.issues.find((i) => i.code === 'AI_PARTLY_READ');
    expect(note?.severity).toBe('LOW');
    expect(note?.message).toMatch(/of 60 were read; the other \d+ were not/);
    // A "partly read" note alone does not turn a clean check into a warning.
    expect(out.result).toBe('PASS');
    const prompt = aiCore.completeWithTracking.mock.calls[0][1] as string;
    expect(prompt).toMatch(/Only part of the file is included below/);
    expect(prompt).toContain('Signed and sealed');
  });

  it('reads an Excel register through the sheet reader', async () => {
    const { service, aiCore } = setup();
    jest
      .spyOn(service as any, 'readStoredFile')
      .mockResolvedValue(
        Buffer.concat([
          Buffer.from([0x50, 0x4b, 0x03, 0x04]),
          Buffer.alloc(64),
        ]),
      );
    service.readers = {
      pdfText: jest.fn(),
      ocr: jest.fn(),
      sheets: jest.fn().mockResolvedValue({
        sheets: [
          {
            name: 'Wage Register',
            rows: [
              'FORM XVII - REGISTER OF WAGES',
              'Contractor | ABC Manpower Services',
            ],
            rowCount: 2,
            countIsExact: true,
          },
        ],
        sheetCount: 1,
      }),
    };
    const out = await service.checkDocument(DOC_ID);
    expect(out.contentRead).toBe(true);
    expect(out.extractionMode).toBe('TEXT');
    expect(out.issues.map((i) => i.code)).not.toContain('AI_PARTLY_READ');
    expect(aiCore.completeWithTracking.mock.calls[0][1]).toContain(
      'FORM XVII - REGISTER OF WAGES',
    );
  });

  it('says so when the AI account, not the file, is the problem', async () => {
    const { service, aiCore } = setup({ reply: null });
    aiCore.completeWithTracking.mockImplementation(
      async (_s: string, _u: string, _c: unknown, opts: any) => {
        opts.report.failure = 'ACCOUNT';
        return null;
      },
    );
    const out = await service.checkDocument(DOC_ID);
    expect(out.result).toBe('PENDING');
    expect(out.issues.map((i) => i.code)).toContain('AI_SERVICE_ACCOUNT');
  });

  it('does nothing after upload when AI is off (uploads unchanged)', async () => {
    const { service, repo, requestLog } = setup({ ready: false });
    await expect(
      service.checkAfterUpload('CONTRACTOR', DOC_ID, 'u1'),
    ).resolves.toBeNull();
    expect(repo.save).not.toHaveBeenCalled();
    expect(requestLog.createRequest).not.toHaveBeenCalled();
  });

  it('pre-check with AI off says so and stores nothing', async () => {
    const { service, repo } = setup({ ready: false });
    const out = await service.precheckUpload({
      source: 'CONTRACTOR',
      buffer: PDF,
      createdBy: 'u1',
      clientId: 'c1',
      branchId: 'b1',
      docType: 'Form VI',
    });
    expect(out.aiAvailable).toBe(false);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('attaches the uploader pre-check to the saved document without a second AI call', async () => {
    const { service, repo, aiCore } = setup();
    const pre = await service.precheckUpload({
      source: 'CONTRACTOR',
      buffer: PDF,
      createdBy: 'u1',
      clientId: 'c1',
      branchId: 'b1',
      contractorUserId: 'u1',
      docType: 'CLRA Licence (Form VI)',
      periodMonth: '2026-12',
    });
    expect(pre.documentId).toBeNull();
    expect(aiCore.completeWithTracking).toHaveBeenCalledTimes(1);

    const pending = repo.save.mock.calls[0][0];
    repo.findOne.mockResolvedValue(pending);
    const after = await service.checkAfterUpload('CONTRACTOR', DOC_ID, 'u1');
    expect(aiCore.completeWithTracking).toHaveBeenCalledTimes(1);
    expect(after?.documentId).toBe(DOC_ID);
    expect(repo.findOne.mock.calls[0][0].where).toEqual(
      expect.objectContaining({
        createdBy: 'u1',
        fileSha256: expect.any(String),
      }),
    );
  });

  it('flags a document for a different establishment', async () => {
    const { service } = setup({
      reply: AI_REPLY.replace(
        'ABC Manpower Services Pvt Ltd',
        'XYZ Securities',
      ),
    });
    const out = await service.checkDocument(DOC_ID);
    expect(out.issues.map((i) => i.code)).toContain('AI_NAME_MISMATCH');
    expect(out.result).toBe('WARN');
  });

  it('loads branch documents from branch_documents', async () => {
    const { service, dataSource } = setup();
    await service.checkDocument(DOC_ID, undefined, 'BRANCH');
    expect(dataSource.query.mock.calls[0][0]).toContain(
      'FROM branch_documents',
    );
  });

  it('treats a non-uuid id as not found without querying', async () => {
    const { service, dataSource } = setup();
    await expect(service.checkDocument('nope')).rejects.toThrow(
      NotFoundException,
    );
    expect(dataSource.query).not.toHaveBeenCalled();
  });
});

describe('AI document check scope', () => {
  const user = { userId: 'crm', id: 'crm', roleCode: 'CRM' } as ReqUser;
  function controller(access: any, docs: any) {
    return new AiController(
      {} as any,
      {} as any,
      {} as any,
      { isReady: jest.fn().mockResolvedValue(true) } as any,
      {} as any,
      docs,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      access,
    );
  }

  it('refuses another client’s branch document before reading it', async () => {
    const access = {
      assertDocumentInScope: jest
        .fn()
        .mockRejectedValue(new ForbiddenException()),
    };
    const docs = {
      documentOwner: jest
        .fn()
        .mockResolvedValue({ clientId: 'other', branchId: 'b9' }),
      checkDocument: jest.fn(),
      latestCheck: jest.fn(),
    };
    const c = controller(access, docs);
    await expect(c.runDocumentCheck(DOC_ID, user, 'BRANCH')).rejects.toThrow(
      ForbiddenException,
    );
    await expect(c.latestDocumentCheck(DOC_ID, user, 'BRANCH')).rejects.toThrow(
      ForbiddenException,
    );
    expect(docs.documentOwner).toHaveBeenCalledWith(DOC_ID, 'BRANCH');
    expect(docs.checkDocument).not.toHaveBeenCalled();
    expect(docs.latestCheck).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown document and rejects a bad source', async () => {
    const docs = { documentOwner: jest.fn().mockResolvedValue(null) };
    const c = controller({ assertDocumentInScope: jest.fn() }, docs);
    await expect(c.latestDocumentCheck(DOC_ID, user)).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      c.latestDocumentCheck(DOC_ID, user, 'EMPLOYEE'),
    ).rejects.toThrow('source must be CONTRACTOR or BRANCH');
  });

  it('returns the latest check inside scope', async () => {
    const access = { assertDocumentInScope: jest.fn() };
    const docs = {
      documentOwner: jest
        .fn()
        .mockResolvedValue({ clientId: 'c1', branchId: 'b1' }),
      latestCheck: jest.fn().mockResolvedValue({ id: 'check-1' }),
    };
    const res = await controller(access, docs).latestDocumentCheck(
      DOC_ID,
      user,
    );
    expect(access.assertDocumentInScope).toHaveBeenCalledWith(user, {
      clientId: 'c1',
      branchId: 'b1',
    });
    expect(res).toEqual({ aiAvailable: true, check: { id: 'check-1' } });
  });
});
