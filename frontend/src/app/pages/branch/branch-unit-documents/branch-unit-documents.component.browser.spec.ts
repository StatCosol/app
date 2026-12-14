import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { of, Subject } from 'rxjs';
import { vi } from 'vitest';
import { CrmUnitDocumentsApi } from '../../../core/api/crm-unit-documents.api';
import { AuthService } from '../../../core/auth.service';
import { ClientBranchesService } from '../../../core/client-branches.service';
import { ProtectedFileService } from '../../../shared/files/services/protected-file.service';
import { ToastService } from '../../../shared/toast/toast.service';
import { BranchUnitDocumentsComponent } from './branch-unit-documents.component';

describe('BranchDesk unit document audience', () => {
  function render(files: object[], ids = ['a', 'b']) {
    const branches = new Subject<object[]>();
    const download = vi.fn(() => of(null));
    TestBed.configureTestingModule({
      imports: [BranchUnitDocumentsComponent],
      providers: [
        { provide: AuthService, useValue: { getUser: () => ({ clientId: 'c' }), getBranchIds: () => ids } },
        { provide: ClientBranchesService, useValue: { list: () => branches } },
        { provide: ProtectedFileService, useValue: { download } },
        { provide: ToastService, useValue: { error: vi.fn() } },
        { provide: CrmUnitDocumentsApi, useValue: {
          listForBranch: () => of(files),
          registrationOptions: () => of([]),
          downloadUrl: (id: string, role: string) => role + '/' + id,
        } },
      ],
    });
    const fixture = TestBed.createComponent(BranchUnitDocumentsComponent);
    fixture.detectChanges();
    const rows = () => Array.from<HTMLTableRowElement>(fixture.nativeElement.querySelectorAll('tbody tr'));
    const labels = () => rows().map(row => row.cells[2].textContent.trim());
    return { fixture, branches, rows, labels, download };
  }

  it('resolves late branch names by document ID independently of the upload target', () => {
    const { fixture, branches, rows, labels, download } = render([
      { id: '1', scope: 'BRANCH', branchId: 'b', fileName: 'B.pdf' },
      { id: '2', scope: 'BRANCH', branchId: 'a', fileName: 'A.pdf' },
      { id: '3', scope: 'COMPANY', branchId: null },
    ]);
    expect(labels()).toEqual(['Branch name unavailable', 'Branch name unavailable', 'All branches']);
    branches.next([{ id: 'a', branchName: 'North' }, { id: 'b', name: 'South' }]);
    fixture.detectChanges();
    expect(labels()).toEqual(['South', 'North', 'All branches']);
    fixture.componentInstance.uploadBranchId = 'b';
    fixture.componentInstance.clearFilters();
    fixture.detectChanges();
    expect(labels()).toEqual(['South', 'North', 'All branches']);
    rows()[0].querySelector<HTMLButtonElement>('[aria-label="Download"]')!.click();
    expect(download).toHaveBeenCalledWith('branch/1', 'B.pdf');
    rows()[1].querySelector<HTMLButtonElement>('[aria-label="View"]')!.click();
    expect(fixture.componentInstance.documentPreview).toEqual({ url: 'branch/2', name: 'A.pdf' });
  });

  it('only uses assigned names and never guesses a missing branch', () => {
    const { fixture, branches, labels } = render(
      ['a', 'other', null].map(branchId => ({ scope: 'BRANCH', branchId })), ['a'],
    );
    branches.next([{ id: 'a', branch_name: 'Main' }, { id: 'other', branchName: 'Excluded' }]);
    fixture.detectChanges();
    expect(labels()).toEqual(['Main', 'Branch name unavailable', 'Branch name unavailable']);
  });
});
