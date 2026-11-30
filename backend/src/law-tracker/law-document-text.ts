import sanitizeHtml from 'sanitize-html';
import { createHash } from 'crypto';

export const MAX_STORED_TEXT = 400_000;
const MAX_PDF_PAGES = 150;

export function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Stable identity for a discovered link: same URL (minus fragment) = same item. */
export function itemKeyFor(url: string): string {
  const u = new URL(url);
  u.hash = '';
  return sha256(u.href);
}

export function isPdf(body: Buffer, contentType: string, url: string): boolean {
  return (
    contentType.includes('pdf') ||
    body.subarray(0, 5).toString('latin1') === '%PDF-' ||
    // A URL ending .pdf only counts when the server gave no useful type.
    ((!contentType || contentType.includes('octet-stream')) &&
      /\.pdf$/i.test(new URL(url).pathname))
  );
}

export function htmlToText(html: string): string {
  const text = sanitizeHtml(html, {
    allowedTags: [],
    allowedAttributes: {},
    nonTextTags: [
      'script',
      'style',
      'textarea',
      'noscript',
      'nav',
      'header',
      'footer',
    ],
  });
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim();
}

/**
 * Plain text for the AI and the reviewer. PDF pages are delimited with
 * "[[Page N]]" so a quoted passage can be tied back to its page.
 */
export async function extractDocumentText(
  body: Buffer,
  contentType: string,
  url: string,
): Promise<{
  text: string;
  pageCount: number | null;
  kind: 'PDF' | 'HTML' | 'TEXT';
}> {
  if (isPdf(body, contentType, url)) {
    // Loaded lazily: pdf-parse pulls in pdf.js, which is heavy at boot.
    const { PDFParse } = await import('pdf-parse');
    const parser = new PDFParse({ data: new Uint8Array(body) });
    try {
      const info = await parser.getInfo();
      const total = Math.min(info.total, MAX_PDF_PAGES);
      const res = await parser.getText({ first: total });
      const text = res.pages
        .map((p) => `[[Page ${p.num}]]\n${(p.text || '').trim()}`)
        .join('\n\n');
      return {
        text: text.slice(0, MAX_STORED_TEXT),
        pageCount: info.total,
        kind: 'PDF',
      };
    } finally {
      await parser.destroy();
    }
  }
  const raw = body.toString('utf8');
  if (
    contentType.includes('html') ||
    /<html|<body|<div/i.test(raw.slice(0, 2000))
  )
    return {
      text: htmlToText(raw).slice(0, MAX_STORED_TEXT),
      pageCount: null,
      kind: 'HTML',
    };
  return { text: raw.slice(0, MAX_STORED_TEXT), pageCount: null, kind: 'TEXT' };
}

/** Which page of a "[[Page N]]"-delimited text contains the quote, if any. */
export function locateQuote(
  text: string,
  quote: string,
): { found: boolean; page: number | null } {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9₹.]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const q = norm(quote);
  if (q.length < 12) return { found: false, page: null };
  const parts = text.split(/\[\[Page (\d+)\]\]/);
  if (parts.length === 1) return { found: norm(text).includes(q), page: null };
  for (let i = 1; i < parts.length; i += 2) {
    if (norm(parts[i + 1] || '').includes(q))
      return { found: true, page: Number(parts[i]) };
  }
  return { found: norm(text).includes(q), page: null };
}
