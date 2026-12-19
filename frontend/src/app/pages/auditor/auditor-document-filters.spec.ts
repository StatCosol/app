import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { of, Subject } from 'rxjs';
import { vi } from 'vitest';
import { AuditorAuditWorkspaceComponent } from './auditor-audit-workspace.component';
import { AuditsService } from '../../core/audits.service';
import { AiApiService } from '../../core/ai-api.service';
import { AuditorAuditService } from '../../core/auditor-audit.service';
import { AuditorObservationsService } from '../../core/auditor-observations.service';
import { ToastService } from '../../shared/toast/toast.service';
import { ConfirmDialogService } from '../../shared/ui/confirm-dialog/confirm-dialog.service';
import { ProtectedFileService } from '../../shared/files/services/protected-file.service';

const documents = [
  { id: 'one', branchId: 'branch-a', branchName: 'Branch A', contractorUserId: 'vendor-a', contractorName: 'Vendor A', docType: 'WAGES', fileName: 'selected-wages.pdf', status: 'SUBMITTED' },
  { id: 'two', branchId: 'branch-a', branchName: 'Branch A', contractorUserId: 'vendor-a', contractorName: 'Vendor A', docType: 'ESI', fileName: 'approved-esi.pdf', status: 'APPROVED' },
  { id: 'three', branchId: 'branch-a', branchName: 'Branch A', contractorUserId: 'vendor-b', contractorName: 'Vendor B', docType: 'WAGES', fileName: 'other-vendor.pdf', status: 'SUBMITTED' },
  { id: 'four', branchId: 'branch-b', branchName: 'Branch B', contractorUserId: 'vendor-a', contractorName: 'Vendor A', docType: 'WAGES', fileName: 'other-branch.pdf', status: 'SUBMITTED' },
];

function setup(api: any = {}) {
  const c = new AuditorAuditWorkspaceComponent({} as any, {} as any, api, {} as any, {} as any, {} as any, {} as any, {} as any, { markForCheck: vi.fn() } as any, {} as any);
  c.auditId = 'audit'; c.audit = { status: 'IN_PROGRESS', clientId: 'client' };
  c.contractorDocuments = documents.map(d => ({ ...d }));
  c.branchDocuments = [{ id: 'branch-doc', fileName: 'licence.pdf', branchId: 'branch-a', branchName: 'Branch A' }];
  return c;
}

