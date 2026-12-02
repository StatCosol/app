import { Employee } from '../../client/employees/client-employees.service';

export const INTERN_HEADERS = ['Name', 'Phone', 'Aadhaar', 'Start Date', 'End Date', 'Monthly Stipend', 'Email', 'Date of Birth', 'Gender', 'Bank Name', 'Bank Account', 'IFSC'];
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
