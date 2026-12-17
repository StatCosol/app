import { Type } from '@angular/core';
import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuditorAuditService } from '../../core/auditor-audit.service';
import { errorInterceptor } from '../../core/interceptors/error.interceptor';
import { AuditFieldworkComponent } from '../../shared/audit-fieldwork/audit-fieldwork.component';
import { HeatmapComponent } from '../../shared/risk/heatmap.component';
import { AuditeeAuditDocumentsComponent } from '../../shared/statutory-audit-entry/auditee-audit-documents.component';
import { ToastService } from '../../shared/toast/toast.service';
import { BranchAuditObservationsComponent } from '../branch/branch-audit-observations/branch-audit-observations.component';
import { CcoReportQaComponent } from '../cco/cco-report-qa.component';
import { ContractorTasksComponent } from '../contractor/tasks/contractor-tasks.component';
import { CrmAuditManagementPageComponent } from '../crm/audits/crm-audit-management-page.component';
import { CrmReportsComponent } from '../crm/crm-reports.component';
import { AuditorAuditWorkspaceComponent } from './auditor-audit-workspace.component';
import { AuditorStatutoryEntryComponent } from './auditor-statutory-entry.component';

/** Renders one real screen with its start-up loading switched off. */
function screen<T>(type: Type<T>, state: Record<string, unknown> = {}) {
  vi.spyOn(type.prototype, 'ngOnInit').mockImplementation(() => {});
  TestBed.configureTestingModule({
    imports: [type],
    providers: [provideRouter([]), provideHttpClient(withInterceptors([errorInterceptor])), provideHttpClientTesting()],
  });
  const toast = TestBed.inject(ToastService);
  const error = vi.spyOn(toast, 'error').mockImplementation(() => {});
  const success = vi.spyOn(toast, 'success').mockImplementation(() => {});
  const fixture = TestBed.createComponent(type);
  const c = fixture.componentInstance as any;
  Object.assign(c, state);
  const el: HTMLElement = fixture.nativeElement;
  const text = (selector?: string) =>
    ((selector ? el.querySelector(selector) : el)?.textContent || '').replace(/\s+/g, ' ').trim();
  return { c, fixture, el, text, error, success, http: TestBed.inject(HttpTestingController) };
}
const pick = (name: string, type: string, size = 10) => {
  const file = new File(['x'], name, { type });
  Object.defineProperty(file, 'size', { value: size });
  return { target: { files: [file], value: name } } as unknown as Event;
};
afterEach(() => {
  vi.restoreAllMocks();
  TestBed.resetTestingModule();
});

describe('A message reaches the user wherever the page is scrolled', () => {
  it('says a refused file was not uploaded, and drops the earlier success', async () => {
    const { c, error } = screen(AuditeeAuditDocumentsComponent, { message: 'Document for point 1 uploaded.' });
    await c.upload({ id: 'p', serial: 2 }, pick('big.pdf', 'application/pdf', 11 * 1024 * 1024));
    expect(error).toHaveBeenCalledWith('File not uploaded', expect.stringContaining('10 MB'));
    expect(c.error).toContain('10 MB');
    expect(c.message).toBe('');
  });
  it('confirms an upload where the auditee is working', async () => {
    const { c, success, http } = screen(AuditeeAuditDocumentsComponent, { auditId: 'a' });
    const done = c.upload({ id: 'p', serial: 2 }, pick('ok.pdf', 'application/pdf'));
    http.expectOne((r) => r.url.endsWith('/a/points/p/documents')).flush({ id: 'd' });
    await done;
    expect(success).toHaveBeenCalledWith('Document uploaded', expect.stringContaining('point 2'));
  });
  it('tells the auditor an artifact was refused', async () => {
    const { c, error } = screen(AuditorStatutoryEntryComponent, { message: 'Onsite artifact saved.' });
    await c.upload({ id: 'p' }, pick('notes.txt', 'text/plain'));
    expect(error).toHaveBeenCalledWith('Not saved', 'Choose a PNG, JPEG or PDF up to 5 MB.');
    expect(c.message).toBe('');
  });
  it('tells the auditor the audit was submitted', async () => {
    const { c, success, http } = screen(AuditorStatutoryEntryComponent, { auditId: 'a' });
    vi.spyOn(c, 'canSubmit', 'get').mockReturnValue(true);
    vi.spyOn(c, 'load').mockResolvedValue(undefined);
    const done = c.submit();
    http.expectOne((r) => r.url.endsWith('/auditor/audits/a/submit')).flush({});
    await done;
    expect(success).toHaveBeenCalledWith('Audit submitted', expect.any(String));
  });
});

