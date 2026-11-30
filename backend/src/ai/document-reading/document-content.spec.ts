import {
  ContentReaders,
  MAX_IMAGE_BYTES,
  MAX_TEXT_CHARS,
  readDocumentContent,
} from './document-content';

const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(100)]);
const PNG = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  Buffer.alloc(100),
]);
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff]),
  Buffer.alloc(100),
]);

function readers(over: Partial<ContentReaders> = {}): ContentReaders {
  return {
    pdfText: jest.fn().mockResolvedValue({
      text: 'FORM VI Licence issued to ABC Manpower valid till 31-03-2027 '.repeat(
        5,
      ),
      total: 2,
    }),
    ocr: jest.fn().mockResolvedValue([]),
    ...over,
  };
}

describe('readDocumentContent', () => {
  it('uses the text of a text PDF and does not OCR it', async () => {
    const ocr = jest.fn();
    const r = readers({ ocr });
    const c = await readDocumentContent(PDF, r);
    expect(c.mode).toBe('TEXT');
    expect(ocr).not.toHaveBeenCalled();
  });

  it('caps the text sent to the model', async () => {
    const r = readers({
      pdfText: jest
        .fn()
        .mockResolvedValue({ text: 'A1 '.repeat(20_000), total: 3 }),
    });
    const c = await readDocumentContent(PDF, r);
    expect(c.mode === 'TEXT' && c.text.length).toBeLessThanOrEqual(
      MAX_TEXT_CHARS,
    );
  });

  it('falls back to local OCR for a scanned PDF', async () => {
    const r = readers({
      pdfText: jest.fn().mockResolvedValue({ text: '  \n ', total: 1 }),
      ocr: jest.fn().mockResolvedValue([
        {
          page: 1,
          text: 'Registration Certificate Shops and Establishments ABC',
          tsv: '',
          confidence: 80,
        },
      ]),
    });
    const c = await readDocumentContent(PDF, r);
    expect(c.mode).toBe('OCR');
  });

  it('reports why a scan could not be read (busy worker)', async () => {
    const r = readers({
      pdfText: jest.fn().mockResolvedValue({ text: '', total: 1 }),
      ocr: jest
        .fn()
        .mockRejectedValue(new Error('OCR busy; retry comparison shortly')),
    });
    const c = await readDocumentContent(PDF, r);
    expect(c).toEqual({ mode: 'NONE', reason: expect.stringMatching(/busy/) });
  });

  it('sends PNG/JPEG as one vision image, decided by magic bytes', async () => {
    const png = await readDocumentContent(PNG, readers());
    expect(png.mode === 'VISION' && png.images[0]).toMatch(
      /^data:image\/png;base64,/,
    );
    const jpg = await readDocumentContent(JPEG, readers());
    expect(jpg.mode === 'VISION' && jpg.images[0]).toMatch(
      /^data:image\/jpeg;base64,/,
    );
  });

  it('refuses oversized images and unknown file types', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)]);
    expect((await readDocumentContent(big, readers())).mode).toBe('NONE');
    expect(
      (await readDocumentContent(Buffer.from('PK\u0003\u0004xlsx'), readers()))
        .mode,
    ).toBe('NONE');
  });
});
