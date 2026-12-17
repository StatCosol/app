import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { BranchApprovalsApiService, PendingLeave } from './branch-approvals-api.service';

describe('Pending leave rows', () => {
  it('shows the leave type and days as the server names them', () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    let rows: PendingLeave[] = [];
    TestBed.inject(BranchApprovalsApiService).listPendingLeaves().subscribe(r => (rows = r));
    TestBed.inject(HttpTestingController).expectOne('/api/v1/branch-approvals/leaves').flush([
      { id: 'l1', leaveType: 'CL', totalDays: '1.50', employee: { name: 'Synthetic', employeeCode: 'E1' } },
    ]);
    expect(rows[0]).toMatchObject({ leaveTypeCode: 'CL', numberOfDays: 1.5, employeeName: 'Synthetic', employeeCode: 'E1' });
  });
});
