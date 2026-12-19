import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { AuthService } from '../../core/auth.service';
import { BranchComplianceDocService } from '../../core/branch-compliance-doc.service';
import { ClientBranchesService } from '../../core/client-branches.service';
import { ProtectedFileService } from '../../shared/files/services/protected-file.service';
import { ComplianceApiService } from '../../shared/services/compliance-api.service';
import { ToastService } from '../../shared/toast/toast.service';
import { BranchAuditObservationsComponent } from './branch-audit-observations/branch-audit-observations.component';
import { BranchMcdComponent } from './branch-mcd/branch-mcd.component';
import { BranchPeriodicUploadsPageComponent } from './branch-periodic-uploads/branch-periodic-uploads-page.component';
import { BranchMonthlyCompliancePageComponent } from './compliance/branch-monthly-compliance-page.component';
import { BranchReuploadInboxComponent } from './compliance/branch-reupload-inbox.component';

const auth = { getBranchIds: () => ['a', 'b'] };
const toast = { warning: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() };
const returned = { id: 'd1', returnCode: 'MUSTER_ROLL', returnName: 'Muster roll', periodYear: 2048, periodMonth: 4, remarks: 'Page 2 is missing', reviewedAt: '2048-05-02', branch: { branchName: 'Nashik' } };
const LONG = 'Register of wages, overtime, fines and deductions for every worker of the establishment';
const row = (i: number) => ({ returnCode: 'C' + i, returnName: `${LONG} ${i}`, lawArea: 'LABOUR', frequency: 'MONTHLY', category: 'Registers', dueDay: 7, document: null });

