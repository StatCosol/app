import { Component, EventEmitter, Input, Output, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject, from, of, timer } from 'rxjs';
import { catchError, concatMap, finalize, takeUntil, tap } from 'rxjs/operators';
import { ClientBranchesService } from '../../../core/client-branches.service';
import { ClientEmployeesService } from '../../client/employees/client-employees.service';
import { INTERN_HEADERS, InternImportRow, parseInternRows } from './intern-import';

@Component({
  selector: 'app-intern-bulk-registration', standalone: true, imports: [CommonModule, FormsModule],
  template: `
    <section class="border rounded p-4 space-y-4" aria-label="Bulk intern registration">
      <h2 class="text-lg font-semibold">Bulk Intern Registration</h2>
      <p>Download the Excel template, enter up to 200 interns, then preview and register. Dates must be text in YYYY-MM-DD format. All rows use the selected branch. Existing registrations are never updated.</p>
      <div class="flex flex-wrap items-end gap-3">
        <label>Branch <select class="border rounded p-2" [(ngModel)]="branchId" [disabled]="busy || reading || submitted">
          <option value="">Select branch</option>
          @for (branch of branches; track branch.id) { <option [value]="branch.id">{{ branch.name }}</option> }
        </select></label>
        <button class="border rounded px-4 py-2" type="button" (click)="template()" [disabled]="busy">Download Template</button>
        <label>Excel file <input type="file" accept=".xlsx" [disabled]="busy || reading" (change)="choose($event)" /></label>
      </div>
      @if (error) { <p role="alert" class="text-red-700">{{ error }}</p> }
      @if (reading) { <p role="status">Reading workbook…</p> }
      @if (busy) { <p role="status">Keep this page open until registration finishes. Leaving the page stops the remaining rows.</p> }
      @if (rows.length) {
        <p role="status">{{ readyCount }} ready · {{ registeredCount }} registered. Registration follows the normal branch approval rules. Review any failed or uncertain results before uploading again.</p>
        <div class="overflow-x-auto"><table class="w-full text-left"><thead><tr><th>Row</th><th>Name</th><th>Period</th><th>Monthly stipend</th><th>Result</th></tr></thead><tbody>
          @for (row of rows; track row.row) { <tr class="border-b"><td class="p-2">{{ row.row }}</td><td class="p-2">{{ row.payload.name }}</td><td class="p-2">{{ row.payload.internshipStartDate }} – {{ row.payload.internshipEndDate }}</td><td class="p-2">{{ row.payload.monthlyGross | currency:'INR' }}</td><td class="p-2">{{ row.status }} {{ row.message }}</td></tr> }
        </tbody></table></div>
        <button type="button" class="px-4 py-2 bg-brand-600 text-white rounded" [disabled]="busy || reading || submitted || !readyCount || !validBranch" (click)="register()">{{ busy ? 'Registering…' : 'Register valid interns' }}</button>
      }
    </section>
  `,
})
export class InternBulkRegistrationComponent implements OnInit, OnDestroy {
  @Input() initialBranchId = '';
  @Output() registered = new EventEmitter<void>();
  branches: { id: string; name: string }[] = [];
  branchId = '';
  rows: InternImportRow[] = [];
  error = '';
  busy = false;
  reading = false;
  submitted = false;
  private destroyed = false;
  private destroy$ = new Subject<void>();
  constructor(private branchService: ClientBranchesService, private employees: ClientEmployeesService, private cdr: ChangeDetectorRef) {}
  get validBranch(): boolean { return this.branches.some(b => b.id === this.branchId); }
  get readyCount(): number { return this.rows.filter(r => r.status === 'Ready').length; }
  get registeredCount(): number { return this.rows.filter(r => r.status === 'Registered').length; }
  ngOnInit(): void {
    this.branchService.list().pipe(takeUntil(this.destroy$)).subscribe({
      next: rows => {
        this.branches = rows.map(b => ({ id: b.id, name: b.branchName || b.branchname || b.name || b.branchCode || 'Branch name unavailable' }));
        this.branchId = this.branches.some(b => b.id === this.initialBranchId) ? this.initialBranchId : this.branches.length === 1 ? this.branches[0].id : '';
        this.cdr.markForCheck();
      },
      error: () => { this.error = 'Unable to load authorized branches. Reopen this page to retry.'; this.cdr.markForCheck(); },
    });
  }
  ngOnDestroy(): void { this.destroyed = true; this.destroy$.next(); this.destroy$.complete(); }
  async template(): Promise<void> {
    try {
      const xlsx = await import('xlsx');
      const sheet = xlsx.utils.aoa_to_sheet([INTERN_HEADERS]);
      sheet['!cols'] = INTERN_HEADERS.map(() => ({ wch: 23 }));
      const book = xlsx.utils.book_new(); xlsx.utils.book_append_sheet(book, sheet, 'Interns');
      xlsx.writeFile(book, 'intern_registration_template.xlsx');
    } catch { this.error = 'Unable to download the template. Please retry.'; this.cdr.markForCheck(); }
  }
  async choose(event: Event): Promise<void> {
    if (this.busy || this.reading) return;
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0]; input.value = '';
    if (!file) return;
    this.rows = []; this.error = ''; this.submitted = false;
    if (!/\.xlsx$/i.test(file.name) || file.size > 5 * 1024 * 1024) { this.error = 'Choose an XLSX file no larger than 5 MB.'; return; }
    this.reading = true;
    try {
      const xlsx = await import('xlsx');
      const book = xlsx.read(await file.arrayBuffer(), { type: 'array', cellDates: false, sheetRows: 202 });
      if (this.destroyed) return;
      if (book.SheetNames.length !== 1) throw new Error('Use a workbook with one Interns sheet.');
      const sheet = book.Sheets[book.SheetNames[0]];
      if (xlsx.utils.decode_range(sheet['!fullref'] || sheet['!ref'] || 'A1').e.r > 200) throw new Error('Use no more than 200 data rows per workbook.');
      this.rows = parseInternRows(xlsx.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: '' }));
    } catch (e) { this.error = e instanceof Error ? e.message : 'Unable to read the workbook.'; }
    finally { this.reading = false; if (!this.destroyed) this.cdr.markForCheck(); }
  }
  register(): void {
    if (this.busy || this.reading || this.submitted || !this.validBranch || !this.readyCount) return;
    const branchId = this.branchId;
    this.busy = true; this.submitted = true; this.error = '';
    from(this.rows.filter(r => r.status === 'Ready')).pipe(
      concatMap(row => {
        row.status = 'Saving'; this.cdr.markForCheck();
        return timer(750).pipe(
          concatMap(() => this.employees.create({ ...row.payload, branchId })),
          tap(employee => { row.status = 'Registered'; row.message = employee.employeeCode; this.cdr.markForCheck(); }),
          catchError(e => {
            row.status = e.status >= 400 && e.status < 500 ? 'Failed' : 'Check registration';
            row.message = row.status === 'Failed' ? String(e.error?.message || 'Registration rejected.') : 'Response not confirmed. Check the Interns list before re-uploading.';
            this.cdr.markForCheck(); return of(null);
          }),
        );
      }),
      takeUntil(this.destroy$),
      finalize(() => { this.busy = false; if (!this.destroyed) { if (this.registeredCount) this.registered.emit(); this.cdr.markForCheck(); } }),
    ).subscribe();
  }
}
