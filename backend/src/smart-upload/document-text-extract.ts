/**
 * Small, capped content extraction for AI classification.
 *
 * NOTE: the "AI document check that reads the file" work adds its own
 * extraction in ai-document-check.service.ts. Once both are merged this
 * helper should be unified with that one (single place for PDF text, sheet
 * preview and image handling).
 */
import { PDFParse } from 'pdf-parse';
import * as ExcelJS from 'exceljs';

export const MAX_EXTRACT_CHARS = 4000;
export const MAX_PDF_PAGES = 3;
/** Images above this are not sent to the vision model (cost + latency). */
export const MAX_VISION_BYTES = 4 * 1024 * 1024;

export interface ExtractedContent {
  text: string | null;
  /** data: URL for vision input (images only). */
  imageDataUrl: string | null;
}

function cap(text: string): string | null {
  const clean = text
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!clean) return null;
  return clean.length > MAX_EXTRACT_CHARS
    ? clean.slice(0, MAX_EXTRACT_CHARS) + ' …[truncated]'
    : clean;
}

async function pdfText(buffer: Buffer): Promise<string | null> {
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    const result = await parser.getText({ first: MAX_PDF_PAGES });
    return cap(result.text || '');
  } finally {
    await parser.destroy();
  }
}

/** Plain text of an exceljs cell value (primitives, rich text, formulas, dates). */
function cellText(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return `${v}`;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (v && typeof v === 'object') {
    const o = v as { text?: unknown; result?: unknown; richText?: unknown };
    if (Array.isArray(o.richText))
      return o.richText
        .map((r: { text?: unknown }) =>
          typeof r?.text === 'string' ? r.text : '',
        )
        .join('');
    if (o.text !== undefined) return cellText(o.text);
    if (o.result !== undefined) return cellText(o.result);
  }
  return '';
}

async function sheetText(buffer: Buffer): Promise<string | null> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  const lines: string[] = [];
  for (const ws of wb.worksheets.slice(0, 2)) {
    lines.push(`[Sheet: ${ws.name}]`);
    let n = 0;
    ws.eachRow((row) => {
      if (n++ >= 25) return;
      const values = (row.values as unknown[])
        .slice(1)
        .map(cellText)
        .filter(Boolean);
      if (values.length) lines.push(values.join(' | '));
    });
  }
  return cap(lines.join('\n'));
}

/**
 * Never throws: an unreadable file simply yields no text, and the
 * classifier then works from the file name.
 */
export async function extractForClassification(
  buffer: Buffer,
  mimetype: string,
  fileName: string,
): Promise<ExtractedContent> {
  const lower = fileName.toLowerCase();
  try {
    if (mimetype === 'application/pdf' || lower.endsWith('.pdf'))
      return { text: await pdfText(buffer), imageDataUrl: null };
    if (
      mimetype ===
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
      lower.endsWith('.xlsx')
    )
      return { text: await sheetText(buffer), imageDataUrl: null };
    if (mimetype === 'image/png' || mimetype === 'image/jpeg') {
      if (buffer.length > MAX_VISION_BYTES)
        return { text: null, imageDataUrl: null };
      return {
        text: null,
        imageDataUrl: `data:${mimetype};base64,${buffer.toString('base64')}`,
      };
    }
  } catch {
    /* fall through: classify from the file name */
  }
  return { text: null, imageDataUrl: null };
}
