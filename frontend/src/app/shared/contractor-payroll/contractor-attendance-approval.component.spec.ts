import '@angular/compiler';
import { describe, it, expect, vi } from 'vitest';
import { Subject, of, throwError } from 'rxjs';
import { ContractorAttendanceApprovalComponent } from './contractor-attendance-approval.component';

function setup(user: any) {
  const http = {
    get: vi.fn().mockReturnValue(of({ data: [] })),
    post: vi.fn().mockReturnValue(of({})),
  };
  const component = new ContractorAttendanceApprovalComponent(
    http as any,
    { getUser: () => user } as any,
  );
  component.periodMonth = '2026-09';
  return { component, http };
}
describe('contractor attendance review UI', () => {
  it('hides attendance actions from master client users and auditors', () => {
    for (const roleCode of ['CLIENT', 'AUDITOR', 'CRM']) {
      const { component, http } = setup({ roleCode, userType: 'MASTER' });
      component.load();
      expect(component.visible).toBe(false);
      expect(http.get).not.toHaveBeenCalled();
    }
  });
  it('shows the queue to branch-scoped client users', () => {
    const { component } = setup({ roleCode: 'CLIENT', userType: 'BRANCH' });
    expect(component.visible).toBe(true);
  });
  it('discards a previous month request when the selected period changes', () => {
    const { component, http } = setup({ roleCode: 'BRANCH_DESK' });
    const old = new Subject<any>(),
      current = new Subject<any>();
    http.get.mockReturnValueOnce(old).mockReturnValueOnce(current);
    component.load();
    component.periodMonth = '2026-10';
    component.ngOnChanges();
    current.next({ data: [{ id: 'october' }] });
    old.next({ data: [{ id: 'september' }] });
    expect(component.batches()).toEqual([{ id: 'october' }]);
    component.ngOnDestroy();
  });
  it('sends branch remarks with the decision', () => {
    const { component, http } = setup({ roleCode: 'BRANCH_DESK' });
    component.batches.set([
      {
        id: 'batch',
        rows_snapshot: [
          {
            employee_code: 'G001',
            days_worked: 28,
            ot_hours: 2,
            sunday_days_worked: 3,
            sunday_coff_days: 1,
            coff_balance: 2,
          },
        ],
      },
    ]);
    component.notes['batch'] = 'Verified against shifts';
    component.review('batch', 'approve');
    expect(http.post).toHaveBeenCalledWith('/api/v1/contractor-attendance/batch/review', {
      decision: 'approve',
      remarks: 'Verified against shifts',
      rows: [
        {
          employee_code: 'G001',
          days_worked: 28,
          ot_hours: 2,
          sunday_days_worked: 3,
          sunday_coff_days: 1,
          coff_days_availed: 0,
        },
      ],
    });
  });
  it('surfaces a calculation failure without pretending approval succeeded', () => {
    const { component, http } = setup({ roleCode: 'BRANCH_DESK' });
    http.post.mockReturnValueOnce(
      throwError(() => ({ error: { message: 'Employee deployment changed' } })),
    );
    component.review('batch', 'approve');
    expect(component.error()).toBe('Employee deployment changed');
    expect(component.busy()).toBe(false);
  });
});

it('loads the next page without discarding earlier attendance', () => {
  const { component, http } = setup({ roleCode: 'BRANCH_DESK' });
  // A reviewer's screen also loads the vendor list on creation; count from here.
  http.get.mockClear();
  http.get
    .mockReturnValueOnce(of({ data: [{ id: 'first' }], hasMore: true }))
    .mockReturnValueOnce(of({ data: [{ id: 'second' }], hasMore: false }));
  component.load();
  expect(component.hasMore()).toBe(true);
  component.load(true);
  expect(http.get.mock.calls[1][1].params.offset).toBe(1);
  expect(component.batches().map((b) => b.id)).toEqual(['first', 'second']);
  expect(component.hasMore()).toBe(false);
});

describe('branch reviewer pulls device attendance for a vendor', () => {
  const sources = [
    { branchId: 'b1', branchName: 'Hayathabad', contractorUserId: 'v1', contractorName: 'Sri Sai' },
  ];
  it('loads the vendors of the reviewer’s branches, and not for the vendor’s own login', () => {
    const reviewer = setup({ roleCode: 'BRANCH_DESK' });
    expect(reviewer.http.get).toHaveBeenCalledWith('/api/v1/contractor-attendance/device-sources');
    const vendor = setup({ roleCode: 'CONTRACTOR' });
    expect(vendor.http.get).not.toHaveBeenCalledWith(
      '/api/v1/contractor-attendance/device-sources',
    );
  });
  it('posts the chosen vendor, branch and month, then reloads the queue', () => {
    const { component, http } = setup({ roleCode: 'BRANCH_DESK' });
    component.sources.set(sources);
    component.sourceKey = 'v1|b1';
    http.get.mockClear();
    component.pullForVendor();
    expect(http.post).toHaveBeenCalledWith('/api/v1/contractor-attendance/device', {
      contractorUserId: 'v1',
      branchId: 'b1',
      periodMonth: '2026-09',
    });
    expect(component.sourceKey).toBe('');
    expect(http.get).toHaveBeenCalledWith('/api/v1/contractor-attendance', expect.anything());
  });
  it('does nothing until a vendor is chosen', () => {
    const { component, http } = setup({ roleCode: 'BRANCH_DESK' });
    component.pullForVendor();
    expect(http.post).not.toHaveBeenCalled();
  });
  it('shows the server’s reason when the pull is refused', () => {
    const { component, http } = setup({ roleCode: 'BRANCH_DESK' });
    component.sourceKey = 'v1|b1';
    http.post.mockReturnValueOnce(
      throwError(() => ({
        error: { message: 'No accepted device punches for this vendor, branch and month' },
      })),
    );
    component.pullForVendor();
    expect(component.error()).toContain('No accepted device punches');
    expect(component.busy()).toBe(false);
    expect(component.sourceKey).toBe('v1|b1');
  });
  it('keeps the review queue usable when the vendor list cannot be loaded', () => {
    const http = {
      get: vi.fn().mockReturnValue(throwError(() => ({ status: 500 }))),
      post: vi.fn(),
    };
    const component = new ContractorAttendanceApprovalComponent(
      http as any,
      { getUser: () => ({ roleCode: 'BRANCH_DESK' }) } as any,
    );
    expect(component.sources()).toEqual([]);
    expect(component.error()).toBe('');
    component.ngOnDestroy();
  });
});