describe('Auditor document filters', () => {
  afterEach(() => { vi.restoreAllMocks(); TestBed.resetTestingModule(); });

  it('renders assigned scope labels before uploads exist without creating document rows', async () => {
    vi.spyOn(AuditorAuditWorkspaceComponent.prototype, 'ngOnInit').mockImplementation(() => {});
    await TestBed.configureTestingModule({ imports: [AuditorAuditWorkspaceComponent], providers: [ActivatedRoute, Router, AuditsService, AiApiService, AuditorAuditService, AuditorObservationsService, ToastService, ConfirmDialogService, ProtectedFileService].map(provide => ({ provide, useValue: { url: '/auditor' } })) }).compileComponents();
    const fixture = TestBed.createComponent(AuditorAuditWorkspaceComponent);
    const c = fixture.componentInstance;
    c.loading = false; c.auditId = 'audit'; c.activeTab = 'documents';
    c.audit = { status: 'PLANNED', auditType: 'CONTRACTOR', branchId: 'branch-a', branch: { branchName: 'Branch A' }, contractorUserId: 'vendor-a', contractorUser: { name: 'Vendor A' } };
    c.documentGroup = 'CONTRACTOR'; c.changeDocumentFilters('group');
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const selectedLabel = (name: string) => {
      const label = Array.from(fixture.nativeElement.querySelectorAll('.document-filters label') as NodeListOf<HTMLLabelElement>).find(item => item.firstChild?.textContent?.trim() === name);
      return label?.querySelector('select')?.selectedOptions[0]?.textContent?.trim();
    };
    expect(selectedLabel('Branch / unit')).toBe('Branch A');
    expect(selectedLabel('Contractor')).toBe('Vendor A');
    expect(c.visibleDocuments).toEqual([]);
    expect(fixture.nativeElement.querySelectorAll('.document-review').length).toBe(0);
    expect(fixture.nativeElement.textContent).toContain('0 matching document(s)');
    // Arriving uploads replace the fallback options without duplicating scope or admitting other vendors.
    c.contractorDocuments = documents;
    fixture.changeDetectorRef.markForCheck(); fixture.detectChanges(); await fixture.whenStable();
    expect(c.documentBranchOptions.filter(option => option.id === 'branch-a')).toHaveLength(1);
    expect(c.documentContractorOptions.filter(option => option.id === 'vendor-a')).toHaveLength(1);
    expect(c.visibleDocuments.map(row => row.id)).toEqual(['one', 'two']);
    expect(selectedLabel('Contractor')).toBe('Vendor A');
    fixture.destroy();
  });

  it('preserves an empty assigned branch label across groups without inventing scope for legacy audits', () => {
    const c = setup(); c.contractorDocuments = []; c.branchDocuments = [];
    c.audit = { branchId: 'branch-a', branchName: 'Branch A', contractorUserId: 'vendor-a', contractorName: 'Vendor A' };
    for (const group of ['BRANCH', 'SUPPORTING', 'CONTRACTOR']) {
      c.documentGroup = group; c.changeDocumentFilters('group');
      expect(c.documentBranchOptions).toEqual([{ id: 'branch-a', name: 'Branch A' }]);
      expect(c.visibleDocuments).toEqual([]);
    }
    c.contractorDocBranchFilter = 'branch-b';
    expect(c.documentContractorOptions).toEqual([]);
    c.audit = {}; c.changeDocumentFilters('group');
    expect(c.documentBranchOptions).toEqual([]);
    expect(c.documentContractorOptions).toEqual([]);
    expect(c.documentSelectionReady).toBe(false);
  });

  it('starts without combined queues and requires explicit scope for multi-branch audits', () => {
    const c = setup(); expect(c.visibleDocuments).toEqual([]);
    c.documentGroup = 'CONTRACTOR'; c.changeDocumentFilters('group');
    expect(c.contractorDocBranchFilter).toBe(''); expect(c.filteredContractorDocuments).toEqual([]);
    c.contractorDocBranchFilter = 'branch-a'; c.changeDocumentFilters('branch');
    expect(c.documentContractorFilter).toBe(''); expect(c.filteredContractorDocuments).toEqual([]);
    c.documentContractorFilter = 'vendor-a'; c.changeDocumentFilters('contractor');
    expect(c.visibleDocuments.map(d => d.id)).toEqual(['one', 'two']);
    expect(c.filteredBranchDocuments).toEqual([]);
    c.documentTypeFilter = 'WAGES'; c.documentStatusFilter = 'SUBMITTED';
    expect(c.visibleDocuments.map(d => d.id)).toEqual(['one']);
    c.documentSearch = 'does not exist'; expect(c.visibleDocuments).toEqual([]);
  });

  it('resets dependent filters and old previews on branch changes', () => {
    const c = setup(); c.documentGroup = 'CONTRACTOR'; c.changeDocumentFilters('group');
    c.contractorDocBranchFilter = 'branch-a'; c.changeDocumentFilters('branch');
    c.documentContractorFilter = 'vendor-a'; c.changeDocumentFilters('contractor');
    c.documentFileFilter = 'one'; c.documentTypeFilter = 'WAGES'; c.documentSearch = 'selected';
    c.preview = { url: '/old', name: 'old.pdf' };
    c.contractorDocBranchFilter = 'branch-b'; c.changeDocumentFilters('branch');
    expect(c.documentFileFilter).toBe(''); expect(c.documentTypeFilter).toBe(''); expect(c.documentSearch).toBe(''); expect(c.preview).toBeNull();
    expect(c.visibleDocuments.map(d => d.id)).toEqual(['four']);
  });

  it('keeps a specific file selection separate from type and status filters', () => {
    const c = setup(); c.documentGroup = 'CONTRACTOR'; c.contractorDocBranchFilter = 'branch-a'; c.documentContractorFilter = 'vendor-a';
    c.documentFileFilter = 'two'; expect(c.visibleDocuments.map(d => d.id)).toEqual(['two']);
    c.documentStatusFilter = 'SUBMITTED'; c.changeDocumentFilters('detail');
    expect(c.documentFileFilter).toBe(''); expect(c.visibleDocuments.map(d => d.id)).toEqual(['one']);
  });

  it('lists each uploader once with what is waiting, and selects that uploader in one step', () => {
    const c = setup();
    c.audit = { status: 'IN_PROGRESS', clientId: 'client', branchId: 'branch-a', auditType: 'FACTORY' };
    c.contractorDocuments = documents.filter(d => d.branchId === 'branch-a').map(d => ({ ...d }));
    expect(c.documentScopes.map(s => [s.label, s.total, s.pending])).toEqual([
      ['Branch / unit documents', 1, 1],
      ['Vendor A', 2, 1],
      ['Vendor B', 1, 1],
    ]);
    // Nothing is combined until the auditor picks an uploader.
    expect(c.visibleDocuments).toEqual([]);
    const vendorB = c.documentScopes[2];
    c.selectDocumentScope(vendorB);
    expect(c.isDocumentScopeActive(vendorB)).toBe(true);
    expect(c.isDocumentScopeActive(c.documentScopes[1])).toBe(false);
    expect([c.documentGroup, c.contractorDocBranchFilter, c.documentContractorFilter]).toEqual(['CONTRACTOR', 'branch-a', 'vendor-b']);
    expect(c.visibleDocuments.map(d => d.id)).toEqual(['three']);
    c.selectDocumentScope(c.documentScopes[0]);
    expect(c.filteredBranchDocuments.map(d => d.id)).toEqual(['branch-doc']);
    expect(c.filteredContractorDocuments).toEqual([]);
  });

  it('names the branch on each uploader only when an audit spans several branches', () => {
    const c = setup();
    expect(c.documentScopes.map(s => s.label)).toEqual([
      'Branch / unit documents — Branch A',
      'Vendor A — Branch A',
      'Vendor A — Branch B',
      'Vendor B — Branch A',
    ]);
  });

  it('lists files waiting for review first, then by document type', () => {
    const c = setup();
    c.contractorDocuments = [
      { id: 'approved', branchId: 'branch-a', contractorUserId: 'vendor-a', contractorName: 'Vendor A', docType: 'ATTENDANCE', fileName: 'a.pdf', status: 'APPROVED' },
      { id: 'wages', branchId: 'branch-a', contractorUserId: 'vendor-a', contractorName: 'Vendor A', docType: 'WAGES', fileName: 'w.pdf', status: 'SUBMITTED' },
      { id: 'rejected', branchId: 'branch-a', contractorUserId: 'vendor-a', contractorName: 'Vendor A', docType: 'BONUS', fileName: 'b.pdf', status: 'REJECTED' },
      { id: 'esi', branchId: 'branch-a', contractorUserId: 'vendor-a', contractorName: 'Vendor A', docType: 'ESI', fileName: 'e.pdf', status: 'SUBMITTED' },
    ];
    c.documentGroup = 'CONTRACTOR'; c.contractorDocBranchFilter = 'branch-a'; c.documentContractorFilter = 'vendor-a';
    expect(c.visibleDocuments.map(d => d.id)).toEqual(['esi', 'wages', 'rejected', 'approved']);
    expect(c.visibleNeedReviewCount).toBe(2);
  });

  it('keeps each contractor in one block when several are shown together', () => {
    const c = setup();
    c.contractorDocuments = [
      { id: 'b-pf', branchId: 'branch-a', contractorUserId: 'vendor-b', contractorName: 'Vendor B', docType: 'PF', fileName: 'b-pf.pdf', status: 'SUBMITTED' },
      { id: 'a-done', branchId: 'branch-a', contractorUserId: 'vendor-a', contractorName: 'Vendor A', docType: 'ESI', fileName: 'a-esi.pdf', status: 'APPROVED' },
      { id: 'b-esi', branchId: 'branch-a', contractorUserId: 'vendor-b', contractorName: 'Vendor B', docType: 'ESI', fileName: 'b-esi.pdf', status: 'SUBMITTED' },
      { id: 'a-pf', branchId: 'branch-a', contractorUserId: 'vendor-a', contractorName: 'Vendor A', docType: 'PF', fileName: 'a-pf.pdf', status: 'SUBMITTED' },
    ];
    c.documentGroup = 'CONTRACTOR'; c.contractorDocBranchFilter = 'branch-a'; c.documentContractorFilter = 'ALL';
    const rows = c.visibleDocuments;
    expect(rows.map(d => d.id)).toEqual(['a-pf', 'a-done', 'b-esi', 'b-pf']);
    expect(rows.map((_, i) => c.startsContractorBlock(rows, i))).toEqual([true, false, true, false]);
    expect(c.contractorBlockSummary(rows, rows[0])).toBe('2 file(s) · 1 to review');
    // A single contractor needs no heading.
    c.documentContractorFilter = 'vendor-a';
    expect(c.startsContractorBlock(c.visibleDocuments, 0)).toBe(false);
  });

  it('keeps distinct contractors with identical names in separate contiguous blocks', () => {
    const c = setup();
    c.contractorDocuments = [
      { id: 'b-pf', branchId: 'branch-a', contractorUserId: 'vendor-b', contractorName: 'Vendor A', docType: 'PF', fileName: 'b-pf.pdf', status: 'SUBMITTED' },
      { id: 'a-done', branchId: 'branch-a', contractorUserId: 'vendor-a', contractorName: 'Vendor A', docType: 'ESI', fileName: 'a-esi.pdf', status: 'APPROVED' },
      { id: 'b-esi', branchId: 'branch-a', contractorUserId: 'vendor-b', contractorName: 'Vendor A', docType: 'ESI', fileName: 'b-esi.pdf', status: 'SUBMITTED' },
      { id: 'a-pf', branchId: 'branch-a', contractorUserId: 'vendor-a', contractorName: 'Vendor A', docType: 'PF', fileName: 'a-pf.pdf', status: 'SUBMITTED' },
    ];
    c.documentGroup = 'CONTRACTOR'; c.contractorDocBranchFilter = 'branch-a'; c.documentContractorFilter = 'ALL';
    const rows = c.visibleDocuments;
    expect(rows.map(d => d.id)).toEqual(['a-pf', 'a-done', 'b-esi', 'b-pf']);
    expect(rows.map((_, i) => c.startsContractorBlock(rows, i))).toEqual([true, false, true, false]);
    expect(c.contractorBlockSummary(rows, rows[0])).toBe('2 file(s) · 1 to review');
    // A single contractor needs no heading.
    c.documentContractorFilter = 'vendor-a';
    expect(c.startsContractorBlock(c.visibleDocuments, 0)).toBe(false);
  });

  it('cancels old audit responses and clears the previous documents on scope change', () => {
    const pending = new Subject<any>();
    const c = setup({ auditorListAuditDocuments: () => pending }); c.auditDocuments = documents;
    c.loadAuditDocuments(); expect(pending.observed).toBe(true);
    vi.spyOn(c as any, 'loadCategories').mockImplementation(() => {});
    vi.spyOn(c as any, 'loadCockpit').mockImplementation(() => {});
    vi.spyOn(c, 'loadUploadLock').mockImplementation(() => {});
    (c as any).initializeForAudit('new-audit');
    expect(pending.observed).toBe(false); expect(c.auditDocuments).toEqual([]);
    pending.next({ contractorDocuments: documents }); expect(c.contractorDocuments).toEqual([]);
    expect(c.documentGroup).toBe(''); c.ngOnDestroy();
  });

  it('renders only the selected contractor queue and file, without the other groups', async () => {
    vi.spyOn(AuditorAuditWorkspaceComponent.prototype, 'ngOnInit').mockImplementation(() => {});
    await TestBed.configureTestingModule({ imports: [AuditorAuditWorkspaceComponent], providers: [ActivatedRoute, Router, AuditsService, AiApiService, AuditorAuditService, AuditorObservationsService, ToastService, ConfirmDialogService, ProtectedFileService].map(provide => ({ provide, useValue: { url: '/auditor' } })) }).compileComponents();
    const fixture = TestBed.createComponent(AuditorAuditWorkspaceComponent); const c = fixture.componentInstance;
    c.loading = false; c.auditId = 'audit'; c.audit = { status: 'IN_PROGRESS', client: { clientName: 'Client' } }; c.activeTab = 'documents';
    c.contractorDocuments = documents; c.branchDocuments = [{ id: 'branch-doc', fileName: 'hidden-branch.pdf' }];
    fixture.detectChanges(); await fixture.whenStable(); expect(fixture.nativeElement.querySelectorAll('.document-review').length).toBe(0);
    c.documentGroup = 'CONTRACTOR'; c.contractorDocBranchFilter = 'branch-a'; c.documentContractorFilter = 'vendor-a'; c.documentFileFilter = 'one';
    fixture.changeDetectorRef.markForCheck(); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(c.visibleDocuments.map(d => d.id)).toEqual(['one']);
    const rows = fixture.nativeElement.querySelectorAll('.document-review'); expect(rows.length).toBe(1); expect(rows[0].textContent).toContain('selected-wages.pdf');
    expect(fixture.nativeElement.querySelectorAll('tbody tr').length).toBe(0);
    expect(rows[0].textContent).not.toContain('other-branch.pdf');
    fixture.destroy();
  });
});