describe('Points with generated remarks nobody confirmed', () => {
  const point = (id: string, more = {}) => ({
    id, itemLabel: id, kind: 'DOCUMENT', status: 'COMPLIED', evidence: [], history: [], automatedRemarks: '', automationReviewed: false, ...more,
  });
  const list = (auditor: boolean) => {
    const c = new AuditFieldworkComponent({} as HttpClient, {} as any, { markForCheck: () => {} } as any);
    c.auditor = auditor;
    c.items = [
      point('settled'),
      point('confirmed', { automatedRemarks: 'Generated', automationReviewed: true }),
      point('unconfirmed', { automatedRemarks: 'Generated' }),
    ] as any;
    return c;
  };
  const shown = (c: AuditFieldworkComponent, filter: string) => {
    c.filter = filter;
    return c.visible.map((i) => i.id);
  };
  it('are listed for the auditor as needing review, not as Verified', () => {
    const c = list(true);
    expect(shown(c, 'PENDING')).toEqual(['unconfirmed']);
    expect(shown(c, 'UPLOADED')).toEqual(['unconfirmed']);
    expect(shown(c, 'COMPLIED')).toEqual(['settled', 'confirmed']);
    expect(c.pointLabel(c.items[2])).toBe('Verified: cross-check needed');
    expect(c.counts).toMatchObject({ reviewed: 2, waiting: 1 });
    c.filter = 'ALL';
    expect(c.nextUnreviewedId('settled')).toBe('unconfirmed');
  });
  it('are kept out of every decided filter, whatever decision was saved', () => {
    const c = list(true);
    c.items = [
      point('nc', { status: 'NON_COMPLIED' }),
      point('nc-unconfirmed', { status: 'NON_COMPLIED', automatedRemarks: 'Generated' }),
      point('na', { status: 'NOT_APPLICABLE' }),
      point('na-unconfirmed', { status: 'NOT_APPLICABLE', automatedRemarks: 'Generated' }),
    ] as any;
    expect(shown(c, 'NON_COMPLIED')).toEqual(['nc']);
    expect(shown(c, 'NOT_APPLICABLE')).toEqual(['na']);
    expect(shown(c, 'PENDING')).toEqual(['nc-unconfirmed', 'na-unconfirmed']);
    expect(shown(c, 'UPLOADED')).toEqual(['nc-unconfirmed', 'na-unconfirmed']);
    expect(c.counts).toMatchObject({ reviewed: 2, waiting: 2, corrections: 1 });
  });
  it('stay Verified for the auditee, who has nothing to confirm', () => {
    const c = list(false);
    expect(shown(c, 'COMPLIED')).toEqual(['settled', 'confirmed', 'unconfirmed']);
    expect(c.pointLabel(c.items[2])).toBe('Verified');
  });
});

