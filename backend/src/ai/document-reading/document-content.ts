/**
 * Turn an uploaded file into something the model can read, sending no more
 * than needed:
 *  - text PDF    → text of its pages; a long one keeps its opening pages and
 *                  its last pages, and says which pages were left out
 *  - scanned PDF → local OCR text (offline worker, the first 5 pages)
 *  - Excel .xlsx → the first rows of each sheet (offline worker)
 *  - PNG / JPEG  → one image for vision input (capped size)
 *  - anything else → not read (the rule checks still run)
 *
 * Whenever only part of a file is read, `partial` says which part, so the
 * reviewer is never told a file was checked when most of it was not.
 */
import { PDFParse } from 'pdf-parse';
import { runLocalOcr } from '../../payroll-reconciliation/local-ocr';
import type { OcrPage } from '../../payroll-reconciliation/ocr-table';
import { runLocalSheetReader, WorkbookPreview } from './local-sheet-reader';
import { maskIdentityNumbers } from '../../common/identity-mask';

export type ExtractionMode = 'TEXT' | 'OCR' | 'VISION' | 'NONE';

export type DocumentContent =
  | {
      mode: 'TEXT' | 'OCR';
      text: string;
      pages: number;
      /** Set when only part of the file was read: which part, in words. */
      partial?: string;
    }
  | { mode: 'VISION'; images: string[] }
  | { mode: 'NONE'; reason: string };

/** Pages of a text PDF opened from the start; the last pages are added to these. */
export const MAX_PDF_TEXT_PAGES = 40;
/** Closing pages always opened: signatures, totals and validity sit there. */
export const PDF_TAIL_PAGES = 2;
/** Characters of document text sent to the model. */
export const MAX_TEXT_CHARS = 12_000;
/** Share of the text budget kept for the closing pages of a long PDF. */
const TAIL_SHARE = 0.25;
/** Below this many letters/digits a PDF is treated as a scan. */
export const MIN_PDF_TEXT_CHARS = 80;
/** Largest image sent as vision input. */
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export interface PdfPageText {
  num: number;
  text: string;
}

export interface ContentReaders {
  /**
   * Text of a PDF. `pages` (per page, in order) lets a long document be
   * fitted page by page; without it `text` is used as one block.
   */
  pdfText(
    buffer: Buffer,
  ): Promise<{ text: string; total: number; pages?: PdfPageText[] }>;
  /** OCR of a scan. `total` is the page count when only some were read. */
  ocr(buffer: Buffer): Promise<OcrPage[] | { pages: OcrPage[]; total: number }>;
  /** First rows of each sheet of an .xlsx workbook. */
  sheets?(buffer: Buffer): Promise<WorkbookPreview>;
}

async function pdfTextPages(
  buffer: Buffer,
): Promise<{ text: string; total: number; pages: PdfPageText[] }> {
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    const head = await parser.getText({ first: MAX_PDF_TEXT_PAGES });
    const total = head.total ?? 0;
    const pages: PdfPageText[] = (head.pages ?? []).map((p) => ({
      num: p.num,
      text: p.text ?? '',
    }));
    if (total > MAX_PDF_TEXT_PAGES) {
      const from = Math.max(MAX_PDF_TEXT_PAGES + 1, total - PDF_TAIL_PAGES + 1);
      const wanted: number[] = [];
      for (let n = from; n <= total; n++) wanted.push(n);
      const tail = await parser.getText({ partial: wanted });
      for (const p of tail.pages ?? [])
        pages.push({ num: p.num, text: p.text ?? '' });
    }
    return { text: head.text ?? '', total, pages };
  } finally {
    await parser.destroy();
  }
}

export const defaultReaders: ContentReaders = {
  pdfText: pdfTextPages,
  ocr: (buffer) => runLocalOcr(buffer, { firstPagesOnly: true }),
  sheets: runLocalSheetReader,
};

type FileKind = 'pdf' | 'png' | 'jpeg' | 'zip' | 'ole' | 'other';

/** By magic bytes only: the declared type and extension are client-controlled. */
function kindOf(buffer: Buffer): FileKind {
  if (buffer.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (
    buffer.length > 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return 'png';
  if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8)
    return 'jpeg';
  // .xlsx (and .docx, .zip): told apart by opening it as a workbook.
  if (
    buffer.length > 4 &&
    buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
  )
    return 'zip';
  // Legacy Office (.xls, .doc).
  if (
    buffer.length > 4 &&
    buffer.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))
  )
    return 'ole';
  return 'other';
}

