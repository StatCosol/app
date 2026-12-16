import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ToastService } from '../../../shared/toast/toast.service';
import { ConfirmDialogService } from '../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { PayrollRegistersService } from '../../payroll/payroll-registers.service';
import { RegisterReviewComponent } from './register-review.component';

const row = (id: string, over: object = {}) => ({
  id, clientId: 'c1', clientName: 'Alpha', branchName: 'Unit 1', category: 'REGISTER', title: `Register ${id}`,
  periodYear: 2026, periodMonth: 11, approvalStatus: 'PENDING', reviewVersion: 'v-' + id, canReview: true, ...over,
});

describe('RegisterReviewComponent', () => {
  let api: any, dialog: any, toast: any, query: BehaviorSubject<any>;
  function mount(rows: any[], params = {}) {
    query = new BehaviorSubject(convertToParamMap(params));
    api = {
      listRegisters: vi.fn(() => of(rows)), approveRegister: vi.fn(() => of({})), rejectRegister: vi.fn(() => of({})),
      downloadRegister: vi.fn(() => of(new Blob())), saveBlob: vi.fn(),
    };
    dialog = { confirm: vi.fn(async () => true), prompt: vi.fn(async () => ({ confirmed: true, value: ' OT missing ' })) };
    toast = { success: vi.fn(), error: vi.fn() };
    TestBed.configureTestingModule({
      imports: [RegisterReviewComponent],
      providers: [
        { provide: PayrollRegistersService, useValue: api }, { provide: ConfirmDialogService, useValue: dialog },
        { provide: ToastService, useValue: toast }, { provide: ActivatedRoute, useValue: { queryParamMap: query } },
      ],
    });
    const f = TestBed.createComponent(RegisterReviewComponent);
    f.detectChanges();
    return f;
  }
  const text = (f: any) => f.nativeElement.textContent as string;
  afterEach(() => TestBed.resetTestingModule());

  it('lists what waits for a check first, and filters by company', () => {
    const f = mount([row('a'), row('b', { clientId: 'c2', clientName: 'Bravo' }), row('done', { approvalStatus: 'APPROVED' })]);
    expect(f.componentInstance.visible.map((r) => r.id)).toEqual(['a', 'b']);
    f.componentInstance.clientId = 'c2';
    expect(f.componentInstance.visible.map((r) => r.id)).toEqual(['b']);
    expect(api.listRegisters).toHaveBeenCalledWith({ category: 'REGISTER' });
  });

  it('opens the exact register from a task, whatever its status', () => {
    const f = mount([row('a'), row('b', { approvalStatus: 'REJECTED', returnReason: 'OT blank' })], { registerId: 'b' });
    expect(f.componentInstance.visible.map((r) => r.id)).toEqual(['b']);
    expect(text(f)).toContain('Returned: OT blank');
  });

  it('publishes only after confirmation, with the version that was checked', async () => {
    const f = mount([row('a')]);
    dialog.confirm.mockResolvedValueOnce(false);
    await f.componentInstance.approve(f.componentInstance.rows[0]);
    expect(api.approveRegister).not.toHaveBeenCalled();
    await f.componentInstance.approve(f.componentInstance.rows[0]);
    expect(api.approveRegister).toHaveBeenCalledWith('a', 'v-a');
    expect(api.listRegisters).toHaveBeenCalledTimes(2);
  });

  it('needs a reason to return a register', async () => {
    const f = mount([row('a')]);
    dialog.prompt.mockResolvedValueOnce({ confirmed: true, value: '  ' });
    await f.componentInstance.giveBack(f.componentInstance.rows[0]);
    expect(api.rejectRegister).not.toHaveBeenCalled();
    await f.componentInstance.giveBack(f.componentInstance.rows[0]);
    expect(api.rejectRegister).toHaveBeenCalledWith('a', 'OT missing', 'v-a');
  });

  it('shows no decision buttons to someone who may not decide', () => {
    const f = mount([row('a', { canReview: false })]);
    expect(text(f)).not.toContain('Approve and publish');
    expect(text(f)).not.toContain('Return to Payroll');
    expect(text(f)).toContain("Waiting for the company's CRM");
  });

  it('says when registers could not be loaded', () => {
    const f = mount([]);
    api.listRegisters.mockReturnValueOnce(throwError(() => ({ error: { message: 'Server busy' } })));
    f.componentInstance.load();
    f.changeDetectorRef.markForCheck();
    f.detectChanges();
    expect(text(f)).toContain('Server busy');
    expect(text(f)).not.toContain('No registers here');
  });
});