describe('Monthly documents returned by the CRM', () => {
  const listBranchDocs = vi.fn((q: any): any => of({ data: q.branchId === 'b' && q.status ? [returned] : [], total: 0 }));
  const navigate = vi.fn(() => Promise.resolve(true));
  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [BranchMonthlyCompliancePageComponent],
      providers: [
        { provide: AuthService, useValue: auth },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
        { provide: Router, useValue: { navigate } },
        { provide: BranchComplianceDocService, useValue: { getChecklist: () => of({ data: [], total: 0 }), listBranchDocs } },
        { provide: ComplianceApiService, useValue: { branchListReuploadRequests: () => of({ data: [{ id: 'r', status: 'OPEN' }] }) } },
        { provide: ClientBranchesService, useValue: { list: () => of([]) } },
        { provide: ProtectedFileService, useValue: {} },
        { provide: ToastService, useValue: toast },
      ],
    });
  });

  const open = () => {
    const f = TestBed.createComponent(BranchMonthlyCompliancePageComponent);
    f.detectChanges();
    f.componentInstance.selectTab('reupload');
    f.changeDetectorRef.markForCheck();
    f.detectChanges();
    return f;
  };

  it('lists them for every branch of the user with the remarks, and shows the OPEN count', () => {
    const f = open();
    const text = f.nativeElement.querySelector('app-branch-reupload-inbox').textContent;
    expect(listBranchDocs).toHaveBeenCalledWith(expect.objectContaining({ branchId: 'a', status: 'REUPLOAD_REQUIRED', frequency: 'MONTHLY' }));
    for (const part of ['Returned by the CRM (1)', 'Muster roll', 'April 2048', 'Nashik', 'Page 2 is missing']) expect(text).toContain(part);
    const tab = [...f.nativeElement.querySelectorAll('button')].find((b: any) => b.textContent.trim() === 'Open (1)') as HTMLElement;
    expect(tab.querySelector('.compact-action-label')).toBeNull();
    expect(tab.classList).not.toContain('compact-action');
  });

  it('includes older returns beyond the first 200 for the correct branch', () => {
    const first = Array.from({ length: 200 }, (_, i) => ({ ...returned, id: 'first-' + i }));
    const older = { ...returned, id: 'older', returnName: 'Older register' };
    listBranchDocs.mockImplementationOnce(() => of({ data: [], total: 0 }))
      .mockImplementationOnce(() => of({ data: first, total: 201 }))
      .mockImplementationOnce(() => of({ data: [older], total: 201 }));
    const inbox = TestBed.createComponent(BranchReuploadInboxComponent).componentInstance;
    inbox.loadReturned();
    expect(listBranchDocs).toHaveBeenCalledWith(expect.objectContaining({ branchId: 'b', page: 2 }));
    expect(inbox.returned).toHaveLength(201);
    expect(inbox.returned[200]).toMatchObject({ branchId: 'b', id: 'older' });
  });

  it('opens the right branch, month and item in the uploads tab', async () => {
    const f = open();
    f.nativeElement.querySelector('[aria-label="Correct Muster roll"]').click();
    await f.whenStable();
    expect(navigate).toHaveBeenCalledWith([], { queryParams: { branchId: 'b', month: '2048-04', code: 'MUSTER_ROLL' } });
    expect(f.componentInstance.activeTab).toBe('uploads');
  });

  it('reads the list again when the tab is shown again, and says when it cannot', () => {
    const f = open();
    const inbox = () => f.debugElement.query((d) => d.componentInstance instanceof BranchReuploadInboxComponent).componentInstance as BranchReuploadInboxComponent;
    expect(inbox().returned).toHaveLength(1);
    f.componentInstance.selectTab('uploads'); f.changeDetectorRef.markForCheck(); f.detectChanges();
    listBranchDocs.mockReturnValueOnce(throwError(() => new Error('offline')));
    f.componentInstance.selectTab('reupload'); f.changeDetectorRef.markForCheck(); f.detectChanges();
    expect(inbox().returned).toEqual([]);
    expect(inbox().returnedError).toContain('Refresh');
  });

  it('keeps long names readable and rows at their own height on a phone', async () => {
    await page.viewport(375, 700);
    TestBed.overrideProvider(BranchComplianceDocService, { useValue: { getChecklist: () => of({ data: Array.from({ length: 30 }, (_, i) => row(i)), total: 30 }), listBranchDocs } });
    const f = TestBed.createComponent(BranchMcdComponent);
    f.detectChanges();
    const list = f.nativeElement.querySelector('.list') as HTMLElement;
    list.style.maxHeight = '400px';
    for (const card of Array.from(f.nativeElement.querySelectorAll('.list-row')) as HTMLElement[]) {
      card.style.minHeight = '44px';
      const title = card.querySelector('.row-title') as HTMLElement;
      expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth + 1);
      expect(card.scrollHeight).toBeLessThanOrEqual(card.clientHeight + 1);
      expect(card.clientHeight).toBeGreaterThan(60);
    }
  });

  it('shows the whole name of a document flagged by an auditor on a phone', async () => {
    await page.viewport(375, 700);
    TestBed.overrideProvider(ComplianceApiService, { useValue: { branchListReuploadRequests: () => of({ data: [{ id: 'r', status: 'OPEN', title: LONG }] }) } });
    const f = TestBed.createComponent(BranchReuploadInboxComponent);
    f.detectChanges();
    const title = [...f.nativeElement.querySelectorAll('h3')].find((h: any) => h.textContent.includes(LONG)) as HTMLElement;
    expect(getComputedStyle(title).textOverflow).not.toBe('ellipsis');
    expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth + 1);
    expect(title.getBoundingClientRect().right).toBeLessThanOrEqual(375);
  });

  it('names a flagged document and its status in words, not codes', () => {
    const rows = [
      { id: 'r1', status: 'REJECTED', documentType: 'COMPLIANCE_EVIDENCE', deadlineDate: '2000-01-01' },
      { id: 'r2', status: 'REVERIFIED', documentType: 'COMPLIANCE_EVIDENCE' },
      { id: 'r3', status: 'OPEN', documentType: 'COMPLIANCE_EVIDENCE', deadlineDate: '2000-01-01' },
    ];
    TestBed.overrideProvider(ComplianceApiService, { useValue: { branchListReuploadRequests: () => of({ data: rows }) } });
    const f = TestBed.createComponent(BranchReuploadInboxComponent);
    f.componentInstance.setTab('ALL');
    f.detectChanges();
    const cards = [...f.nativeElement.querySelectorAll('.space-y-4 > div')].map((c: any) => c.textContent.replace(/\s+/g, ' '));
    expect(cards).toHaveLength(3);
    for (const text of cards) {
      expect(text).toContain('Compliance evidence');
      expect(text).not.toMatch(/COMPLIANCE_EVIDENCE|REJECTED|REVERIFIED|OVERDUE|\bOPEN\b/);
    }
    expect(cards.join(' ')).toContain('Rejected');
    expect(cards.join(' ')).toContain('Re-verified');
    expect(cards.join(' ')).toContain('Overdue');
    // The filter tabs above the cards use the same words; filtering still uses the codes.
    const tabs = [...f.nativeElement.querySelectorAll('.flex-wrap > button')].map((b: any) => b.textContent.trim());
    expect(tabs).toEqual(['Open (1)', 'Submitted (0)', 'Rejected (1)', 'Re-verified (1)', 'All (3)']);
    (f.nativeElement.querySelectorAll('.flex-wrap > button')[2] as HTMLElement).click();
    f.detectChanges();
    expect(f.componentInstance.statusTab).toBe('REJECTED');
    expect(f.nativeElement.querySelectorAll('.space-y-4 > div')).toHaveLength(1);
  });

  it('names the document once in the Not Applicable pop-up, with its unit', () => {
    const rows = [{ id: 'r1', status: 'OPEN', title: 'Fire safety certificate', unitName: 'Nashik' }];
    TestBed.overrideProvider(ComplianceApiService, { useValue: { branchListReuploadRequests: () => of({ data: rows }) } });
    const f = TestBed.createComponent(BranchReuploadInboxComponent);
    f.detectChanges();
    const naButton = [...f.nativeElement.querySelectorAll('button')].find((b: any) => b.textContent.trim() === 'Not Applicable') as HTMLElement;
    naButton.click();
    f.detectChanges();
    const dialog = f.nativeElement.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(f.nativeElement.querySelector('#' + dialog.getAttribute('aria-labelledby')).textContent.trim()).toBe('Mark as Not Applicable');
    const text = dialog.textContent!.replace(/\s+/g, ' ');
    expect(text.split('Fire safety certificate')).toHaveLength(2);
    expect(text).toContain('Nashik');
    const remarks = dialog.querySelector('textarea') as HTMLTextAreaElement;
    expect(dialog.querySelector(`label[for="${remarks.id}"]`)?.textContent).toContain('Remarks');
  });

  it('starts the Not Applicable pop-up in the reason box and closes it with Escape', async () => {
    const rows = [{ id: 'r1', status: 'OPEN', title: 'Fire safety certificate' }];
    TestBed.overrideProvider(ComplianceApiService, { useValue: { branchListReuploadRequests: () => of({ data: rows }) } });
    const f = TestBed.createComponent(BranchReuploadInboxComponent);
    document.body.appendChild(f.nativeElement);
    f.detectChanges();
    const naButton = [...f.nativeElement.querySelectorAll('button')].find((b: any) => b.textContent.trim() === 'Not Applicable') as HTMLElement;
    naButton.focus();
    naButton.click();
    f.detectChanges();
    await new Promise((r) => setTimeout(r));
    const remarks = f.nativeElement.querySelector('#branch-na-remarks') as HTMLTextAreaElement;
    expect(document.activeElement).toBe(remarks);
    remarks.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    f.detectChanges();
    await new Promise((r) => setTimeout(r));
    expect(f.nativeElement.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(naButton);
    f.nativeElement.remove();
  });
});