function tidy(text: string): string {
  return text
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function meaningfulChars(text: string): number {
  return (text.match(/[A-Za-z0-9]/g) || []).length;
}

/** "1-6" / "1-6 and 59-60" for a sorted list of page numbers. */
function pageRanges(nums: number[]): string {
  const ranges: string[] = [];
  for (let i = 0; i < nums.length; i++) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
    ranges.push(i === j ? `${nums[i]}` : `${nums[i]}-${nums[j]}`);
    i = j;
  }
  return ranges.length > 1
    ? `${ranges.slice(0, -1).join(', ')} and ${ranges[ranges.length - 1]}`
    : ranges[0] || '';
}

/**
 * Fit a PDF's pages into the text budget: opening pages in order, then the
 * closing pages, with a marker where pages were left out.
 */
export function fitPdfPages(
  pages: PdfPageText[],
  total: number,
  maxChars: number,
): { text: string; partial?: string } {
  const all = pages
    .map((p) => ({ num: p.num, text: tidy(p.text) }))
    .filter((p) => p.text);
  const label = (p: { num: number; text: string }) =>
    `[Page ${p.num}]\n${p.text}`;
  const whole = all.map(label).join('\n\n');
  const everyPageOpened = pages.length >= total;
  if (whole.length <= maxChars && everyPageOpened)
    return { text: all.length > 1 ? whole : all[0]?.text || '' };

  // Closing pages first, so the opening pages get whatever is left.
  const tailBudget = Math.floor(maxChars * TAIL_SHARE);
  const tail: { num: number; text: string; cut: boolean }[] = [];
  let tailUsed = 0;
  for (let i = all.length - 1; i >= 1 && tail.length < PDF_TAIL_PAGES; i--) {
    const room = tailBudget - tailUsed;
    if (room < 200) break;
    // The end of a closing page matters most (signature, totals).
    const cut = all[i].text.length > room;
    const text = cut ? all[i].text.slice(-room) : all[i].text;
    tail.unshift({ num: all[i].num, text, cut });
    tailUsed += text.length + 20;
  }
  const tailNums = new Set(tail.map((p) => p.num));
  const head: { num: number; text: string; cut: boolean }[] = [];
  let headUsed = 0;
  const headBudget = maxChars - tailUsed - 80;
  for (const p of all) {
    if (tailNums.has(p.num)) break;
    const room = headBudget - headUsed;
    if (room < 200) break;
    const cut = p.text.length > room;
    head.push({ num: p.num, text: cut ? p.text.slice(0, room) : p.text, cut });
    headUsed += Math.min(p.text.length, room) + 20;
    if (cut) break;
  }
  const nums = [...head, ...tail].map((p) => p.num);
  const skipped = total - nums.length;
  const shortened = [...head, ...tail].some((p) => p.cut);
  const parts = [head.map(label).join('\n\n')];
  if (skipped > 0 && tail.length)
    parts.push(`[… ${skipped} page(s) in between are not included …]`);
  parts.push(tail.map(label).join('\n\n'));
  const text = parts.filter(Boolean).join('\n\n').slice(0, maxChars);
  if (skipped > 0)
    return {
      text,
      partial: `pages ${pageRanges(nums)} of ${total} were read; the other ${skipped} were not`,
    };
  return shortened
    ? {
        text,
        partial: `all ${total} pages were opened, but some of the text was left out to fit`,
      }
    : { text };
}

/** Text of a workbook preview, sharing the budget between its sheets. */
export function fitSheets(
  book: WorkbookPreview,
  maxChars: number,
): { text: string; partial?: string } {
  const sheets = book.sheets.filter((s) => s.rows.length);
  if (!sheets.length) return { text: '' };
  const perSheet = Math.max(400, Math.floor(maxChars / sheets.length) - 80);
  const notes: string[] = [];
  const blocks = sheets.map((s) => {
    const kept: string[] = [];
    let used = 0;
    for (const row of s.rows) {
      if (used + row.length + 1 > perSheet) break;
      kept.push(row);
      used += row.length + 1;
    }
    const count = s.countIsExact ? `${s.rowCount}` : `more than ${s.rowCount}`;
    // Only rows that are actually sent count: a shortened row may have lost
    // a date or a number at its right-hand end.
    const cut = (s.cutRows || []).filter((i) => i < kept.length).length;
    if (cut)
      notes.push(
        `sheet "${s.name}": ${cut} row(s) were shortened (long cells or many columns)`,
      );
    const all = kept.length >= s.rowCount && s.countIsExact;
    if (!all)
      notes.push(
        `sheet "${s.name}": the first ${kept.length} of ${count} rows`,
      );
    return (
      `[Sheet "${s.name}": ${all ? `${s.rowCount} rows` : `first ${kept.length} of ${count} rows`}]\n` +
      kept.join('\n')
    );
  });
  const unread = book.sheetCount - book.sheets.length;
  if (unread > 0) notes.push(`${unread} further sheet(s) were not opened`);
  return {
    text: blocks.join('\n\n').slice(0, maxChars),
    partial: notes.length ? notes.join('; ') : undefined,
  };
}

