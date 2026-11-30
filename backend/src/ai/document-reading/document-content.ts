/**
 * Turn an uploaded file into something the model can read, sending no more
 * than needed:
 *  - text PDF   → text of the first pages (capped)
 *  - scanned PDF → local OCR text (offline worker, at most 5 pages)
 *  - PNG / JPEG → one image for vision input (capped size)
 *  - anything else → not read (the rule checks still run)
 */
import { PDFParse } from 'pdf-parse';
import { runLocalOcr } from '../../payroll-reconciliation/local-ocr';
import type { OcrPage } from '../../payroll-reconciliation/ocr-table';

export type ExtractionMode = 'TEXT' | 'OCR' | 'VISION' | 'NONE';

export type DocumentContent =
  | { mode: 'TEXT' | 'OCR'; text: string; pages: number }
  | { mode: 'VISION'; images: string[] }
  | { mode: 'NONE'; reason: string };

/** Pages of a text PDF sent to the model: certificates carry their facts up front. */
export const MAX_PDF_TEXT_PAGES = 3;
/** Characters of document text sent to the model. */
export const MAX_TEXT_CHARS = 12_000;
/** Below this many letters/digits a PDF is treated as a scan. */
export const MIN_PDF_TEXT_CHARS = 80;
/** Largest image sent as vision input. */
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export interface ContentReaders {
  pdfText(buffer: Buffer): Promise<{ text: string; total: number }>;
  ocr(buffer: Buffer): Promise<OcrPage[]>;
}

async function pdfTextFirstPages(
  buffer: Buffer,
): Promise<{ text: string; total: number }> {
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    const res = await parser.getText({ first: MAX_PDF_TEXT_PAGES });
    return { text: res.text ?? '', total: res.total ?? 0 };
  } finally {
    await parser.destroy();
  }
}

export const defaultReaders: ContentReaders = {
  pdfText: pdfTextFirstPages,
  ocr: runLocalOcr,
};

/** By magic bytes only: the declared type and extension are client-controlled. */
function kindOf(buffer: Buffer): 'pdf' | 'png' | 'jpeg' | 'other' {
  if (buffer.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (
    buffer.length > 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return 'png';
  if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8)
    return 'jpeg';
  return 'other';
}

function clean(text: string): string {
  return text
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_TEXT_CHARS);
}

function meaningfulChars(text: string): number {
  return (text.match(/[A-Za-z0-9]/g) || []).length;
}

export async function readDocumentContent(
  buffer: Buffer,
  readers: ContentReaders = defaultReaders,
): Promise<DocumentContent> {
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

  if (kind !== 'pdf')
    return { mode: 'NONE', reason: 'Only PDF, PNG and JPEG files are read' };

  let total = 0;
  try {
    const res = await readers.pdfText(buffer);
    total = res.total;
    const text = clean(res.text);
    if (meaningfulChars(text) >= MIN_PDF_TEXT_CHARS)
      return { mode: 'TEXT', text, pages: total };
  } catch {
    return { mode: 'NONE', reason: 'The PDF could not be opened' };
  }

  // A scan: OCR it locally (the worker refuses more than 5 pages).
  try {
    const pages = await readers.ocr(buffer);
    const text = clean(pages.map((p) => p.text).join('\n\n'));
    if (meaningfulChars(text) < 20)
      return { mode: 'NONE', reason: 'No readable text found in the scan' };
    return { mode: 'OCR', text, pages: pages.length || total };
  } catch (e) {
    const msg = e instanceof Error ? e.message : '';
    return {
      mode: 'NONE',
      reason: /busy/i.test(msg)
        ? 'The scan reader is busy; try again shortly'
        : 'The scanned PDF could not be read (scans over 5 pages are not read)',
    };
  }
}
