import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ClientPayrollComponent } from './client-payroll.component';
import { ClientPayrollService, EmployeePayrollRecord } from '../../../core/client-payroll.service';
import { ClientBranchesService } from '../../../core/client-branches.service';
import { ToastService } from '../../../shared/toast/toast.service';
import { ProtectedFileService } from '../../../shared/files/services/protected-file.service';

describe('LegitX and BranchDesk payroll downloads', () => {
  const row: EmployeePayrollRecord = { employeeId: 'employee-a', employeeCode: 'A1', employeeName: 'Alice', branchId: 'branch-a', runId: 'run-a', runStatus: 'APPROVED', payslipAvailable: true, fnfId: 'fnf-a', fnfStatus: 'COMPLETED', settlementAvailable: true, relievingAvailable: true };
  function setup(path = '/client/payroll') {
    const payroll = {
      listInputs: vi.fn(() => of([])), listRuns: vi.fn(() => of([])),
      listEmployeeRecords: vi.fn(() => of({ records: [row], bulkPayslipAvailable: true })),
      payslipFileUrl: vi.fn(() => '/published-payslip'), payslipPackUrl: vi.fn(() => '/payslips-pack'),
      fnfDocumentUrl: vi.fn((_id, type) => '/finalized/' + type),
    };
    const files = { download: vi.fn(() => of(undefined)) };
    const toast = { error: vi.fn() };
    TestBed.configureTestingModule({ imports: [ClientPayrollComponent], providers: [
      provideRouter([]), { provide: ClientPayrollService, useValue: payroll },
      { provide: ClientBranchesService, useValue: { list: () => of([]) } },
      { provide: ProtectedFileService, useValue: files }, { provide: ToastService, useValue: toast },
    ] });
    Object.defineProperty(TestBed.inject(Router), 'url', { get: () => path });
    const fixture = TestBed.createComponent(ClientPayrollComponent);
    fixture.componentInstance.filters.periodYear = 2026;
    fixture.componentInstance.filters.periodMonth = 9;
    fixture.componentInstance.filters.branchId = 'branch-a';
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance, payroll, files, toast };
  }
  it.each(['/client', '/branch'])('links payroll to the correct register download portal: %s', (portal) => {
    const { fixture } = setup(portal + '/payroll');
    const link = [...fixture.nativeElement.querySelectorAll('a')].find((a: any) => a.textContent.includes('Registers Download')) as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe(portal + '/registers');
  });
  it('refreshes newly published employee records as well as the summary', () => {
    const { fixture, component, payroll } = setup('/branch/payroll');
    payroll.listEmployeeRecords.mockReturnValueOnce(of({ records: [], bulkPayslipAvailable: false }));
    component.loadEmployeeRecords();
    fixture.detectChanges();
    expect(component.employeeRecords).toEqual([]);
    const button = fixture.nativeElement.querySelector('button[aria-label="Refresh"]') as HTMLButtonElement;
    expect(button).toBeTruthy();
    button.click();
    fixture.detectChanges();
    expect(component.employeeRecords).toEqual([row]);
    expect(payroll.listEmployeeRecords).toHaveBeenLastCalledWith({
      periodYear: 2026, periodMonth: 9, branchId: 'branch-a', search: undefined,
    });
  });
  it('labels client-wide runs without offering an unusable input action', () => {
    const { fixture, component, payroll } = setup('/branch/payroll');
    component.filters.branchId = '';
    payroll.listRuns.mockReturnValueOnce(of([{ id: 'run-a', periodYear: 2026, periodMonth: 9, status: 'APPROVED', branchId: null }] as any));
    component.loadInputs();
    fixture.detectChanges();
    expect(component.branchStatusRows[0].branchName).toBe('Client-wide payroll');
    expect(component.branchStatusRows[0].latestInputId).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('See employee records above');
  });
  it('shows bulk download without opening an employee and preserves the displayed month and branch', () => {
    const { fixture, component, payroll, files } = setup();
    expect(component.selectedEmployeeRecord).toBeNull();
    const button = [...fixture.nativeElement.querySelectorAll('button')].find((b: any) => b.textContent.includes('Download payslips for this month')) as HTMLButtonElement;
    component.filters.periodMonth = 10;
    button.click();
    expect(payroll.payslipPackUrl).toHaveBeenCalledWith({ periodYear: 2026, periodMonth: 9, branchId: 'branch-a' });
    expect(files.download).toHaveBeenCalledWith('/payslips-pack', 'payslips_2026_09.zip');
  });
  it('offers all three finalized employee documents and sends authenticated downloads', () => {
    const { fixture, component, payroll, files } = setup();
    component.selectEmployeeRecord(row);
    fixture.detectChanges();
    for (const label of ['Download payslip', 'Download settlement statement', 'Download relieving letter']) {
      const button = [...fixture.nativeElement.querySelectorAll('.record-panel button')].find((b: any) => b.textContent.trim() === label) as HTMLButtonElement;
      expect(button).toBeTruthy();
      button.click();
    }
    expect(files.download).toHaveBeenCalledTimes(3);
    expect(payroll.fnfDocumentUrl).toHaveBeenCalledWith('fnf-a', 'SETTLEMENT_STATEMENT');
    expect(payroll.fnfDocumentUrl).toHaveBeenCalledWith('fnf-a', 'RELIEVING_LETTER');
  });
  it.each(['/client/payroll', '/branch/payroll'])('keeps documents directly below the selected employee: %s', (path) => {
    const { fixture, component, payroll, files } = setup(path);
    const second = { ...row, employeeId: 'employee-b', employeeCode: 'B2', employeeName: 'Bob', runId: 'run-b', fnfId: 'fnf-b' };
    payroll.listEmployeeRecords.mockReturnValueOnce(of({ records: [row, second], bulkPayslipAvailable: true }));
    component.loadEmployeeRecords();
    fixture.detectChanges();
    const body = fixture.nativeElement.querySelector('tbody') as HTMLTableSectionElement;
    const firstRow = body.rows[0];
    const secondRow = body.rows[1];
    firstRow.querySelector('button')!.click();
    fixture.detectChanges();
    expect(firstRow.nextElementSibling?.classList.contains('employee-document-row')).toBe(true);
    expect(firstRow.nextElementSibling?.nextElementSibling).toBe(secondRow);
    expect(firstRow.nextElementSibling?.textContent).toContain('Alice');
    expect(firstRow.nextElementSibling?.textContent).toContain(component.periodLabel(component.filters));
    expect(body.querySelectorAll('.record-panel')).toHaveLength(1);
    secondRow.querySelector('button')!.click();
    fixture.detectChanges();
    expect(firstRow.nextElementSibling).toBe(secondRow);
    expect(secondRow.nextElementSibling?.textContent).toContain('Bob');
    expect(body.querySelectorAll('.record-panel')).toHaveLength(1);
    (body.querySelector('.record-panel button[aria-label="Download payslip"]') as HTMLButtonElement).click();
    expect(payroll.payslipFileUrl).toHaveBeenLastCalledWith('run-b', 'B2');
    expect(files.download).toHaveBeenLastCalledWith('/published-payslip', 'payslip_B2.pdf');
    secondRow.querySelector('button')!.click();
    fixture.detectChanges();
    expect(body.querySelector('.record-panel')).toBeNull();
    expect(body.rows).toHaveLength(2);
  });

  it('blocks duplicate requests, reports failures and restores the download controls', () => {
    const { component, files, toast } = setup();
    const pending = new Subject<undefined>();
    files.download.mockReturnValueOnce(pending);
    component.downloadEmployeePayslip(row);
    component.downloadEmployeePayslip(row);
    expect(files.download).toHaveBeenCalledTimes(1);
    pending.error(new Error('Unavailable'));
    expect(component.documentDownloadBusy).toBe(false);
    expect(toast.error).toHaveBeenCalledWith('Could not download payslip.');
    files.download.mockReturnValueOnce(throwError(() => new Error('Unavailable')));
    component.downloadRelievingLetter(row);
    expect(component.documentDownloadBusy).toBe(false);
  });
});
