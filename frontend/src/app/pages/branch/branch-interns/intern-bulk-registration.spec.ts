import '@angular/compiler';
import { vi } from 'vitest';
import { of, Subject, throwError } from 'rxjs';
import { INTERN_HEADERS, parseInternRows } from './intern-import';
import { InternBulkRegistrationComponent } from './intern-bulk-registration.component';

const row = ['Synthetic Intern', '9000000001', '999999999991', '2026-12-01', '2027-03-01', '10000'];
describe('Intern bulk registration', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  it('preserves internship category, period and stipend without an employee update', () => {
    const parsed = parseInternRows([INTERN_HEADERS, row]);
    expect(parsed[0].status).toBe('Ready');
    expect(parsed[0].payload).toMatchObject({ payrollCategory: 'INTERN', internshipStartDate: '2026-12-01', internshipEndDate: '2027-03-01', monthlyGross: 10000 });
  });
  it('rejects impossible dates, reversed periods, nonpositive stipends and duplicate identity', () => {
    const parsed = parseInternRows([INTERN_HEADERS, row, [...row.slice(0, 3), '2026-02-31', '2026-01-01', '0']]);
    expect(parsed[1].status).toBe('Invalid');
    expect(parsed[1].message).toContain('Duplicate');
    expect(parsed[1].message).toContain('start/end');
    expect(parsed[1].message).toContain('stipend');
  });
  it('rejects missing, repeated and unknown columns and oversized batches', () => {
    expect(() => parseInternRows([['Name'], row])).toThrow('template');
    expect(() => parseInternRows([[...INTERN_HEADERS, 'Name'], row])).toThrow('template');
    expect(() => parseInternRows([[...INTERN_HEADERS, 'Payroll Category'], row])).toThrow('Unrecognized');
    expect(() => parseInternRows([INTERN_HEADERS, ...Array(201).fill(row)])).toThrow('200');
  });
  function component(create = vi.fn(() => of({ employeeCode: 'TEST-INTERN' }))) {
    const c = new InternBulkRegistrationComponent({ list: () => of([{ id: 'branch-1', name: 'Synthetic branch' }]) } as any, { create } as any, { markForCheck: vi.fn() } as any);
    c.ngOnInit(); c.rows = parseInternRows([INTERN_HEADERS, row]); return { c, create };
  }
  it('previews a real XLSX without writes and refuses data beyond the row limit', async () => {
    const xlsx = await import('xlsx');
    const book = xlsx.utils.book_new();
    const sheet = xlsx.utils.aoa_to_sheet([INTERN_HEADERS, row]);
    xlsx.utils.book_append_sheet(book, sheet, 'Interns');
    const { c, create } = component();
    const upload = async () => {
      const bytes = xlsx.write(book, { type: 'array', bookType: 'xlsx' });
      await c.choose({ target: { value: 'test.xlsx', files: [{ name: 'test.xlsx', size: bytes.byteLength, arrayBuffer: async () => bytes }] } } as unknown as Event);
    };
    await upload(); expect(c.rows[0].status).toBe('Ready'); expect(create).not.toHaveBeenCalled();
    xlsx.utils.sheet_add_aoa(sheet, [row], { origin: 'A202' });
    await upload(); expect(c.rows).toEqual([]); expect(c.error).toContain('200'); expect(create).not.toHaveBeenCalled();
  });
  it('does not register during preview, enforces selected branch and prevents double submits', async () => {
    const { c, create } = component();
    expect(create).not.toHaveBeenCalled();
    c.branchId = 'not-allowed'; c.register(); expect(create).not.toHaveBeenCalled();
    c.branchId = 'branch-1'; c.register(); c.register();
    await vi.advanceTimersByTimeAsync(750);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ branchId: 'branch-1', payrollCategory: 'INTERN' }));
    expect(c.rows[0].status).toBe('Registered');
  });
  it('reports server rejections without updating existing registrations', async () => {
    const { c } = component(vi.fn(() => throwError(() => ({ status: 400, error: { message: 'Already registered' } }))) as any);
    c.register(); await vi.advanceTimersByTimeAsync(750); expect(c.rows[0].status).toBe('Failed'); expect(c.rows[0].message).toBe('Already registered');
  });
  it('keeps ambiguous network outcomes out of automatic retry', async () => {
    const { c, create } = component(vi.fn(() => throwError(() => ({ status: 0 }))) as any);
    c.register(); c.register(); await vi.advanceTimersByTimeAsync(750); expect(create).toHaveBeenCalledTimes(1); expect(c.rows[0].status).toBe('Check registration');
  });
  it('stops queued registrations on navigation and freezes the branch for the batch', async () => {
    const pending = new Subject<any>();
    const { c, create } = component(vi.fn(() => pending) as any);
    c.rows.push({ ...c.rows[0], row: 3 }); c.register();
    await vi.advanceTimersByTimeAsync(750);
    c.branchId = 'branch-2'; c.ngOnDestroy(); pending.next({ employeeCode: 'TEST' }); pending.complete();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ branchId: 'branch-1' }));
  });
});
