import {
  ContentReaders,
  MAX_IMAGE_BYTES,
  MAX_TEXT_CHARS,
  fitPdfPages,
  fitSheets,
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
  it('retains the UAN when extracting a register row with an unlabelled bank account', async () => {
    const row = 'Ravi | 100234567891 | 50100123456789 | HDFC0001234';
    const result = await readDocumentContent(
      PDF,
      readers({
        pdfText: jest.fn().mockResolvedValue({
          text: ['Monthly wages and contribution register', row, row, row].join(
            '\n',
          ),
          total: 1,
        }),
      }),
    );
    expect(result.mode).toBe('TEXT');
    if (result.mode !== 'TEXT') return;
    expect(result.text).toContain(
      'Ravi | 100234567891 | XXXXXXXXXX6789 | HDFC0001234',
    );
    expect(result.text).not.toContain('50100123456789');
  });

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
    expect(
      await readDocumentContent(Buffer.from('plain text'), readers()),
    ).toEqual({
      mode: 'NONE',
      reason: 'Only PDF, Excel (.xlsx), PNG and JPEG files are read',
    });
  });
});

const XLSX = Buffer.concat([
  Buffer.from([0x50, 0x4b, 0x03, 0x04]),
  Buffer.alloc(100),
]);
const XLS = Buffer.concat([
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0]),
  Buffer.alloc(100),
]);
const sheet = (name: string, rows: number, kept = rows, exact = true) => ({
  name,
  rows: Array.from(
    { length: kept },
    (_, i) => `${i + 1} | Employee ${i + 1} | 26 | 15000`,
  ),
  rowCount: rows,
  countIsExact: exact,
});

describe('readDocumentContent: Excel', () => {
  it('reads a small workbook whole, with no "partly read" note', async () => {
    const sheets = jest.fn().mockResolvedValue({
      sheets: [sheet('Wages', 12), sheet('Summary', 2)],
      sheetCount: 2,
    });
    const c = await readDocumentContent(XLSX, readers({ sheets }));
    expect(c.mode).toBe('TEXT');
    if (c.mode !== 'TEXT') return;
    expect(c.text).toContain('[Sheet "Wages": 12 rows]');
    expect(c.text).toContain('12 | Employee 12 | 26 | 15000');
    expect(c.text).toContain('[Sheet "Summary": 2 rows]');
    expect(c.partial).toBeUndefined();
    expect(c.pages).toBe(2);
  });

  it('says which rows and sheets of a large workbook were not read', async () => {
    const sheets = jest.fn().mockResolvedValue({
      sheets: [sheet('Wages', 1246, 150), sheet('Muster', 200000, 150, false)],
      sheetCount: 9,
    });
    const c = await readDocumentContent(XLSX, readers({ sheets }));
    if (c.mode !== 'TEXT') throw new Error('expected text');
    expect(c.text.length).toBeLessThanOrEqual(MAX_TEXT_CHARS);
    expect(c.partial).toMatch(/sheet "Wages": the first 150 of 1246 rows/);
    expect(c.partial).toMatch(
      /sheet "Muster": the first 150 of more than 200000 rows/,
    );
    expect(c.partial).toMatch(/7 further sheet\(s\) were not opened/);
  });

  it('says so when a row lost a long cell or its right-hand columns, even in a tiny workbook', async () => {
    const sheets = jest.fn().mockResolvedValue({
      sheets: [
        {
          name: 'Licence',
          rows: [
            'Licence | CLRA/HYD/2024/00417',
            'Remarks | a very long cell that was cu',
          ],
          cutRows: [1],
          rowCount: 2,
          countIsExact: true,
        },
      ],
      sheetCount: 1,
    });
    const c = await readDocumentContent(XLSX, readers({ sheets }));
    if (c.mode !== 'TEXT') throw new Error('expected text');
    expect(c.partial).toBe(
      'sheet "Licence": 1 row(s) were shortened (long cells or many columns)',
    );
  });

  it('shares the text budget between sheets so a long first sheet does not crowd out the rest', () => {
    const fitted = fitSheets(
      {
        sheets: [sheet('A', 150), sheet('B', 150), sheet('C', 3)],
        sheetCount: 3,
      },
      3000,
    );
    expect(fitted.text.length).toBeLessThanOrEqual(3000);
    expect(fitted.text).toContain('[Sheet "B": first');
    expect(fitted.text).toContain('[Sheet "C": 3 rows]');
  });

  it('gives a plain reason for a zip that is not a workbook, a busy reader, an empty workbook and old .xls', async () => {
    const failing = (message: string) =>
      readers({ sheets: jest.fn().mockRejectedValue(new Error(message)) });
    expect(
      await readDocumentContent(
        XLSX,
        failing('The workbook could not be read'),
      ),
    ).toEqual({
      mode: 'NONE',
      reason: expect.stringMatching(/could not be opened as an Excel workbook/),
    });
    expect(
      await readDocumentContent(XLSX, failing('Sheet reader busy')),
    ).toEqual({
      mode: 'NONE',
      reason: expect.stringMatching(/busy/),
    });
    expect(
      await readDocumentContent(
        XLSX,
        readers({
          sheets: jest
            .fn()
            .mockResolvedValue({ sheets: [sheet('Empty', 0)], sheetCount: 1 }),
        }),
      ),
    ).toEqual({ mode: 'NONE', reason: 'The workbook has no readable rows' });
    const sheets = jest.fn();
    expect(await readDocumentContent(XLS, readers({ sheets }))).toEqual({
      mode: 'NONE',
      reason: expect.stringMatching(/\.xls, \.doc/),
    });
    expect(sheets).not.toHaveBeenCalled();
  });
});

