import { of, throwError } from 'rxjs';
import { BranchDashboardComponent } from './branch-dashboard.component';

describe('BranchDesk pending uploads', () => {
  const doc = (status: string, uploadedFileUrl = '') => ({ document: { status, uploadedFileUrl } });
  function setup(getChecklist: any) {
    const c = new BranchDashboardComponent(
      { markForCheck: vi.fn() } as any,
      { getSummary: () => of({ kpis: {}, queues: { pending: [{ count: 9 }], critical: [] } }) } as any,
      {} as any,
      { getUser: () => ({ id: 'u' }), hasModule: (m: string) => m === 'EMPLOYEE_COMPLIANCE' } as any,
      { getDashboard: () => of(null) } as any,
      { getMySummary: () => of({}), getMyItems: () => of([]) } as any,
      undefined,
      { getChecklist } as any,
    );
    c.currentMonth = '2026-09';
    c.assignedBranches = ['b1', 'b2'];
    return c;
  }
  it('counts the documents the monthly page still asks for, over the chosen branches', () => {
    const getChecklist = vi.fn((f: any) =>
      of({ data: f.branchId === 'b1' ? [doc('NOT_UPLOADED'), doc('REUPLOAD_REQUIRED', 'x'), doc('APPROVED', 'x'), doc('NOT_APPLICABLE')] : [doc('OVERDUE')] }),
    );
    const c = setup(getChecklist);
    c.loadDashboard();
    expect(getChecklist).toHaveBeenCalledWith({ branchId: 'b1', year: 2026, month: 9, frequency: 'MONTHLY', recordScope: 'ACTUAL' });
    const action = () => c.pendingActions.find((a) => a.label === 'Complete pending uploads');
    expect(action()).toMatchObject({ count: 3, queryParams: { month: '2026-09', branchId: undefined } });
    c.branchId = 'b2';
    c.loadDashboard();
    expect(action()).toMatchObject({ count: 1, queryParams: { month: '2026-09', branchId: 'b2' } });
  });
  it('asks for nothing when every document is in, and says so when the count cannot be read', () => {
    const c = setup(() => of({ data: [doc('SUBMITTED', 'x')] }));
    c.loadDashboard();
    expect(c.pendingActions).toEqual([]);
    const failed = setup(() => throwError(() => new Error('down')));
    failed.loadDashboard();
    expect(failed.dataUnavailable).toBe(true);
  });
});