describe('Periodic uploads for a user of several branches', () => {
  it('opens the branch of the link and loads the one chosen', () => {
    const params = convertToParamMap({ branchId: 'b' });
    const getChecklist = vi.fn((_q: any) => of({ data: [], total: 0 }));
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [BranchPeriodicUploadsPageComponent],
      providers: [
        { provide: AuthService, useValue: auth },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: params }, queryParamMap: of(params), paramMap: of(convertToParamMap({})), data: of({}) } },
        { provide: BranchComplianceDocService, useValue: { getChecklist } },
        { provide: ClientBranchesService, useValue: { list: () => of([{ id: 'a', branchName: 'Pune' }, { id: 'b', branchName: 'Nashik' }]) } },
        { provide: ProtectedFileService, useValue: {} },
        { provide: ToastService, useValue: toast },
      ],
    });
    const f = TestBed.createComponent(BranchPeriodicUploadsPageComponent);
    f.detectChanges();
    expect(getChecklist.mock.lastCall![0].branchId).toBe('b');
    f.componentInstance.openUploadModal({ returnCode: 'X', document: null } as any);
    const select = f.nativeElement.querySelector('select[name=branchPicker]') as HTMLSelectElement;
    expect(select.textContent).toContain('Pune');
    select.value = 'a';
    select.dispatchEvent(new Event('change'));
    expect(getChecklist.mock.lastCall![0].branchId).toBe('a');
    expect(f.componentInstance.showUploadModal).toBe(false);
  });
});

describe('Branch observations from several audits', () => {
  it('tells equal reference numbers apart by the audit code and keeps the severity filter readable', async () => {
    await page.viewport(768, 900);
    TestBed.resetTestingModule();
    const obs = (id: string, auditCode: string) => ({ id, auditCode, observationRef: 'AO-2081-001', category: 'Safety', description: id, severity: 'Minor', status: 'Open' });
    TestBed.configureTestingModule({
      imports: [BranchAuditObservationsComponent],
      providers: [
        { provide: AuthService, useValue: { getBranchIds: () => [] } },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
        { provide: ClientBranchesService, useValue: {} },
        { provide: ToastService, useValue: toast },
      ],
    });
    const f = TestBed.createComponent(BranchAuditObservationsComponent);
    const c: any = f.componentInstance;
    f.detectChanges();
    c.observations = [obs('1', 'AUD-2081-001'), obs('2', 'AUD-2081-002')].map((o) => c.mapObservation(o));
    c.searchTerm = 'aud-2081-002';
    c.applyFilters();
    expect(c.filteredObservations.map((o: any) => o.id)).toEqual(['2']);
    f.changeDetectorRef.markForCheck();
    f.detectChanges();
    expect(f.nativeElement.querySelector('tbody td').textContent).toContain('AUD-2081-002');
    expect(f.nativeElement.querySelector('#bao-severity-filter').offsetWidth).toBeGreaterThanOrEqual(120);
  });
});