describe('Auditor workspace', () => {
  const audit = { id: 'a', clientId: 'client', status: 'IN_PROGRESS', periodCode: '2082-03', auditType: 'CONTRACTOR', score: null };
  const open = (state: Record<string, unknown>) =>
    screen(AuditorAuditWorkspaceComponent, { auditId: 'a', loading: false, audit, ...state });

  it('opens an audit of a client the auditor is not assigned to without an error', () => {
    const { c, http, error } = open({});
    c.loadEvidence();
    http.expectOne((r) => r.url.endsWith('/auditor/compliance/docs')).flush({ message: 'AUDITOR is not assigned to this client' }, { status: 403, statusText: 'Forbidden' });
    expect(error).not.toHaveBeenCalled();
    c.loadEvidence();
    http.expectOne((r) => r.url.endsWith('/auditor/compliance/docs')).flush({}, { status: 500, statusText: 'Error' });
    expect(error).toHaveBeenCalledTimes(1);
  });
  it('says quietly in the page when supporting evidence is not shared with the auditor', () => {
    const { c, http, error, fixture, text } = open({ activeTab: 'documents' });
    c.loadEvidence();
    http.expectOne((r) => r.url.endsWith('/auditor/compliance/docs')).flush({}, { status: 403, statusText: 'Forbidden' });
    fixture.detectChanges();
    expect(error).not.toHaveBeenCalled();
    expect(text()).toContain('not shared with your login');
    const evidence = c.statusGuardrails.find((g: any) => g.label === 'Evidence Readiness');
    expect(evidence.detail).toContain('not shared with your login');
    c.audit = { ...audit, status: 'PLANNED' };
    expect(c.actionGuardReason('IN_PROGRESS')).toContain('not shared with your login');
  });
  it('shows the counts the server sends in the NC overview', () => {
    const { fixture, text } = open({
      activeTab: 'corrected', ncLoaded: true, ncOverview: { counts: { total: 6, open: 3, reuploaded: 2, accepted: 1, recurring: 4 } },
    });
    fixture.detectChanges();
    expect(text()).toContain('Open: 3');
    expect(text()).toContain('Corrected, to reverify: 2');
    expect(text()).toContain('Accepted: 1');
    expect(text()).toContain('Recurring NCs: 4');
  });
  it.each([
    ['uses a statutory checklist', { session: { audit_mode: 'ONLINE' }, items: [], answers: [] }, false],
    ['has no statutory checklist', { session: null, items: [], answers: [] }, true],
    ['has not loaded its checklist yet', null, false],
  ])('offers the observation score only when the audit %s', (_name, statutoryEntry, offered) => {
    const { fixture, el } = open({ activeTab: 'info', statutoryEntry });
    fixture.detectChanges();
    expect(!!el.querySelector('[aria-label="Calculate Severity Score Now"]')).toBe(offered);
  });
  it('lets a submitted statutory audit with nothing to score be completed', () => {
    const { c } = open({ audit: { ...audit, status: 'SUBMITTED' }, reportStatus: 'APPROVED', reportStage: 'FINAL' });
    c.statutoryEntry = { session: null, items: [], answers: [] };
    expect(c.actionGuardReason('CLOSED')).toContain('score');
    expect(c.statusGuardrails.find((g: any) => g.label === 'Severity Score').passed).toBe(false);
    c.statutoryEntry = { session: {}, items: [], answers: [] };
    expect(c.actionGuardReason('CLOSED')).toBeNull();
    const score = c.statusGuardrails.find((g: any) => g.label === 'Severity Score');
    expect(score.passed).toBe(true);
    expect(score.detail).toContain('Not scored');
    expect(c.canCompleteAudit).toBe(true);
  });
  it('names the month of each contractor document and says which were carried forward', () => {
    const doc = { sourceTable: 'contractor_documents', branchId: 'b', contractorUserId: 'v', docType: 'WAGE_REGISTER', status: 'APPROVED' };
    const { c, fixture, el } = open({ activeTab: 'documents', documentGroup: 'CONTRACTOR' });
    c.contractorDocuments = [
      { ...doc, id: 'old', title: 'Old', docMonth: '2082-01', carriedForward: true },
      { ...doc, id: 'new', title: 'New', docMonth: '2082-03', carriedForward: false },
    ];
    vi.spyOn(c, 'filteredContractorDocuments', 'get').mockReturnValue(c.contractorDocuments);
    vi.spyOn(c, 'documentSelectionReady', 'get').mockReturnValue(true);
    fixture.detectChanges();
    const cards = [...el.querySelectorAll('article.document-review')].map((n) => n.textContent!.replace(/\s+/g, ' '));
    expect(cards[0]).toContain('Jan 2082 · Carried forward');
    expect(cards[1]).toContain('Mar 2082');
    expect(cards[1]).not.toContain('Carried forward');
  });
});