describe('readDocumentContent: long documents', () => {
  const page = (num: number, extra = '') => ({
    num,
    text: `Page ${num} wages paid to employees for the month ${'x'.repeat(900)} ${extra}`,
  });

  it('sends every page of a document that fits', async () => {
    const pages = Array.from({ length: 8 }, (_, i) => page(i + 1));
    const c = await readDocumentContent(
      PDF,
      readers({
        pdfText: jest.fn().mockResolvedValue({ text: '', total: 8, pages }),
      }),
    );
    if (c.mode !== 'TEXT') throw new Error('expected text');
    expect(c.partial).toBeUndefined();
    expect(c.text).toContain('[Page 1]');
    expect(c.text).toContain('[Page 8]');
    expect(c.pages).toBe(8);
  });

  it('keeps the opening and the closing pages of a long document and says what was left out', async () => {
    // 60 pages; the reader opened 1-40 and the last two.
    const pages = [
      ...Array.from({ length: 40 }, (_, i) => page(i + 1)),
      page(59),
      page(60, 'SIGNED-AND-SEALED'),
    ];
    const c = await readDocumentContent(
      PDF,
      readers({
        pdfText: jest.fn().mockResolvedValue({ text: '', total: 60, pages }),
      }),
    );
    if (c.mode !== 'TEXT') throw new Error('expected text');
    expect(c.text.length).toBeLessThanOrEqual(MAX_TEXT_CHARS);
    expect(c.text).toContain('[Page 1]');
    expect(c.text).toContain('SIGNED-AND-SEALED');
    expect(c.text).toMatch(/page\(s\) in between are not included/);
    expect(c.partial).toMatch(
      /^pages 1-\d+ and 59-60 of 60 were read; the other \d+ were not$/,
    );
    expect(c.pages).toBe(60);
  });

  it('uses a larger budget when the caller allows one', () => {
    const pages = Array.from({ length: 30 }, (_, i) => page(i + 1));
    const small = fitPdfPages(pages, 30, 6000);
    const large = fitPdfPages(pages, 30, 20000);
    expect(small.text.length).toBeLessThanOrEqual(6000);
    expect(large.text.length).toBeGreaterThan(small.text.length);
    expect(large.text.length).toBeLessThanOrEqual(20000);
  });

  it('never repeats a page as both opening and closing, and handles a single huge page', () => {
    const one = fitPdfPages([{ num: 1, text: 'word '.repeat(10000) }], 1, 5000);
    expect(one.text.length).toBeLessThanOrEqual(5000);
    expect(one.partial).toMatch(/all 1 pages were opened/);
    const two = fitPdfPages([page(1), page(2)], 2, 1200);
    expect((two.text.match(/\[Page 2\]/g) || []).length).toBe(1);
  });

  it('reads the first pages of a long scan and says how many were not read', async () => {
    const ocrPage = (n: number) => ({
      page: n,
      text: `Scanned register page ${n} with wages and attendance`,
      tsv: '',
      confidence: 80,
    });
    const c = await readDocumentContent(
      PDF,
      readers({
        pdfText: jest
          .fn()
          .mockResolvedValue({ text: '', total: 24, pages: [] }),
        ocr: jest.fn().mockResolvedValue({
          pages: [1, 2, 3, 4, 5].map(ocrPage),
          total: 24,
        }),
      }),
    );
    if (c.mode !== 'OCR') throw new Error('expected OCR');
    expect(c.pages).toBe(24);
    expect(c.partial).toBe(
      'the first 5 of 24 scanned pages were read; the other 19 were not',
    );
  });
});

describe('readDocumentContent and identity numbers', () => {
  const row =
    'Ravi Kumar, Aadhaar 2341 2341 2346, A/c No: 50100123456789, UAN 100234567891, wages 18,500. ';
  it('masks Aadhaar and bank account numbers in the text given to the model', async () => {
    const c = await readDocumentContent(
      PDF,
      readers({
        pdfText: jest.fn().mockResolvedValue({ text: row.repeat(3), total: 1 }),
      }),
    );
    expect(c.mode).toBe('TEXT');
    if (c.mode !== 'TEXT') return;
    expect(c.text).toContain('Aadhaar XXXX XXXX 2346');
    expect(c.text).toContain('A/c No: XXXXXXXXXX6789');
    expect(c.text).not.toContain('2341 2341 2346');
    expect(c.text).not.toContain('50100123456789');
    // What an audit compares is still there.
    expect(c.text).toContain('UAN 100234567891');
    expect(c.text).toContain('wages 18,500');
  });
  it('masks the text read from a scan as well', async () => {
    const c = await readDocumentContent(
      PDF,
      readers({
        pdfText: jest.fn().mockResolvedValue({ text: '', total: 1 }),
        ocr: jest.fn().mockResolvedValue([{ text: row.repeat(2) }]),
      }),
    );
    expect(c.mode).toBe('OCR');
    if (c.mode !== 'OCR') return;
    expect(c.text).toContain('XXXX XXXX 2346');
    expect(c.text).not.toContain('50100123456789');
  });
  it('keeps the numbers only for a caller that asks for them', async () => {
    const c = await readDocumentContent(
      PDF,
      readers({
        pdfText: jest.fn().mockResolvedValue({ text: row.repeat(3), total: 1 }),
      }),
      { keepIdentityNumbers: true },
    );
    expect(c.mode === 'TEXT' && c.text).toContain('2341 2341 2346');
  });
});