/**
 * Reads a file for the model. Aadhaar and bank account numbers in the text
 * are masked to their last four digits unless the caller asks to keep them:
 * a review needs to know a number is present, not the number. A scan sent as
 * an image cannot be masked this way.
 */
export async function readDocumentContent(
  buffer: Buffer,
  readers: ContentReaders = defaultReaders,
  opts: { maxChars?: number; keepIdentityNumbers?: boolean } = {},
): Promise<DocumentContent> {
  const content = await readContent(buffer, readers, opts);
  if (
    opts.keepIdentityNumbers ||
    (content.mode !== 'TEXT' && content.mode !== 'OCR')
  )
    return content;
  return { ...content, text: maskIdentityNumbers(content.text) };
}

async function readContent(
  buffer: Buffer,
  readers: ContentReaders,
  opts: { maxChars?: number },
): Promise<DocumentContent> {
  const maxChars = opts.maxChars ?? MAX_TEXT_CHARS;
  if (!buffer?.length) return { mode: 'NONE', reason: 'Empty file' };
  if (buffer.length > MAX_FILE_BYTES)
    return { mode: 'NONE', reason: 'File is larger than 10 MB' };

  const kind = kindOf(buffer);

  if (kind === 'png' || kind === 'jpeg') {
    if (buffer.length > MAX_IMAGE_BYTES)
      return { mode: 'NONE', reason: 'Image is larger than 4 MB' };
    const type = kind === 'png' ? 'image/png' : 'image/jpeg';
    return {
      mode: 'VISION',
      images: [`data:${type};base64,${buffer.toString('base64')}`],
    };
  }

  if (kind === 'ole')
    return {
      mode: 'NONE',
      reason:
        'Old Excel and Word formats (.xls, .doc) are not read; save the file as .xlsx or PDF',
    };

  if (kind === 'zip') {
    if (!readers.sheets)
      return { mode: 'NONE', reason: 'Excel files are not read here' };
    let book: WorkbookPreview;
    try {
      book = await readers.sheets(buffer);
    } catch (e) {
      const msg = e instanceof Error ? e.message : '';
      return {
        mode: 'NONE',
        reason: /busy/i.test(msg)
          ? 'The Excel reader is busy; try again shortly'
          : 'The file could not be opened as an Excel workbook (Word and zip files are not read; upload a PDF)',
      };
    }
    const fitted = fitSheets(book, maxChars);
    if (meaningfulChars(fitted.text) < 20)
      return { mode: 'NONE', reason: 'The workbook has no readable rows' };
    return {
      mode: 'TEXT',
      text: fitted.text,
      pages: book.sheetCount,
      ...(fitted.partial ? { partial: fitted.partial } : {}),
    };
  }

  if (kind !== 'pdf')
    return {
      mode: 'NONE',
      reason: 'Only PDF, Excel (.xlsx), PNG and JPEG files are read',
    };

  let total = 0;
  try {
    const res = await readers.pdfText(buffer);
    total = res.total;
    const fitted: { text: string; partial?: string } = res.pages
      ? fitPdfPages(res.pages, total || res.pages.length, maxChars)
      : { text: tidy(res.text).slice(0, maxChars) };
    if (meaningfulChars(fitted.text) >= MIN_PDF_TEXT_CHARS)
      return {
        mode: 'TEXT',
        text: fitted.text,
        pages: total,
        ...(fitted.partial ? { partial: fitted.partial } : {}),
      };
  } catch {
    return { mode: 'NONE', reason: 'The PDF could not be opened' };
  }

  // A scan: OCR its first pages locally.
  try {
    const result = await readers.ocr(buffer);
    const pages = Array.isArray(result) ? result : result.pages;
    const pageCount = Array.isArray(result)
      ? pages.length || total
      : result.total || total || pages.length;
    const text = tidy(pages.map((p) => p.text).join('\n\n')).slice(0, maxChars);
    if (meaningfulChars(text) < 20)
      return { mode: 'NONE', reason: 'No readable text found in the scan' };
    return {
      mode: 'OCR',
      text,
      pages: pageCount,
      ...(pages.length && pageCount > pages.length
        ? {
            partial: `the first ${pages.length} of ${pageCount} scanned pages were read; the other ${pageCount - pages.length} were not`,
          }
        : {}),
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : '';
    return {
      mode: 'NONE',
      reason: /busy/i.test(msg)
        ? 'The scan reader is busy; try again shortly'
        : 'The scanned PDF could not be read',
    };
  }
}
