import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { BranchComplianceDocService } from '../../core/branch-compliance-doc.service';
import { ClientBranchesService } from '../../core/client-branches.service';
import { ReportsService } from '../../core/reports.service';
import { BranchPickerComponent, openingBranch } from '../../shared/branch-picker/branch-picker.component';
import { ProtectedFileService } from '../../shared/files/services/protected-file.service';
import { ToastService } from '../../shared/toast/toast.service';
import { BranchMcdComponent } from './branch-mcd/branch-mcd.component';

const route = (branchId?: string) =>
  ({ snapshot: { queryParamMap: convertToParamMap(branchId ? { branchId } : {}) } }) as unknown as ActivatedRoute;
const auth = (ids: string[]) => ({ getBranchIds: () => ids }) as unknown as AuthService;

describe('BranchDesk user with several branches', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('opens the branch a link names, but only one of their own', () => {
    expect(openingBranch(auth(['a', 'b']), route('b'))).toBe('b');
    expect(openingBranch(auth(['a', 'b']), route('other'))).toBe('a');
    expect(openingBranch(auth(['a', 'b']), route())).toBe('a');
    expect(openingBranch(auth([]), route())).toBe('');
  });

  const picker = (ids: string[], list: () => unknown) => {
    TestBed.configureTestingModule({
      imports: [BranchPickerComponent],
      providers: [{ provide: AuthService, useValue: auth(ids) }, { provide: ClientBranchesService, useValue: { list } }],
    });
    const f = TestBed.createComponent(BranchPickerComponent);
    f.detectChanges();
    return [...f.nativeElement.querySelectorAll('option')].map((o: any) => o.textContent.trim());
  };

  it('offers only mapped branches by name, and nothing for a single branch', () => {
    const rows = () => of([{ id: 'a', branchName: 'Pune' }, { id: 'b', branchName: 'Nashik' }, { id: 'c', branchName: 'Not mine' }]);
    expect(picker(['a', 'b'], rows)).toEqual(['Pune', 'Nashik']);
    TestBed.resetTestingModule();
    expect(picker(['a'], rows)).toEqual([]);
  });

  it('keeps the branches selectable when their names cannot be read', () => {
    expect(picker(['a', 'b'], () => throwError(() => new Error('offline')))).toEqual(['Branch 1', 'Branch 2']);
  });

  it('closes an open upload when the branch changes, then loads the new branch', () => {
    const getChecklist = vi.fn((_q: any) => of({ data: [], total: 0 }));
    TestBed.configureTestingModule({
      imports: [BranchMcdComponent],
      providers: [
        { provide: AuthService, useValue: auth(['a', 'b']) },
        { provide: ActivatedRoute, useValue: route('b') },
        { provide: BranchComplianceDocService, useValue: { getChecklist, listBranchDocs: () => of({ data: [], total: 0 }) } },
        { provide: ReportsService, useValue: {} },
        { provide: ProtectedFileService, useValue: {} },
        { provide: ToastService, useValue: { warning: vi.fn(), error: vi.fn(), success: vi.fn() } },
      ],
    });
    const c = TestBed.createComponent(BranchMcdComponent).componentInstance;
    c.ngOnInit();
    expect(getChecklist.mock.lastCall![0].branchId).toBe('b');
    c.openUploadModal({ returnCode: 'MUSTER_ROLL' } as any);
    c.changeBranch('a');
    expect(c.showUploadModal).toBe(false);
    expect(c.uploadTarget).toBeNull();
    expect(getChecklist.mock.lastCall![0].branchId).toBe('a');
    c.ngOnDestroy();
  });
});