describe('Assigned audit navigation context',()=>{
  it('restores the selected client branch and test scope on the back action',()=>{
    const navigate=vi.fn();
    const query=new Map(Object.entries({recordScope:'TEST',returnClientId:'client-a',returnBranchId:'branch-a',returnContractorUserId:'vendor-a',returnPeriodCode:'2026-11',returnStatus:'IN_PROGRESS'}));
    const c=new AuditorAuditWorkspaceComponent({snapshot:{queryParamMap:{get:(key:string)=>query.get(key)||null}}} as any,{navigate} as any,{} as any,{} as any,{} as any,{} as any,{} as any,{} as any,{} as any,{} as any);
    c.auditId='audit-a';c.goBack();
    expect(navigate).toHaveBeenCalledWith(['/auditor/audits'],{queryParams:{recordScope:'TEST',fromAuditId:'audit-a',clientId:'client-a',branchId:'branch-a',contractorUserId:'vendor-a',periodCode:'2026-11',auditType:null,status:'IN_PROGRESS',search:null}});
  });
  it('preselects only the exact assigned branch and contractor when opening an audit',()=>{
    const c=setup({auditorGetAudit:()=>of({id:'audit',clientId:'client',branchId:'branch-a',contractorUserId:'vendor-a',auditType:'CONTRACTOR'})});
    for(const name of ['loadReportStatus','loadStatutoryEntry','loadEvidence','loadObservations','loadAuditDocuments','loadNonCompliances','loadChecklist','loadAuditInfo','loadSubmissionHistory'])(c as any)[name]=vi.fn();
    (c as any).loadCockpit('audit');
    expect(c.documentGroup).toBe('CONTRACTOR');expect(c.contractorDocBranchFilter).toBe('branch-a');expect(c.documentContractorFilter).toBe('vendor-a');
    expect(c.filteredContractorDocuments.map(d=>d.id)).toEqual(['one','two']);
  });
});
