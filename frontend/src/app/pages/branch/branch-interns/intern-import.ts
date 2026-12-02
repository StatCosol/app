import { Employee } from '../../client/employees/client-employees.service';

export const INTERN_HEADERS = ['Name', 'Phone', 'Aadhaar', 'Start Date', 'End Date', 'Monthly Stipend', 'Email', 'Date of Birth', 'Gender', 'Bank Name', 'Bank Account', 'IFSC'];
export function createInternTemplate(xlsx: typeof import('xlsx')) {
  const sheet = xlsx.utils.aoa_to_sheet([INTERN_HEADERS]);
  sheet['!cols'] = INTERN_HEADERS.map(() => ({ wch: 23 }));
  // Format every supported entry row, not only the header. Excel must not
  // coerce identifiers (or ISO dates) before the importer sees them.
  for (let r = 1; r <= 200; r++) {
    for (let c = 0; c < INTERN_HEADERS.length; c++) {
      if (INTERN_HEADERS[c] === 'Monthly Stipend') continue;
      sheet[xlsx.utils.encode_cell({ r, c })] = { t: 's', v: '', z: '@' };
    }
  }
  sheet['!ref'] = 'A1:L201';
  const book = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(book, sheet, 'Interns');
  return book;
}

export function parseInternSheet(xlsx: typeof import('xlsx'), sheet: import('xlsx').WorkSheet): InternImportRow[] {
  const range = { s: { r: 0, c: 0 }, e: xlsx.utils.decode_range(sheet['!ref'] || 'A1').e };
  const matrix = xlsx.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: '', blankrows: true, range });
  const bankColumn = matrix[0]?.findIndex(v => String(v ?? '').trim().toLowerCase() === 'bank account') ?? -1;
  if (bankColumn >= 0) {
    for (let r = 1; r < matrix.length; r++) {
      const cell = sheet[xlsx.utils.encode_cell({ r, c: bankColumn })];
      // A number may already have lost leading zeros or precision in Excel.
      // Retain its type so validation refuses it rather than guessing a fix.
      if (cell && cell.t !== 's' && cell.v !== undefined) matrix[r][bankColumn] = cell.v;
      if (cell?.f) matrix[r][bankColumn] = { formula: true };
    }
  }
  return parseInternRows(matrix);
}
type InternPayload = Partial<Pick<Employee, 'name' | 'phone' | 'aadhaar' | 'payrollCategory' | 'internshipStartDate' | 'internshipEndDate' | 'dateOfJoining' | 'monthlyGross' | 'email' | 'dateOfBirth' | 'gender' | 'bankName' | 'bankAccount' | 'ifsc'>>;
export interface InternImportRow {
  row: number;
  payload: InternPayload;
  status: 'Ready' | 'Invalid' | 'Saving' | 'Registered' | 'Failed' | 'Check registration';
  message: string;
}
const dateValid = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

export function parseInternRows(matrix: unknown[][]): InternImportRow[] {
  if (!matrix.length) throw new Error('The workbook is empty.');
  const headers = matrix[0].map(v => String(v ?? '').trim().toLowerCase());
  if (new Set(headers.filter(Boolean)).size !== headers.filter(Boolean).length) throw new Error('Use the template without repeated column headings.');
  for (const required of INTERN_HEADERS.slice(0, 6)) {
    if (headers.filter(h => h === required.toLowerCase()).length !== 1)
      throw new Error(`Use the template: one ${required} column is required.`);
  }
  if (headers.some(h => h && !INTERN_HEADERS.some(v => v.toLowerCase() === h)))
    throw new Error('Unrecognized columns. Use the intern template so no information is silently ignored.');
  const rows = matrix.slice(1).map((cells, i) => ({ cells, row: i + 2 })).filter(r => r.cells.some(v => String(v ?? '').trim()));
  if (!rows.length || rows.length > 200) throw new Error('Upload between 1 and 200 interns per file.');
  const phones = new Set<string>(), ids = new Set<string>();
  return rows.map(({ cells, row }) => {
    const get = (h: string) => String(cells[headers.indexOf(h.toLowerCase())] ?? '').trim();
    const phone = get('Phone').replace(/\s/g, ''), aadhaar = get('Aadhaar').replace(/\s/g, '');
    const start = get('Start Date'), end = get('End Date'), stipend = Number(get('Monthly Stipend'));
    const errors: string[] = [];
    const bankValue = cells[headers.indexOf('bank account')];
    if (get('Bank Account') && typeof bankValue !== 'string') errors.push('Bank Account must be entered as text. Re-enter it from the original bank details in the text-formatted template; changing the format alone cannot restore lost digits.');
    if (!get('Name')) errors.push('Name required');
    if (!/^\d{10}$/.test(phone)) errors.push('Phone must contain 10 digits');
    if (!/^\d{12}$/.test(aadhaar)) errors.push('Aadhaar must contain 12 digits');
    if (!dateValid(start) || !dateValid(end) || end < start) errors.push('Valid start/end dates required (YYYY-MM-DD)');
    if (!Number.isFinite(stipend) || stipend <= 0) errors.push('Positive monthly stipend required');
    if (get('Date of Birth') && !dateValid(get('Date of Birth'))) errors.push('Invalid date of birth');
    if (phones.has(phone) || ids.has(aadhaar)) errors.push('Duplicate phone or Aadhaar within file');
    phones.add(phone); ids.add(aadhaar);
    const payload: InternPayload = { name: get('Name'), phone, aadhaar, payrollCategory: 'INTERN', internshipStartDate: start, internshipEndDate: end, dateOfJoining: start, monthlyGross: stipend };
    for (const [header, field] of [['Email','email'],['Date of Birth','dateOfBirth'],['Gender','gender'],['Bank Name','bankName'],['Bank Account','bankAccount'],['IFSC','ifsc']] as const) {
      if (get(header)) Object.assign(payload, { [field]: get(header) });
    }
    return { row, payload, status: errors.length ? 'Invalid' : 'Ready', message: errors.join('; ') };
  });
}