describe('Contractor audit page', () => {
  const row = { id: 'a', rowType: 'AUDIT', title: 'Audit', status: 'CORRECTION_PENDING', auditType: 'CONTRACTOR', periodCode: '2082-03', branchName: '-', branchId: 'b', contractorUserId: 'v' };
  it('names the month of an uploaded file and says when it was carried forward', () => {
    const { fixture, text } = screen(ContractorTasksComponent, {
      loading: false, detailLoading: false, selectedRow: { ...row, status: 'IN_PROGRESS' },
      auditUploadedDocs: [{ id: '1', docType: 'WAGE_REGISTER', title: 'Wages', status: 'APPROVED', uploadedAt: '', docMonth: '2082-01', carriedForward: true }],
    });
    fixture.detectChanges();
    expect(text('.uploaded-audit-docs li')).toContain('Approved · Jan 2082 · Carried forward');
  });
  it('gives the audit type a name', () => {
    const { c } = screen(ContractorTasksComponent);
    expect(c.mapAuditRow({ id: 'a', auditCode: 'AUD-1', auditType: 'SHOPS_ESTABLISHMENT', periodCode: '2082-03' }).title)
      .toBe('AUD-1 — Shops & establishments audit (2082-03)');
  });
});

describe('Stored codes are shown in words', () => {
  it('on the CCO report review', () => {
    const { fixture, text } = screen(CcoReportQaComponent, {
      loading: false, show: 'ALL', rows: [{ reportId: 'r', auditType: 'SHOPS_ESTABLISHMENT', status: 'PUBLISHED' }],
      openId: 'r', detail: { observations: [], nonCompliances: [{ documentName: 'Muster', status: 'AWAITING_REUPLOAD' }] },
    });
    fixture.detectChanges();
    expect(text()).toContain('Shops & establishments audit');
    expect(text('[data-testid="qa-report"]')).toContain('Awaiting reupload');
  });
  it('in the CRM report status filter', () => {
    const { fixture, el } = screen(CrmReportsComponent, { loading: false });
    fixture.detectChanges();
    expect([...el.querySelectorAll('#cr-status option')].map((o) => o.textContent)).toContain('In Progress');
  });
  it('in the CRM audit queue', () => {
    const { c } = screen(CrmAuditManagementPageComponent);
    expect(c.typeLabel('SHOPS_ESTABLISHMENT')).toBe('Shops & establishments audit');
  });
});

it('names each client in the CRM heatmap filter', () => {
  const { fixture, el } = screen(HeatmapComponent, { isCrm: true, clients: [{ id: '1', clientName: 'Alpha' }, { id: '2', clientName: 'Beta' }] });
  fixture.detectChanges();
  expect([...el.querySelectorAll('select option')].map((o) => o.textContent)).toEqual(['Alpha', 'Beta']);
});

it('scrolls to the audit details only when they open below the screen', () => {
  const { c } = screen(CrmAuditManagementPageComponent);
  const card = { getBoundingClientRect: () => ({ top: 5000 }), scrollIntoView: vi.fn() } as any;
  c.detailCard = { nativeElement: card };
  c.showDetail();
  expect(card.scrollIntoView).toHaveBeenCalledTimes(1);
  card.getBoundingClientRect = () => ({ top: 120 });
  c.showDetail();
  expect(card.scrollIntoView).toHaveBeenCalledTimes(1);
});

it.each([
  [[{ id: 'o' }], 'No observations match these filters.'],
  [[], 'No observations available for this branch.'],
])('separates a search that finds none from a branch with no observations', (observations, expected) => {
  const { fixture, text } = screen(BranchAuditObservationsComponent, { loading: false, filteredObservations: [], observations });
  fixture.detectChanges();
  expect(text('.empty-state')).toBe(expected);
});
