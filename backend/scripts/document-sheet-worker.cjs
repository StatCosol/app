// Separate process: a huge or malformed workbook (including a zip bomb)
// cannot block the API event loop or exhaust its memory. The parent caps this
// process's heap and run time. Keeps only the first rows of each sheet; later
// rows are counted, not kept.
const denyNetwork = () => {
  throw Error('Network is disabled for the sheet reader');
};
require('node:http').request = denyNetwork;
require('node:http').get = denyNetwork;
require('node:https').request = denyNetwork;
require('node:https').get = denyNetwork;
globalThis.fetch = denyNetwork;
const { Readable } = require('node:stream');
const ExcelJS = require('exceljs');

const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Up to this compressed size the workbook is loaded whole; above it, streamed. */
const WHOLE_LOAD_BYTES = 1024 * 1024;
const MAX_SHEETS = 6;
const MAX_ROWS_KEPT = 150;
/** Rows counted per sheet before giving up on an exact count. */
const MAX_ROWS_COUNTED = 200000;
const MAX_CELLS_PER_ROW = 40;
const MAX_CELL_CHARS = 80;
const MAX_ROW_CHARS = 400;

/** Plain text of a cell value (primitives, rich text, formulas, dates). */
function cellText(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Date)
    return Number.isNaN(v.getTime()) ? '' : v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if (Array.isArray(v.richText))
      return v.richText
        .map((r) => (r && typeof r.text === 'string' ? r.text : ''))
        .join('');
    if (v.text !== undefined) return cellText(v.text);
    if (v.result !== undefined) return cellText(v.result);
    if (v.error !== undefined) return '';
  }
  return '';
}

/** The row as one line, and whether anything in it had to be left out. */
function rowLine(row) {
  const values = Array.isArray(row.values) ? row.values.slice(1) : [];
  const cells = [];
  let cut = false;
  for (const value of values) {
    const text = cellText(value).replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (cells.length >= MAX_CELLS_PER_ROW) {
      cut = true;
      break;
    }
    if (text.length > MAX_CELL_CHARS) cut = true;
    cells.push(text.slice(0, MAX_CELL_CHARS));
  }
  const line = cells.join(' | ');
  if (line.length > MAX_ROW_CHARS) cut = true;
  return { line: line.slice(0, MAX_ROW_CHARS), cut };
}

function newSheet(name, index) {
  return {
    name: String(name || `Sheet ${index}`).slice(0, 60),
    rows: [],
    // Positions in `rows` of rows that lost a long cell or trailing columns.
    cutRows: [],
    rowCount: 0,
    countIsExact: true,
  };
}

/** Adds a row; returns false once the sheet is too long to keep counting. */
function addRow(sheet, row) {
  const { line, cut } = rowLine(row);
  if (!line) return true;
  sheet.rowCount++;
  if (sheet.rows.length < MAX_ROWS_KEPT) {
    if (cut) sheet.cutRows.push(sheet.rows.length);
    sheet.rows.push(line);
  }
  if (sheet.rowCount < MAX_ROWS_COUNTED) return true;
  sheet.countIsExact = false;
  return false;
}

/** Large workbooks: rows are streamed, never all held in memory. */
async function readStreamed(buffer) {
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(
    Readable.from([buffer]),
    {
      entries: 'emit',
      sharedStrings: 'cache',
      styles: 'cache',
      hyperlinks: 'ignore',
      worksheets: 'emit',
    },
  );
  const sheets = [];
  let sheetCount = 0;
  for await (const worksheet of reader) {
    sheetCount++;
    if (sheets.length >= MAX_SHEETS) continue;
    const sheet = newSheet(worksheet.name, sheetCount);
    sheets.push(sheet);
    let more = true;
    for await (const row of worksheet) {
      more = addRow(sheet, row);
      if (!more) break;
    }
    // Leaving a sheet early leaves the stream mid-entry: stop here.
    if (!more) break;
  }
  return { sheets, sheetCount };
}

/** Small workbooks: load whole. Works whatever order the parts are stored in. */
async function readWhole(buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheets = [];
  for (const worksheet of workbook.worksheets.slice(0, MAX_SHEETS)) {
    const sheet = newSheet(worksheet.name, sheets.length + 1);
    sheets.push(sheet);
    let more = true;
    worksheet.eachRow((row) => {
      if (more) more = addRow(sheet, row);
    });
  }
  return { sheets, sheetCount: workbook.worksheets.length };
}

async function main() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_FILE_BYTES) throw Error('File limit');
    chunks.push(chunk);
  }
  const buffer = Buffer.concat(chunks);
  let result;
  if (buffer.length <= WHOLE_LOAD_BYTES) {
    result = await readWhole(buffer);
  } else {
    // The streaming reader needs the workbook part before the sheets, which
    // not every writer guarantees; a moderate file can still be loaded whole.
    try {
      result = await readStreamed(buffer);
    } catch (e) {
      if (buffer.length > 2 * WHOLE_LOAD_BYTES) throw e;
      result = await readWhole(buffer);
    }
  }
  process.stdout.write(JSON.stringify(result), () => process.exit(0));
}

main().catch(() => process.exit(1));
