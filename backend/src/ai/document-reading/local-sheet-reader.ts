import { execFile } from 'node:child_process';
import * as path from 'node:path';

export interface SheetPreview {
  name: string;
  /** First rows of the sheet, one line per non-empty row. */
  rows: string[];
  /**
   * Positions in `rows` of rows that were shortened: a long cell, or more
   * columns than are kept. Those rows are not fully read.
   */
  cutRows?: number[];
  /** Non-empty rows in the sheet. */
  rowCount: number;
  /** False when counting stopped early on a very large sheet. */
  countIsExact: boolean;
}

export interface WorkbookPreview {
  sheets: SheetPreview[];
  /** Sheets in the workbook; more than `sheets.length` when some were skipped. */
  sheetCount: number;
}

const MAX_CONCURRENT = 2;
let active = 0;

/**
 * Reads the first rows of each sheet of an .xlsx workbook in a separate,
 * memory- and time-capped process (see scripts/document-sheet-worker.cjs).
 * Rejects when the file is not a readable workbook.
 */
export async function runLocalSheetReader(
  buffer: Buffer,
): Promise<WorkbookPreview> {
  if (active >= MAX_CONCURRENT) throw new Error('Sheet reader busy');
  active++;
  try {
    return await new Promise((resolve, reject) => {
      const child = execFile(
        process.execPath,
        [
          '--max-old-space-size=384',
          path.resolve(
            __dirname,
            '../../../..',
            'scripts/document-sheet-worker.cjs',
          ),
        ],
        {
          timeout: 20000,
          maxBuffer: 2 * 1024 * 1024,
          windowsHide: true,
          killSignal: 'SIGKILL',
        },
        (error, stdout) => {
          if (error) return reject(new Error('The workbook could not be read'));
          try {
            const parsed = JSON.parse(stdout);
            if (!Array.isArray(parsed?.sheets)) throw new Error('shape');
            resolve(parsed);
          } catch {
            reject(new Error('Invalid sheet reader result'));
          }
        },
      );
      child.stdin?.on('error', () => {});
      child.stdin?.end(buffer);
    });
  } finally {
    active--;
  }
}
