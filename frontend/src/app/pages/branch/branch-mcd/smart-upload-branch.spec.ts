import { TestBed } from '@angular/core/testing';
import { Subject, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { SmartUploadApi } from '../../../shared/smart-upload/smart-upload.api';
import { SmartUploadComponent } from '../../../shared/smart-upload/smart-upload.component';
import { ToastService } from '../../../shared/toast/toast.service';

const batch = {
  batchId: 'batch-a', mode: 'BRANCH', aiAvailable: true, autoSelectThreshold: 0.85,
  options: { branches: [{ id: 'a', name: 'A' }], items: [{ code: 'PF', name: 'PF', frequency: 'MONTHLY', branchIds: ['a'] }] },
  files: [{ id: 'f1', originalName: 'pf.pdf', size: 10, status: 'STAGED', suggestion: { itemCode: 'PF', branchId: 'a', periodYear: 2026, periodMonth: 11, preselected: true, confidence: 0.9, source: 'AI' } }],
};

describe('Smart upload when the branch changes', () => {
  const setup = () => {
    const staged = new Subject<any>();
    const api = { stage: vi.fn(() => staged), commit: vi.fn(() => of({ results: [], filed: 1, failed: 0 })), discard: vi.fn(() => of(null)) };
    TestBed.configureTestingModule({
      providers: [
        { provide: SmartUploadApi, useValue: api },
        { provide: ToastService, useValue: { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn() } },
      ],
    });
    const f = TestBed.createComponent(SmartUploadComponent);
    f.componentRef.setInput('branchId', 'a');
    f.detectChanges();
    f.componentInstance.onPick({ target: { files: [new File(['x'], 'pf.pdf')], value: '' } } as any);
    return { f, api, finish: () => { staged.next(batch); staged.complete(); f.detectChanges(); } };
  };

  it('drops files read for the previous branch instead of filing them there', () => {
    const { f, api, finish } = setup();
    finish();
    expect(f.componentInstance.selectedCount).toBe(1);
    f.componentRef.setInput('branchId', 'b');
    f.detectChanges();
    f.componentInstance.fileAll();
    expect(api.commit).not.toHaveBeenCalled();
    expect(f.componentInstance.batch).toBeNull();
    expect(api.discard).toHaveBeenCalledWith('batch-a');
  });

  it('discards a late first-branch batch even after returning to the first branch', () => {
    const { f, api, finish } = setup();
    for (const id of ['b', 'a']) {
      f.componentRef.setInput('branchId', id);
      f.detectChanges();
    }
    finish();
    f.componentInstance.fileAll();
    expect(api.discard).toHaveBeenCalledWith('batch-a');
    expect(api.commit).not.toHaveBeenCalled();
    expect(f.componentInstance.batch).toBeNull();
  });

  it('never announces a previous branch commit as a new branch filing', () => {
    const { f, api, finish } = setup();
    const delayed = new Subject<any>();
    api.commit.mockReturnValue(delayed);
    const filed = vi.fn();
    f.componentInstance.filed.subscribe(filed);
    finish();
    f.componentInstance.fileAll();
    expect(api.commit).toHaveBeenCalledWith('batch-a', [expect.objectContaining({ branchId: 'a' })]);
    f.componentRef.setInput('branchId', 'b');
    f.detectChanges();
    delayed.next({ filed: 1, failed: 0, results: [] });
    delayed.complete();
    expect(filed).not.toHaveBeenCalled();
    expect(f.componentInstance.batch).toBeNull();
    expect(f.componentInstance.busy).toBe(false);
  });

  it('ignores files still being read when the branch changed', () => {
    const { f, api, finish } = setup();
    f.componentRef.setInput('branchId', 'b');
    f.detectChanges();
    finish();
    expect(f.componentInstance.batch).toBeNull();
    expect(api.discard).toHaveBeenCalledWith('batch-a');
  });
});
